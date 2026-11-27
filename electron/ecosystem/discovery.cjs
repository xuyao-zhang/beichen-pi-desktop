"use strict";

const crypto = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { parse: parseToml } = require("smol-toml");
const { isRecord, normalizeServer } = require("./server-config.cjs");
const {
  directStat, ImportError, portableSegment, protectedName, publicIssue, readDirectory, readSource, samePath, textFromBytes,
} = require("./source-files.cjs");

const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
const MAX_GUIDANCE_BYTES = 512 * 1024;
const MAX_SKILL_BYTES = 16 * 1024 * 1024;
const MAX_SKILL_FILE_BYTES = 4 * 1024 * 1024;
const MAX_CANDIDATES = 1_024;
const MAX_PROJECTS = 256;
const MAX_SERVERS_PER_SOURCE = 128;
const MAX_SKILLS_PER_SOURCE = 128;
const MAX_SKILL_ENTRIES = 512;
const MAX_SCAN_SKILL_BYTES = 128 * 1024 * 1024;
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const GLOBAL_CONFIGS = [
  ["claude", ".claude.json"],
  ["claude", ".claude/settings.json"],
  ["codex", ".codex/config.toml"],
  ["gemini", ".gemini/settings.json"],
  ["gemini", ".gemini/config/mcp_config.json"],
  ["gemini", ".gemini/antigravity/mcp_config.json"],
  ["gemini", ".gemini/projects.json"],
];
const PROJECT_CONFIGS = [
  ["claude", ".mcp.json"], ["claude", ".claude/settings.json"], ["claude", ".claude/settings.local.json"],
  ["codex", ".codex/config.toml"], ["gemini", ".gemini/settings.json"], ["gemini", ".gemini/config/mcp_config.json"],
];
const SKILL_DIRECTORIES = [
  ["claude", ".claude/skills"], ["codex", ".codex/skills"], ["codex", ".agents/skills"], ["gemini", ".gemini/skills"],
];
const GLOBAL_GUIDANCE = [
  ["claude", ".claude/CLAUDE.md"], ["codex", ".codex/AGENTS.override.md"], ["codex", ".codex/AGENTS.md"],
  ["gemini", ".gemini/GEMINI.md"], ["gemini", ".gemini/GUARDRAILS.md"],
];
const PROJECT_GUIDANCE = [
  ["claude", "CLAUDE.md"], ["claude", ".claude/CLAUDE.md"], ["codex", "AGENTS.override.md"], ["codex", "AGENTS.md"],
  ["gemini", "GEMINI.md"], ["gemini", "GUARDRAILS.md"],
];

function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function candidateIdentity(kind, source, title) {
  return hash(JSON.stringify([kind, source.vendor, source.label, source.owner, source.projectRoot, title]));
}

function candidateBase(kind, source, title) {
  return {
    id: candidateIdentity(kind, source, title), kind, vendor: source.vendor, title, source: source.label,
    ...(source.projectRoot ? { projectRoot: source.projectRoot } : {}),
  };
}

function protectedProject(root, home, appData) {
  if (samePath(root, path.parse(root).root) || samePath(root, home) || (appData && samePath(root, appData))) return true;
  return [home, appData].filter(Boolean).some((base) => {
    const relative = path.relative(base, root);
    if (!relative || path.isAbsolute(relative) || relative.startsWith("..")) return false;
    return relative.split(path.sep).some(protectedName);
  });
}

async function verifiedProject(value, home, appData) {
  if (typeof value !== "string" || value.length > 4096 || !path.isAbsolute(value) || /[\x00-\x1f]/.test(value) ||
      value.split(process.platform === "win32" ? /[\\/]/ : "/").includes("..")) return undefined;
  const root = path.resolve(value);
  if (protectedProject(root, home, appData) || !await directStat(root, "directory", true)) return undefined;
  return root;
}

function isSettingsRecord(value) {
  if (!isRecord(value)) throw new ImportError("malformed_configuration");
  return value;
}

async function readSettings(file) {
  const raw = await readSource(file, MAX_CONFIG_BYTES);
  if (!raw) return undefined;
  const source = textFromBytes(raw.bytes);
  try {
    return isSettingsRecord(file.endsWith(".toml") ? parseToml(source) : JSON.parse(source));
  } catch {
    throw new ImportError("malformed_configuration");
  }
}

