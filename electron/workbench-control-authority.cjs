"use strict";

const { authorizeScope } = require("./artifacts/store.cjs");
const { pathsEqual } = require("./runtime-utils.cjs");
const { pathKey } = require("./workspace/workspace-paths.cjs");
const { workspaceToolsEnabled } = require("./workbench/workspace-bridge.cjs");

function live(record) {
  return Boolean(record?.window && !record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config ?? {}));
}

function key(scope) {
  return JSON.stringify([pathKey(scope.root), scope.sessionId, scope.taskId ?? ""]);
}

function unchanged({ record, cwd, backend, generation }, scopeGenerationForRecord) {
  return live(record) && record.backend === backend && pathsEqual(record.config.cwd, cwd) &&
    scopeGenerationForRecord(record) === generation;
}

async function capture(record, scopeForRecord, scopeGenerationForRecord) {
  if (!live(record)) throw new Error("workbench_control_scope_unavailable");
  try {
    const generation = scopeGenerationForRecord(record);
    if (!Number.isSafeInteger(generation) || generation < 0) throw new Error("generation unavailable");
    const binding = { record, cwd: record.config.cwd, backend: record.backend, generation };
    const scope = await authorizeScope(await scopeForRecord(record));
    if (!unchanged(binding, scopeGenerationForRecord)) throw new Error("generation changed");
    return { ...binding, scope: Object.freeze({ root: scope.root, sessionId: scope.sessionId,
      ...(scope.taskId ? { taskId: scope.taskId } : {}) }), key: key(scope) };
  } catch {
    throw new Error("workbench_control_scope_unavailable");
  }
}

async function isCurrent(binding, scopeForRecord, scopeGenerationForRecord) {
  try {
    if (!unchanged(binding, scopeGenerationForRecord)) return false;
    const now = await capture(binding.record, scopeForRecord, scopeGenerationForRecord);
    return now.key === binding.key && unchanged(binding, scopeGenerationForRecord);
  } catch { return false; }
}

module.exports = { capture, isCurrent, key, live };
