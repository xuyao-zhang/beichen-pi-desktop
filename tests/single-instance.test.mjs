import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { claimSingleInstance } = require("../electron/single-instance.cjs");
const { parseForkArgs } = require("../electron/workbench/workspace-bridge.cjs");

function fakeApp(locked) {
  const app = new EventEmitter();
  app.requested = [];
  app.requestSingleInstanceLock = (data) => { app.requested.push(data); return locked; };
  return app;
}

function fakeWindow({ minimized = false, visible = true, focused = false } = {}) {
  const win = { minimized, visible, focused, destroyed: false, calls: [] };
  Object.assign(win, {
    isDestroyed: () => win.destroyed, isMinimized: () => win.minimized, isVisible: () => win.visible, isFocused: () => win.focused,
    restore() { win.minimized = false; win.calls.push("restore"); }, show() { win.visible = true; win.calls.push("show"); },
    focus() { win.calls.push("focus"); },
  });
  return win;
}

const SESSION = "01a22332-3114-7fe4-b9b6-1f6a5ce423c5";

test("a second launch reveals the most recent window, or opens one when none is left", () => {
  const app = fakeApp(true);
  const windows = [fakeWindow(), fakeWindow({ minimized: true })];
  let created = 0;
  assert.equal(claimSingleInstance(app, { parseForkArgs, getWindows: () => windows, createWindow: () => { created++; }, onFork() {}, argv: ["electron", "."] }), true);
  assert.deepEqual(app.requested, [{ argv: ["electron", "."] }]);
  app.emit("second-instance", {}, ["electron.exe"], "C:\\", { argv: ["electron.exe"] });
  assert.deepEqual(windows[1].calls, ["restore", "focus"], "the most recent window comes back");
  windows[0].focused = true;
  app.emit("second-instance", {}, [], "C:\\", undefined);
  assert.deepEqual(windows[0].calls, ["focus"], "a focused window wins");
  for (const win of windows) win.destroyed = true;
  app.emit("second-instance", {}, [], "C:\\", {});
  assert.equal(created, 1);
});

test("a fork launch is handed to the running instance from the exact argv", async () => {
  const app = fakeApp(true);
  const forks = [];
  claimSingleInstance(app, { parseForkArgs, getWindows: () => [], createWindow() { throw new Error("no plain window"); }, onFork: (fork) => { forks.push(fork); } });
  // Chromium can move switches ahead of positional values; the additional data keeps the pair intact.
  app.emit("second-instance", {}, ["electron.exe", "--fork-session", "--fork-entry", SESSION, "entry-1"], "C:\\",
    { argv: ["electron.exe", "--fork-session", SESSION, "--fork-entry", "entry-1"] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(forks, [{ sessionId: SESSION, entryId: "entry-1", useWorktree: false }]);
});

test("an invalid fork request is logged and falls back to revealing a window; a lost lock reports false", () => {
  const logs = [];
  const app = fakeApp(true);
  const win = fakeWindow({ visible: false });
  claimSingleInstance(app, { parseForkArgs, getWindows: () => [win], createWindow() {}, onFork() { throw new Error("unreachable"); },
    log: (event) => logs.push(event) });
  app.emit("second-instance", {}, [], "C:\\", { argv: ["electron.exe", "--fork-session", "not-a-session"] });
  assert.deepEqual(logs, ["second-instance-invalid"]);
  assert.deepEqual(win.calls, ["show", "focus"]);
  const other = fakeApp(false);
  assert.equal(claimSingleInstance(other, { parseForkArgs, getWindows: () => [], createWindow() {}, onFork() {} }), false);
  assert.equal(other.listenerCount("second-instance"), 0);
});
