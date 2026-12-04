"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeJsonAtomic } = require("../config/atomic-json.cjs");
const { isInside, pathKey } = require("../workspace/workspace-paths.cjs");
const {
  AGENT_ID_RE,
  BUILTIN_AGENT_IDS,
  cloneBuiltinAgents,
  normalizeAgentProfile,
  slugifyAgentId,
} = require("./schema.cjs");

const MAX_AGENT_FILE_BYTES = 256 * 1024;

let activeAgentStore = null;

function setActiveAgentStore(store) {
  activeAgentStore = store || null;
}

function getActiveAgentStore() {
  return activeAgentStore;
}

function issue(code, message) {
  return Object.assign(new Error(message || code), { code });
}

function realPathSafe(target) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return undefined;
  }
}

function isSafeDirectory(rootDir, targetDir) {
  const realRoot = realPathSafe(rootDir);
  if (!realRoot) return undefined;
  let stat;
  try {
    stat = fs.lstatSync(targetDir);
  } catch {
    return undefined;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return undefined;
  const realTarget = realPathSafe(targetDir);
  if (!realTarget || (pathKey(realRoot) !== pathKey(realTarget) && !isInside(realRoot, realTarget))) return undefined;
  return realTarget;
}

function readAgentFilesFromDir(dir, expectedScope, containmentRoot = dir) {
  const safeDir = isSafeDirectory(containmentRoot, dir);
  if (!safeDir) return [];
  let entries;
  try {
    entries = fs.readdirSync(safeDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const results = [];
  for (const entry of entries) {
    if (!entry.name.endsWith(".json")) continue;
    const filePath = path.join(safeDir, entry.name);
    let stat;
    try {
      stat = fs.lstatSync(filePath);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_AGENT_FILE_BYTES) {
      continue;
    }
    const realFile = realPathSafe(filePath);
    if (!realFile || !isInside(safeDir, realFile)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(realFile, "utf8"));
      const normalized = normalizeAgentProfile(
        { ...parsed, scope: expectedScope },
        { defaultScope: expectedScope, allowBuiltin: false },
      );
      if (BUILTIN_AGENT_IDS.has(normalized.id)) continue;
      results.push(normalized);
    } catch {
      // Skip malformed agent files so one broken JSON never breaks Agent Studio.
    }
  }
  return results.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.id.localeCompare(b.id));
}

function validateId(id) {
  const clean = typeof id === "string" ? id.trim().toLowerCase() : "";
  if (!AGENT_ID_RE.test(clean)) {
    throw issue("agent_invalid_id", "Invalid agent id");
  }
  return clean;
}

class AgentProfileStore {
  constructor({ userDataDir, isProjectTrusted = () => false, clock = Date.now }) {
    if (typeof userDataDir !== "string" || !path.isAbsolute(userDataDir)) {
      throw issue("agent_store_invalid_dir", "AgentProfileStore requires an absolute userDataDir");
    }
    this.userDataDir = userDataDir;
    this.userAgentsDir = path.join(userDataDir, "agents");
    this.isProjectTrusted = typeof isProjectTrusted === "function" ? isProjectTrusted : () => false;
    this.clock = typeof clock === "function" ? clock : Date.now;
  }

  projectAgentsDir(cwd) {
    if (typeof cwd !== "string" || !path.isAbsolute(cwd)) return undefined;
    return path.join(cwd, ".beichen", "agents");
  }

  canAccessProjectAgents(cwd) {
    if (typeof cwd !== "string" || !path.isAbsolute(cwd)) return false;
    try {
      return this.isProjectTrusted(cwd) === true;
    } catch {
      return false;
    }
  }

  list(cwd = "") {
    const byId = new Map();
    for (const builtin of cloneBuiltinAgents()) {
      byId.set(builtin.id, builtin);
    }
    fs.mkdirSync(this.userAgentsDir, { recursive: true, mode: 0o700 });
    for (const userAgent of readAgentFilesFromDir(this.userAgentsDir, "user", this.userDataDir)) {
      byId.set(userAgent.id, userAgent);
    }
    // Strictly project-trust gated: untrusted workspaces NEVER load project agents.
    if (this.canAccessProjectAgents(cwd)) {
      const projectDir = this.projectAgentsDir(cwd);
      const beichenDir = path.join(cwd, ".beichen");
      if (projectDir && isSafeDirectory(cwd, beichenDir)) {
        for (const projectAgent of readAgentFilesFromDir(projectDir, "project", cwd)) {
          byId.set(projectAgent.id, projectAgent);
        }
      }
    }
    const order = { user: 0, project: 1, builtin: 2 };
    return [...byId.values()].sort(
      (a, b) => (order[a.scope] ?? 9) - (order[b.scope] ?? 9)
        || (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
        || a.name.localeCompare(b.name),
    );
  }

  get(id, cwd = "") {
    const clean = typeof id === "string" ? id.trim().toLowerCase() : "";
    if (!AGENT_ID_RE.test(clean)) return null;
    return this.list(cwd).find((item) => item.id === clean) ?? null;
  }

  resolveFilePath(scope, id, cwd) {
    const cleanId = validateId(id);
    if (scope === "user") {
      fs.mkdirSync(this.userAgentsDir, { recursive: true, mode: 0o700 });
      const target = path.join(this.userAgentsDir, `${cleanId}.json`);
      const realDir = realPathSafe(this.userAgentsDir);
      if (!realDir || !isInside(realDir, path.resolve(realDir, `${cleanId}.json`))) {
        throw issue("agent_path_denied", "Agent file path escaped user agents directory");
      }
      return target;
    }
    if (scope === "project") {
      if (!this.canAccessProjectAgents(cwd)) {
        throw issue("agent_project_untrusted", "Project must be trusted before saving project-scoped agents");
      }
      const realCwd = realPathSafe(cwd);
      if (!realCwd) throw issue("agent_project_unavailable", "Project folder is unavailable");
      const beichenDir = path.join(realCwd, ".beichen");
      const projectDir = path.join(beichenDir, "agents");
      // Refuse symlinks at .beichen or .beichen/agents
      for (const candidate of [beichenDir, projectDir]) {
        const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
        if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) {
          throw issue("agent_path_denied", "Refusing to write project agent through a symlink or non-directory");
        }
      }
      fs.mkdirSync(projectDir, { recursive: true, mode: 0o700 });
      const realProjectDir = realPathSafe(projectDir);
      if (!realProjectDir || !isInside(realCwd, realProjectDir)) {
        throw issue("agent_path_denied", "Project agents directory escaped workspace root");
      }
      return path.join(realProjectDir, `${cleanId}.json`);
    }
    throw issue("agent_invalid_scope", "Cannot write builtin agent profiles");
  }

  save(input, cwd = "") {
    const now = this.clock();
    const targetScope = input?.scope === "project" ? "project" : "user";
    if (targetScope === "project" && !this.canAccessProjectAgents(cwd)) {
      throw issue("agent_project_untrusted", "Project must be trusted before saving project-scoped agents");
    }
    const existing = input?.id ? this.get(input.id, cwd) : null;
    if (existing?.scope === "builtin" || (input?.id && BUILTIN_AGENT_IDS.has(String(input.id).trim().toLowerCase()))) {
      throw issue("agent_builtin_readonly", "Built-in starter personas are read-only; duplicate them to customize");
    }
    const profile = normalizeAgentProfile(
      {
        ...input,
        scope: targetScope,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      },
      { defaultScope: targetScope, allowBuiltin: false, now },
    );
    if (BUILTIN_AGENT_IDS.has(profile.id)) {
      throw issue("agent_builtin_readonly", "Agent id conflicts with a built-in starter persona");
    }
    const filePath = this.resolveFilePath(profile.scope, profile.id, cwd);
    const existingStat = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (existingStat && existingStat.isSymbolicLink()) {
      throw issue("agent_path_denied", "Refusing to overwrite symlinked agent file");
    }
    writeJsonAtomic(filePath, profile, { backup: false });
    return profile;
  }

  remove(id, cwd = "") {
    const cleanId = validateId(id);
    if (BUILTIN_AGENT_IDS.has(cleanId)) {
      throw issue("agent_builtin_readonly", "Built-in starter personas cannot be deleted");
    }
    let removed = false;
    // Try project scope first if trusted, then user scope.
    if (this.canAccessProjectAgents(cwd)) {
      const projectDir = this.projectAgentsDir(cwd);
      const safeDir = projectDir ? isSafeDirectory(cwd, projectDir) : undefined;
      if (safeDir) {
        const candidate = path.join(safeDir, `${cleanId}.json`);
        const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
        if (stat && stat.isFile() && !stat.isSymbolicLink()) {
          fs.unlinkSync(candidate);
          removed = true;
        }
      }
    }
    if (!removed) {
      const safeUserDir = isSafeDirectory(this.userAgentsDir, this.userAgentsDir);
      if (safeUserDir) {
        const candidate = path.join(safeUserDir, `${cleanId}.json`);
        const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
        if (stat && stat.isFile() && !stat.isSymbolicLink()) {
          fs.unlinkSync(candidate);
          removed = true;
        }
      }
    }
    return { ok: removed };
  }

  allocateUniqueId(baseId, cwd = "") {
    const existingIds = new Set(this.list(cwd).map((item) => item.id));
    const base = (slugifyAgentId(baseId) || "custom-agent").slice(0, 52);
    let candidate = `${base}-copy`;
    if (!existingIds.has(candidate) && !BUILTIN_AGENT_IDS.has(candidate)) return candidate;
    for (let i = 2; i < 1000; i++) {
      candidate = `${base}-${i}`;
      if (!existingIds.has(candidate) && !BUILTIN_AGENT_IDS.has(candidate)) return candidate;
    }
    return `${base}-${Date.now().toString(36).slice(-6)}`;
  }

  duplicate(id, cwd = "") {
    const source = this.get(id, cwd);
    if (!source) {
      throw issue("agent_not_found", `Agent profile not found: ${id}`);
    }
    const nextId = this.allocateUniqueId(source.id, cwd);
    const now = this.clock();
    const copyName = `${source.name} (Copy)`.slice(0, 80);
    const copyNameZh = source.nameZh ? `${source.nameZh}（副本）`.slice(0, 80) : undefined;
    return this.save(
      {
        ...source,
        id: nextId,
        scope: "user",
        name: copyName,
        ...(copyNameZh ? { nameZh: copyNameZh } : {}),
        createdAt: now,
        updatedAt: now,
      },
      cwd,
    );
  }

  serializeProfile(id, cwd = "") {
    const profile = this.get(id, cwd);
    if (!profile) {
      throw issue("agent_not_found", `Agent profile not found: ${id}`);
    }
    return JSON.stringify(
      {
        format: "beichen-agent-profile/v1",
        profile: {
          ...profile,
          scope: profile.scope === "builtin" ? "user" : profile.scope,
        },
      },
      null,
      2,
    );
  }

  importProfileJson(rawText, cwd = "") {
    if (typeof rawText !== "string" || !rawText.trim() || Buffer.byteLength(rawText, "utf8") > MAX_AGENT_FILE_BYTES) {
      throw issue("agent_import_invalid", "Agent import JSON is empty or exceeds size limit");
    }
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw issue("agent_import_invalid", "Agent import file is not valid JSON");
    }
    const candidate = parsed && typeof parsed === "object" && parsed.profile && typeof parsed.profile === "object"
      ? parsed.profile
      : parsed;
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw issue("agent_import_invalid", "Agent import payload does not contain a profile object");
    }
    const requestedScope = candidate.scope === "project" && this.canAccessProjectAgents(cwd) ? "project" : "user";
    let nextId = slugifyAgentId(candidate.id || candidate.name || "imported-agent") || "imported-agent";
    if (BUILTIN_AGENT_IDS.has(nextId)) {
      nextId = this.allocateUniqueId(nextId, cwd);
    }
    return this.save(
      {
        ...candidate,
        id: nextId,
        scope: requestedScope,
      },
      cwd,
    );
  }
}

module.exports = {
  AgentProfileStore,
  MAX_AGENT_FILE_BYTES,
  setActiveAgentStore,
  getActiveAgentStore,
};
