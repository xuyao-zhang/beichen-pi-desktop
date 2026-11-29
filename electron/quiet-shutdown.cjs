"use strict";

// Electron prints "Error occurred in handler for '<channel>'" for every IPC handler that rejects. While the
// app is closing, a window can still ask a question after its stores and services were shut down. Nobody is
// left to read the answer, so those calls resolve with nothing instead of logging an error that looks like a bug.

function isStoreClosedError(error) {
  const text = String(error?.message ?? error ?? "");
  return error?.code === "ERR_INVALID_STATE" && /database is not open/i.test(text);
}

// `shuttingDown()` is true once the app started to close. A closed store is quiet at any time.
function quietWhenClosing(handler, shuttingDown) {
  const settle = (error) => {
    if (isStoreClosedError(error) || shuttingDown()) return undefined;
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

module.exports = { isStoreClosedError, quietWhenClosing, installQuietShutdown };
