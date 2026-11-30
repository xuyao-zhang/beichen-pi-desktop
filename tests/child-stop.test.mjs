import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createRequire } from "node:module";

const { stopChild } = createRequire(import.meta.url)("../electron/app/child-stop.cjs");

function fakeTimers() {
  const pending = new Set();
  return {
    setTimeout: (fn) => { const timer = { fn }; pending.add(timer); return timer; },
    clearTimeout: (timer) => { pending.delete(timer); },
    fire() { for (const timer of [...pending]) { pending.delete(timer); timer.fn(); } },
    get size() { return pending.size; },
  };
}

// A child whose pipes close only when the test lets libuv "finish" them, like a flush still queued on the thread pool.
function fakeChild() {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.killed = [];
  const pipe = (name) => ({ name, destroyed: false, ended: false, end() { this.ended = true; }, destroy() { this.destroyRequested = true; } });
  child.stdin = pipe("stdin");
  child.stdout = pipe("stdout");
  child.stderr = pipe("stderr");
  child.kill = (signal) => { child.killed.push(signal); };
  child.exit = (code = 0) => { child.exitCode = code; child.emit("exit", code, null); };
  child.closePipes = () => { for (const p of [child.stdin, child.stdout, child.stderr]) p.destroyed = true; child.emit("close", child.exitCode, null); };
  return child;
}

const settled = (promise) => { let value = "pending"; promise.then(() => { value = "settled"; }); return new Promise((resolve) => setImmediate(() => resolve(value))); };

test("the stop is not done at 'exit': it waits for 'close', when every pipe has finished", async () => {
  const child = fakeChild();
  const timers = fakeTimers();
  const stopped = stopChild(child, { timers });
  assert.equal(child.stdin.ended, true, "stdin is ended first so a well-behaved child leaves by itself");
  child.exit();
  assert.equal(child.stdin.destroyRequested && child.stdout.destroyRequested && child.stderr.destroyRequested, true, "our end of each pipe is closed");
  assert.equal(await settled(stopped), "pending", "exit alone does not finish the stop: a pipe flush may still be queued");
  child.closePipes();
  await stopped;
  assert.equal(timers.size, 0, "no timer outlives the stop");
});

test("a child that ignores the request is killed after the bound, and the stop still waits for its pipes", async () => {
  const child = fakeChild();
  const timers = fakeTimers();
  const stopped = stopChild(child, { timers });
  timers.fire();
  assert.deepEqual(child.killed, ["SIGKILL"]);
  child.exit(null);
  assert.equal(await settled(stopped), "pending");
  child.closePipes();
  await stopped;
});

test("a grandchild that keeps a pipe open cannot hold the app for ever: after the grace period the stop ends", async () => {
  const child = fakeChild();
  const timers = fakeTimers();
  const stopped = stopChild(child, { timers });
  child.exit();
  assert.equal(await settled(stopped), "pending");
  timers.fire();
  await stopped;
});

test("a process that failed to spawn emits close without exit, and a child that is already gone finishes at once", async () => {
  const failed = fakeChild();
  const stopped = stopChild(failed, { timers: fakeTimers() });
  failed.closePipes();
  await stopped;

  const gone = fakeChild();
  gone.exitCode = 0;
  for (const pipe of [gone.stdin, gone.stdout, gone.stderr]) pipe.destroyed = true;
  await stopChild(gone, { timers: fakeTimers() });

  const exitedButOpen = fakeChild();
  exitedButOpen.exitCode = 0;
  const waiting = stopChild(exitedButOpen, { timers: fakeTimers() });
  assert.equal(await settled(waiting), "pending", "exited with pipes still open: wait for close");
  exitedButOpen.closePipes();
  await waiting;
});
