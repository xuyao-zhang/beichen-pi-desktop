"use strict";

// A call that finds its scope gone is an expected answer, not a bug: the session changed under it, Pi is
// restarting, or the window is closing. Electron prints "Error occurred in handler for '<channel>'" for every
// handler that rejects, so these answers cross the bridge as a marker instead and the preload (see
// UNAVAILABLE in preload.cjs) rejects them again in the renderer: callers still see the same failure, and the
// main-process log only carries errors that are real.
// Electron prints "Error occurred in handler for '<channel>'" for every IPC handler that rejects. While the
// app is closing, a window can still ask a question after its stores and services were shut down. Nobody is
// left to read the answer, so those calls resolve with nothing instead of logging an error that looks like a bug.

const UNAVAILABLE = "__beichen_unavailable__";
const EXPECTED_CODE = /^[a-z]+(?:_[a-z]+)*_(?:scope_unavailable|scope_changed|unavailable)$/;
const EXPECTED_TEXT = new Set(["应用正在退出", "规则会话已变更", "The current rules session changed", "The current rules project changed", "Pi 引擎正在停止", "Workspace review requires an active full Code session."]);

/** The text of an expected "not available right now" failure, or undefined for any other error. */
function expectedUnavailable(error) {
  const code = String(error?.code ?? "");
  if (EXPECTED_CODE.test(code)) return code;
  const text = String(error?.message ?? "");
  return EXPECTED_CODE.test(text) || EXPECTED_TEXT.has(text) ? text : undefined;
}

function isStoreClosedError(error) {
  const text = String(error?.message ?? error ?? "");
  return error?.code === "ERR_INVALID_STATE" && /database is not open/i.test(text);
}

// `shuttingDown()` is true once the app started to close. A closed store is quiet at any time.
function quietWhenClosing(handler, shuttingDown) {
  const settle = (error) => {
    if (isStoreClosedError(error) || shuttingDown()) return undefined;
    const message = expectedUnavailable(error);
    if (message) return { [UNAVAILABLE]: true, message };
    throw error;
  };
  return function quiet(...args) {
    try {
      const result = handler.apply(this, args);
      return result && typeof result.then === "function" ? result.then(undefined, settle) : result;
    } catch (error) { return settle(error); }
  };
}

// Wraps `ipcMain.handle` once, so every handler registered afterwards (by any module) follows the same rule.
function installQuietShutdown(ipcMain, shuttingDown) {
  if (ipcMain.handle.quietShutdown) return;
  const handle = ipcMain.handle.bind(ipcMain);
  const wrapped = (channel, handler) => handle(channel, quietWhenClosing(handler, shuttingDown));
  wrapped.quietShutdown = true;
  ipcMain.handle = wrapped;
}

module.exports = { UNAVAILABLE, expectedUnavailable, isStoreClosedError, quietWhenClosing, installQuietShutdown };
