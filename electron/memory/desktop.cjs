"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { MemoryStore } = require("./store.cjs");
const { buildMemoryInjection, DEFAULT_MAX_TOKENS } = require("./injector.cjs");

function loadHybridRrf() {
  try {
    return require("./hybrid-rrf.cjs");
  } catch (error) {
    if (error && (error.code === "MODULE_NOT_FOUND" || error.code === "ERR_MODULE_NOT_FOUND") &&
      String(error.message || "").includes("./hybrid-rrf.cjs")) {
      return null;
    }
    throw error;
  }
}

const MEMORY_TOOLS = Object.freeze(["memory_recall", "memory_save", "memory_forget"]);
const IPC_CHANNELS = Object.freeze([
  "memory:list",
  "memory:search",
  "memory:save",
  "memory:update",
  "memory:remove",
  "memory:link",
  "memory:inject-preview",
]);

function installMemoryDomain(ctx) {
  const {
    ipcMain,
    userData,
    recordForEvent,
    windows,
    workspaceToolsEnabled,
    unpackedPath,
    rootDir,
  } = ctx;

  const memoryDir = path.join(userData, "memory");
  const dbPath = path.join(memoryDir, "beichen-memory.sqlite");
  const store = new MemoryStore(dbPath);
  const resolvePath = typeof unpackedPath === "function" ? unpackedPath : (p) => p;
  const extensionPath = resolvePath(path.join(rootDir, "resources", "pi-extensions", "memory-tools.ts"));
  const storeHostPath = resolvePath(path.join(rootDir, "electron", "memory", "store.cjs"));
  const injectorHostPath = resolvePath(path.join(rootDir, "electron", "memory", "injector.cjs"));

  let disposed = false;
  let watchTimer = null;
  let watcher = null;
  let suppressWatcherUntil = 0;

  function emitChanged() {
    if (disposed || !windows) return;
    suppressWatcherUntil = Date.now() + 250;
    for (const record of windows.values()) {
      if (!record || record.closed || record.window?.isDestroyed?.()) continue;
      try {
        record.window.webContents.send("memory:changed");
      } catch {
        // Ignore transient window teardown errors.
      }
    }
  }

  // Watch the memory DB directory so writes from Pi child processes live-refresh the UI.
  try {
    watcher = fs.watch(memoryDir, { persistent: false }, (_eventType, filename) => {
      if (disposed) return;
      if (filename && !String(filename).startsWith("beichen-memory.sqlite")) return;
      if (Date.now() < suppressWatcherUntil) return;
      if (watchTimer) clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        watchTimer = null;
        if (!disposed) emitChanged();
      }, 180);
      if (typeof watchTimer.unref === "function") watchTimer.unref();
    });
    watcher.on("error", () => {
      try { watcher?.close(); } catch { /* ignore */ }
      watcher = null;
    });
  } catch {
    watcher = null;
  }

  function resolveCwd(event, input) {
    if (input && typeof input.cwd === "string" && path.isAbsolute(input.cwd)) {
      return input.cwd;
    }
    const record = typeof recordForEvent === "function" ? recordForEvent(event) : null;
    const recordCwd = record?.config?.cwd;
    return typeof recordCwd === "string" && path.isAbsolute(recordCwd) ? recordCwd : "";
  }

  function registerHandlers() {
    if (!ipcMain || typeof ipcMain.handle !== "function") return;

    ipcMain.handle("memory:list", (event, input = {}) => {
      const cwd = resolveCwd(event, input);
      return store.list({
        cwd,
        scope: input?.scope || "all",
        kind: input?.kind || "",
        tier: input?.tier || "",
        query: input?.query || "",
        limit: Number.isInteger(input?.limit) ? input.limit : 120,
      });
    });

    ipcMain.handle("memory:search", (event, input = {}) => {
      const cwd = resolveCwd(event, input);
      return store.search({
        cwd,
        query: typeof input?.query === "string" ? input.query : "",
        scope: input?.scope || "all",
        kind: input?.kind || "",
        tier: input?.tier || "",
        limit: Number.isInteger(input?.limit) ? input.limit : 24,
        includeRelated: true,
        trackRecall: false,
      });
    });

    ipcMain.handle("memory:save", (event, input = {}) => {
      const cwd = resolveCwd(event, input);
      const saved = store.save({ ...input, cwd });
      emitChanged();
      return saved;
    });

    ipcMain.handle("memory:update", (event, input = {}) => {
      const cwd = resolveCwd(event, input);
      const updated = store.update({ ...input, cwd });
      emitChanged();
      return updated;
    });

    ipcMain.handle("memory:remove", (_event, id) => {
      const result = store.remove(id);
      if (result.ok) emitChanged();
      return result;
    });

    ipcMain.handle("memory:link", (_event, input = {}) => {
      const edge = store.link(input);
      emitChanged();
      return edge;
    });

    ipcMain.handle("memory:inject-preview", (event, input = {}) => {
      const cwd = resolveCwd(event, input);
      return buildMemoryInjection({
        store,
        cwd,
        query: input?.query || input?.prompt || "",
        maxTokens: input?.tokenBudget ?? input?.maxTokens ?? DEFAULT_MAX_TOKENS,
        scope: input?.scope || "all",
        includeRelated: true,
        trackRecall: false,
      });
    });
  }

  registerHandlers();

  function bindBackend(_record, backend) {
    if (disposed) return undefined;
    if (typeof workspaceToolsEnabled === "function" && !workspaceToolsEnabled(backend?.config)) {
      return undefined;
    }
    if (!fs.statSync(extensionPath, { throwIfNoEntry: false })?.isFile()) {
      return undefined;
    }
    return {
      environment: {
        BEICHEN_MEMORY_DATABASE: dbPath,
        BEICHEN_MEMORY_STORE_HOST: storeHostPath,
        BEICHEN_MEMORY_INJECTOR_HOST: injectorHostPath,
        BEICHEN_MEMORY_MAX_TOKENS: String(DEFAULT_MAX_TOKENS),
      },
      tools: [...MEMORY_TOOLS],
      extensions: [extensionPath],
      close() {},
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (watchTimer) {
      clearTimeout(watchTimer);
      watchTimer = null;
    }
    if (watcher) {
      try { watcher.close(); } catch { /* ignore */ }
      watcher = null;
    }
    if (ipcMain && typeof ipcMain.removeHandler === "function") {
      for (const channel of IPC_CHANNELS) {
        try { ipcMain.removeHandler(channel); } catch { /* ignore */ }
      }
    }
    try {
      store.close();
    } catch {
      // Never block app shutdown.
    }
  }

  async function hybridSearch(input = {}) {
    const hybridMod = loadHybridRrf();
    if (hybridMod && typeof hybridMod.hybridSearch === "function") {
      return hybridMod.hybridSearch({ store, ...input });
    }
    return store.search({
      cwd: input?.cwd || "",
      query: typeof input?.query === "string" ? input.query : "",
      scope: input?.scope || "all",
      kind: input?.kind || "",
      tier: input?.tier || "",
      limit: Number.isInteger(input?.limit) ? input.limit : 24,
      includeRelated: true,
      trackRecall: false,
    });
  }

  return {
    store,
    dbPath,
    hybridSearch,
    bindBackend,
    dispose,
  };
}

module.exports = {
  installMemoryDomain,
  MEMORY_TOOLS,
  IPC_CHANNELS,
};
