import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const { installQuietShutdown, isStoreClosedError, quietWhenClosing } = createRequire(import.meta.url)("../electron/quiet-shutdown.cjs");
const closed = () => Object.assign(new Error("database is not open"), { code: "ERR_INVALID_STATE" });

test("a closed store is recognised only by its own error", () => {
  assert.equal(isStoreClosedError(closed()), true);
  assert.equal(isStoreClosedError(new Error("database is not open")), false);
  assert.equal(isStoreClosedError(Object.assign(new Error("other"), { code: "ERR_INVALID_STATE" })), false);
});

test("handlers resolve quietly while the app closes and still reject real errors otherwise", async () => {
  let closing = false;
  const sync = quietWhenClosing(() => { throw new RangeError("late request"); }, () => closing);
  const later = quietWhenClosing(async () => { throw Object.assign(new Error("disk is full"), { code: "ENOSPC" }); }, () => closing);
  assert.throws(() => sync(), /late request/);
  await assert.rejects(later(), /disk is full/);
  closing = true;
  assert.equal(sync(), undefined);
  assert.equal(await later(), undefined);
});

test("a store that closed before shutdown resolves quietly too, and results pass through unchanged", async () => {
  const wrapped = quietWhenClosing(async () => { throw closed(); }, () => false);
  assert.equal(await wrapped(), undefined);
  assert.equal(await quietWhenClosing(async (a, b) => a + b, () => false)(1, 2), 3);
  assert.equal(quietWhenClosing((a) => a * 2, () => false)(4), 8);
});

test("installQuietShutdown wraps ipcMain.handle once", async () => {
  const seen = new Map();
  const ipcMain = { handle(channel, handler) { seen.set(channel, handler); } };
  installQuietShutdown(ipcMain, () => true);
  installQuietShutdown(ipcMain, () => true);
  ipcMain.handle("x", async () => { throw new Error("late"); });
  assert.equal(await seen.get("x")(), undefined);
});

test("an expected 'not available right now' failure crosses the bridge as a marker, a real error still rejects", async () => {
  const { UNAVAILABLE, expectedUnavailable } = createRequire(import.meta.url)("../electron/quiet-shutdown.cjs");
  for (const code of ["project_environment_scope_unavailable", "skill_scope_unavailable", "composer_assist_scope_unavailable", "escalation_unavailable",
    "ecosystem_unavailable", "project_environment_unavailable", "project_environment_scope_changed"]) {
    const wrapped = quietWhenClosing(async () => { throw Object.assign(new Error(code), { code }); }, () => false);
    assert.deepEqual(await wrapped(), { [UNAVAILABLE]: true, message: code }, code);
  }
  assert.deepEqual(await quietWhenClosing(() => { throw new Error("规则会话已变更"); }, () => false)(), { [UNAVAILABLE]: true, message: "规则会话已变更" });
  assert.deepEqual(await quietWhenClosing(async () => { throw new Error("The current rules session changed"); }, () => false)(), { [UNAVAILABLE]: true, message: "The current rules session changed" });
  assert.equal(expectedUnavailable(new TypeError("x is not a function")), undefined);
  assert.equal(expectedUnavailable(Object.assign(new Error("disk full"), { code: "ENOSPC" })), undefined);
  await assert.rejects(quietWhenClosing(async () => { throw new TypeError("x is not a function"); }, () => false)(), TypeError);
  await assert.rejects(quietWhenClosing(async () => { throw new Error("project_environment_request_invalid"); }, () => false)(), /request_invalid/);
});
