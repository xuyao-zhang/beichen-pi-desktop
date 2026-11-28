import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import preferences from "../electron/workbench/permission-preferences.cjs";
import permissions from "../electron/workbench/permissions.cjs";

const { resolveStartupMode, requireSelectableMode, rememberMode, setBypassUnlocked, bypassUnlocked } = preferences;
const folderA = path.join(os.tmpdir(), "beichen-perm-a");
const folderB = path.join(os.tmpdir(), "beichen-perm-b");
let now = 1_000;
const clock = () => ++now;

test("Bypass is never stored or restored after a restart; the folder's remembered mode comes back", () => {
  let settings = rememberMode({}, folderA, "accept-edits", clock);
  assert.deepEqual(resolveStartupMode(settings, folderA), { mode: "accept-edits", source: "folder" });
  settings = setBypassUnlocked(settings, true);
  settings = rememberMode(settings, folderA, "bypass", clock);
  // "Restart": a new window for the same folder.
  assert.deepEqual(resolveStartupMode(settings, folderA), { mode: "accept-edits", source: "folder" });
  assert.equal(JSON.stringify([settings.defaults, settings.permissionModes]).includes("bypass"), false);
  // A Bypass written by an older version as the global default is ignored and dropped on the next write.
  const legacy = { defaults: { permissionMode: "bypass", cwd: folderA } };
  assert.deepEqual(resolveStartupMode(legacy, folderA), { mode: "auto", source: "product" });
  assert.equal(Object.hasOwn(rememberMode(legacy, folderA, undefined).defaults, "permissionMode"), false);
});

test("Plan belongs to one session and never becomes the folder or global default", () => {
  let settings = rememberMode({}, folderA, "manual", clock);
  settings = rememberMode(settings, folderA, "plan", clock);
  assert.deepEqual(resolveStartupMode(settings, folderA), { mode: "manual", source: "folder" });
  assert.equal(settings.defaults.permissionMode, "manual");
  assert.deepEqual(resolveStartupMode({ defaults: { permissionMode: "plan" } }, folderB), { mode: "auto", source: "product" });
});

test("modes are remembered per folder and the last remembered choice is the default for new folders", () => {
  let settings = rememberMode({}, folderA, "manual", clock);
  settings = rememberMode(settings, folderB, "auto", clock);
  assert.equal(resolveStartupMode(settings, folderA).mode, "manual");
  assert.equal(resolveStartupMode(settings, folderB).mode, "auto");
  assert.deepEqual(resolveStartupMode(settings, path.join(os.tmpdir(), "beichen-perm-new")), { mode: "auto", source: "default" });
  // Windows paths compare case-insensitively.
  if (process.platform === "win32") assert.equal(resolveStartupMode(settings, folderA.toUpperCase()).mode, "manual");
  // The folder list stays bounded, keeping the most recent choices.
  for (let index = 0; index < 220; index++) settings = rememberMode(settings, path.join(os.tmpdir(), `beichen-perm-${index}`), "auto", clock);
  assert.equal(Object.keys(settings.permissionModes).length, 200);
  assert.equal(resolveStartupMode(settings, folderA).source, "default", "the oldest folder memory was evicted");
});

test("an unknown or corrupt stored mode fails closed to Manual", () => {
  for (const value of ["yolo", 7, { mode: "everything" }, "", true]) {
    const key = preferences.folderKey(folderA);
    assert.deepEqual(resolveStartupMode({ permissionModes: { [key]: value } }, folderA), { mode: "manual", source: "invalid" }, JSON.stringify(value));
    assert.deepEqual(resolveStartupMode({ defaults: { permissionMode: value } }, folderA), { mode: "manual", source: "invalid" });
  }
  assert.equal(permissions.normalizePermissionMode(undefined), "manual");
  assert.equal(permissions.normalizePermissionMode("full-access"), "manual");
  assert.equal(permissions.permissionFor("not-a-mode", "write", { path: "src/a.ts", content: "x" }), "confirm");
});

test("Bypass can be selected only after the Settings unlock, and the check is in the main process", () => {
  assert.throws(() => requireSelectableMode({}, "bypass"), /permission_bypass_locked/);
  assert.throws(() => requireSelectableMode({}, "root"), /permission_mode_invalid/);
  for (const mode of ["manual", "accept-edits", "plan", "auto"]) assert.equal(requireSelectableMode({}, mode), mode);
  const unlocked = setBypassUnlocked({ defaults: { cwd: folderA } }, true);
  assert.equal(bypassUnlocked(unlocked), true);
  assert.equal(requireSelectableMode(unlocked, "bypass"), "bypass");
  assert.equal(bypassUnlocked(setBypassUnlocked(unlocked, false)), false);
  assert.equal(bypassUnlocked({ permissions: { bypassUnlocked: "yes" } }), false);
});
