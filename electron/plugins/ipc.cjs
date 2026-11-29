"use strict";

// window.beichen.plugins (src/plugins/pluginTypes.ts PluginApi) over IPC. Every argument is checked
// here before it reaches the registry; the registry checks again against the plugin as it is on disk.

const crypto = require("node:crypto");
const path = require("node:path");
const { PLUGIN_ID, validCapability } = require("./manifest.cjs");

const CHANNELS = ["list", "describe", "set-enabled", "install-folder", "uninstall", "set-setting", "set-restricted", "reload", "open-folder"];
const HASH = /^[a-f0-9]{64}$/;

function invalid() { return Object.assign(new Error("plugin_request_invalid"), { code: "plugin_request_invalid" }); }
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function requireId(value) {
  if (typeof value !== "string" || !PLUGIN_ID.test(value)) throw invalid();
  return value;
}

function requireApproval(value) {
  if (value === undefined) return undefined;
  if (!isRecord(value) || Object.keys(value).some((key) => !["manifestSha256", "filesSha256", "capabilities"].includes(key))) throw invalid();
  if (typeof value.manifestSha256 !== "string" || !HASH.test(value.manifestSha256)) throw invalid();
  if (value.filesSha256 !== undefined && (typeof value.filesSha256 !== "string" || !HASH.test(value.filesSha256))) throw invalid();
  if (!Array.isArray(value.capabilities) || value.capabilities.length > 32 || !value.capabilities.every(validCapability)) throw invalid();
  return { manifestSha256: value.manifestSha256, capabilities: [...value.capabilities],
    ...(value.filesSha256 !== undefined ? { filesSha256: value.filesSha256 } : {}) };
}

function requireSettingValue(value) {
  if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && value.length <= 2000)) return value;
  throw invalid();
}

/**
 * @param {object} options
 * @param {Electron.IpcMain} options.ipcMain
 * @param {{ showOpenDialog: Function }} options.dialog  read at call time, so tests can stub it
 * @param {{ openPath: Function }} options.shell
 * @param {ReturnType<import("./registry.cjs").createPluginRegistry>} options.registry
 * @param {(event) => { record: object, context: { workspace?: string, trusted?: boolean } }} options.scopeForEvent
 * @param {(reason: string) => void} options.changed  re-evaluates windows (Pi restarts, MCP) and broadcasts snapshots
 */
function registerPluginIpc({ ipcMain, dialog, shell, registry, scopeForEvent, changed }) {
  // A downgrade waits for the person's confirmation; the folder they picked is kept here, never sent back.
  const downgrades = new Map();
  const finishInstall = (scope, folder, options) => {
    const result = registry.install(folder, scope.context, options);
    if (result.downgrade) {
      const token = crypto.randomBytes(16).toString("hex");
      downgrades.clear();
      downgrades.set(token, { folder, sender: scope.record?.window?.webContents?.id, expires: Date.now() + 5 * 60_000 });
      return { downgrade: { ...result.downgrade, token } };
    }
    changed("installed");
    return { snapshot: registry.snapshot(scope.context), installed: result.installed };
  };
  const handlers = {
    list(scope) { return registry.snapshot(scope.context); },
    describe(scope, id) { return registry.describe(requireId(id), scope.context); },
    "set-enabled"(scope, id, enabled, approval) {
      if (typeof enabled !== "boolean") throw invalid();
      registry.setEnabled(requireId(id), enabled, requireApproval(approval), scope.context);
      changed("enabled");
      return registry.snapshot(scope.context);
    },
    async "install-folder"(scope, options, ...rest) {
      if (rest.length || (options !== undefined && options !== null && (!isRecord(options) ||
          Object.keys(options).some((key) => key !== "confirmDowngrade") || typeof options.confirmDowngrade !== "string"))) throw invalid();
      if (options?.confirmDowngrade) {
        const pending = downgrades.get(options.confirmDowngrade);
        downgrades.delete(options.confirmDowngrade);
        if (!pending || pending.expires < Date.now() || pending.sender !== scope.record?.window?.webContents?.id) throw invalid();
        return finishInstall(scope, pending.folder, { allowDowngrade: true });
      }
      const result = await dialog.showOpenDialog(scope.record?.window, {
        title: "选择插件文件夹 / Choose a plugin folder", properties: ["openDirectory"],
      });
      const folder = result?.canceled ? undefined : result?.filePaths?.[0];
      if (typeof folder !== "string" || !path.isAbsolute(folder) || /^[\\/]{2}/.test(folder)) return null;
      return finishInstall(scope, folder);
    },
    uninstall(scope, id, options) {
      if (options !== undefined && (!isRecord(options) || Object.keys(options).some((key) => key !== "keepData") || typeof options.keepData !== "boolean")) {
        throw invalid();
      }
      registry.uninstall(requireId(id), scope.context, { keepData: options?.keepData === true });
      changed("uninstalled");
      return registry.snapshot(scope.context);
    },
    "set-setting"(scope, key, value) {
      if (typeof key !== "string" || key.length > 120) throw invalid();
      registry.setSetting(key, requireSettingValue(value), scope.context);
      changed("setting");
      return registry.snapshot(scope.context);
    },
    "set-restricted"(scope, restricted) {
      if (typeof restricted !== "boolean") throw invalid();
      registry.setRestricted(restricted, scope.context);
      changed("restricted");
      return registry.snapshot(scope.context);
    },
    reload(scope, ...rest) {
      if (rest.length) throw invalid();
      changed("reload");
      return registry.snapshot(scope.context);
    },
    async "open-folder"(scope, id) {
      const folder = registry.folderFor(id === undefined || id === null ? undefined : requireId(id), scope.context);
      if (!folder) return false;
      return (await shell.openPath(folder)) === "";
    },
  };
  for (const channel of CHANNELS) {
    ipcMain.handle("plugins:" + channel, async (event, ...args) => {
      const scope = scopeForEvent(event);
      try {
        return await handlers[channel](scope, ...args);
      } catch (error) {
        // Only the code (and for an invalid install, the first problems) crosses to the renderer.
        const message = typeof error?.message === "string" ? error.message.slice(0, 600) : "plugin_failed";
        throw new Error(message);
      }
    });
  }
  return () => { for (const channel of CHANNELS) ipcMain.removeHandler("plugins:" + channel); };
}

module.exports = { registerPluginIpc, requireApproval, requireId };
