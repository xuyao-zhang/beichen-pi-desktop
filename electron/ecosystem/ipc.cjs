"use strict";

const { ImportError } = require("./source-files.cjs");
const { realDirectory } = require("../workspace/workspace-paths.cjs");
const { pathsEqual } = require("../runtime-utils.cjs");

function registerEcosystemIpc({
  ipcMain, recordForEvent, importer, store, gateway,
  projectRootsForRecord = (record) => [record.config?.cwd ?? record.cwd],
  mcpScopeForRecord = (record) => ({ projectRoot: record.config?.cwd ?? record.cwd }),
  authorizeRecord = () => {},
  notify = () => {},
}) {
  const pending = new Set();
  let closing = false;
  const handlers = {
    "ecosystem:preview": (_input, record, owner) => importer.preview({ owner, projectRoots: projectRootsForRecord(record) }),
    "ecosystem:import": async (input, record, owner, current) => {
      const result = await importer.apply({
        owner, projectRoots: projectRootsForRecord(record), revision: input?.revision, ids: input?.ids,
        beforeCommit: current,
      });
      await gateway?.invalidateChanged(result.imported);
      return result;
    },
    "ecosystem:list": (_input, record) => store.list().filter((item) => item.kind === "project" || !item.projectRoot ||
      pathsEqual(item.projectRoot, mcpScopeForRecord(record)?.projectRoot)),
    "ecosystem:project": async (input) => {
      const item = store.item(input?.id);
      if (item?.kind !== "project" || item.revision !== input.revision) throw new ImportError("unknown_item");
      const projectRoot = await realDirectory(item.projectRoot);
      if (!pathsEqual(projectRoot, item.projectRoot)) throw new ImportError("stale_source");
      return { projectRoot };
    },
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
      const operation = Promise.resolve().then(async () => {
        const record = recordForEvent(event);
        if (!record) throw new ImportError("ecosystem_unavailable");
        const cwd = mcpScopeForRecord(record)?.projectRoot;
        const current = () => {
          if (closing || !pathsEqual(cwd, mcpScopeForRecord(record)?.projectRoot)) throw new ImportError("ecosystem_unavailable");
          authorizeRecord(record);
        };
        current();
        const result = await handler(input, record, event.sender.id, current);
        current();
        if (channel !== "ecosystem:preview" && channel !== "ecosystem:list" && channel !== "ecosystem:mcp-catalog" && channel !== "ecosystem:project") {
          try { notify(cwd); } catch { /* A window can close after the durable operation. */ }
        }
        return result;
      });
      pending.add(operation);
      try {
        return await operation;
      } catch (error) {
        throw new Error(error instanceof ImportError ? error.code : "ecosystem_unavailable");
      } finally {
        pending.delete(operation);
      }
    });
  }
  return () => {
    closing = true;
    for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
    return Promise.allSettled(pending);
  };
}

module.exports = { registerEcosystemIpc };
