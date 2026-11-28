"use strict";

const { issue, diagnostic } = require("./scope.cjs");

const PREFIX = "project-set:";

function fields(value, expected) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== expected.length || expected.some((key) => !Object.hasOwn(value, key))) {
    throw issue("request_invalid");
  }
  return value;
}

function createProjectFolderPicker(dialog) {
  return async (record, locale) => {
    const result = await dialog.showOpenDialog(record.window, {
      title: locale === "zh" ? "选择文件引用目录" : "Choose a reference folder",
      properties: ["openDirectory", "noResolveAliases", "dontAddToRecent"],
    });
    if (result.canceled || result.filePaths.length !== 1) return undefined;
    return result.filePaths[0];
  };
}

function registerProjectSetIpc({ ipcMain, recordForEvent, canAccess, getService, chooseFolder }) {
  if (![recordForEvent, canAccess, getService, chooseFolder].every((value) => typeof value === "function")) throw issue("authority_required");
  let disposed = false;
  const pending = new Set();
  const picking = new WeakSet();
  const shutdown = new AbortController();

  function assertRecord(record) {
    if (disposed || canAccess(record) !== true) throw issue("scope_unavailable");
  }

  const routes = {
    view(service, record, input) {
      if (input !== undefined) throw issue("request_invalid");
      return service.view(record);
    },
    async add(service, record, input) {
      const { locale } = fields(input, ["locale"]);
      if (locale !== "en" && locale !== "zh") throw issue("request_invalid");
      if (picking.has(record)) throw issue("folder_picker_busy");
      picking.add(record);
      const waiting = Promise.withResolvers();
      waiting.promise.catch(() => {});
      const abort = () => waiting.reject(issue("scope_unavailable"));
      shutdown.signal.addEventListener("abort", abort, { once: true });
      try {
        const anchor = await service.anchor(record);
        assertRecord(record);
        const folder = await Promise.race([chooseFolder(record, locale), waiting.promise]);
        assertRecord(record);
        return folder === undefined ? undefined : service.addPickedFolder(record, folder, anchor);
      } finally {
        shutdown.signal.removeEventListener("abort", abort);
        picking.delete(record);
      }
    },
    remove: (service, record, input) => service.remove(record, fields(input, ["id"]).id),
    select: (service, record, input) => service.selectReferenceRoot(record, fields(input, ["id"]).id),
    preview: (service, record, input) => service.readReference(record, input),
  };

  for (const [name, action] of Object.entries(routes)) {
    ipcMain.handle(PREFIX + name, (event, input) => {
      const request = (async () => {
        try {
          const record = recordForEvent(event);
          assertRecord(record);
          const result = await action(getService(), record, input);
          assertRecord(record);
          return result;
        } catch (error) { throw issue(diagnostic(error).replace(/^project_set_/, "")); }
      })();
      pending.add(request);
      return request.finally(() => pending.delete(request));
    });
  }

  return async function dispose() {
    if (disposed) return;
    disposed = true;
    shutdown.abort();
    for (const name of Object.keys(routes)) ipcMain.removeHandler(PREFIX + name);
    await Promise.allSettled(pending);
  };
}

module.exports = { createProjectFolderPicker, registerProjectSetIpc };
