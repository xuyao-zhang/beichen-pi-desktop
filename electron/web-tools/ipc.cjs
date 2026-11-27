"use strict";

const { pathsEqual } = require("../runtime-utils.cjs");
const { workspaceToolsEnabled } = require("../workbench/workspace-bridge.cjs");

function codeWindow(record) {
  return Boolean(record && !record.closed && !record.window?.isDestroyed?.() && workspaceToolsEnabled(record.config ?? {}));
}

function sameScope(left, right) {
  return left?.sessionId && left.sessionId === right?.sessionId && pathsEqual(left.root, right.root) &&
    (left.taskId ?? "") === (right.taskId ?? "");
}

function registerWebToolsIpc({ ipcMain, recordForEvent, scopeForRecord, service }) {
  let closing = false;
  const requests = new Set();
  const operations = { capabilities: "getCapabilities", search: "search", fetch: "fetch" };
  for (const [name, method] of Object.entries(operations)) {
    ipcMain.handle("web-tools:" + name, async (event, input) => {
      const record = recordForEvent(event);
      if (closing || !codeWindow(record)) throw new Error("web_tools_scope_unavailable");
      const controller = new AbortController();
      requests.add(controller);
      const cancel = () => controller.abort();
      record.window?.once?.("closed", cancel);
      try {
        const selected = await scopeForRecord(record);
        if (!selected || !codeWindow(record) || closing) throw new Error("web_tools_scope_unavailable");
        const original = Object.freeze({ root: selected.root, sessionId: selected.sessionId, taskId: selected.taskId });
        const current = async () => !closing && codeWindow(record) &&
          sameScope(original, await scopeForRecord(record)) && !closing && codeWindow(record);
        const options = { signal: controller.signal, scopeCurrent: current };
        const result = name === "capabilities" ? await service[method](original, options) :
          await service[method](original, input, options);
        if (!await current()) throw new Error("web_tools_scope_unavailable");
        return result;
      } finally {
        record.window?.removeListener?.("closed", cancel);
        requests.delete(controller);
      }
    });
  }
  return () => {
    if (closing) return;
    closing = true;
    for (const name of Object.keys(operations)) ipcMain.removeHandler("web-tools:" + name);
    for (const request of requests) request.abort();
  };
}

module.exports = { registerWebToolsIpc };
