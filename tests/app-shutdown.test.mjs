import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const { createShutdown } = createRequire(import.meta.url)("../electron/app/shutdown.cjs");

// A manual clock, so no test waits on real time: a timer fires when the test says so.
function fakeTimers() {
  const pending = new Set();
  return {
    setTimeout: (fn) => { const timer = { fn, unref() {} }; pending.add(timer); return timer; },
    clearTimeout: (timer) => { pending.delete(timer); },
    setImmediate: (fn) => setImmediate(fn),
    fireAll() { for (const timer of [...pending]) { pending.delete(timer); timer.fn(); } },
    get size() { return pending.size; },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("quit comes last: fence, then every stop, then the releases in order, then the loop turn, then quit", async () => {
  const order = [];
  const timers = fakeTimers();
  const pty = deferred();
  const shutdown = createShutdown({
    timers,
    fence: [{ name: "reject new requests", run: () => order.push("fence:requests") }, { name: "close brokers", run: () => order.push("fence:brokers") }],
    settle: () => [
      { name: "terminal", run: async () => { order.push("settle:terminal:start"); await pty.promise; order.push("settle:terminal:end"); } },
      { name: "backend", run: async () => { order.push("settle:backend"); } },
    ],
    release: [
      { name: "worktree archive", run: async () => { order.push("release:archive"); } },
      { name: "workbench store", run: () => { order.push("release:store"); } },
    ],
    quit: () => order.push("quit"),
  });
  const done = shutdown.start();
  await new Promise((resolve) => setImmediate(resolve));
  // Both stops started together; nothing after them has run while the terminal is still stopping.
  assert.deepEqual(order, ["fence:requests", "fence:brokers", "settle:terminal:start", "settle:backend"]);
  pty.resolve();
  await done;
  assert.deepEqual(order, ["fence:requests", "fence:brokers", "settle:terminal:start", "settle:backend", "settle:terminal:end",
    "release:archive", "release:store", "quit"]);
  assert.equal(timers.size, 0, "every bound timer was cleared once its work finished");
});

test("a stop that never finishes cannot keep the app open: it is named, and the rest goes on", async () => {
  const order = [];
  const log = [];
  const timers = fakeTimers();
  const shutdown = createShutdown({
    timers, log: (message) => log.push(message), timeoutMs: 5_000,
    settle: () => [{ name: "plugin host", run: () => new Promise(() => {}) }, { name: "backend", run: async () => { order.push("backend"); } }],
    release: [{ name: "store", run: () => { order.push("store"); } }],
    quit: () => order.push("quit"),
  });
  const done = shutdown.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["backend"], "the store stays open while a stop is still running");
  timers.fireAll();
  await done;
  assert.deepEqual(order, ["backend", "store", "quit"]);
  assert.deepEqual(log, ["Shutdown: plugin host did not finish within 5000 ms; continuing."]);
});

test("a step that throws or rejects is logged, never skips the steps after it, and quit still happens once", async () => {
  const order = [];
  const log = [];
  const shutdown = createShutdown({
    timers: fakeTimers(), log: (message) => log.push(message),
    fence: [{ name: "fence A", run: () => { throw new Error("broker already closed"); } }, { name: "fence B", run: () => order.push("fence B") }],
    settle: () => [{ name: "watcher", run: async () => { throw new Error("handle is gone"); } }, { name: "pty", run: () => order.push("pty") }],
    release: [{ name: "receipts", run: async () => { throw new Error("locked"); } }, { name: "store", run: () => order.push("store") }],
    quit: () => order.push("quit"),
  });
  await shutdown.start();
  assert.deepEqual(order, ["fence B", "pty", "store", "quit"]);
  assert.deepEqual(log, ["Shutdown: fence A failed: broker already closed", "Shutdown: watcher failed: handle is gone", "Shutdown: receipts failed: locked"]);
});

test("starting twice shares one shutdown: the stops run once and quit is called once", async () => {
  let stops = 0;
  let quits = 0;
  const shutdown = createShutdown({ timers: fakeTimers(), settle: () => { stops++; return []; }, quit: () => { quits++; } });
  assert.equal(shutdown.started, false);
  const first = shutdown.start();
  const second = shutdown.start();
  assert.equal(first, second);
  assert.equal(shutdown.started, true);
  await Promise.all([first, second]);
  assert.deepEqual([stops, quits], [1, 1]);
});

test("the stops are read when shutdown starts, so windows opened later are included", async () => {
  const windows = [];
  const stopped = [];
  const shutdown = createShutdown({
    timers: fakeTimers(),
    settle: () => windows.map((name) => ({ name, run: () => { stopped.push(name); } })),
    quit() {},
  });
  windows.push("window 1", "window 2");
  await shutdown.start();
  assert.deepEqual(stopped, ["window 1", "window 2"]);
});
