"use strict";

const { ImportError } = require("./source-files.cjs");

function registerEcosystemIpc({ ipcMain, recordForEvent, importer, store, projectRootsForRecord = (record) => [record.cwd] }) {
  const handlers = {
    "ecosystem:preview": (_input, record, owner) => importer.preview({ owner, projectRoots: projectRootsForRecord(record) }),
    "ecosystem:import": (input, record, owner) => importer.apply({
      owner, projectRoots: projectRootsForRecord(record), revision: input?.revision, ids: input?.ids,
    }),
    "ecosystem:list": () => store.list(),
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event, input) => {
      try {
        const record = recordForEvent(event);
        if (!record) throw new ImportError("ecosystem_unavailable");
        return await handler(input, record, event.sender.id);
      } catch (error) {
        throw new Error(error instanceof ImportError ? error.code : "ecosystem_unavailable");
      }
    });
  }
  return () => {
    for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
  };
}

module.exports = { registerEcosystemIpc };
