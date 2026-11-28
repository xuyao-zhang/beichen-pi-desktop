"use strict";

// Keeps a window usable when its renderer process dies or hangs. The Pi
// backend, the session and every host binding live in the main process, so a
// reload reattaches the window to the same running session.
//
// - render-process-gone (anything but a clean exit): the window reloads after
//   a short pause. Approval dialogs that only the dead renderer could answer
//   are settled first through `onGone`, so no tool call waits forever.
// - unresponsive for `hangMs`: the renderer is ended and then reloaded the
//   same way. A renderer that becomes responsive again in time is left alone.
// - More than `maxCrashes` within `windowMs`: automatic reloads stop and
//   `onGiveUp` decides (for example by asking the user).
// - Any other replacement of the loaded page (Ctrl+R, a reload from the menu or
//   a devtools reload): `onReplaced` settles the old page's dialogs the same way
//   when the new document starts loading. Same-document navigations do not count.

const DEFAULTS = { reloadDelayMs: 300, hangMs: 30_000, maxCrashes: 3, windowMs: 120_000 };

function watchRenderer(win, { onGone, onRecovered, onGiveUp, onReplaced, clock = Date.now, schedule = setTimeout, cancel = clearTimeout,
  ...options } = {}) {
  const { reloadDelayMs, hangMs, maxCrashes, windowMs } = { ...DEFAULTS, ...options };
  const contents = win?.webContents;
  // Window doubles without events have nothing to watch.
  if (typeof contents?.on !== "function" || typeof win.on !== "function") return { crashes: 0, reset() {}, dispose() {} };
  let crashes = [];
  let hang;
  let pendingReload;
  let recovering;
  let loaded = false;

  const live = () => !win.isDestroyed() && !contents.isDestroyed();

  function recover(details) {
    if (!live()) return;
    const now = clock();
    crashes = [...crashes.filter((at) => now - at < windowMs), now];
    recovering = { reason: details.reason, exitCode: details.exitCode, at: now };
    loaded = false;
    try { onGone?.(recovering); } catch { /* Settlement is best effort; dialogs also expire. */ }
    if (crashes.length > maxCrashes) {
      recovering = undefined;
      try { onGiveUp?.({ crashes: crashes.length, reason: details.reason }); } catch { /* Nothing else to do. */ }
      return;
    }
    cancel(pendingReload);
    pendingReload = schedule(() => {
      pendingReload = undefined;
      if (live()) contents.reload();
    }, reloadDelayMs);
  }

  const onProcessGone = (_event, details = {}) => {
    cancel(hang);
    hang = undefined;
    if (details.reason === "clean-exit") return;
    recover(details);
  };
  const onLoaded = () => {
    loaded = true;
    if (!recovering) return;
    const recovered = recovering;
    recovering = undefined;
    try { onRecovered?.(recovered); } catch { /* The window works regardless. */ }
  };
  const onUnresponsive = () => {
    if (hang || !live()) return;
    hang = schedule(() => {
      hang = undefined;
      // Still hung: end the renderer; render-process-gone then reloads it.
      if (live()) contents.forcefullyCrashRenderer();
    }, hangMs);
  };
  const onResponsive = () => { cancel(hang); hang = undefined; };
  // Electron passes a details event (url, isMainFrame, isSameDocument); older versions passed them as arguments.
  const onStartNavigation = (event, _url, isInPlace, isMainFrame) => {
    const details = event && typeof event === "object" && "isMainFrame" in event
      ? event : { isMainFrame, isSameDocument: isInPlace };
    if (!loaded || !details.isMainFrame || details.isSameDocument) return;
    loaded = false;
    try { onReplaced?.({ reason: recovering?.reason ?? "reload" }); } catch { /* Settlement is best effort. */ }
  };

  contents.on("render-process-gone", onProcessGone);
  contents.on("did-finish-load", onLoaded);
  contents.on("did-start-navigation", onStartNavigation);
  win.on("unresponsive", onUnresponsive);
  win.on("responsive", onResponsive);
  return {
    get crashes() { return crashes.length; },
    /** Forgets earlier crashes, for when the user chose to reload after a crash loop. */
    reset() { crashes = []; },
    dispose() {
      cancel(hang);
      cancel(pendingReload);
      if (!contents.isDestroyed()) {
        contents.off("render-process-gone", onProcessGone);
        contents.off("did-finish-load", onLoaded);
        contents.off("did-start-navigation", onStartNavigation);
      }
      if (!win.isDestroyed()) {
        win.off("unresponsive", onUnresponsive);
        win.off("responsive", onResponsive);
      }
    },
  };
}

module.exports = { watchRenderer, RENDERER_RECOVERY_DEFAULTS: DEFAULTS };
