"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { EcosystemStore } = require("./store.cjs");
const { createEcosystemImporter } = require("./importer.cjs");
const { registerEcosystemIpc } = require("./ipc.cjs");
const { McpGateway } = require("./mcp-gateway.cjs");
const { AgentMcpBroker } = require("./agent-broker.cjs");
const { ImportError } = require("./source-files.cjs");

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
      if (!/^BEICHEN_(?:MCP_BROKER|OPERATOR|WORKBENCH|ARTIFACT)_/i.test(name)) return process.env[name];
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
    return { broker, close };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { startDesktopEcosystem };
