"use strict";

const { pathsEqual } = require("../runtime-utils.cjs");
const { workspaceToolsEnabled } = require("../workbench/workspace-bridge.cjs");

const PREFIX = "workbench:terminal-";

function payload(value, fields) {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !fields.includes(key))) {
    throw new Error("Invalid terminal request");
  }
  return value;
}

function scoped(record) {
  return record && !record.closed && !record.window?.isDestroyed?.() && workspaceToolsEnabled(record.config ?? {});
}

function registerTerminalIpc({ ipcMain, recordForEvent, getService, scopeForRecord, withOpen }) {
  if (typeof scopeForRecord !== "function" || typeof withOpen !== "function") {
    throw new Error("Terminal IPC requires authenticated session and workspace controllers");
  }
  let service;
  let closing;
  const pending = new Set();
  const routes = {
    capabilities: { method: "getCapabilities", fields: [] },
    list: { method: "list", fields: [] },
    open: { method: "open", fields: ["terminalId", "title", "columns", "rows"] },
    write: { method: "write", fields: ["terminalId", "data"] },
    resize: { method: "resize", fields: ["terminalId", "columns", "rows"] },
    close: { method: "close", fields: ["terminalId"] },
    output: { method: "readOutput", fields: ["terminalId"] },
  };

  for (const [name, { method, fields }] of Object.entries(routes)) {
    ipcMain.handle(PREFIX + name, async (event, input) => {
      if (closing) throw new Error("Terminal service is closing");
      const record = recordForEvent(event);
      if (!scoped(record)) throw new Error("Terminal requires the full Code workbench");
      const selected = record.config.cwd;
      const data = payload(input, fields);
      const operation = (async () => {
        const session = await scopeForRecord(record);
        if (closing || !scoped(record) || !pathsEqual(selected, record.config.cwd) || !pathsEqual(selected, session?.cwd)) {
          throw new Error("The selected terminal workspace changed");
        }
        const authorized = { sessionId: session.sessionId, cwd: session.cwd };
        const runtime = service ??= getService();
        const execute = async () => {
          if (name === "open") {
            const current = await scopeForRecord(record);
            if (closing || !scoped(record) || current?.sessionId !== authorized.sessionId || !pathsEqual(current.cwd, authorized.cwd) ||
              !pathsEqual(selected, record.config.cwd)) throw new Error("The selected terminal session changed before launch");
          }
          return runtime[method]({ ...data, ...authorized });
        };
        return name === "open" ? withOpen(record, authorized, execute) : execute();
      })();
      pending.add(operation);
      try { return await operation; } finally { pending.delete(operation); }
    });
  }

  return {
    usesWorktree: (workspaceId) => service?.usesWorktree(workspaceId) ?? false,
    dispose() {
      if (!closing) closing = (async () => {
        for (const name of Object.keys(routes)) ipcMain.removeHandler(PREFIX + name);
        await service?.dispose();
        await Promise.allSettled(pending);
      })();
      return closing;
    },
  };
}

module.exports = { registerTerminalIpc };
