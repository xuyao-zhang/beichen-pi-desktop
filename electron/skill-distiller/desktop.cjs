"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createSkillStore } = require("../skill-library/store.cjs");
const { projectScope } = require("../skill-library/project.cjs");
const { skillName } = require("../skill-library/format.cjs");
const {
  buildSkillPack,
  distillTrajectory,
  evaluateTrajectoryEligibility,
  toSkillSlug,
  validateSkillMarkdown,
} = require("./distill.cjs");

const CHANNELS = [
  "skill-distiller:eligible",
  "skill-distiller:check-eligible",
  "skill-distiller:distill",
  "skill-distiller:save",
  "skill-distiller:dismiss",
  "skill-distiller:export-pack",
];

function safeSend(record, channel, payload) {
  try {
    if (record && !record.closed && record.window && !record.window.isDestroyed()) {
      record.window.webContents.send(channel, payload);
    }
  } catch {
    // Window closed between check and send.
  }
}

const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

function canonicalPathKey(value) {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isContainedInRealRoot(realRoot, candidatePath) {
  const rootKey = canonicalPathKey(realRoot);
  const candKey = canonicalPathKey(candidatePath);
  if (candKey === rootKey) return true;
  const rel = path.relative(rootKey, candKey);
  return Boolean(rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

async function assertProjectSkillContainment(cwd, slug) {
  const realRoot = await fsp.realpath(path.resolve(cwd));
  const segments = [".agents", "skills", slug, "SKILL.md"];
  let cursor = realRoot;
  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    let st;
    try {
      st = await fsp.lstat(cursor);
    } catch (error) {
      if (error && error.code === "ENOENT") continue;
      throw error;
    }
    if (st.isSymbolicLink()) {
      throw Object.assign(new Error("skill_path_symlink_blocked"), { code: "skill_path_symlink_blocked" });
    }
    const realCursor = await fsp.realpath(cursor);
    if (!isContainedInRealRoot(realRoot, realCursor)) {
      throw Object.assign(new Error("skill_path_outside_workspace"), { code: "skill_path_outside_workspace" });
    }
  }
  return path.join(realRoot, ".agents", "skills", slug);
}

async function atomicWriteFile(filePath, content) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    await fsp.writeFile(tmpPath, content, "utf8");
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        await fsp.rename(tmpPath, filePath);
        return;
      } catch (error) {
        if (!error || !RENAME_RETRY_CODES.has(error.code) || attempt === 5) throw error;
        await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
      }
    }
  } catch (error) {
    try { await fsp.unlink(tmpPath); } catch { /* ignore cleanup failure */ }
    throw error;
  }
}

function findLatestSessionFile(roots, sessionId) {
  const candidates = [];
  const walk = (dir, depth) => {
    if (depth > 3 || !dir || !fs.existsSync(dir)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && /\.jsonl$/i.test(entry.name)) {
        try {
          const stat = fs.statSync(full);
          const matchesId = Boolean(sessionId && entry.name.includes(sessionId));
          candidates.push({ file: full, mtimeMs: stat.mtimeMs, matchesId });
        } catch {
          // Ignore disappeared file.
        }
      }
    }
  };

  for (const root of roots) walk(root, 0);
  if (!candidates.length) return null;
  candidates.sort((a, b) => Number(b.matchesId) - Number(a.matchesId) || b.mtimeMs - a.mtimeMs);
  return candidates[0].file;
}

