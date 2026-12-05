"use strict";

// Global Hotkey Quick-Chat & Always-on-Top Mini Window controller.
//
// - Persists settings in `<userData>/ambient-settings.json` via crash-safe atomic JSON.
// - Registers/unregisters Electron's `globalShortcut` safely, with graceful fallback
//   when the OS or another app has already claimed the accelerator.
// - ALWAYS unregisters every global shortcut and destroys the mini window in `dispose()`.

const path = require("node:path");
const { readState, updateState } = require("../config/atomic-json.cjs");
const { isSameDocumentNavigation } = require("../security.cjs");

const DEFAULT_HOTKEY = "CommandOrControl+Alt+Space";
const MAX_HOTKEY_LENGTH = 64;
const MAX_PROMOTE_TEXT = 32_000;

const ALLOWED_MODIFIERS = new Set([
  "CommandOrControl",
  "CmdOrCtrl",
  "Control",
  "Ctrl",
  "Command",
  "Cmd",
  "Alt",
  "Option",
  "AltGr",
  "Shift",
  "Super",
  "Meta",
]);

const ALLOWED_KEYS = /^(?:[A-Za-z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Tab|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|Plus|Minus|Equal|Comma|Period|Slash|Backslash|Semicolon|Quote|BracketLeft|BracketRight|Backquote)$/;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Validates and normalizes an Electron globalShortcut accelerator string.
 * Requires at least one modifier + a valid key so single typing keys are never hijacked.
 */
function normalizeHotkey(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_HOTKEY_LENGTH || CONTROL_CHARS.test(trimmed)) return null;
  const parts = trimmed.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2 || parts.length > 4) return null;
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1);
  if (!ALLOWED_KEYS.test(key)) return null;
  const seen = new Set();
  const canonicalModifiers = [];
  for (const mod of modifiers) {
    const matched = [...ALLOWED_MODIFIERS].find((m) => m.toLowerCase() === mod.toLowerCase());
    if (!matched) return null;
    const norm = matched === "CmdOrCtrl" ? "CommandOrControl" : matched;
    if (seen.has(norm)) return null;
    seen.add(norm);
    canonicalModifiers.push(norm);
  }
  return [...canonicalModifiers, key.length === 1 ? key.toUpperCase() : key].join("+");
}

