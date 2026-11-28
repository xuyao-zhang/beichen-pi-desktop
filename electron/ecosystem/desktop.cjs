"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { EcosystemStore } = require("./store.cjs");
const { createEcosystemImporter } = require("./importer.cjs");
const { registerEcosystemIpc } = require("./ipc.cjs");
const { McpGateway } = require("./mcp-gateway.cjs");
const { AgentMcpBroker } = require("./agent-broker.cjs");
const { ImportError } = require("./source-files.cjs");
const { pathsEqual } = require("../runtime-utils.cjs");
const { privateWebEnvironment } = require("../private-environment.cjs");

function bindDesktopMcp({ broker, record, backend, assertRecord, lifecycle, allowExternalCalls }) {
  const binding = broker.issueReady({ cwd: backend.config.cwd, liveScope: true,
    async verify({ cwd, sessionId, signal }) {
      function requireCurrent() {
        assertRecord(record);
        const life = lifecycle(record);
        if (backend !== record.backend || backend.mcpBinding !== binding || !backend.child ||
            !pathsEqual(cwd, record.config.cwd) || life?.transition || life?.stop) throw new Error("mcp_broker_scope_mismatch");
        signal.throwIfAborted();
      }
      requireCurrent();
      const state = await backend.command({ type: "get_state" }, 4000);
      requireCurrent();
      if (state?.sessionId !== sessionId) throw new Error("mcp_broker_scope_mismatch");
      return { cwd: record.config.cwd, sessionId: state.sessionId, allowCatalog: true, allowCalls:
        state.isStreaming === true && !lifecycle(record)?.run?.cancelled && allowExternalCalls(record) };
    },
  });
  return binding;
}

function protectedVault(safeStorage) {
  function check() {
    if (!safeStorage.isEncryptionAvailable() ||
        (process.platform === "linux" && ["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend?.()))) {
      throw new ImportError("secure_storage_unavailable");
    }
  }
  check();
  return {
    seal(value) { check(); return safeStorage.encryptString(value); },
    open(value) { check(); return safeStorage.decryptString(value); },
  };
}

async function startDesktopEcosystem({ ipcMain, recordForEvent, authorizeRecord, stateDir, home, appData, safeStorage, notify }) {
  const vault = protectedVault(safeStorage);
  if (!path.isAbsolute(stateDir)) throw new ImportError("invalid_database_location");
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const store = new EcosystemStore(path.join(stateDir, "ecosystem.sqlite"), vault);
  const gateway = new McpGateway({ store, credentials: {
    environment({ name }) {
      if (!privateWebEnvironment(name) && !/^BEICHEN_(?:MCP_BROKER|OPERATOR|WORKBENCH|ARTIFACT)_/i.test(name)) return process.env[name];
    },
  } });
  const broker = new AgentMcpBroker({ gateway });
  let dispose;
  let closing;
  const close = () => closing ??= (async () => {
    const pending = dispose?.();
    try {
      await broker.close();
      await gateway.close();
      await pending;
    } finally {
      store.close();
    }
  })();
  try {
    await broker.start();
    dispose = registerEcosystemIpc({ ipcMain, recordForEvent, authorizeRecord, importer: createEcosystemImporter({ store, home, appData }),
      store, gateway, notify });
    // Host-side consumers (the skill library adoption) read authorized snapshots only.
    const snapshots = Object.freeze({ list: () => store.list(), item: (id) => store.item(id), readItem: (id, kind) => store.readItem(id, kind) });
    return { broker, close, store: snapshots };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { startDesktopEcosystem, bindDesktopMcp };
