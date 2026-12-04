import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createShutdown, flushSessionStorage } = require("../electron/app/shutdown.cjs");

function fakeTimers() {
  const pending = [];
  return {
    setTimeout(fn, ms) {
      const timer = { fn, ms, cleared: false, unref() {} };
      pending.push(timer);
      return timer;
    },
    clearTimeout(timer) {
      if (timer) timer.cleared = true;
    },
    setImmediate(fn) {
      return setImmediate(fn);
    },
    flush() {
      const copy = pending.splice(0);
      for (const timer of copy) {
        if (!timer.cleared) timer.fn();
      }
    },
  };
}

test("flushSessionStorage runs inside appShutdown release phase before drain and quit", async () => {
  const events = [];
  const timers = fakeTimers();
  let resolveCookies;
  const cookiesPromise = new Promise((resolve) => { resolveCookies = resolve; });

  const mockSession = {
    flushStorageData() {
      events.push("flushStorageData");
    },
    cookies: {
      flushStore() {
        events.push("cookies:start");
        return cookiesPromise.then(() => { events.push("cookies:done"); });
      },
    },
  };

  const shutdown = createShutdown({
    timers,
    fence: [{ name: "fence", run: () => events.push("fence") }],
    settle: () => [{ name: "backend", run: async () => { events.push("settle:backend"); } }],
    release: [
      { name: "workbench store", run: () => events.push("release:store") },
      { name: "session storage", run: () => flushSessionStorage(mockSession, { settleMs: 120, timers }) },
    ],
    quit: () => events.push("quit"),
  });

  const done = shutdown.start();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  // Storage flush started in release, waiting for cookies flush before quit.
  assert.deepEqual(events, ["fence", "settle:backend", "release:store", "flushStorageData", "cookies:start"]);

  resolveCookies();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["fence", "settle:backend", "release:store", "flushStorageData", "cookies:start", "cookies:done"]);
  assert.equal(events.includes("quit"), false, "quit must wait for bounded storage settle timer");

  timers.flush();
  await done;
  assert.deepEqual(events, ["fence", "settle:backend", "release:store", "flushStorageData", "cookies:start", "cookies:done", "quit"]);
});

test("flushSessionStorage errors are logged in release phase without blocking quit", async () => {
  const events = [];
  const logs = [];
  const timers = fakeTimers();
  const brokenSession = {
    flushStorageData() {
      throw new Error("storage partition closed");
    },
  };

  const shutdown = createShutdown({
    timers,
    log: (msg) => logs.push(msg),
    release: [
      { name: "session storage", run: () => flushSessionStorage(brokenSession, { settleMs: 0, timers }) },
    ],
    quit: () => events.push("quit"),
  });

  await shutdown.start();
  assert.deepEqual(events, ["quit"]);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /session storage failed: storage partition closed/);
});

test("electron/main.cjs wires flushSessionStorage into appShutdown release phase and exposes restoreLastSession IPC", () => {
  const mainSource = fs.readFileSync(path.resolve("electron", "main.cjs"), "utf8");
  const preloadSource = fs.readFileSync(path.resolve("electron", "preload.cjs"), "utf8");

  // Confirm flushSessionStorage is in appShutdown release phase, not fire-and-forget in will-quit.
  const releaseBlock = mainSource.slice(mainSource.indexOf("release: ["), mainSource.indexOf("quit: () =>"));
  assert.match(releaseBlock, /flushSessionStorage\(session\.defaultSession\)/, "release phase flushes session storage");

  const willQuitBlock = mainSource.slice(mainSource.indexOf('app.on("will-quit"'));
  assert.doesNotMatch(willQuitBlock, /flushStorageData/, "will-quit must not call fire-and-forget flushStorageData");

  // Confirm restoreLastSession default + IPC + preload exposure (both direct and app namespace for Contract B).
  assert.match(mainSource, /restoreLastSession:\s*read\.value\?\.restoreLastSession !== false/);
  assert.match(mainSource, /ipcMain\.handle\("app:set-restore-last-session"/);
  assert.match(preloadSource, /setRestoreLastSession:\s*\(enabled\)\s*=>\s*invoke\("app:set-restore-last-session",\s*enabled\)/);
  assert.match(preloadSource, /app:\s*Object\.freeze\(\{\s*setRestoreLastSession:/);
});
