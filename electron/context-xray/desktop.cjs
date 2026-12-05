"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  applyDirectiveToLedger,
  applyMaskOldOutputsToLedger,
  normalizeSessionId,
  readDirectiveLedger,
  restoreAllDirectives,
} = require("./directives.cjs");
const { inspectContextSnapshot, parseSessionBranchFromFile } = require("./inspector.cjs");

const IPC_CHANNELS = Object.freeze([
  "context-xray:inspect",
  "context-xray:directive",
  "context-xray:mask-old",
  "context-xray:restore-all",
  "context-xray:hybrid-memory",
]);

const LOCAL_PROVIDERS = new Set(["ollama", "lmstudio", "lm-studio", "vllm", "llamacpp", "llama.cpp", "llama-cpp", "llama-server", "sglang", "local"]);

function isLocalBaseUrl(baseUrl) {
  if (typeof baseUrl !== "string" || !baseUrl.trim()) return false;
  try {
    const parsed = new URL(baseUrl.trim());
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!host) return false;
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0") return true;
    if (host.endsWith(".local") || host.endsWith(".localhost")) return true;
    if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
    if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
    return false;
  } catch {
    return false;
  }
}

function isLocalModelTarget(provider, baseUrl) {
  const p = String(provider || "").trim().toLowerCase();
  if (p && (LOCAL_PROVIDERS.has(p) || p.startsWith("ollama") || p.includes("local"))) return true;
  return isLocalBaseUrl(baseUrl);
}

function loadHybridRrf() {
  try {
    return require("../memory/hybrid-rrf.cjs");
  } catch (error) {
    if (error && (error.code === "MODULE_NOT_FOUND" || error.code === "ERR_MODULE_NOT_FOUND")) {
      return null;
    }
    throw error;
  }
}

