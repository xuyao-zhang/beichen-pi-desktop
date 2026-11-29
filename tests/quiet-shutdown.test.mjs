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
  const sync = quietWhenClosing(() => { throw new Error("应用正在退出"); }, () => closing);
  const later = quietWhenClosing(async () => { throw Object.assign(new Error("project_environment_unavailable"), { code: "project_environment_unavailable" }); }, () => closing);
  assert.throws(() => sync(), /应用正在退出/);
  await assert.rejects(later(), /project_environment_unavailable/);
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
