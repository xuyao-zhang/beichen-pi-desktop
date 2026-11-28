"use strict";

// One running app per profile (userData directory).
//
// Session ownership, the operator broker, the automation webhook port and the
// worktree leases all live in one main process. A second launch therefore hands
// its command line to the running instance and exits: a plain launch focuses
// the most recent window, and a fork launch (--fork-session ...) opens the fork
// in the running instance.

function revealWindow(win) {
  if (!win || win.isDestroyed()) return false;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
  return true;
}

/**
 * Takes the per-profile lock. Returns false when another instance owns it; the
 * caller should then exit without creating windows or starting services.
 */
function claimSingleInstance(app, { onFork, parseForkArgs, getWindows, createWindow, log = () => {}, argv = process.argv }) {
  // Chromium may reorder the second instance's argv (a "--fork-session <id>" pair can come apart),
  // so the exact list travels as additional data.
  if (!app.requestSingleInstanceLock({ argv: argv.filter((value) => typeof value === "string").slice(0, 64) })) return false;
  app.on("second-instance", (_event, reordered, _workingDirectory, additionalData) => {
    const exact = Array.isArray(additionalData?.argv) && additionalData.argv.every((value) => typeof value === "string")
      ? additionalData.argv : Array.isArray(reordered) ? reordered : [];
    let fork;
    try {
      fork = parseForkArgs(exact);
    } catch (error) {
      log("second-instance-invalid", { message: error instanceof Error ? error.message : String(error) });
      fork = undefined;
    }
    if (fork) {
      Promise.resolve(onFork(fork)).catch((error) => log("second-instance-fork-failed", { message: error instanceof Error ? error.message : String(error) }));
      return;
    }
    const windows = [...getWindows()].filter((win) => !win.isDestroyed());
    const focused = windows.find((win) => win.isFocused());
    if (!revealWindow(focused ?? windows.at(-1))) createWindow();
  });
  return true;
}

module.exports = { claimSingleInstance, revealWindow };
