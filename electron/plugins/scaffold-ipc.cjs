"use strict";

// Wave 3 Plugin Gallery, Scaffolder & Live Manifest Validator IPC registrar.
//
// Loaded optionally by `electron/wave3-registry.cjs`:
//   installPluginScaffoldIpc(ctx) -> { dispose() }
//
// Registers frozen Contract W3-C plugin channels:
//   - plugins:gallery
//   - plugins:scaffold
//   - plugins:validate-draft

const fs = require("node:fs");
const path = require("node:path");
const { getPluginGallery, scaffoldPlugin, validatePluginDraft } = require("./scaffold.cjs");

const CHANNELS = ["plugins:gallery", "plugins:scaffold", "plugins:validate-draft"];

function resolveAppVersion(ctx) {
  if (ctx?.rootDir) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(ctx.rootDir, "package.json"), "utf8"));
      if (typeof pkg.version === "string" && pkg.version) return pkg.version;
    } catch {
      // Fallback below.
    }
  }
  try {
    if (typeof ctx?.app?.getVersion === "function") return ctx.app.getVersion();
  } catch {
    // Fallback below.
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"));
    if (typeof pkg.version === "string" && pkg.version) return pkg.version;
  } catch {
    // Fallback below.
  }
  return "2.0.0";
}

function installPluginScaffoldIpc(ctx) {
  const { ipcMain, userData, pluginHost, recordForEvent, projectTrust } = ctx;
  const appVersion = resolveAppVersion(ctx);
  const userRoot = path.join(userData, "plugins");

  function contextForEvent(event) {
    try {
      const record = typeof recordForEvent === "function" ? recordForEvent(event) : undefined;
      const workspace = typeof record?.config?.cwd === "string" ? record.config.cwd : undefined;
      let trusted = false;
      try {
        const trust = typeof projectTrust === "function" ? projectTrust() : undefined;
        trusted = Boolean(workspace && trust?.view?.(workspace)?.state === "trusted");
      } catch {
        trusted = false;
      }
      return { workspace, trusted };
    } catch {
      return {};
    }
  }

  if (ipcMain && typeof ipcMain.handle === "function") {
    ipcMain.handle("plugins:gallery", async () => {
      return getPluginGallery();
    });

    ipcMain.handle("plugins:validate-draft", async (_event, manifestJson) => {
      return validatePluginDraft(manifestJson, { appVersion });
    });

    ipcMain.handle("plugins:scaffold", async (event, input) => {
      const host = typeof pluginHost === "function" ? pluginHost() : pluginHost;
      return scaffoldPlugin(input, {
        userRoot,
        appVersion,
        registry: host?.registry,
        context: contextForEvent(event),
        refresh: () => host?.refresh?.(),
      });
    });
  }

  function dispose() {
    if (ipcMain && typeof ipcMain.removeHandler === "function") {
      for (const channel of CHANNELS) {
        try { ipcMain.removeHandler(channel); } catch { /* noop */ }
      }
    }
  }

  return Object.freeze({ dispose });
}

module.exports = {
  installPluginScaffoldIpc,
};
