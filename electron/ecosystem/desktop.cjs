"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { normalizeServer } = require("./server-config.cjs");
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
  const resolvedHome = typeof home === "string" && path.isAbsolute(home) ? home : os.homedir();
  const resolvedAppData = typeof appData === "string" && path.isAbsolute(appData) ? appData : undefined;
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
    dispose = registerEcosystemIpc({ ipcMain, recordForEvent, authorizeRecord, importer: createEcosystemImporter({ store, home: resolvedHome, appData: resolvedAppData }),
      store, gateway, notify });
    // Host-side consumers (the skill library adoption) read authorized snapshots only.
    const snapshots = Object.freeze({ list: () => store.list(), item: (id) => store.item(id), readItem: (id, kind) => store.readItem(id, kind) });
    return { broker, close, store: snapshots, pluginServers: createPluginServerRegistrar({ store, gateway }) };
  } catch (error) {
    await close();
    throw error;
  }
}

// r4-plugins: MCP servers of approved plugins join the same catalog as imported servers, under the
// namespaced id "<pluginId>.<serverId>". The plugin's disclosure approves starting the server; each of
// its tools is still granted in Customize › MCP like any other server's tools.
function pluginServerItemId(name) {
  return crypto.createHash("sha256").update(JSON.stringify(["mcp", "plugin", name])).digest("hex");
}

function createPluginServerRegistrar({ store, gateway }) {
  let queue = Promise.resolve();
  async function apply(servers) {
    const wanted = new Map();
    for (const server of servers) {
      const name = `${server.pluginId}.${server.serverId}`;
      try {
        const normalized = normalizeServer(name, { command: server.command, args: server.args, env: server.env, cwd: server.cwd },
          { vendor: "plugin", baseDirectory: server.cwd });
        const item = { id: pluginServerItemId(name), kind: "mcp", vendor: "plugin", title: name, source: `plugin:${server.pluginId}`,
          ...normalized.publicFields };
        wanted.set(item.id, { item, payload: normalized.payload });
      } catch { process.stderr.write(`Plugin MCP server ${name} is not valid.\n`); }
    }
    const saved = wanted.size ? store.save([...wanted.values()]) : [];
    await gateway.invalidateChanged(saved);
    for (const item of saved) {
      if (!item.enabled) await gateway.setServerEnabled(item.id, { revision: item.revision, enabled: true, environmentGrants: [] }, {});
    }
    for (const item of store.list()) {
      if (item.kind !== "mcp" || item.vendor !== "plugin" || wanted.has(item.id)) continue;
      if (item.enabled) await gateway.setServerEnabled(item.id, { revision: item.revision, enabled: false }, {}).catch(() => undefined);
      store.remove(item.id);
    }
  }
  return Object.freeze({
    /** Replace the set of plugin servers; calls are applied one after another. */
    sync(servers) {
      queue = queue.catch(() => undefined).then(() => apply(Array.isArray(servers) ? servers : []));
      return queue;
    },
    list: () => store.list().filter((item) => item.kind === "mcp" && item.vendor === "plugin"),
  });
}

module.exports = { startDesktopEcosystem, bindDesktopMcp, pluginServerItemId };
