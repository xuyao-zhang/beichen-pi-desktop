import assert from "node:assert/strict";
import test from "node:test";
import safety from "../electron/workbench/safety-ipc.cjs";

const { registerSafetyIpc, BYPASS_CONSENT } = safety;

function harness({ health } = {}) {
  const handlers = new Map();
  let settings = { defaults: { cwd: "C:\\project" } };
  const records = [{ config: { permissionMode: "manual" } }];
  let notified = 0;
  const dispose = registerSafetyIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), removeHandler: (name) => handlers.delete(name) },
    recordForEvent: (event) => { if (!event?.trusted) throw new Error("unknown sender"); return records[0]; },
    readSettings: () => settings,
    writeSettings: (updater) => { settings = updater(settings); return settings; },
    settingsHealth: () => health,
    windows: () => records.values(),
    notify: () => { notified++; },
  });
  const call = (name, input, event = { trusted: true }) => Promise.resolve().then(() => handlers.get("safety:" + name)(event, input));
  return { handlers, call, records, dispose, settings: () => settings, notified: () => notified };
}

test("Bypass unlocks only with the explicit consent token and cannot be locked while a window uses it", async () => {
  const h = harness();
  assert.deepEqual([...h.handlers.keys()].sort(), ["safety:set-bypass", "safety:status"]);
  assert.deepEqual(await h.call("status"), { bypassUnlocked: false, bypassInUse: false, settings: { state: "ok" } });
  await assert.rejects(h.call("set-bypass", { unlocked: true }), /safety_bypass_consent_required/);
  await assert.rejects(h.call("set-bypass", { unlocked: true, consent: "yes" }), /safety_bypass_consent_required/);
  await assert.rejects(h.call("set-bypass", { unlocked: true, consent: BYPASS_CONSENT, extra: 1 }), /safety_request_invalid/);
  await assert.rejects(h.call("status", { probe: true }), /safety_request_invalid/);
  await assert.rejects(h.call("status", undefined, { trusted: false }), /safety_unavailable/);
  assert.equal(h.settings().permissions, undefined, "refused requests change nothing");
  const unlocked = await h.call("set-bypass", { unlocked: true, consent: BYPASS_CONSENT });
  assert.equal(unlocked.bypassUnlocked, true);
  assert.equal(h.settings().permissions.bypassUnlocked, true);
  assert.equal(h.settings().defaults.cwd, "C:\\project", "other settings are kept");
  assert.equal(h.notified(), 1);
  h.records[0].config.permissionMode = "bypass";
  assert.equal((await h.call("status")).bypassInUse, true);
  await assert.rejects(h.call("set-bypass", { unlocked: false }), /safety_bypass_in_use/);
  h.records[0].config.permissionMode = "manual";
  await assert.rejects(h.call("set-bypass", { unlocked: false, consent: BYPASS_CONSENT }), /safety_request_invalid/);
  assert.equal((await h.call("set-bypass", { unlocked: false })).bypassUnlocked, false);
  h.dispose();
  assert.equal(h.handlers.size, 0);
});

test("the settings health reports a recovered settings file with the preserved copy", async () => {
  const h = harness({ health: { recovered: "backup", reason: "invalid_json", at: 5, preserved: "C:\\app\\beichen-settings.json.corrupt-x" } });
  assert.deepEqual((await h.call("status")).settings,
    { state: "recovered", recovered: "backup", reason: "invalid_json", at: 5, preserved: "C:\\app\\beichen-settings.json.corrupt-x" });
});