function projectEntries(settings, filename) {
  if (filename !== ".claude.json" && filename !== ".codex/config.toml" && filename !== ".gemini/projects.json") return [];
  if (!isRecord(settings.projects)) return [];
  return Object.entries(settings.projects).filter(([key]) => path.isAbsolute(key));
}

function listed(value, key) {
  return Array.isArray(value) && value.includes(key);
}

function addServers(mcpServers, settings, source, add, issue) {
  if (mcpServers === undefined) return;
  if (!isRecord(mcpServers)) return issue(new ImportError("malformed_configuration"), source);
  const entries = Object.entries(mcpServers);
  if (entries.length > MAX_SERVERS_PER_SOURCE) issue(new ImportError("source_too_large"), source);
  for (const [name, raw] of entries.slice(0, MAX_SERVERS_PER_SOURCE)) {
    try {
      const allowed = !Array.isArray(settings?.allowed) || listed(settings.allowed, name);
      const normalized = normalizeServer(name, raw, {
        vendor: source.vendor,
        baseDirectory: source.projectRoot ?? source.owner,
        sourceEnabled: allowed && !listed(settings?.excluded, name),
      });
      add({ ...candidateBase("mcp", source, name), ...normalized.publicFields }, normalized.payload);
    } catch (error) {
      issue(error, source);
    }
  }
}

async function readSkill(folder, descriptionOnly, chargeBytes) {
  const manifest = await readSource(path.join(folder, "SKILL.md"), MAX_GUIDANCE_BYTES);
  if (!manifest) return undefined;
  const { parseFrontmatter } = await import("@earendil-works/pi-coding-agent");
  let frontmatter;
  try {
    ({ frontmatter } = parseFrontmatter(textFromBytes(manifest.bytes)));
  } catch {
    throw new ImportError("invalid_skill_manifest");
  }
  const name = frontmatter.name;
  if (typeof name !== "string" || name.length > 64 || !SKILL_NAME.test(name) || name !== path.basename(folder) ||
      typeof frontmatter.description !== "string" || !frontmatter.description.trim() || frontmatter.description.length > 1024) {
    throw new ImportError("invalid_skill_manifest");
  }
  const seenPaths = new Set();
  const digest = crypto.createHash("sha256");
  const captured = [];
  let bytes = 0;
  let files = 0;
  let entryCount = 0;

  async function collect(directory, parents) {
    if (parents.length > 12) throw new ImportError("source_too_large");
    for (const entry of await readDirectory(directory, MAX_SKILL_ENTRIES)) {
      if (++entryCount > MAX_SKILL_ENTRIES) throw new ImportError("source_too_large");
      if (protectedName(entry)) continue;
      const relativePath = [...parents, entry].join("/");
      const key = relativePath.normalize("NFC").toLowerCase();
      if (!portableSegment(entry) || seenPaths.has(key)) throw new ImportError("unsupported_skill_path");
      seenPaths.add(key);
      const child = path.join(directory, entry);
      let directoryStat;
      try {
        directoryStat = await directStat(child, "directory", true);
      } catch (error) {
        if (error?.code !== "unsupported_source") throw error;
      }
      if (directoryStat) {
        await collect(child, [...parents, entry]);
        continue;
      }
      const file = await readSource(child, MAX_SKILL_FILE_BYTES);
      if (!file) throw new ImportError("source_changed");
      if (relativePath === "SKILL.md" && (!file.bytes.equals(manifest.bytes) || file.executable !== manifest.executable)) {
        throw new ImportError("source_changed");
      }
      chargeBytes(file.bytes.length);
      bytes += file.bytes.length;
      if (bytes > MAX_SKILL_BYTES) throw new ImportError("source_too_large");
      ++files;
      digest.update(JSON.stringify([relativePath, file.executable, hash(file.bytes)]));
      if (!descriptionOnly) captured.push({ path: relativePath, executable: file.executable, data: file.bytes.toString("base64") });
    }
  }

  await collect(folder, []);
  if (!seenPaths.has("skill.md")) throw new ImportError("source_changed");
  return { name, bytes, files, fingerprint: digest.digest("hex"), payload: descriptionOnly ? undefined : { name, files: captured } };
}

function sourceAt(owner, vendor, label, projectRoot) {
  return { owner, vendor, label, projectRoot, file: path.join(owner, label) };
}

