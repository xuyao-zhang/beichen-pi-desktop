"use strict";
// Shared by the SQLite stores that more than one process (or one busy process) can open.
// busy_timeout makes SQLite itself wait for a lock; beginImmediate adds a bounded retry on top, because a
// loaded machine (antivirus scan, build, test run) can hold a write lock longer than any single wait.
const BUSY_TIMEOUT_MS = 10_000;
const BEGIN_ATTEMPTS = 4;

const isBusy = (error) => /database is locked|database table is locked|SQLITE_BUSY/i.test(String(error?.message ?? error));

function pause(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function beginImmediate(db) {
  for (let attempt = 1; ; attempt++) {
    try { db.exec("BEGIN IMMEDIATE"); return; }
    catch (error) {
      if (!isBusy(error) || attempt >= BEGIN_ATTEMPTS) throw error;
      pause(25 * attempt);
    }
  }
}

module.exports = { BUSY_TIMEOUT_MS, beginImmediate, isBusy };
