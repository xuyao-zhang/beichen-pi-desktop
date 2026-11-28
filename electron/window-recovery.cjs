"use strict";

// Renderer crash recovery for workbench windows.
//
// When a window's renderer process dies (crash, OOM, killed) the window is
// reloaded; the main-process window record, its Pi child and the native session
// survive, so the reloaded renderer bootstraps back into the same session. A
// renderer that keeps dying is not reloaded forever: after `limit` crashes
// inside `windowMs` the user chooses between reloading again and closing the
// window. A hung renderer is only logged; Chromium's own "unresponsive" signal
// clears when the page recovers.

const RELOAD_DELAY_MS = 250;

function createCrashLoopBreaker({ limit = 3, windowMs = 60_000, now = Date.now } = {}) {
  const crashes = [];
  return {
    /** Records one crash and says whether an automatic reload is still allowed. */
    record() {
      const at = now();
      crashes.push(at);
      while (crashes.length && at - crashes[0] > windowMs) crashes.shift();
      return crashes.length <= limit;
    },
    reset() { crashes.length = 0; },
    get count() { return crashes.length; },
  };
}

function attachRendererRecovery(win, {
  log = () => {}, confirmReload, limit, windowMs, now, schedule = (callback, ms) => setTimeout(callback, ms),
} = {}) {
  const contents = win.webContents;
  const breaker = createCrashLoopBreaker({ limit, windowMs, now });
  const reload = () => {
    if (!win.isDestroyed() && !contents.isDestroyed()) contents.reload();
  };
  contents.on("render-process-gone", (_event, details = {}) => {
    const reason = details.reason ?? "unknown";
    if (reason === "clean-exit" || win.isDestroyed()) return;
    log("renderer-gone", { reason, exitCode: details.exitCode });
    if (breaker.record()) {
      schedule(reload, RELOAD_DELAY_MS);
      return;
    }
    log("renderer-crash-loop", { crashes: breaker.count });
    if (!confirmReload) return;
    Promise.resolve(confirmReload(win, { reason, crashes: breaker.count })).then((again) => {
      if (!again) {
        if (!win.isDestroyed()) win.close();
        return;
      }
      breaker.reset();
      reload();
    }, () => {});
  });
  win.on("unresponsive", () => log("renderer-unresponsive", {}));
  win.on("responsive", () => log("renderer-responsive", {}));
  return breaker;
}

/** A bilingual native prompt shown once a window's renderer keeps crashing. */
function crashLoopPrompt(dialog) {
  return async (win) => {
    const { response } = await dialog.showMessageBox(win, {
      type: "error",
      buttons: ["重新加载 · Reload", "关闭窗口 · Close window"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      title: "北辰 Pi",
      message: "此窗口的界面进程多次异常退出。\nThis window's interface process stopped repeatedly.",
      detail: "会话与 Pi 引擎仍在运行，重新加载不会丢失已保存的对话。\nThe session and its Pi engine are still running; reloading keeps the saved conversation.",
    });
    return response === 0;
  };
}

module.exports = { attachRendererRecovery, createCrashLoopBreaker, crashLoopPrompt };
