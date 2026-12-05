"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { workspaceRoot, issue } = require("./scope.cjs");
const { attachUniversalPaths, estimateTokens } = require("./universal.cjs");
const { pathsEqual } = require("../runtime-utils.cjs");
const { validSessionId } = require("../workbench/sessions.cjs");

const MAX_PICKED_GRANTS_PER_WINDOW = 256;

async function bindDocumentRecord({ record, workbench, backend, authorizeRecord }) {
  authorizeRecord(record);
  const life = workbench.life(record);
  const cwd = record.config.cwd;
  const generation = life.scopeGeneration;
  const expected = life.session?.id;
  const owner = record.window.webContents.id;
  function sameGeneration() {
    authorizeRecord(record);
    if (record.backend !== backend || life.scopeGeneration !== generation || !pathsEqual(cwd, record.config.cwd)) {
      throw issue("scope_unavailable");
    }
  }
  sameGeneration();
  const sessionId = (await workbench.readState(record, backend))?.sessionId;
  sameGeneration();
  if (!validSessionId(sessionId) || (expected && expected !== sessionId) || life.session?.id !== sessionId) throw issue("scope_unavailable");
  function assertBound() {
    sameGeneration();
    if (life.session?.id !== sessionId) throw issue("scope_unavailable");
  }
  return Object.freeze({ cwd, sessionId, generation, owner, assertBound, async assertCurrent() {
    assertBound();
    const current = await workbench.readState(record, backend);
    assertBound();
    if (current?.sessionId !== sessionId) throw issue("scope_unavailable");
  } });
}

function registerDocumentIpc({ ipcMain, dialog, recordForEvent, createService, authorizeRecord = () => {}, bindRecord, prepareResult }) {
  const controller = new AbortController();
  const pending = new Set();
  const pickedGrantsBySender = new Map();
  let service;
  function runtime() { return service ??= createService(); }
  function grantKeyFor(event, record) {
    return record?.window?.webContents?.id ?? event?.sender?.id ?? event?.sender ?? record;
  }
  function getGrants(key) {
    let grants = pickedGrantsBySender.get(key);
    if (!grants) {
      grants = new Set();
      pickedGrantsBySender.set(key, grants);
    }
    return grants;
  }
  async function recordPickedPaths(key, paths) {
    const grants = getGrants(key);
    for (const rawPath of paths) {
      if (typeof rawPath !== "string" || !rawPath.trim()) continue;
      const resolved = path.resolve(rawPath);
      const canonical = await fs.realpath(resolved).catch(() => resolved);
      for (const candidate of [resolved, canonical]) {
        grants.delete(candidate);
        grants.add(candidate);
      }
      while (grants.size > MAX_PICKED_GRANTS_PER_WINDOW) {
        const oldest = grants.values().next().value;
        grants.delete(oldest);
      }
    }
  }
  async function showDialog(record, options) {
    if (!dialog || typeof dialog.showOpenDialog !== "function") throw issue("dialog_unavailable");
    const owner = record?.window && !record.window.isDestroyed?.() ? record.window : undefined;
    return owner ? dialog.showOpenDialog(owner, options) : dialog.showOpenDialog(options);
  }
  const operations = {
    "documents:read": (root, input) => runtime().read(root, input, { signal: controller.signal }),
    "documents:attachment": (_root, input) => runtime().previewAttachment(input, { signal: controller.signal }),
    "documents:pdf-source": (root, input) => runtime().readPdfSource(root, input, { signal: controller.signal }),
    "documents:attach-universal": (root, input, _record, grantKey) => {
      const allowedPaths = pickedGrantsBySender.get(grantKey) ?? new Set();
      const current = runtime();
      if (typeof current.attachUniversal === "function") {
        return current.attachUniversal(root, input, { signal: controller.signal, allowedPaths });
      }
      if (!input || typeof input !== "object" || Array.isArray(input) || !Array.isArray(input.paths)) {
        throw issue("request_invalid");
      }
      return attachUniversalPaths(input.paths, { workspaceRoot: root, allowedPaths, signal: controller.signal });
    },
    "documents:pick-files": async (root, _input, record, grantKey) => {
      const picked = await showDialog(record, {
        properties: ["openFile", "multiSelections"],
        defaultPath: root,
      });
      const files = picked?.canceled || !Array.isArray(picked?.filePaths) ? [] : picked.filePaths;
      if (files.length) await recordPickedPaths(grantKey, files);
      return files;
    },
    "documents:pick-folder": async (root, _input, record, grantKey) => {
      const picked = await showDialog(record, {
        properties: ["openDirectory"],
        defaultPath: root,
      });
      const folder = picked?.canceled || !Array.isArray(picked?.filePaths) || !picked.filePaths.length ? null : picked.filePaths[0];
      if (folder) await recordPickedPaths(grantKey, [folder]);
      return folder;
    },
    "documents:estimate-tokens": (_root, input) => {
      const current = runtime();
      if (typeof current.estimateTokens === "function") return current.estimateTokens(input);
      if (input !== undefined && (typeof input !== "object" || input === null || Array.isArray(input))) {
        throw issue("request_invalid");
      }
      return { tokens: estimateTokens(input ?? {}) };
    },
  };
  for (const [name, operation] of Object.entries(operations)) {
    ipcMain.handle(name, async (event, input) => {
      const task = (async () => {
        const record = recordForEvent(event);
        if (!record || record.closed || record.window?.isDestroyed?.() ||
            record.config?.surface !== "codex" || record.config.routeTier !== "full") throw issue("scope_unavailable");
        authorizeRecord(record);
        const active = record.config.cwd;
        const scope = await bindRecord?.(record);
        scope?.assertBound();
        const assertCurrent = async () => {
          authorizeRecord(record);
          if (record.closed || !pathsEqual(record.config.cwd, active)) throw issue("scope_unavailable");
          await scope?.assertCurrent();
          controller.signal.throwIfAborted();
        };
        const root = await workspaceRoot(active);
        await assertCurrent();
        scope?.assertBound();
        const result = await operation(root, input, record, grantKeyFor(event, record));
        await assertCurrent();
        scope?.assertBound();
        return prepareResult && scope ? prepareResult(scope, result) : result;
      })();
      pending.add(task);
      try { return await task; }
      catch (error) {
        const code = /^document_[a-z_]{1,64}$/.test(error?.message ?? "") ? error.message : "document_unavailable";
        throw new Error(code);
      } finally {
        pending.delete(task);
      }
    });
  }

  return async () => {
    controller.abort();
    pickedGrantsBySender.clear();
    for (const name of Object.keys(operations)) ipcMain.removeHandler(name);
    await Promise.allSettled(pending);
    await service?.close();
  };
}

module.exports = { bindDocumentRecord, registerDocumentIpc };
