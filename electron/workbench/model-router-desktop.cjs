"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createModelRouter } = require("./model-router.cjs");

function createModelsFileMetadataResolver() {
  let cache = { filePath: "", mtimeMs: -1, providers: {} };
  return (target) => {
    const agentDir = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
    const filePath = path.join(agentDir, "models.json");
    try {
      const stat = fs.statSync(filePath);
      if (cache.filePath !== filePath || cache.mtimeMs !== stat.mtimeMs) {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        cache = {
          filePath,
          mtimeMs: stat.mtimeMs,
          providers: parsed?.providers && typeof parsed.providers === "object" ? parsed.providers : {},
        };
      }
      const provider = cache.providers[target.provider];
      if (!provider || typeof provider !== "object") return undefined;
      const model = Array.isArray(provider.models) ? provider.models.find((entry) => entry?.id === target.modelId) : undefined;
      return {
        api: model?.api || provider.api,
        baseUrl: model?.baseUrl || provider.baseUrl,
      };
    } catch {
      return undefined;
    }
  };
}

/**
 * Frozen Wave 2 registrar contract expected by electron/wave2-registry.cjs:
 * installModelRouterDomain(ctx): { resolveRoute(purpose, fallback), dispose() }
 */
function installModelRouterDomain(ctx) {
  const { ipcMain, userData, windows } = ctx;
  const filePath = path.join(userData, "model-router.json");

  function broadcastChanged() {
    if (!windows) return;
    const records = typeof windows.values === "function" ? windows.values() : Array.isArray(windows) ? windows : [];
    for (const record of records) {
      if (record && !record.closed && record.window && !record.window.isDestroyed?.()) {
        try { record.window.webContents.send("model-router:changed"); } catch { /* ignore closed window */ }
      }
    }
  }

  const router = createModelRouter({
    filePath,
    onChanged: broadcastChanged,
    resolveMetadata: createModelsFileMetadataResolver(),
    ...(typeof ctx.getPrivacyGate === "function" ? { getPrivacyGate: ctx.getPrivacyGate } : {}),
  });

  const channels = {
    "model-router:get": () => router.getConfig(),
    "model-router:save": (_event, next) => router.saveConfig(next),
    "model-router:resolve": (_event, input) => router.resolveRoute(input ?? {}),
  };

  if (ipcMain && typeof ipcMain.handle === "function") {
    for (const [channel, handler] of Object.entries(channels)) {
      ipcMain.handle(channel, handler);
    }
  }

  return {
    getConfig: () => router.getConfig(),
    saveConfig: (next) => router.saveConfig(next),
    resolveRoute: (purpose, fallback) => router.resolveRoute(purpose, fallback),
    executeWithFallback: (options, runner) => router.executeWithFallback(options, runner),
    dispose() {
      if (ipcMain && typeof ipcMain.removeHandler === "function") {
        for (const channel of Object.keys(channels)) ipcMain.removeHandler(channel);
      }
      router.dispose();
    },
  };
}

module.exports = { installModelRouterDomain };