function createQuickChatController({
  app,
  BrowserWindow,
  globalShortcut,
  userData,
  preloadPath,
  devServerUrl,
  distIndexPath,
  focusMainWindow,
}) {
  const settingsFile = path.join(userData, "ambient-settings.json");
  let win = null;
  let disposed = false;
  let registeredHotkey = "";
  let lastError = "";
  let readyHooked = false;

  function loadStored() {
    const read = readState(settingsFile);
    const qc = read.value && typeof read.value.quickChat === "object" && read.value.quickChat
      ? read.value.quickChat
      : {};
    const hotkey = normalizeHotkey(qc.hotkey) || DEFAULT_HOTKEY;
    return {
      enabled: qc.enabled === true,
      hotkey,
      alwaysOnTop: qc.alwaysOnTop !== false,
    };
  }

  let state = loadStored();

  function saveStored() {
    try {
      updateState(settingsFile, (current) => ({
        ...current,
        version: 1,
        quickChat: {
          enabled: state.enabled,
          hotkey: state.hotkey,
          alwaysOnTop: state.alwaysOnTop,
        },
      }));
    } catch {
      // Persistence failure never crashes desktop startup or settings toggle.
    }
  }

  function unregisterCurrent() {
    if (!registeredHotkey || !globalShortcut) {
      registeredHotkey = "";
      return;
    }
    try {
      if (typeof globalShortcut.unregister === "function") {
        globalShortcut.unregister(registeredHotkey);
      }
    } catch {
      // Ignore shutdown / already-unregistered errors.
    }
    registeredHotkey = "";
  }

  function syncShortcut() {
    if (disposed) {
      unregisterCurrent();
      return;
    }
    unregisterCurrent();
    lastError = "";
    if (!state.enabled) return;
    if (!globalShortcut || typeof globalShortcut.register !== "function") {
      lastError = "global_shortcut_unavailable";
      return;
    }
    if (app && typeof app.isReady === "function" && !app.isReady()) {
      if (!readyHooked && typeof app.whenReady === "function") {
        readyHooked = true;
        app.whenReady().then(() => {
          readyHooked = false;
          if (!disposed) syncShortcut();
        }).catch(() => {
          readyHooked = false;
        });
      }
      return;
    }
    try {
      const ok = globalShortcut.register(state.hotkey, () => {
        if (!disposed) toggle();
      });
      if (ok) {
        registeredHotkey = state.hotkey;
        lastError = "";
      } else {
        registeredHotkey = "";
        lastError = "hotkey_already_claimed";
      }
    } catch (error) {
      registeredHotkey = "";
      lastError = error?.message || "hotkey_registration_failed";
    }
  }

  function isOpen() {
    return Boolean(win && !win.isDestroyed() && win.isVisible());
  }

  function ensureWindow() {
    if (disposed || !BrowserWindow) return null;
    if (win && !win.isDestroyed()) return win;

    const created = new BrowserWindow({
      width: 540,
      height: 360,
      minWidth: 420,
      minHeight: 260,
      frame: false,
      resizable: true,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      show: false,
      alwaysOnTop: state.alwaysOnTop,
      title: "北辰 Pi · Quick Chat",
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: Boolean(app && !app.isPackaged),
      },
    });

    created.on("closed", () => {
      if (win === created) win = null;
    });

    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    created.webContents.on?.("will-navigate", (event, url) => {
      const currentUrl = typeof created.webContents.getURL === "function" ? created.webContents.getURL() : "";
      if (currentUrl && isSameDocumentNavigation(currentUrl, url)) return;
      event.preventDefault();
    });

    const loadQuickChat = () => {
      if (created.isDestroyed?.()) return;
      if (devServerUrl) {
        const sep = devServerUrl.includes("?") ? "&" : "?";
        void Promise.resolve(created.loadURL(`${devServerUrl}${sep}mode=quick-chat`)).catch(() => undefined);
      } else if (distIndexPath) {
        void Promise.resolve(created.loadFile(distIndexPath, { query: { mode: "quick-chat" } })).catch(() => undefined);
      }
    };
    if (typeof created.loadURL === "function") {
      void Promise.resolve(created.loadURL("about:blank")).then(loadQuickChat, loadQuickChat);
    } else {
      loadQuickChat();
    }

    win = created;
    return created;
  }

  function openWindow() {
    if (disposed) return { open: false };
    const target = ensureWindow();
    if (!target) return { open: false };
    try {
      target.setAlwaysOnTop(state.alwaysOnTop, "floating");
    } catch {
      try { target.setAlwaysOnTop(state.alwaysOnTop); } catch { /* noop */ }
    }
    if (!target.isVisible()) target.show();
    target.focus();
    return { open: true };
  }

  function hideWindow() {
    if (win && !win.isDestroyed()) {
      try { win.hide(); } catch { /* noop */ }
    }
    return { open: false };
  }

  function toggle() {
    if (disposed) return { open: false };
    if (isOpen()) return hideWindow();
    return openWindow();
  }

  function status() {
    return {
      enabled: state.enabled,
      hotkey: state.hotkey,
      alwaysOnTop: state.alwaysOnTop,
      open: isOpen(),
      registered: Boolean(registeredHotkey),
      ...(lastError ? { error: lastError } : {}),
    };
  }

  function configure(patch) {
    if (disposed) return status();
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      return status();
    }
    let changed = false;
    if (typeof patch.enabled === "boolean" && patch.enabled !== state.enabled) {
      state.enabled = patch.enabled;
      changed = true;
    }
    if (typeof patch.alwaysOnTop === "boolean" && patch.alwaysOnTop !== state.alwaysOnTop) {
      state.alwaysOnTop = patch.alwaysOnTop;
      changed = true;
      if (win && !win.isDestroyed()) {
        try { win.setAlwaysOnTop(state.alwaysOnTop, "floating"); } catch {
          try { win.setAlwaysOnTop(state.alwaysOnTop); } catch { /* noop */ }
        }
      }
    }
    if (typeof patch.hotkey === "string") {
      const normalized = normalizeHotkey(patch.hotkey);
      if (!normalized) {
        lastError = "invalid_hotkey";
        return status();
      }
      if (normalized !== state.hotkey) {
        state.hotkey = normalized;
        changed = true;
      }
    }
    if (changed || (state.enabled && !registeredHotkey)) {
      saveStored();
      syncShortcut();
    }
    return status();
  }

  function promote(input) {
    if (disposed) return { ok: false };
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return { ok: false };
    }
    const prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, MAX_PROMOTE_TEXT) : "";
    const reply = typeof input.reply === "string" ? input.reply.trim().slice(0, MAX_PROMOTE_TEXT) : undefined;
    if (!prompt) return { ok: false };

    const record = typeof focusMainWindow === "function" ? focusMainWindow() : undefined;
    const targetWindow = record?.window || record;
    if (!targetWindow || targetWindow.isDestroyed?.() || !targetWindow.webContents) {
      return { ok: false };
    }

    const payload = reply ? { prompt, reply } : { prompt };
    try {
      targetWindow.webContents.send("ambient:quick-chat-promote-event", payload);
      hideWindow();
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  function dispose() {
    disposed = true;
    unregisterCurrent();
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch { /* noop */ }
    }
    win = null;
  }

  // Register on startup if already enabled in ambient-settings.json.
  if (state.enabled) {
    syncShortcut();
  }

  return Object.freeze({
    status,
    configure,
    toggle,
    open: openWindow,
    hide: hideWindow,
    promote,
    dispose,
    getWindow: () => win,
  });
}

module.exports = {
  DEFAULT_HOTKEY,
  normalizeHotkey,
  createQuickChatController,
};
