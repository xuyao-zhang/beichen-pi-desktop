"use strict";

// r3-missions: operating-system notifications for Missions (and the Workflow
// and delegated runs built on them) while their project's window is not in
// front: a task waiting for the owner's decision, and a Mission whose tasks
// all settled, finished or failed. The same three Settings toggles as session
// notifications apply. The first observation is the baseline, so reopening the
// app does not replay old outcomes. Clicking brings the project's window back;
// a waiting task also flashes its taskbar button until the window is focused.

const { normalizePrefs } = require("../session-notifications.cjs");

const ACTIVE = new Set(["queued", "starting", "running", "awaiting_input", "cancelling"]);
const SETTLED = new Set(["completed", "failed", "cancelled", "blocked", "interrupted"]);
const TEXT = {
  en: { finished: "Mission finished", waiting: "A Mission task is waiting for your decision", failed: "Mission failed" },
  zh: { finished: "任务已完成", waiting: "任务正在等待你的决定", failed: "任务失败" },
};

let factory = (options) => new (require("electron").Notification)(options);
let supported = () => require("electron").Notification.isSupported();

/** Tests replace the native notification; production never calls this. */
function setMissionNotificationFactory(next, isSupported = () => true) {
  factory = next;
  supported = isSupported;
}

/** A Mission's aggregate state: active, completed, failed or cancelled (undefined before any task exists). */
function missionOutcome(tasks) {
  const states = tasks.map((task) => task?.state).filter(Boolean);
  if (!states.length) return undefined;
  if (states.some((state) => ACTIVE.has(state))) return "active";
  if (states.length < tasks.length || !states.every((state) => SETTLED.has(state))) return "active";
  if (states.every((state) => state === "completed")) return "completed";
  if (states.some((state) => state === "failed" || state === "blocked" || state === "interrupted")) return "failed";
  return "cancelled";
}

/**
 * prefs(): the notification toggles; windowFor(cwd): the project's window;
 * locale(win): "en" or "zh".
 */
function createMissionNotifier({ prefs, windowFor, locale, log = () => {} }) {
  const tasks = new Map();
  const missions = new Map();
  let primed = false;

  async function show(kind, mission, task) {
    const win = windowFor(mission.cwd);
    if (win && !win.isDestroyed() && win.isFocused()) return;
    const language = await Promise.resolve(locale(win)).catch(() => "zh");
    const text = TEXT[language === "en" ? "en" : "zh"];
    const body = (task ? mission.title + " · " + task.title : mission.title).slice(0, 160);
    const notification = factory({ title: text[kind], body, silent: kind === "finished" });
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
    /** plans: [{ id, title, cwd, tasks: [{ id, title, state }] }] across projects. */
    observe(plans) {
      if (!supported()) return;
      const enabled = normalizePrefs(prefs());
      const notify = (kind, mission, task) => {
        if (primed && enabled[kind]) void show(kind, mission, task).catch((error) => log("mission-notification-failed", { message: String(error?.message ?? error) }));
      };
      for (const mission of plans) {
        for (const task of mission.tasks) {
          if (!task?.id) continue;
          const before = tasks.get(task.id);
          tasks.set(task.id, task.state);
          if (task.state === "awaiting_input" && before !== undefined && before !== "awaiting_input") notify("waiting", mission, task);
        }
        const outcome = missionOutcome(mission.tasks);
        const before = missions.get(mission.id);
        missions.set(mission.id, outcome);
        if (before === "active" && outcome === "completed") notify("finished", mission);
        if (before === "active" && outcome === "failed") notify("failed", mission);
      }
      primed = true;
    },
  };
}

module.exports = { createMissionNotifier, missionOutcome, setMissionNotificationFactory };
