"use strict";

// Desktop wiring of the plugin host: one registry per app, the IPC surface, the snapshot broadcast to
// every window, the Pi arguments of each window and the restart that applies a change to them.
//
// Declarative changes (themes, commands, keybindings, settings) reach the renderer at once through
// "plugins:changed". A change of what Pi loads (skills, prompt templates, approved extensions) restarts
// that window's Pi between turns: right away when it is idle, otherwise when its run settles. Approved
// plugin MCP servers are registered with the ecosystem gateway, which applies them without a restart.

const path = require("node:path");
const { createPluginRegistry } = require("./registry.cjs");
const { registerPluginIpc } = require("./ipc.cjs");

const EMPTY = Object.freeze({ args: Object.freeze([]), tools: Object.freeze([]) });
const RETRY_MS = 1000;
const BUSY_RETRY_MS = 5000;
const MAX_RESTART_FAILURES = 5;

function installPluginHost({ ipcMain, dialog, shell, userData, builtinRoot, appVersion, windows, recordForEvent, trusted,
  usesPlugins, idle, restart, syncMcpServers, safeStorage, log = () => {} }) {
  // Sensitive plugin settings are sealed by the OS credential store (DPAPI on Windows).
  const vault = safeStorage ? {
    seal(text) {
      if (!safeStorage.isEncryptionAvailable()) throw Object.assign(new Error("plugin_secure_storage_unavailable"), { code: "plugin_secure_storage_unavailable" });
      return safeStorage.encryptString(text).toString("base64");
    },
    open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, "base64")),
  } : undefined;
  const registry = createPluginRegistry({ builtinRoot, appVersion, vault,
    userRoot: path.join(userData, "plugins"), backupRoot: path.join(userData, "plugin-backups") });
  const pending = new Map();

  const contextFor = (config) => {
    const workspace = typeof config?.cwd === "string" ? config.cwd : undefined;
    let isTrusted = false;
    try { isTrusted = Boolean(workspace && trusted(workspace)); } catch { isTrusted = false; }
    return { workspace, trusted: isTrusted };
  };

  /** What a Pi process with this config loads from plugins (nothing for routes without workspace tools). */
  function contributions(config) {
    if (!usesPlugins(config)) return EMPTY;
    try { return registry.piContributions(contextFor(config)); }
    catch { log("Plugin contributions unavailable."); return EMPTY; }
  }
  const keyOf = (value) => JSON.stringify([value.args, value.tools]);

  function scheduleRestart(record, failures = 0) {
    if (pending.has(record)) return;
    const attempt = () => {
      pending.delete(record);
      if (record.closed || record.window?.isDestroyed?.() || !record.backend) return;
      // A busy run is asked first, before any file is read: the scan below hashes every approved plugin.
      // settled() applies the restart the moment the run ends, so this timer is only a slow safety net.
      if (!idle(record)) {
        pending.set(record, setTimeout(attempt, BUSY_RETRY_MS));
        return;
      }
      if (keyOf(contributions(record.config)) === record.backend.pluginKey) return;
      void restart(record).then(() => {}, () => {
        // A restart that keeps failing (for example a missing Pi binary) backs off and gives up.
        if (record.closed || failures + 1 >= MAX_RESTART_FAILURES) { log("Plugin restart gave up."); return; }
        pending.set(record, setTimeout(() => { pending.delete(record); scheduleRestart(record, failures + 1); }, RETRY_MS * 2 ** failures));
      });
    };
    pending.set(record, setTimeout(attempt, 0));
  }

  function broadcast() {
    for (const record of windows()) {
      if (record.closed || record.window?.isDestroyed?.()) continue;
      try { record.window.webContents.send("plugins:changed", registry.snapshot(contextFor(record.config))); }
      catch { log("Plugin snapshot unavailable for a window."); }
    }
  }

  function syncMcp() {
    if (!syncMcpServers) return;
    let servers = [];
    try { servers = registry.mcpServers({}); } catch { servers = []; }
    void Promise.resolve().then(() => syncMcpServers(servers)).catch(() => log("Plugin MCP servers could not be registered."));
  }

  /** Re-evaluate every window after any change: snapshots, Pi restarts, MCP registration. */
  function changed() {
    broadcast();
    for (const record of windows()) {
      if (record.closed || !record.backend) continue;
      if (keyOf(contributions(record.config)) !== record.backend.pluginKey) scheduleRestart(record);
    }
    syncMcp();
  }

  const dispose = registerPluginIpc({ ipcMain, dialog, shell, registry, changed,
    scopeForEvent(event) {
      const record = recordForEvent(event);
      return { record, context: contextFor(record?.config) };
    } });

  return Object.freeze({
    registry,
    /** Called by PiBackend.buildArgs: the plugin part of the command line plus the key that detects a change. */
    forBackend(config) {
      const value = contributions(config);
      return { args: [...value.args], tools: [...value.tools], key: keyOf(value) };
    },
    /** A run settled: apply a restart that was waiting for it. */
    settled(record) {
      if (!pending.has(record)) return;
      clearTimeout(pending.get(record));
      pending.delete(record);
      scheduleRestart(record);
    },
    /** A window's workspace or trust changed: its project plugins and snapshot may differ. */
    refresh: changed,
    syncMcp,
    closeWindow(record) {
      clearTimeout(pending.get(record));
      pending.delete(record);
    },
    dispose() {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
      dispose();
    },
  });
}

module.exports = { installPluginHost };
