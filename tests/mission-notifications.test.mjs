import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import test from "node:test";

// P1: Mission notifications while the project's window is in the background.
const require = createRequire(import.meta.url);
const { createMissionNotifier, missionOutcome, setMissionNotificationFactory } = require("../electron/orchestration/mission-notifications.cjs");

function fakeWindow(focused = false) {
  const win = new EventEmitter();
  Object.assign(win, { focused, minimized: true, flashes: [], calls: [],
    isDestroyed: () => false, isFocused: () => win.focused, isMinimized: () => win.minimized,
    restore() { win.minimized = false; win.calls.push("restore"); }, show() { win.calls.push("show"); }, focus() { win.calls.push("focus"); },
    flashFrame(value) { win.flashes.push(value); } });
  return win;
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const plan = (id, cwd, ...states) => ({ id, title: "Mission " + id, cwd, tasks: states.map((state, index) => ({ id: id + "-" + index, title: "Task " + index, state })) });

test("a Mission's outcome is active until every task settles, then completed, failed or cancelled", () => {
  assert.equal(missionOutcome([]), undefined);
  assert.equal(missionOutcome([{ state: "completed" }, { state: "running" }]), "active");
  assert.equal(missionOutcome([{ state: "completed" }, null]), "active", "a task not yet enqueued keeps it active");
  assert.equal(missionOutcome([{ state: "completed" }, { state: "completed" }]), "completed");
  assert.equal(missionOutcome([{ state: "completed" }, { state: "blocked" }]), "failed");
  assert.equal(missionOutcome([{ state: "interrupted" }]), "failed");
  assert.equal(missionOutcome([{ state: "cancelled" }, { state: "completed" }]), "cancelled");
});

test("background Missions notify on a waiting task and on their outcome, after a baseline, honouring the toggles", async () => {
  const shown = [];
  setMissionNotificationFactory((options) => {
    const notification = new EventEmitter();
    notification.show = () => shown.push(options);
    return notification;
  });
  const background = fakeWindow(false);
  const front = fakeWindow(true);
  let prefs = {};
  const notifier = createMissionNotifier({ prefs: () => prefs, windowFor: (cwd) => cwd === "C:\\front" ? front : background,
    locale: (win) => win === background ? "en" : "zh" });
  // The baseline (as after an app restart) never notifies, even for settled Missions.
  notifier.observe([plan("old", "C:\\back", "completed"), plan("a", "C:\\back", "running", "queued")]);
  await settle();
  assert.deepEqual(shown, []);
  notifier.observe([plan("old", "C:\\back", "completed"), plan("a", "C:\\back", "awaiting_input", "queued")]);
  await settle();
  assert.deepEqual(shown.map(({ title, body, silent }) => [title, body, silent]),
    [["A Mission task is waiting for your decision", "Mission a · Task 0", false]]);
  assert.deepEqual(background.flashes, [true]);
  background.emit("focus");
  assert.deepEqual(background.flashes, [true, false]);
  notifier.observe([plan("a", "C:\\back", "awaiting_input", "running")]);
  notifier.observe([plan("a", "C:\\back", "completed", "completed")]);
  await settle();
  assert.deepEqual(shown.at(-1), { title: "Mission finished", body: "Mission a", silent: true });
  // A notification click brings the project's window back.
  assert.equal(shown.length, 2);
  // A failed Mission notifies; a cancelled one is the owner's own action and does not.
  notifier.observe([plan("b", "C:\\back", "running"), plan("c", "C:\\back", "running")]);
  notifier.observe([plan("b", "C:\\back", "failed"), plan("c", "C:\\back", "cancelled")]);
  await settle();
  assert.deepEqual(shown.slice(2).map(({ title, body }) => [title, body]), [["Mission failed", "Mission b"]]);
  // A focused project window is not interrupted; a turned-off category stays quiet.
  notifier.observe([plan("d", "C:\\front", "running")]);
  notifier.observe([plan("d", "C:\\front", "completed")]);
  prefs = { waiting: false };
  notifier.observe([plan("e", "C:\\back", "running")]);
  notifier.observe([plan("e", "C:\\back", "awaiting_input")]);
  await settle();
  assert.equal(shown.length, 3);
});

test("clicking a Mission notification restores and focuses the project's window", async () => {
  const created = [];
  setMissionNotificationFactory((options) => {
    const notification = new EventEmitter();
    notification.show = () => created.push(notification);
    return notification;
  });
  const win = fakeWindow(false);
  const notifier = createMissionNotifier({ prefs: () => ({}), windowFor: () => win, locale: () => "zh" });
  notifier.observe([plan("z", "C:\\p", "running")]);
  notifier.observe([plan("z", "C:\\p", "failed")]);
  await settle();
  assert.equal(created.length, 1);
  created[0].emit("click");
  assert.deepEqual(win.calls, ["restore", "show", "focus"]);
});