function installSkillDistillerDomain(ctx) {
  const ipcMain = ctx?.ipcMain;
  const recordForEvent = typeof ctx?.recordForEvent === "function" ? ctx.recordForEvent : () => null;
  const dismissedTurns = new Set();
  const suggestedSessions = new Set();
  const lastEligibilityByWindow = new WeakMap();
  const injectedTrajectories = new WeakMap();

  function resolveRecordLocale(record) {
    const raw = record?.uiLocale ?? record?.config?.locale;
    return raw === "zh" ? "zh" : "en";
  }

  async function resolveRecordContext(record) {
    const cwd = record?.config?.cwd || "";
    const locale = resolveRecordLocale(record);
    let sessionId = "";
    let sessionFile = "";

    try {
      const workbench = typeof ctx?.getWorkbench === "function" ? ctx.getWorkbench() : null;
      const life = workbench?.life?.(record);
      if (life?.session?.id) sessionId = life.session.id;
      if (life?.session?.path && fs.existsSync(life.session.path)) sessionFile = life.session.path;
      if (!sessionFile && record?.backend && typeof workbench?.readState === "function") {
        const state = await workbench.readState(record, record.backend).catch(() => null);
        if (state?.sessionId) sessionId = state.sessionId;
        if (state?.sessionFile && fs.existsSync(state.sessionFile)) sessionFile = state.sessionFile;
      }
    } catch {
      // Best-effort live session lookup.
    }

    if (!sessionFile) {
      const roots = [];
      if (ctx?.piAgentDir) roots.push(path.join(ctx.piAgentDir, "sessions"));
      if (typeof ctx?.workspaceStateDirectory === "function") {
        try {
          roots.push(path.join(ctx.workspaceStateDirectory(), "sessions"));
        } catch {
          // Ignore unavailable state directory.
        }
      }
      sessionFile = findLatestSessionFile(roots, sessionId) || "";
    }

    return { cwd, locale, sessionId, sessionFile };
  }

  async function loadTrajectoryForRecord(record, input = {}) {
    const fallbackLocale = resolveRecordLocale(record);
    if (typeof input?.trajectoryJsonl === "string" && input.trajectoryJsonl.trim()) {
      return { source: input.trajectoryJsonl, cwd: input.cwd || record?.config?.cwd || "", locale: input.locale || fallbackLocale, sessionId: input.sessionId || "" };
    }
    if (Array.isArray(input?.entries) && input.entries.length) {
      return { source: input.entries, cwd: input.cwd || record?.config?.cwd || "", locale: input.locale || fallbackLocale, sessionId: input.sessionId || "" };
    }
    if (record && injectedTrajectories.has(record)) {
      const cached = injectedTrajectories.get(record);
      return { source: cached.source, cwd: cached.cwd || record?.config?.cwd || "", locale: input.locale || fallbackLocale, sessionId: cached.sessionId || "" };
    }

    const resolved = await resolveRecordContext(record);
    if (resolved.sessionFile && fs.existsSync(resolved.sessionFile)) {
      return {
        source: resolved.sessionFile,
        cwd: resolved.cwd,
        locale: input.locale || resolved.locale,
        sessionId: resolved.sessionId,
      };
    }

    // Try reading live entries directly from backend RPC when no JSONL file exists yet.
    if (record?.backend && typeof record.backend.command === "function") {
      try {
        const res = await record.backend.command({ type: "get_entries" }, 8_000);
        if (Array.isArray(res?.entries) && res.entries.length) {
          return {
            source: res.entries,
            cwd: resolved.cwd,
            locale: input.locale || resolved.locale,
            sessionId: resolved.sessionId,
          };
        }
      } catch {
        // Backend busy or unavailable.
      }
    }

    return {
      source: [],
      cwd: resolved.cwd,
      locale: input.locale || resolved.locale,
      sessionId: resolved.sessionId,
    };
  }

  async function handleCheckEligible(event, input) {
    const record = recordForEvent(event);
    const loaded = await loadTrajectoryForRecord(record, input || {});
    const summary = evaluateTrajectoryEligibility(loaded.source, {
      cwd: loaded.cwd,
      locale: loaded.locale,
      sessionId: loaded.sessionId,
    });
    const dismissKey = `${summary.sessionId}:${summary.turnId}`;
    if (!summary.eligible || dismissedTurns.has(summary.turnId) || dismissedTurns.has(dismissKey)) {
      return null;
    }
    if (record) lastEligibilityByWindow.set(record, summary);
    return summary;
  }

  async function handleDistill(event, input = {}) {
    const record = recordForEvent(event);
    const safeInput = input && typeof input === "object" ? input : {};

    // Support live validation or pack export of user-edited markdown directly through the frozen distill IPC.
    if (typeof safeInput.markdown === "string" && (safeInput.validateOnly || safeInput.exportPack)) {
      const slug = toSkillSlug(safeInput.slug || "custom-skill");
      const validation = await validateSkillMarkdown(slug, safeInput.markdown);
      let pack = null;
      if (validation.valid && safeInput.exportPack) {
        pack = await buildSkillPack(slug, safeInput.markdown);
      }
      return {
        ok: validation.valid,
        slug,
        markdown: safeInput.markdown,
        validation,
        packJson: pack?.packJson,
        packSha256: pack?.sha256,
        packFilename: pack?.filename,
      };
    }

    const loaded = await loadTrajectoryForRecord(record, safeInput);
    return distillTrajectory(loaded.source, {
      cwd: loaded.cwd,
      locale: safeInput.locale || loaded.locale,
      sessionId: loaded.sessionId,
      slug: safeInput.slug,
      title: safeInput.title,
    });
  }

  async function handleSaveSkill(event, input) {
    const record = recordForEvent(event);
    const safeInput = input && typeof input === "object" ? input : {};
    const slug = String(safeInput.slug || "").trim();
    const markdown = String(safeInput.markdown || "");
    const scopeKind = safeInput.scope === "project" ? "project" : "user";

    if (!skillName(slug)) {
      throw Object.assign(new Error("skill_name_invalid"), { code: "skill_name_invalid" });
    }
    const validation = await validateSkillMarkdown(slug, markdown);
    if (!validation.valid) {
      throw Object.assign(new Error(validation.errors[0] || "skill_manifest_invalid"), {
        code: validation.errors[0] || "skill_manifest_invalid",
      });
    }

    const pack = await buildSkillPack(slug, markdown);
    const cwd = record?.config?.cwd || "";
    const baseDir = scopeKind === "project" && cwd
      ? await assertProjectSkillContainment(cwd, slug)
      : path.join(ctx?.piAgentDir || path.join(os.homedir(), ".pi", "agent"), "skills", slug);
    const filePath = path.join(baseDir, "SKILL.md");

    await atomicWriteFile(filePath, markdown);

    // Also register the validated snapshot in the desktop skill library store so it shows up immediately in Customize > Skills.
    let savedToLibrary = false;
    if (cwd && typeof ctx?.workspaceStateDirectory === "function") {
      try {
        const stateDir = ctx.workspaceStateDirectory();
        if (stateDir) {
          const scope = await projectScope({ root: cwd, cwd });
          const store = createSkillStore(stateDir);
          store.save(scope, [pack.snapshot], "snapshot");
          savedToLibrary = true;
        }
      } catch {
        // Project scope may be restricted (e.g. home dir); SKILL.md on disk still succeeded.
      }
    }

    if (record) {
      const prior = lastEligibilityByWindow.get(record);
      if (prior) {
        dismissedTurns.add(prior.turnId);
        dismissedTurns.add(`${prior.sessionId}:${prior.turnId}`);
      }
    }

    return {
      ok: true,
      slug,
      scope: scopeKind,
      filePath,
      version: pack.snapshot.version,
      savedToLibrary,
      packJson: pack.packJson,
      packSha256: pack.sha256,
      packFilename: pack.filename,
      validation,
    };
  }

  async function handleDismiss(event, turnId) {
    const record = recordForEvent(event);
    const key = typeof turnId === "string" ? turnId.trim() : "";
    if (key) dismissedTurns.add(key);
    const prior = record ? lastEligibilityByWindow.get(record) : null;
    if (prior) {
      dismissedTurns.add(prior.turnId);
      dismissedTurns.add(`${prior.sessionId}:${prior.turnId}`);
      suggestedSessions.add(prior.sessionId);
    }
    return { ok: true };
  }

  async function handleExportPack(event, input) {
    const safeInput = input && typeof input === "object" ? input : {};
    const slug = String(safeInput.slug || "").trim();
    const markdown = String(safeInput.markdown || "");
    const validation = await validateSkillMarkdown(slug, markdown);
    if (!validation.valid) {
      throw Object.assign(new Error(validation.errors[0] || "skill_manifest_invalid"), {
        code: validation.errors[0] || "skill_manifest_invalid",
      });
    }
    const pack = await buildSkillPack(slug, markdown);
    return {
      ok: true,
      format: pack.format,
      slug,
      sha256: pack.sha256,
      bytes: pack.packBytes.length,
      filename: pack.filename,
      packJson: pack.packJson,
    };
  }

  if (ipcMain && typeof ipcMain.handle === "function") {
    for (const channel of CHANNELS) {
      try {
        ipcMain.removeHandler?.(channel);
      } catch {
        // Ignore if not registered yet.
      }
    }
    ipcMain.handle("skill-distiller:eligible", handleCheckEligible);
    ipcMain.handle("skill-distiller:check-eligible", handleCheckEligible);
    ipcMain.handle("skill-distiller:distill", handleDistill);
    ipcMain.handle("skill-distiller:save", handleSaveSkill);
    ipcMain.handle("skill-distiller:dismiss", handleDismiss);
    ipcMain.handle("skill-distiller:export-pack", handleExportPack);
  }

  async function onTurnEnd(record, payload) {
    if (!record || record.closed) return null;
    try {
      const loaded = await loadTrajectoryForRecord(record, payload?.trajectoryJsonl ? { trajectoryJsonl: payload.trajectoryJsonl } : {});
      const summary = evaluateTrajectoryEligibility(loaded.source, {
        cwd: loaded.cwd,
        locale: loaded.locale,
        sessionId: loaded.sessionId,
      });
      if (!summary.eligible) return null;
      const dismissKey = `${summary.sessionId}:${summary.turnId}`;
      if (dismissedTurns.has(summary.turnId) || dismissedTurns.has(dismissKey) || suggestedSessions.has(summary.sessionId)) {
        return null;
      }
      suggestedSessions.add(summary.sessionId);
      lastEligibilityByWindow.set(record, summary);
      // Emit both frozen preload channel and spec alias.
      safeSend(record, "skill-distiller:eligible-event", summary);
      safeSend(record, "skill-distiller:eligible", summary);
      return summary;
    } catch {
      return null;
    }
  }

  function dispose() {
    if (ipcMain && typeof ipcMain.removeHandler === "function") {
      for (const channel of CHANNELS) {
        try {
          ipcMain.removeHandler(channel);
        } catch {
          // Ignore teardown errors.
        }
      }
    }
    dismissedTurns.clear();
    suggestedSessions.clear();
  }

  return {
    onTurnEnd,
    dispose,
    // Internal helper for deterministic E2E testing when injecting a fixture trajectory on a window record.
    _setFixtureTrajectory(record, source, meta = {}) {
      if (record) injectedTrajectories.set(record, { source, ...meta });
    },
  };
}

module.exports = { installSkillDistillerDomain };
