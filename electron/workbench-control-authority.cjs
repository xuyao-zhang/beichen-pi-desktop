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

async function capture(record, scopeForRecord) {
  if (!live(record)) throw new Error("workbench_control_scope_unavailable");
  const cwd = record.config.cwd;
  const backend = record.backend;
  let scope;
  try { scope = await authorizeScope(await scopeForRecord(record)); }
  catch { throw new Error("workbench_control_scope_unavailable"); }
  if (!live(record) || record.backend !== backend || !pathsEqual(record.config.cwd, cwd)) {
    throw new Error("workbench_control_scope_unavailable");
  }
  return { record, cwd, backend, scope: Object.freeze({ root: scope.root, sessionId: scope.sessionId,
    ...(scope.taskId ? { taskId: scope.taskId } : {}) }), key: key(scope) };
}

async function isCurrent(binding, scopeForRecord) {
  if (!live(binding.record) || binding.record.backend !== binding.backend || !pathsEqual(binding.record.config.cwd, binding.cwd)) return false;
  try {
    const now = await capture(binding.record, scopeForRecord);
    return now.key === binding.key && now.backend === binding.backend && pathsEqual(now.cwd, binding.cwd);
  } catch { return false; }
}

module.exports = { capture, isCurrent, key, live };
