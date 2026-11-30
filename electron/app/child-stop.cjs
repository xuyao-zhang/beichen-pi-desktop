"use strict";

// Stopping a child process so that nothing of it is left for libuv.
//
// "exit" only says the process is gone. Its pipes are a different matter: ending a child's stdin can queue a flush on the
// thread pool (Windows, when the child had not read everything yet), and that job posts its completion to the event loop
// when it finishes. If the app quits in between, the loop is already gone and the process crashes on exit with
// 0x80000003 ("PostQueuedCompletionStatus: (6) The handle is invalid."). "close" is the event that fires after exit AND
// after every pipe closed, so that is what a stop waits for. A grandchild that inherited a pipe can keep it open for
// ever, so after "exit" the wait for "close" is bounded.

/**
 * @param {import("node:events").EventEmitter & { exitCode: number | null, signalCode: string | null, stdin?: any, stdout?: any, stderr?: any, kill: Function }} child
 * @param {{ killAfterMs?: number, closeGraceMs?: number, timers?: { setTimeout: Function, clearTimeout: Function } }} [options]
 * @returns {Promise<void>}
 */
function stopChild(child, { killAfterMs = 1_500, closeGraceMs = 1_000, timers = { setTimeout, clearTimeout } } = {}) {
  return new Promise((resolve) => {
    const pipes = () => [child.stdin, child.stdout, child.stderr].filter(Boolean);
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    let killTimer;
    let graceTimer;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      timers.clearTimeout(killTimer);
      timers.clearTimeout(graceTimer);
      child.removeListener("exit", onExit);
      child.removeListener("close", finish);
      resolve();
    };
    // The process is gone: closing our end of every pipe lets libuv finish whatever it queued for them, then "close" follows.
    const onExit = () => {
      timers.clearTimeout(killTimer);
      for (const pipe of pipes()) { try { pipe.destroy(); } catch { /* Already closed. */ } }
      graceTimer = timers.setTimeout(finish, closeGraceMs);
    };

    child.once("exit", onExit);
    // A process that failed to spawn emits "error" and then "close", but no "exit".
    child.once("close", finish);
    if (exited()) {
      // Already gone. If every pipe is closed too, "close" has been and gone; otherwise it is on its way.
      if (pipes().every((pipe) => pipe.destroyed)) finish(); else onExit();
      return;
    }
    killTimer = timers.setTimeout(() => {
      if (exited()) { onExit(); return; }
      try { child.kill("SIGKILL"); } catch { /* Process already closed. */ }
    }, killAfterMs);
    try { child.stdin?.end(); } catch { /* Process already closed. */ }
  });
}

module.exports = { stopChild };
