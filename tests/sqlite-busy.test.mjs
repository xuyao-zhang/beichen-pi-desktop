import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const { beginImmediate, isBusy, BUSY_TIMEOUT_MS } = createRequire(import.meta.url)("../electron/indexing/sqlite-busy.cjs");
const busy = () => Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR" });

test("a lock held for a moment is retried, not reported", () => {
  let calls = 0;
  beginImmediate({ exec(sql) { assert.equal(sql, "BEGIN IMMEDIATE"); if (++calls < 3) throw busy(); } });
  assert.equal(calls, 3);
});

test("the retry is bounded and a lasting lock still surfaces", () => {
  let calls = 0;
  assert.throws(() => beginImmediate({ exec(sql) { if (sql === "BEGIN IMMEDIATE") calls++; throw busy(); } }), /database is locked/);
  assert.equal(calls, 4);
});

test("other failures are never retried", () => {
  let calls = 0;
  assert.throws(() => beginImmediate({ exec() { calls++; throw new Error("disk I/O error"); } }), /disk I\/O/);
  assert.equal(calls, 1);
  assert.equal(isBusy(new Error("disk I/O error")), false);
  assert.ok(BUSY_TIMEOUT_MS >= 10_000);
});
