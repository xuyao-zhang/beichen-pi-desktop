"use strict";

const { ImportError } = require("./source-files.cjs");

function registerEcosystemIpc({
  ipcMain, recordForEvent, importer, store, gateway,
  projectRootsForRecord = (record) => [record.config?.cwd ?? record.cwd],
  mcpScopeForRecord = (record) => ({ projectRoot: record.config?.cwd ?? record.cwd }),
}) {
  const handlers = {
    "ecosystem:preview": (_input, record, owner) => importer.preview({ owner, projectRoots: projectRootsForRecord(record) }),
    "ecosystem:import": async (input, record, owner) => {
      const result = await importer.apply({
        owner, projectRoots: projectRootsForRecord(record), revision: input?.revision, ids: input?.ids,
      });
      await gateway?.invalidateChanged(result.imported);
      return result;
    },
    "ecosystem:list": () => store.list(),
  };
  if (gateway) {
    Object.assign(handlers, {
      "ecosystem:mcp-catalog": (_input, record) => gateway.catalog(mcpScopeForRecord(record)),
      "ecosystem:mcp-diagnose": (input, record) => gateway.diagnose(input?.id, mcpScopeForRecord(record)),
      "ecosystem:mcp-disconnect": (input, record) => gateway.disconnect(input?.id, mcpScopeForRecord(record)),
      "ecosystem:mcp-server-enable": (input, record) => gateway.setServerEnabled(input?.id, input ?? {}, mcpScopeForRecord(record)),
      "ecosystem:mcp-tool-enable": (input, record) => gateway.setToolEnabled(input?.id, input ?? {}, mcpScopeForRecord(record)),
    });
  }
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
