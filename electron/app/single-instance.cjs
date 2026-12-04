"use strict";

// One Beichen process per profile. A second launch hands its request to the
// running instance and exits: the running instance focuses its window, or
// opens a window for a folder named on the command line after checking it.
//
// The handoff carries only the second launch's arguments and working
// directory through Electron's single-instance channel. Nothing from it is
// trusted: a folder must resolve to an existing local directory that is not
// a device path, and fork requests go through the normal fork validation.

const fs = require("node:fs");
const path = require("node:path");
const { parseBeichenDeepLink } = require("../ambient/deep-links.cjs");

const MAX_ARGS = 64;
const MAX_ARG = 4096;
const VALUE_OPTIONS = new Set(["--fork-session", "--fork-entry"]);

function issue(code) { return Object.assign(new Error(code), { code }); }

function cleanArgs(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_ARGS).filter((item) => typeof item === "string" && item.length <= MAX_ARG && !/[\u0000-\u001f]/.test(item));
}

/**
 * Extracts and strictly validates the first `beichen://` deep link in a launch's argv.
 * Returns the parsed `BeichenDeepLink` or undefined if none (or if invalid).
 */
function deepLinkArgument(argv) {
  for (const arg of cleanArgs(argv)) {
    if (!/^beichen:\/\//i.test(arg)) continue;
    const parsed = parseBeichenDeepLink(arg);
    if (parsed) return parsed;
  }
  return undefined;
}

/**
 * Picks the folder a launch asked to open: the last positional argument that
 * resolves, against the launch's own working directory, to an existing local
 * directory. Returns undefined when there is none.
 */
function folderArgument(argv, cwd, { platform = process.platform, exclude = [] } = {}) {
  const args = cleanArgs(argv);
  const positional = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg.startsWith("-")) {
      if (VALUE_OPTIONS.has(arg)) index++;
      continue;
    }
    if (/^beichen:\/\//i.test(arg)) continue;
    positional.push(arg);
  }
  for (const candidate of positional.reverse()) {
    const folder = checkedFolder(candidate, cwd, { platform });
    // The app's own folders (its code in development, its profile) are never opened as a project.
    if (folder && !exclude.some((item) => typeof item === "string" && samePath(item, folder))) return folder;
  }
  return undefined;
}

function samePath(a, b) {
  let left = a;
  try { left = fs.realpathSync.native(a); } catch { /* Compare as given. */ }
  const normal = (value) => path.resolve(value).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? normal(left).toLowerCase() === normal(b).toLowerCase() : normal(left) === normal(b);
}

function checkedFolder(value, cwd, { platform = process.platform } = {}) {
  if (typeof value !== "string" || !value || value.length > MAX_ARG) return undefined;
  // Device and extended-length namespaces never name an ordinary project folder.
  if (platform === "win32" && /^(?:\\\\[?.]\\|\/\/[?.]\/)/.test(value)) return undefined;
  if (/\.(?:exe|cmd|bat|com|lnk|js|cjs|mjs|asar)$/i.test(value)) return undefined;
  const base = typeof cwd === "string" && path.isAbsolute(cwd) ? cwd : undefined;
  if (!path.isAbsolute(value) && !base) return undefined;
  const resolved = path.resolve(base ?? "", value);
  try {
    const real = fs.realpathSync.native(resolved);
    return fs.statSync(real).isDirectory() ? real : undefined;
  } catch { return undefined; }
}

/**
 * Takes the profile's single-instance lock. Returns false in a second launch,
 * which should exit at once. In the first launch, `onSecondInstance` receives
 * `{ argv, cwd }` from each later launch.
 */
function acquireSingleInstance(app, { onSecondInstance } = {}) {
  // Hosts without the lock (test doubles of Electron's app) run as the only instance.
  if (typeof app?.requestSingleInstanceLock !== "function") return true;
  const handoff = { argv: process.argv.slice(1, 1 + MAX_ARGS), cwd: process.cwd() };
  if (!app.requestSingleInstanceLock(handoff)) return false;
  app.on("second-instance", (_event, argv, workingDirectory, additionalData) => {
    const data = additionalData && typeof additionalData === "object" ? additionalData : {};
    const request = { argv: cleanArgs(Array.isArray(data.argv) ? data.argv : argv?.slice(1)),
      cwd: typeof data.cwd === "string" ? data.cwd : workingDirectory };
    try { onSecondInstance?.(request); } catch { /* A bad handoff never affects the running instance. */ }
  });
  return true;
}

/** Brings a window to the front, restoring it from the taskbar if needed. */
function focusWindow(window) {
  if (!window || window.isDestroyed()) return false;
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
  return true;
}

module.exports = { acquireSingleInstance, deepLinkArgument, folderArgument, checkedFolder, focusWindow, issue };
