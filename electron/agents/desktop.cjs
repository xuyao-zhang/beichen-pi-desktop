"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeJsonAtomic } = require("../config/atomic-json.cjs");
const { AgentProfileStore, MAX_AGENT_FILE_BYTES, setActiveAgentStore, getActiveAgentStore } = require("./store.cjs");

const IPC_CHANNELS = Object.freeze([
  "agents:list",
  "agents:get",
  "agents:save",
  "agents:remove",
  "agents:duplicate",
  "agents:export",
  "agents:import",
]);

function installAgentStudioDomain(ctx) {
  const {
    ipcMain,
    dialog,
    userData,
    recordForEvent,
    windows,
    projectTrust,
  } = ctx;

  let disposed = false;

  function isProjectTrusted(cwd) {
    if (typeof cwd !== "string" || !path.isAbsolute(cwd)) return false;
    try {
      const trust = typeof projectTrust === "function" ? projectTrust() : projectTrust;
      if (!trust || typeof trust.view !== "function") return false;
      return trust.view(cwd)?.state === "trusted";
    } catch {
      return false;
    }
  }

  const store = new AgentProfileStore({
    userDataDir: userData,
    isProjectTrusted,
  });
  setActiveAgentStore(store);

  function resolveCwd(event) {
    const record = typeof recordForEvent === "function" ? recordForEvent(event) : null;
    const cwd = record?.config?.cwd;
    return typeof cwd === "string" && path.isAbsolute(cwd) ? cwd : "";
  }

  function resolveWindow(event) {
    const record = typeof recordForEvent === "function" ? recordForEvent(event) : null;
    if (record?.window && !record.closed && !record.window.isDestroyed?.()) {
      return record.window;
    }
    return undefined;
  }

  function emitChanged() {
    if (disposed || !windows) return;
    for (const record of windows.values()) {
      if (!record || record.closed || record.window?.isDestroyed?.()) continue;
      try {
        record.window.webContents.send("agents:changed");
      } catch {
        // Ignore transient window teardown errors.
      }
    }
  }

  if (ipcMain && typeof ipcMain.handle === "function") {
    ipcMain.handle("agents:list", (event) => {
      return store.list(resolveCwd(event));
    });

    ipcMain.handle("agents:get", (event, id) => {
      return store.get(id, resolveCwd(event));
    });

    ipcMain.handle("agents:save", (event, profile) => {
      const saved = store.save(profile, resolveCwd(event));
      emitChanged();
      return saved;
    });

    ipcMain.handle("agents:remove", (event, id) => {
      const result = store.remove(id, resolveCwd(event));
      if (result.ok) emitChanged();
      return result;
    });

    ipcMain.handle("agents:duplicate", (event, id) => {
      const duplicated = store.duplicate(id, resolveCwd(event));
      emitChanged();
      return duplicated;
    });

    ipcMain.handle("agents:export", async (event, id) => {
      const cwd = resolveCwd(event);
      const profile = store.get(id, cwd);
      if (!profile) {
        return { ok: false };
      }
      if (!dialog || typeof dialog.showSaveDialog !== "function") {
        return { ok: false };
      }
      const win = resolveWindow(event);
      const defaultPath = path.join(cwd || userData, `${profile.id}.agent.json`);
      const options = {
        title: "Export Agent Profile",
        defaultPath,
        filters: [{ name: "JSON", extensions: ["json"] }],
      };
      const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
      if (!picked || picked.canceled || !picked.filePath) {
        return { ok: false };
      }
      const payload = JSON.parse(store.serializeProfile(profile.id, cwd));
      writeJsonAtomic(picked.filePath, payload, { backup: false });
      return { ok: true, path: picked.filePath };
    });

    ipcMain.handle("agents:import", async (event) => {
      const cwd = resolveCwd(event);
      if (!dialog || typeof dialog.showOpenDialog !== "function") {
        return { ok: false, error: "File dialog is unavailable" };
      }
      const win = resolveWindow(event);
      const options = {
        title: "Import Agent Profile",
        properties: ["openFile"],
        filters: [{ name: "JSON", extensions: ["json"] }],
      };
      const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      if (!picked || picked.canceled || !Array.isArray(picked.filePaths) || !picked.filePaths[0]) {
        return { ok: false };
      }
      try {
        const filePath = picked.filePaths[0];
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_AGENT_FILE_BYTES) {
          return { ok: false, error: "Invalid or oversized agent profile file" };
        }
        const raw = fs.readFileSync(filePath, "utf8");
        const profile = store.importProfileJson(raw, cwd);
        emitChanged();
        return { ok: true, profile };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    });
  }

  function listAgents(cwd = "") {
    return store.list(cwd);
  }

  function resolveAgent(id, cwd = "") {
    return store.get(id, cwd);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (getActiveAgentStore() === store) {
      setActiveAgentStore(null);
    }
    if (ipcMain && typeof ipcMain.removeHandler === "function") {
      for (const channel of IPC_CHANNELS) {
        try {
          ipcMain.removeHandler(channel);
        } catch {
          // Ignore teardown errors.
        }
      }
    }
  }

  return {
    store,
    listAgents,
    resolveAgent,
    dispose,
  };
}

module.exports = {
  installAgentStudioDomain,
  IPC_CHANNELS,
};
