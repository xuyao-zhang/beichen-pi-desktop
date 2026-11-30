"use strict";
// Shared by the SQLite stores that more than one process (or one busy process) can open.
// busy_timeout makes SQLite itself wait for a lock; beginImmediate adds a bounded retry on top, because a
// loaded machine (antivirus scan, build, test run) can hold a write lock longer than any single wait.
const BUSY_TIMEOUT_MS = 10_000;
const BEGIN_ATTEMPTS = 4;
const BUDGET_MS = 10_000;

const isBusy = (error) => /database is locked|database table is locked|SQLITE_BUSY/i.test(String(error?.message ?? error));

function pause(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

// The whole call, including every retry, waits at most BUDGET_MS in total. SQLite's own busy_timeout applies per
// statement, so without a shared deadline 4 attempts could block the main thread for 4 x 10 s.
function beginImmediate(db, options = {}) {
  const budget = options.budgetMs ?? BUDGET_MS;
  const now = options.now ?? Date.now;
  const sleep = options.pause ?? pause;
  const start = now();
  let lowered = false;
  try {
    for (let attempt = 1; ; attempt++) {
      try { db.exec("BEGIN IMMEDIATE"); return; }
      catch (error) {
        const remaining = budget - (now() - start);
        if (!isBusy(error) || attempt >= BEGIN_ATTEMPTS || remaining <= 0) throw error;
        sleep(Math.min(25 * attempt, remaining));
        const left = Math.max(1, Math.floor(budget - (now() - start)));
        try { db.exec(`PRAGMA busy_timeout = ${Math.min(left, BUSY_TIMEOUT_MS)}`); lowered = true; } catch { /* keep the default wait */ }
      }
    }
  } finally {
    if (lowered) { try { db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`); } catch { /* connection closed */ } }
  }
}

module.exports = { BUSY_TIMEOUT_MS, BUDGET_MS, beginImmediate, isBusy };
