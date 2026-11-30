import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { beginImmediate, BUDGET_MS } = createRequire(import.meta.url)("../electron/indexing/sqlite-busy.cjs");

test("total wait across retries is capped at the budget", () => {
  let clock = 0;
  const log = [];
  const db = { exec(sql) { log.push(sql); if (sql === "BEGIN IMMEDIATE") { clock += 10_000; throw new Error("database is locked"); } } };
  assert.throws(() => beginImmediate(db, { now: () => clock, pause: (ms) => { clock += ms; } }), /locked/);
  assert.equal(log.filter((s) => s === "BEGIN IMMEDIATE").length, 1);
  assert.ok(clock <= BUDGET_MS + 100);
});

test("fast busy failures retry with a lowered timeout, then restore it", () => {
  let clock = 0; let fails = 2; const log = [];
  const db = { exec(sql) { log.push(sql); if (sql === "BEGIN IMMEDIATE" && fails-- > 0) { clock += 100; throw new Error("SQLITE_BUSY"); } } };
  beginImmediate(db, { now: () => clock, pause: (ms) => { clock += ms; } });
  assert.equal(log.filter((s) => s === "BEGIN IMMEDIATE").length, 3);
  assert.match(log.find((s) => s.startsWith("PRAGMA busy_timeout")), /busy_timeout = \d+/);
  assert.equal(log.at(-1), "PRAGMA busy_timeout = 10000");
});

test("non-busy errors propagate immediately", () => {
  const db = { exec() { throw new Error("disk I/O error"); } };
  assert.throws(() => beginImmediate(db, { pause() {} }), /disk I/);
});
