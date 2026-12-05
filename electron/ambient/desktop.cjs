"use strict";

// Wave 3 Ambient Desktop domain registrar (`electron/ambient/desktop.cjs`).
//
// Loaded optionally by `electron/wave3-registry.cjs`:
//   installAmbientDesktopDomain(ctx) -> { handleDeepLink(url), toggleQuickChat(), dispose() }
//
// Wires frozen Contract W3-C (`ambient:*` IPC channels):
//   - ambient:editors
//   - ambient:open-editor
//   - ambient:quick-chat-status
//   - ambient:quick-chat-config
//   - ambient:quick-chat-toggle
//   - ambient:quick-chat-promote
//   + pushes `ambient:quick-chat-promote-event` and `ambient:deep-link` to the main window.

const { parseBeichenDeepLink, registerProtocolClient } = require("./deep-links.cjs");
const { detectExternalEditors, openInExternalEditor } = require("./external-editors.cjs");
const { createQuickChatController } = require("./quick-chat.cjs");

const IPC_CHANNELS = [
  "ambient:editors",
  "ambient:open-editor",
  "ambient:quick-chat-status",
  "ambient:quick-chat-config",
  "ambient:quick-chat-toggle",
  "ambient:quick-chat-promote",
];

function installAmbientDesktopDomain(ctx) {
  const {
    app,
    BrowserWindow,
    globalShortcut,
    ipcMain,
    userData,
    recordForEvent,
    windows,
    preloadPath,
    devServerUrl,
    distIndexPath,
    focusMainWindow,
  } = ctx;

  let disposed = false;
  const pendingDeepLinks = [];
  const hookedWindows = new WeakSet();

  registerProtocolClient(app);

  const quickChat = createQuickChatController({
    app,
    BrowserWindow,
    globalShortcut,
    userData,
    preloadPath,
    devServerUrl,
    distIndexPath,
    focusMainWindow,
  });

  function resolveMainWindowRecord() {
    if (typeof focusMainWindow === "function") {
      const focused = focusMainWindow();
      if (focused) return focused;
    }
    if (windows && typeof windows.values === "function") {
      const open = [...windows.values()].filter((r) => !r.closed && r.window && !r.window.isDestroyed());
      if (open.length) return open[open.length - 1];
    }
    return undefined;
  }

  function isPrimingUrl(webContents) {
    if (!webContents || typeof webContents.getURL !== "function") return false;
    const url = webContents.getURL();
    return !url || url === "about:blank";
  }

  function flushPendingDeepLinks(targetWindow) {
    if (disposed || !targetWindow || targetWindow.isDestroyed?.()) return;
    if (targetWindow.webContents.isLoading?.() || isPrimingUrl(targetWindow.webContents)) return;
    while (pendingDeepLinks.length > 0) {
      const next = pendingDeepLinks.shift();
      try {
        targetWindow.webContents.send("ambient:deep-link", next);
      } catch {
        break;
      }
    }
  }

  function attachWindowFlush(targetWindow) {
    if (!targetWindow || targetWindow.isDestroyed?.() || hookedWindows.has(targetWindow)) return;
    const wc = targetWindow.webContents;
    if (!wc) return;
    hookedWindows.add(targetWindow);
    const detach = () => {
      if (typeof wc.removeListener === "function") wc.removeListener("did-finish-load", listener);
      else if (typeof wc.off === "function") wc.off("did-finish-load", listener);
    };
    const listener = () => {
      if (disposed || targetWindow.isDestroyed?.()) {
        detach();
        return;
      }
      if (isPrimingUrl(wc)) return;
      detach();
      // Allow React's useAmbientListeners effect one tick to mount before flushing cold-start deep links.
      const timer = setTimeout(() => {
        if (!disposed) flushPendingDeepLinks(targetWindow);
      }, 150);
      if (typeof timer.unref === "function") timer.unref();
    };
    if (typeof wc.on === "function") wc.on("did-finish-load", listener);
    else wc.once?.("did-finish-load", listener);
  }

  function deliverDeepLink(parsed) {
    const record = resolveMainWindowRecord();
    const targetWindow = record?.window || record;
    if (!targetWindow || targetWindow.isDestroyed?.() || !targetWindow.webContents) {
      pendingDeepLinks.push(parsed);
      return true;
    }
    if (targetWindow.webContents.isLoading?.() || isPrimingUrl(targetWindow.webContents)) {
      pendingDeepLinks.push(parsed);
      attachWindowFlush(targetWindow);
      return true;
    }
    try {
      targetWindow.webContents.send("ambient:deep-link", parsed);
      return true;
    } catch {
      return false;
    }
  }

  function handleDeepLink(rawUrl) {
    if (disposed) return false;
    const parsed = parseBeichenDeepLink(rawUrl);
    if (!parsed) return false;
    return deliverDeepLink(parsed);
  }

  const onBrowserWindowCreated = (_event, browserWindow) => {
    if (disposed || pendingDeepLinks.length === 0) return;
    // Do not flush deep links into the Quick-Chat mini window.
    if (quickChat.getWindow && quickChat.getWindow() === browserWindow) return;
    attachWindowFlush(browserWindow);
  };
  if (app && typeof app.on === "function") {
    app.on("browser-window-created", onBrowserWindowCreated);
  }

  if (ipcMain && typeof ipcMain.handle === "function") {
    ipcMain.handle("ambient:editors", async () => {
      return detectExternalEditors();
    });

    ipcMain.handle("ambient:open-editor", async (event, input) => {
      let workspaceRoot;
      try {
        const record = typeof recordForEvent === "function" ? recordForEvent(event) : undefined;
        if (typeof record?.config?.cwd === "string" && record.config.cwd) {
          workspaceRoot = record.config.cwd;
        }
      } catch {
        // Fallback when called from a context without a window record.
      }
      return openInExternalEditor(input, { workspaceRoot });
    });

    ipcMain.handle("ambient:quick-chat-status", async () => {
      return quickChat.status();
    });

    ipcMain.handle("ambient:quick-chat-config", async (_event, patch) => {
      return quickChat.configure(patch);
    });

    ipcMain.handle("ambient:quick-chat-toggle", async () => {
      return quickChat.toggle();
    });

    ipcMain.handle("ambient:quick-chat-promote", async (_event, input) => {
      return quickChat.promote(input);
    });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    pendingDeepLinks.length = 0;
    if (app && typeof app.removeListener === "function") {
      app.removeListener("browser-window-created", onBrowserWindowCreated);
    }
    if (ipcMain && typeof ipcMain.removeHandler === "function") {
      for (const channel of IPC_CHANNELS) {
        try { ipcMain.removeHandler(channel); } catch { /* noop */ }
      }
    }
    quickChat.dispose();
  }

  return Object.freeze({
    handleDeepLink,
    toggleQuickChat: () => quickChat.toggle(),
    quickChat,
    dispose,
  });
}

module.exports = {
  installAmbientDesktopDomain,
};
