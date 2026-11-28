"use strict";

// Operating-system notifications for sessions that need the user while their
// window is not in front: a run waiting for an approval or answer, a run that
// finished and a run that failed. Each category can be turned off in Settings.
// Clicking a notification brings the session's window back; a waiting run also
// flashes the taskbar button until the window is focused.

const KINDS = ["finished", "waiting", "failed"];
const ACTIVE = new Set(["queued", "running", "awaiting_input"]);

const TEXT = {
  en: { finished: "Session finished", waiting: "Waiting for your approval or answer", failed: "Session failed" },
  zh: { finished: "会话已完成", waiting: "等待你的批准或回答", failed: "会话运行失败" },
};

let factory = (options) => new (require("electron").Notification)(options);
let supported = () => require("electron").Notification.isSupported();

/** Tests replace the native notification; production never calls this. */
function setNotificationFactory(next, isSupported = () => true) {
  factory = next;
  supported = isSupported;
}

function normalizePrefs(value) {
  const input = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return Object.fromEntries(KINDS.map((kind) => [kind, input[kind] !== false]));
}

/** The notification a task's state change calls for, if any. */
function transitionKind(before, after) {
  if (!before || before === after) return undefined;
  if (after === "awaiting_input" && (before === "queued" || before === "running")) return "waiting";
  if (!ACTIVE.has(before)) return undefined;
  if (after === "completed") return "finished";
  if (after === "failed") return "failed";
  return undefined;
}

function createSessionNotifier({ prefs, ownerWindow, locale, log = () => {} }) {
  const states = new Map();
  let primed = false;

  async function show(kind, task) {
    const win = ownerWindow(task.sessionId);
    if (win && !win.isDestroyed() && win.isFocused()) return;
    const language = await Promise.resolve(locale(win)).catch(() => "zh");
    const text = TEXT[language === "en" ? "en" : "zh"];
    const notification = factory({ title: text[kind], body: String(task.title || "").slice(0, 160), silent: kind === "finished" });
    notification.on?.("click", () => {
      if (!win || win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
    notification.show();
    if (kind === "waiting" && win && !win.isDestroyed()) {
      win.flashFrame(true);
      win.once("focus", () => { if (!win.isDestroyed()) win.flashFrame(false); });
    }
  }

  return {
    /** Feeds the current task list; the first call only records the baseline. */
    observe(tasks) {
      if (!supported()) return;
      const enabled = normalizePrefs(prefs());
      for (const task of tasks) {
        if (!task?.sessionId) continue;
        // A run that starts after the baseline counts as active before its first observed state,
        // so a quick failure or an immediate approval request is not missed between two observations.
        const before = states.get(task.sessionId) ?? (primed ? "running" : undefined);
        states.set(task.sessionId, task.state);
        if (!primed) continue;
        const kind = transitionKind(before, task.state);
        if (!kind || !enabled[kind]) continue;
        void show(kind, task).catch((error) => log("notification-failed", { message: error instanceof Error ? error.message : String(error) }));
      }
      primed = true;
    },
  };
}

function registerNotificationIpc(ipcMain, { read, write }) {
  ipcMain.handle("notifications:get", () => normalizePrefs(read()));
  ipcMain.handle("notifications:set", (_event, input) => {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !KINDS.includes(key)) ||
      Object.values(input).some((value) => typeof value !== "boolean")) throw new Error("notification_preferences_invalid");
    const next = { ...normalizePrefs(read()), ...input };
    write(next);
    return next;
  });
}

module.exports = { createSessionNotifier, normalizePrefs, registerNotificationIpc, setNotificationFactory, transitionKind };
