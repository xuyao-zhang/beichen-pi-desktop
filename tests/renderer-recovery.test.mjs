import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import recovery from "../electron/app/renderer-recovery.cjs";

const { watchRenderer } = recovery;

function fakeWindow() {
  const contents = Object.assign(new EventEmitter(), { reloads: 0, crashes: 0, destroyed: false,
    reload() { this.reloads++; }, forcefullyCrashRenderer() { this.crashes++; }, isDestroyed() { return this.destroyed; } });
  const win = Object.assign(new EventEmitter(), { webContents: contents, destroyed: false, isDestroyed() { return this.destroyed; } });
  return { win, contents };
}

function clockAndTimers() {
  let now = 0;
  const timers = new Map();
  let next = 0;
  return {
    clock: () => now,
    schedule: (fn, ms) => { const id = ++next; timers.set(id, { fn, at: now + ms }); return id; },
    cancel: (id) => { timers.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); }
    },
    pending: () => timers.size,
  };
}

test("a crashed renderer settles orphaned dialogs, reloads into the same window and reports once", () => {
  const { win, contents } = fakeWindow();
  const time = clockAndTimers();
  const events = [];
  const watch = watchRenderer(win, { ...time, onGone: (details) => events.push(["gone", details.reason]),
    onRecovered: (details) => events.push(["recovered", details.reason]) });
  contents.emit("render-process-gone", {}, { reason: "clean-exit", exitCode: 0 });
  time.advance(1000);
  assert.equal(contents.reloads, 0, "a clean exit is not a crash");
  contents.emit("render-process-gone", {}, { reason: "crashed", exitCode: -1 });
  assert.deepEqual(events, [["gone", "crashed"]], "dialogs are settled before the reload");
  assert.equal(contents.reloads, 0);
  time.advance(300);
  assert.equal(contents.reloads, 1);
  contents.emit("did-finish-load");
  contents.emit("did-finish-load");
  assert.deepEqual(events, [["gone", "crashed"], ["recovered", "crashed"]], "recovery is reported once");
  assert.equal(watch.crashes, 1);
  watch.dispose();
  contents.emit("render-process-gone", {}, { reason: "crashed" });
  time.advance(1000);
  assert.equal(contents.reloads, 1, "a disposed watcher does nothing");
});

test("a renderer that stays unresponsive is ended and reloaded; one that recovers in time is left alone", () => {
  const { win, contents } = fakeWindow();
  const time = clockAndTimers();
  watchRenderer(win, { ...time, hangMs: 30_000 });
  win.emit("unresponsive");
  time.advance(20_000);
  win.emit("responsive");
  time.advance(20_000);
  assert.equal(contents.crashes, 0);
  win.emit("unresponsive");
  win.emit("unresponsive");
  time.advance(30_000);
  assert.equal(contents.crashes, 1, "ended once");
  contents.emit("render-process-gone", {}, { reason: "killed" });
  time.advance(300);
  assert.equal(contents.reloads, 1);
});

test("repeated crashes stop automatic reloads and hand the decision to the user", () => {
  const { win, contents } = fakeWindow();
  const time = clockAndTimers();
  const gaveUp = [];
  watchRenderer(win, { ...time, maxCrashes: 3, windowMs: 120_000, onGiveUp: (details) => gaveUp.push(details) });
  for (let index = 0; index < 3; index++) {
    contents.emit("render-process-gone", {}, { reason: "crashed" });
    time.advance(1000);
  }
  assert.equal(contents.reloads, 3);
  contents.emit("render-process-gone", {}, { reason: "oom" });
  time.advance(1000);
  assert.equal(contents.reloads, 3, "no fourth automatic reload");
  assert.deepEqual(gaveUp, [{ crashes: 4, reason: "oom" }]);
  // Crashes far apart do not add up.
  time.advance(200_000);
  contents.emit("render-process-gone", {}, { reason: "crashed" });
  time.advance(1000);
  assert.equal(contents.reloads, 4);
  // A destroyed window is never reloaded.
  win.destroyed = true;
  contents.emit("render-process-gone", {}, { reason: "crashed" });
  time.advance(1000);
  assert.equal(contents.reloads, 4);
});

test("choosing Reload after a crash loop starts a fresh count, so the next crash reloads on its own", () => {
  const { win, contents } = fakeWindow();
  const time = clockAndTimers();
  const gaveUp = [];
  const watch = watchRenderer(win, { ...time, maxCrashes: 3, windowMs: 120_000, onGiveUp: (details) => gaveUp.push(details) });
  for (let index = 0; index < 4; index++) {
    contents.emit("render-process-gone", {}, { reason: "crashed" });
    time.advance(1000);
  }
  assert.equal(gaveUp.length, 1);
  assert.equal(contents.reloads, 3);
  watch.reset();
  assert.equal(watch.crashes, 0);
  contents.emit("render-process-gone", {}, { reason: "crashed" });
  time.advance(1000);
  assert.equal(contents.reloads, 4, "the first crash after Reload reloads without asking");
  assert.equal(gaveUp.length, 1);
});

test("a reload of a loaded page (Ctrl+R) settles the old page's dialogs once; the first load and same-document navigation do not", () => {
  const { win, contents } = fakeWindow();
  const time = clockAndTimers();
  const replaced = [];
  const gone = [];
  watchRenderer(win, { ...time, onReplaced: (details) => replaced.push(details.reason), onGone: (details) => gone.push(details.reason) });
  const navigate = (details) => contents.emit("did-start-navigation", { url: "file:///index.html", ...details });
  navigate({ isMainFrame: true, isSameDocument: false });
  assert.deepEqual(replaced, [], "the first load has nothing to settle");
  contents.emit("did-finish-load");
  navigate({ isMainFrame: true, isSameDocument: true });
  navigate({ isMainFrame: false, isSameDocument: false });
  assert.deepEqual(replaced, [], "hash changes and subframes keep the page");
  navigate({ isMainFrame: true, isSameDocument: false });
  assert.deepEqual(replaced, ["reload"]);
  navigate({ isMainFrame: true, isSameDocument: false });
  assert.deepEqual(replaced, ["reload"], "settled once until the new page has loaded");
  contents.emit("did-finish-load");
  // Older Electron signature: (event, url, isInPlace, isMainFrame).
  contents.emit("did-start-navigation", {}, "file:///index.html", false, true);
  assert.deepEqual(replaced, ["reload", "reload"]);
  contents.emit("did-finish-load");
  // A crash settles through onGone; its own reload does not settle a second time.
  contents.emit("render-process-gone", {}, { reason: "crashed" });
  time.advance(300);
  navigate({ isMainFrame: true, isSameDocument: false });
  assert.deepEqual(gone, ["crashed"]);
  assert.deepEqual(replaced, ["reload", "reload"]);
});
