"use strict";

// Where a window's permission mode comes from, and what may be remembered.
//
// - Plan belongs to one session and is never stored.
// - Bypass is never stored or restored, and can only be chosen after the
//   person unlocked it in Settings (permissions.bypassUnlocked).
// - Manual, Accept Edits and Auto are remembered per folder.
// - The global default is one of those three; a stored Bypass or Plan from an
//   older version is ignored.
// - A stored value that is not a known mode fails closed to Manual.

const path = require("node:path");
const { pathKey } = require("../workspace/workspace-paths.cjs");

const MODES = new Set(["manual", "accept-edits", "plan", "auto", "bypass"]);
const REMEMBERED = new Set(["manual", "accept-edits", "auto"]);
const PRODUCT_DEFAULT = "auto";
const MAX_FOLDERS = 200;

function issue(code) { return Object.assign(new Error(code), { code }); }

function folderKey(cwd) {
  if (typeof cwd !== "string" || !cwd || !path.isAbsolute(cwd)) return undefined;
  return pathKey(path.resolve(cwd));
}

// A stored value: a restorable mode, absent (including a Bypass or Plan that
// must never come back), or invalid, which fails closed to Manual.
function classify(value) {
  if (value === undefined || value === null || value === "bypass" || value === "plan") return { kind: "absent" };
  return REMEMBERED.has(value) ? { kind: "ok", mode: value } : { kind: "invalid" };
}

function bypassUnlocked(settings) {
  return settings?.permissions?.bypassUnlocked === true;
}

/**
 * The mode a new window or a restarted app uses for `cwd`, with its source:
 * "folder", "default", "product" or "invalid" (a corrupt value failed closed).
 */
function resolveStartupMode(settings, cwd) {
  const key = folderKey(cwd);
  const entry = key ? settings?.permissionModes?.[key] : undefined;
  const folder = classify(entry && typeof entry === "object" ? entry.mode : entry);
  if (folder.kind === "ok") return { mode: folder.mode, source: "folder" };
  if (folder.kind === "invalid") return { mode: "manual", source: "invalid" };
  const global = classify(settings?.defaults?.permissionMode);
  if (global.kind === "ok") return { mode: global.mode, source: "default" };
  if (global.kind === "invalid") return { mode: "manual", source: "invalid" };
  return { mode: PRODUCT_DEFAULT, source: "product" };
}

/**
 * Validates a mode the renderer asked for. Bypass needs the Settings unlock;
 * the check runs here, in the main process, not only in the picker.
 */
function requireSelectableMode(settings, mode) {
  if (!MODES.has(mode)) throw issue("permission_mode_invalid");
  if (mode === "bypass" && !bypassUnlocked(settings)) throw issue("permission_bypass_locked");
  return mode;
}

/**
 * Settings after the person chose `mode` in `cwd`. Only Manual, Accept Edits
 * and Auto are remembered for the folder; a legacy global Bypass or Plan is
 * removed so it can never come back on restart.
 */
function rememberMode(settings, cwd, mode, clock = Date.now) {
  const next = { ...(settings ?? {}) };
  const defaults = { ...(next.defaults ?? {}) };
  if (Object.hasOwn(defaults, "permissionMode") && !REMEMBERED.has(defaults.permissionMode)) delete defaults.permissionMode;
  // The last remembered choice is also the default for folders without their own.
  if (REMEMBERED.has(mode)) defaults.permissionMode = mode;
  next.defaults = defaults;
  const key = folderKey(cwd);
  if (!key || !REMEMBERED.has(mode)) return next;
  const folders = Object.entries(next.permissionModes ?? {})
    .filter(([name, value]) => name !== key && value && typeof value === "object" && REMEMBERED.has(value.mode))
    .sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0))
    .slice(0, MAX_FOLDERS - 1);
  next.permissionModes = Object.fromEntries([[key, { mode, at: clock() }], ...folders]);
  return next;
}

/** Settings with Bypass unlocked or locked again. Locking also clears nothing else. */
function setBypassUnlocked(settings, unlocked) {
  return { ...(settings ?? {}), permissions: { ...(settings?.permissions ?? {}), bypassUnlocked: unlocked === true } };
}

module.exports = {
  resolveStartupMode, requireSelectableMode, rememberMode, setBypassUnlocked, bypassUnlocked, folderKey,
  REMEMBERED_MODES: REMEMBERED, PRODUCT_DEFAULT,
};