async function scanEcosystem({ home = os.homedir(), appData = process.env.APPDATA, projectRoots = [], captureIds = new Set() } = {}) {
  const candidates = new Map();
  const issues = new Map();
  let scanSkillBytes = 0;
  home = path.resolve(home);
  appData = appData ? path.resolve(appData) : undefined;

  function issue(error, source) {
    const detail = publicIssue(error, source.vendor, source.label);
    const key = JSON.stringify(detail);
    if (!issues.has(key) && issues.size < MAX_CANDIDATES) issues.set(key, detail);
  }

  function add(item, payload, fingerprint = hash(JSON.stringify(payload))) {
    if (candidates.size >= MAX_CANDIDATES || candidates.has(item.id)) return;
    candidates.set(item.id, { item, fingerprint, ...(captureIds.has(item.id) ? { payload } : {}) });
  }

  function chargeBytes(bytes) {
    scanSkillBytes += bytes;
    if (scanSkillBytes > MAX_SCAN_SKILL_BYTES) throw new ImportError("source_too_large");
  }

  const roots = [];
  for (const root of projectRoots.slice(0, 32)) {
    const verified = await verifiedProject(root, home, appData).catch(() => undefined);
    if (verified && !roots.some((known) => samePath(known, verified))) roots.push(verified);
  }
  const sources = GLOBAL_CONFIGS.map(([vendor, name]) => sourceAt(home, vendor, name));
  if (appData) sources.unshift(sourceAt(appData, "claude", "Claude/claude_desktop_config.json"));
  for (const root of roots) {
    sources.push(...PROJECT_CONFIGS.map(([vendor, file]) => sourceAt(root, vendor, file, root)));
  }
  for (const source of sources) {
    try {
      const settings = await readSettings(source.file);
      if (!settings) continue;
      addServers(settings.mcpServers ?? settings.mcp_servers, settings.mcp, source, add, issue);
      if (settings.hooks !== undefined) issue(new ImportError("hooks_require_configuration"), source);
      const projects = projectEntries(settings, source.label);
      if (projects.length > MAX_PROJECTS) issue(new ImportError("source_too_large"), source);
      for (const [projectPath, config] of projects.slice(0, MAX_PROJECTS)) {
        try {
          const root = await verifiedProject(projectPath, home, appData);
          if (!root) continue;
          const project = { ...source, projectRoot: root };
          add(candidateBase("project", project, path.basename(root)), { root });
          if (source.label === ".claude.json" && isRecord(config) && roots.some((known) => samePath(root, known))) {
            addServers(config.mcpServers, undefined, project, add, issue);
          }
        } catch (error) {
          issue(error, source);
        }
      }
    } catch (error) {
      issue(error, source);
    }
  }

  const skillSources = [
    ...SKILL_DIRECTORIES.map(([vendor, dir]) => sourceAt(home, vendor, dir)),
    sourceAt(home, "gemini", ".gemini/antigravity/skills"),
    ...roots.flatMap((root) => SKILL_DIRECTORIES.map(([vendor, dir]) => sourceAt(root, vendor, dir, root))),
  ];
  for (const source of skillSources) {
    try {
      for (const folder of await readDirectory(source.file, MAX_SKILLS_PER_SOURCE)) {
        if (!SKILL_NAME.test(folder) || folder.length > 64) continue;
        try {
          const base = candidateBase("skill", source, folder);
          const skill = await readSkill(path.join(source.file, folder), !captureIds.has(base.id), chargeBytes);
          if (skill) add({ ...base, fileCount: skill.files, bytes: skill.bytes }, skill.payload, skill.fingerprint);
        } catch (error) {
          issue(error, source);
        }
      }
    } catch (error) {
      issue(error, source);
    }
  }

  const guidanceSources = [
    ...GLOBAL_GUIDANCE.map(([vendor, file]) => sourceAt(home, vendor, file)),
    ...roots.flatMap((root) => PROJECT_GUIDANCE.map(([vendor, file]) => sourceAt(root, vendor, file, root))),
  ];
  for (const source of guidanceSources) {
    try {
      const file = await readSource(source.file, MAX_GUIDANCE_BYTES);
      if (!file) continue;
      const title = path.basename(source.file);
      const content = textFromBytes(file.bytes);
      if (!content.trim()) continue;
      add({ ...candidateBase("guidance", source, title), bytes: file.bytes.length },
        { name: title, data: file.bytes.toString("base64"), content });
    } catch (error) {
      issue(error, source);
    }
  }
  return { candidates, issues: [...issues.values()] };
}

module.exports = { scanEcosystem };