function installContextXrayDomain(ctx) {
  const {
    ipcMain,
    userData,
    recordForEvent,
    windows,
    unpackedPath,
    rootDir,
    readAppSettings,
    getWorkbench,
    getWorkbenchRuntime,
    getWave2Domains,
  } = ctx || {};

  const resolvePath = typeof unpackedPath === "function" ? unpackedPath : (p) => p;
  const resolvedRoot = rootDir || path.resolve(__dirname, "..", "..");
  const xrayDir = path.join(userData || path.join(resolvedRoot, ".xray"), "workbench", "context-xray");
  fs.mkdirSync(xrayDir, { recursive: true });
  const directivesHostPath = resolvePath(path.join(resolvedRoot, "electron", "context-xray", "directives.cjs"));

  let disposed = false;

  function emitChanged(payload = {}) {
    if (disposed || !windows) return;
    const list = typeof windows.values === "function" ? windows.values() : (Array.isArray(windows) ? windows : []);
    for (const record of list) {
      if (!record || record.closed || record.window?.isDestroyed?.()) continue;
      try {
        record.window.webContents.send("context-xray:changed", payload);
      } catch {
        // Ignore transient window teardown errors.
      }
    }
  }

  function resolveCustomApiBaseUrl(providerId, modelId) {
    if (typeof readAppSettings !== "function") return "";
    try {
      const settings = readAppSettings();
      const apis = Array.isArray(settings?.customApis) ? settings.customApis : [];
      const found = apis.find((api) =>
        (providerId && api?.providerId === providerId)
        || (modelId && api?.modelId === modelId && (!providerId || api?.providerId === providerId)),
      );
      return typeof found?.baseUrl === "string" ? found.baseUrl : "";
    } catch {
      return "";
    }
  }

  async function resolveActiveSessionContext(event) {
    const record = typeof recordForEvent === "function" ? recordForEvent(event) : null;
    const cwd = typeof record?.config?.cwd === "string" ? record.config.cwd : "";
    let sessionId = "";
    let sessionFile = "";
    let leafId = null;
    let contextWindow = 128_000;
    let modelProvider = record?.config?.provider || "";
    let modelId = record?.config?.modelId || "";
    let baseUrl = "";
    let systemPrompt = "";
    let tools = [];

    const runtime = typeof getWorkbenchRuntime === "function" ? getWorkbenchRuntime() : null;
    const lifeSession = record && runtime && typeof runtime.life === "function" ? runtime.life(record)?.session : null;
    if (lifeSession?.id) sessionId = lifeSession.id;
    if (lifeSession?.path) sessionFile = lifeSession.path;
    if (!sessionFile && typeof record?.config?.sessionPath === "string") {
      sessionFile = record.config.sessionPath;
    }

    const workbench = typeof getWorkbench === "function" ? getWorkbench() : null;
    if (record?.backend && workbench && typeof workbench.readState === "function") {
      try {
        const state = await workbench.readState(record, record.backend);
        if (state?.sessionId) sessionId = state.sessionId;
        if (state?.sessionFile) sessionFile = state.sessionFile;
        if (state?.leafId) leafId = state.leafId;
        if (state?.model?.provider) modelProvider = state.model.provider;
        if (state?.model?.id) modelId = state.model.id;
        if (state?.model?.baseUrl) baseUrl = state.model.baseUrl;
        if (Number.isFinite(state?.model?.contextWindow) && state.model.contextWindow > 0) {
          contextWindow = state.model.contextWindow;
        }
        if (typeof state?.systemPrompt === "string") systemPrompt = state.systemPrompt;
        if (Array.isArray(state?.tools)) tools = state.tools;
      } catch {
        // Degrade cleanly to file-only inspection when backend is restarting/idle.
      }
    }

    if (!baseUrl) {
      baseUrl = resolveCustomApiBaseUrl(modelProvider, modelId);
    }

    const parsed = sessionFile ? parseSessionBranchFromFile(sessionFile, leafId) : { header: null, entries: [] };
    if (!sessionId && parsed.header?.id) sessionId = parsed.header.id;
    const safeSessionId = normalizeSessionId(sessionId);

    return {
      record,
      cwd,
      sessionId: safeSessionId,
      sessionFile,
      entries: parsed.entries,
      contextWindow,
      modelProvider,
      modelId,
      baseUrl,
      isLocalModel: isLocalModelTarget(modelProvider, baseUrl),
      systemPrompt,
      tools,
    };
  }

  async function inspectForEvent(event) {
    const active = await resolveActiveSessionContext(event);
    const ledger = active.sessionId ? readDirectiveLedger(xrayDir, active.sessionId) : null;
    const rawLocale = active.record?.uiLocale ?? active.record?.config?.locale;
    const locale = rawLocale === "zh" ? "zh" : "en";
    return inspectContextSnapshot({
      sessionId: active.sessionId,
      entries: active.entries,
      ledger,
      contextWindow: active.contextWindow,
      systemPrompt: active.systemPrompt,
      tools: active.tools,
      modelProvider: active.modelProvider,
      modelId: active.modelId,
      baseUrl: active.baseUrl,
      isLocalModel: active.isLocalModel,
      locale,
    });
  }

  function registerHandlers() {
    if (!ipcMain || typeof ipcMain.handle !== "function") return;

    ipcMain.handle("context-xray:inspect", async (event) => {
      return inspectForEvent(event);
    });

    ipcMain.handle("context-xray:directive", async (event, input = {}) => {
      const active = await resolveActiveSessionContext(event);
      if (!active.sessionId) throw new Error("context_xray_no_active_session");
      const entryId = typeof input?.entryId === "string" ? input.entryId : "";
      const action = typeof input?.action === "string" ? input.action : "";
      applyDirectiveToLedger(xrayDir, active.sessionId, { entryId, action, reason: "user" });
      const snapshot = await inspectForEvent(event);
      emitChanged({ sessionId: active.sessionId, action, entryId });
      return snapshot;
    });

    ipcMain.handle("context-xray:mask-old", async (event, input = {}) => {
      const active = await resolveActiveSessionContext(event);
      if (!active.sessionId) throw new Error("context_xray_no_active_session");
      const result = applyMaskOldOutputsToLedger(xrayDir, active.sessionId, active.entries, {
        minTokens: typeof input?.minTokens === "number" ? input.minTokens : 0,
        protectLastTurns: typeof input?.protectLastTurns === "number" ? input.protectLastTurns : 2,
      });
      const snapshot = await inspectForEvent(event);
      emitChanged({
        sessionId: active.sessionId,
        action: "mask-old",
        maskedCount: result.maskedCount,
        estimatedSavedTokens: result.estimatedSavedTokens,
      });
      return {
        ...snapshot,
        maskedCount: result.maskedCount,
        maskedEntryIds: result.maskedEntryIds,
        estimatedSavedTokens: result.estimatedSavedTokens,
        skippedProtectedErrors: result.skippedProtectedErrors,
        skippedPinned: result.skippedPinned,
      };
    });

    ipcMain.handle("context-xray:restore-all", async (event) => {
      const active = await resolveActiveSessionContext(event);
      if (!active.sessionId) throw new Error("context_xray_no_active_session");
      restoreAllDirectives(xrayDir, active.sessionId);
      const snapshot = await inspectForEvent(event);
      emitChanged({ sessionId: active.sessionId, action: "restore-all" });
      return snapshot;
    });

    ipcMain.handle("context-xray:hybrid-memory", async (event, input = {}) => {
      const record = typeof recordForEvent === "function" ? recordForEvent(event) : null;
      const cwd = typeof record?.config?.cwd === "string" ? record.config.cwd : "";
      const query = typeof input?.query === "string" ? input.query : "";
      const scope = input?.scope || "all";
      const limit = Number.isInteger(input?.limit) ? input.limit : 12;

      const wave2 = typeof getWave2Domains === "function" ? getWave2Domains() : null;
      const memoryDomain = wave2?.memory;
      if (memoryDomain && typeof memoryDomain.hybridSearch === "function") {
        return memoryDomain.hybridSearch({ cwd, query, scope, limit });
      }
      const hybridMod = loadHybridRrf();
      if (hybridMod && memoryDomain?.store) {
        return hybridMod.hybridSearch({ store: memoryDomain.store, cwd, query, scope, limit });
      }
      return [];
    });
  }

  registerHandlers();

  function bindBackend(_record, _backend) {
    if (disposed) return undefined;
    return {
      environment: {
        BEICHEN_XRAY_DIR: xrayDir,
        BEICHEN_XRAY_DIRECTIVES_HOST: directivesHostPath,
      },
      close() {},
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (ipcMain && typeof ipcMain.removeHandler === "function") {
      for (const channel of IPC_CHANNELS) {
        try {
          ipcMain.removeHandler(channel);
        } catch {
          // Never block shutdown.
        }
      }
    }
  }

  return {
    xrayDir,
    bindBackend,
    dispose,
  };
}

module.exports = {
  installContextXrayDomain,
  IPC_CHANNELS,
};
