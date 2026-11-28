import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { createSessionNotifier, normalizePrefs, registerNotificationIpc, setNotificationFactory, transitionKind } = require("../electron/session-notifications.cjs");

function fakeWindow(focused = false) {
  const win = new EventEmitter();
  Object.assign(win, { focused, minimized: true, flashes: [], calls: [],
    isDestroyed: () => false, isFocused: () => win.focused, isMinimized: () => win.minimized,
    restore() { win.minimized = false; win.calls.push("restore"); }, show() { win.calls.push("show"); }, focus() { win.calls.push("focus"); },
    flashFrame(value) { win.flashes.push(value); } });
  return win;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("only real transitions notify, after a baseline, and each category can be turned off", async () => {
  assert.equal(transitionKind(undefined, "completed"), undefined, "an unseen task never notifies");
  assert.equal(transitionKind("running", "awaiting_input"), "waiting");
  assert.equal(transitionKind("queued", "awaiting_input"), "waiting");
  assert.equal(transitionKind("awaiting_input", "completed"), "finished");
  assert.equal(transitionKind("running", "failed"), "failed");
  assert.equal(transitionKind("running", "cancelled"), undefined, "a Stop is the user's own action");
  assert.equal(transitionKind("completed", "failed"), undefined);
  assert.deepEqual(normalizePrefs({ finished: false, extra: 1 }), { finished: false, waiting: true, failed: true });
  assert.deepEqual(normalizePrefs(null), { finished: true, waiting: true, failed: true });

  const shown = [];
  setNotificationFactory((options) => {
    const notification = new EventEmitter();
    notification.show = () => shown.push(options);
    return notification;
  });
  const background = fakeWindow(false);
  const front = fakeWindow(true);
  let prefs = {};
  const notifier = createSessionNotifier({ prefs: () => prefs, ownerWindow: (id) => id === "front" ? front : background,
    locale: async (win) => win === background ? "en" : "zh" });
  notifier.observe([{ sessionId: "a", state: "running", title: "Refactor A" }, { sessionId: "front", state: "running", title: "Front" }]);
  assert.equal(shown.length, 0, "the first list is a baseline");
  notifier.observe([{ sessionId: "a", state: "awaiting_input", title: "Refactor A" }, { sessionId: "front", state: "completed", title: "Front" }]);
  await settle();
  assert.deepEqual(shown.map(({ title, body }) => [title, body]), [["Waiting for your approval or answer", "Refactor A"]],
    "a focused window is not notified");
  assert.deepEqual(background.flashes, [true]);
  background.emit("focus");
  assert.deepEqual(background.flashes, [true, false], "focusing the window stops the flash");
  prefs = { finished: false };
  notifier.observe([{ sessionId: "a", state: "completed", title: "Refactor A" }, { sessionId: "front", state: "completed" }]);
  await settle();
  assert.equal(shown.length, 1, "finished notifications are off");
  notifier.observe([{ sessionId: "a", state: "running", title: "Refactor A" }]);
  notifier.observe([{ sessionId: "a", state: "failed", title: "Refactor A" }, { state: "failed" }]);
  await settle();
  assert.deepEqual(shown.at(-1), { title: "Session failed", body: "Refactor A", silent: false });
  // A run that started and failed between two observations still notifies.
  notifier.observe([{ sessionId: "late", state: "failed", title: "Late run" }]);
  await settle();
  assert.deepEqual(shown.at(-1), { title: "Session failed", body: "Late run", silent: false });
});

test("clicking a notification brings its window back", async () => {
  let notification;
  setNotificationFactory((options) => {
    notification = new EventEmitter();
    notification.show = () => {};
    return notification;
  });
  const win = fakeWindow(false);
  const notifier = createSessionNotifier({ prefs: () => ({}), ownerWindow: () => win, locale: async () => "zh" });
  notifier.observe([{ sessionId: "s", state: "running", title: "会话" }]);
  notifier.observe([{ sessionId: "s", state: "completed", title: "会话" }]);
  await settle();
  notification.emit("click");
  assert.deepEqual(win.calls, ["restore", "show", "focus"]);
  setNotificationFactory(() => { throw new Error("unsupported"); }, () => false);
  notifier.observe([{ sessionId: "s", state: "failed" }]);
});

test("the preference IPC accepts only the three booleans and merges them", async () => {
  const handlers = new Map();
  let stored = { waiting: false };
  registerNotificationIpc({ handle: (channel, handler) => handlers.set(channel, handler) }, { read: () => stored, write: (next) => { stored = next; } });
  assert.deepEqual(await handlers.get("notifications:get")(), { finished: true, waiting: false, failed: true });
  assert.deepEqual(await handlers.get("notifications:set")({}, { finished: false }), { finished: false, waiting: false, failed: true });
  assert.deepEqual(stored, { finished: false, waiting: false, failed: true });
  for (const bad of [null, [], { finished: "no" }, { other: true }]) {
    assert.throws(() => handlers.get("notifications:set")({}, bad), /notification_preferences_invalid/);
  }
});
