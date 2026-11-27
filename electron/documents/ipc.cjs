"use strict";

const { workspaceRoot, issue } = require("./scope.cjs");
const { pathsEqual } = require("../runtime-utils.cjs");

function registerDocumentIpc({ ipcMain, recordForEvent, createService, authorizeRecord = () => {} }) {
  const controller = new AbortController();
  const pending = new Set();
  let service;
  function runtime() { return service ??= createService(); }
  const operations = {
    "documents:read": (root, input) => runtime().read(root, input, { signal: controller.signal }),
    "documents:attachment": (_root, input) => runtime().previewAttachment(input, { signal: controller.signal }),
    "documents:pdf-source": (root, input) => runtime().readPdfSource(root, input, { signal: controller.signal }),
  };
  for (const [name, operation] of Object.entries(operations)) {
    ipcMain.handle(name, async (event, input) => {
      const task = (async () => {
        const record = recordForEvent(event);
        if (!record || record.closed || record.window?.isDestroyed?.() ||
            record.config?.surface !== "codex" || record.config.routeTier !== "full") throw issue("scope_unavailable");
        authorizeRecord(record);
        const active = record.config.cwd;
        const root = await workspaceRoot(active);
        authorizeRecord(record);
        if (record.closed || !pathsEqual(record.config.cwd, active)) throw issue("scope_unavailable");
        controller.signal.throwIfAborted();
        const result = await operation(root, input);
        authorizeRecord(record);
        if (record.closed || !pathsEqual(record.config.cwd, active)) throw issue("scope_unavailable");
        return result;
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
    for (const name of Object.keys(operations)) ipcMain.removeHandler(name);
    await Promise.allSettled(pending);
    await service?.close();
  };
}

module.exports = { registerDocumentIpc };
