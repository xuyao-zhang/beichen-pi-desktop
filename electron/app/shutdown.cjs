"use strict";

// The order in which the app lets go of everything before Electron exits.
//
// Windows' libuv posts a completion to the loop's I/O port for every finished child process, pipe write and thread-pool
// job. If the loop is torn down while one of those is still in flight, the process dies with 0x80000003 and
// "PostQueuedCompletionStatus: (6) The handle is invalid." That is a crash the person sees when they close the app, so
// nothing may still be running when `quit` is called. The order is:
//
//   1. fence    Synchronous. Stop taking new work: the flag that rejects requests, IPC registries, previews, brokers.
//   2. settle   Everything that owns a process, a pty, a worker, a watcher or a timer is asked to stop, together, and the
//               app waits for every one to finish. The wait is bounded, so one hung stop cannot keep the window open for
//               ever; a step that overruns is named in the log and the app goes on.
//   3. release  After step 2 settled, the things the stops above were still using: databases, receipts, review state.
//               One at a time, in order, each bounded the same way.
//   4. drain    The last turn of the event loop, so completions that were already queued run before the loop is torn down.
//   5. quit     Last, exactly once.
//
// A second call while a shutdown runs returns the same promise.

const DEFAULT_TIMEOUT_MS = 8_000;

/** Resolves with the work's own outcome, or with `{ timedOut: true }` once the bound passes. Never rejects. */
function bounded(work, timeoutMs, timers) {
  return new Promise((resolve) => {
    let finished = false;
    const timer = timers.setTimeout(() => { if (!finished) { finished = true; resolve({ timedOut: true }); } }, timeoutMs);
    timer.unref?.();
    // The work starts now, in the caller's turn: a quit must reach its stops in the same turn it began.
    let started;
    try { started = Promise.resolve(work()); } catch (error) { started = Promise.reject(error); }
    started.then(
      (value) => { if (!finished) { finished = true; timers.clearTimeout(timer); resolve({ value }); } },
      (error) => { if (!finished) { finished = true; timers.clearTimeout(timer); resolve({ error }); } },
    );
  });
}

/**
 * @param {object} options
 * @param {Array<{ name: string, run: () => unknown }>} options.fence synchronous; a throw is logged and skipped
 * @param {() => Array<{ name: string, run: () => unknown }>} options.settle read when shutdown starts (windows and backends come and go)
 * @param {Array<{ name: string, run: () => unknown }>} options.release run one at a time after every settle step finished
 * @param {() => void} options.quit
 * @param {number} [options.timeoutMs]
 * @param {(message: string) => void} [options.log]
 * @param {{ setTimeout: Function, clearTimeout: Function, setImmediate: Function }} [options.timers]
 */
function createShutdown({ fence = [], settle = () => [], release = [], quit, timeoutMs = DEFAULT_TIMEOUT_MS, log = () => {},
  timers = { setTimeout, clearTimeout, setImmediate } }) {
  if (typeof quit !== "function") throw new TypeError("A shutdown needs a quit function");
  let started = null;

  async function run() {
    for (const step of fence) {
      try { step.run(); } catch (error) { log(`Shutdown: ${step.name} failed: ${error?.message ?? error}`); }
    }
    const stops = settle();
    const outcomes = await Promise.all(stops.map(async (step) => ({ step, outcome: await bounded(step.run, timeoutMs, timers) })));
    for (const { step, outcome } of outcomes) {
      if (outcome.timedOut) log(`Shutdown: ${step.name} did not finish within ${timeoutMs} ms; continuing.`);
      else if (outcome.error) log(`Shutdown: ${step.name} failed: ${outcome.error?.message ?? outcome.error}`);
    }
    for (const step of release) {
      const outcome = await bounded(step.run, timeoutMs, timers);
      if (outcome.timedOut) log(`Shutdown: ${step.name} did not finish within ${timeoutMs} ms; continuing.`);
      else if (outcome.error) log(`Shutdown: ${step.name} failed: ${outcome.error?.message ?? outcome.error}`);
    }
    await new Promise((resolve) => timers.setImmediate(resolve));
    quit();
  }

  return {
    /** Starts the shutdown once; every later call returns the same promise. */
    start() { return started ??= run(); },
    get started() { return started !== null; },
  };
}

module.exports = { createShutdown, DEFAULT_TIMEOUT_MS };
