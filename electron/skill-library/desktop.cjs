"use strict";

// Desktop binding for the scoped skill library. The host supplies the
// authoritative Code-window scope; this module owns only the dialogs, the
// lazily opened app-owned library and the separate role transport.

const fs = require("node:fs");
const path = require("node:path");
const { createSkillLibrary } = require("./library.cjs");
const { registerSkillLibraryIpc } = require("./ipc.cjs");
const { createSkillRoleTransport } = require("./role.cjs");
const { PACK_SUFFIX } = require("./pack-files.cjs");

const DIALOG_TEXT = {
  zh: { open: "打开技能团队包", save: "导出技能团队包", filter: "北辰技能团队包", name: "团队技能" },
  en: { open: "Open skill team pack", save: "Export skill team pack", filter: "Beichen skill team pack", name: "team-skills" },
};

// A save dialog may return the typed name without the compound suffix. The
// publication keeps the selected directory and only completes the suffix; the
// writer never replaces an existing file.
function packFilename(value, suffix = PACK_SUFFIX) {
  if (typeof value !== "string" || !path.isAbsolute(value)) return undefined;
  const directory = path.dirname(value);
  let name = path.basename(value);
  if (name.toLowerCase().endsWith(suffix)) name = name.slice(0, -suffix.length) + suffix;
  else name = name.replace(/\.json$/i, "") + suffix;
  if (name === suffix) return undefined;
  return path.join(directory, name);
}

function createSkillPackDialogs({ dialog, ownerWindow, locale = () => "en" }) {
  const text = () => DIALOG_TEXT[locale() === "zh" ? "zh" : "en"];
  const filters = () => [{ name: text().filter, extensions: ["json"] }];
  function parent(record) {
    const window = ownerWindow(record);
    return window && !window.isDestroyed?.() ? window : undefined;
  }
  return {
    async open(record, suffix = PACK_SUFFIX) {
      const window = parent(record);
      const options = { title: text().open, properties: ["openFile", "dontAddToRecent"], filters: filters() };
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      const [file] = result?.canceled ? [] : result?.filePaths ?? [];
      if (typeof file !== "string" || !path.isAbsolute(file)) return undefined;
      const location = path.resolve(file);
      // Windows names are case-insensitive; the reader expects the canonical suffix spelling.
      return location.toLowerCase().endsWith(suffix) ? location.slice(0, -suffix.length) + suffix : location;
    },
    async save(record, suffix = PACK_SUFFIX) {
      const window = parent(record);
      const options = { title: text().save, defaultPath: text().name + suffix, filters: filters(),
        properties: ["createDirectory", "showOverwriteConfirmation", "dontAddToRecent"] };
      const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
      if (result?.canceled || !result?.filePath) return undefined;
      return packFilename(path.resolve(result.filePath), suffix);
    },
  };
}

// The role transport only launches direct (unlinked) files. The app's own
// install may sit behind a directory junction (a portable folder, a dev
// checkout), so its trusted locations are canonicalized first; the transport
// then verifies the canonical files themselves.
function canonical(resolve) {
  return (...args) => {
    const location = resolve(...args);
    if (typeof location !== "string" || !path.isAbsolute(location)) return location;
    try { return fs.realpathSync.native(location); } catch { return location; }
  };
}

function canonicalRole(role) {
  return { ...role, resolveNodeRuntime: canonical(role.resolveNodeRuntime), resolvePiBundle: canonical(role.resolvePiBundle),
    resolveRoleHost: canonical(role.resolveRoleHost), agentDirectory: canonical(role.agentDirectory) };
}

function bindDesktopSkillLibrary({ ipcMain, dialog, recordForEvent, canAccess, scopeForRecord, readNativeState, stateDir,
  getEcosystemStore = () => undefined, ownerWindow = (record) => record?.window, locale, role }) {
  if (typeof stateDir !== "string" || !path.isAbsolute(stateDir)) throw new Error("skill_state_unavailable");
  let library;
  const getLibrary = () => library ??= createSkillLibrary({ stateDir, getEcosystemStore });
  const dialogs = dialog ? createSkillPackDialogs({ dialog, ownerWindow, locale }) : undefined;
  const openRoleTransport = role ? createSkillRoleTransport(canonicalRole(role)) : undefined;
  return registerSkillLibraryIpc({ ipcMain, recordForEvent, canAccess, scopeForRecord, getLibrary,
    openPackDialog: dialogs?.open, savePackDialog: dialogs?.save, openRoleTransport, readNativeState });
}

module.exports = { bindDesktopSkillLibrary, canonicalRole, createSkillPackDialogs, packFilename };
