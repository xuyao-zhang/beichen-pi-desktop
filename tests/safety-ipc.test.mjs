import assert from "node:assert/strict";
import test from "node:test";
import safety from "../electron/workbench/safety-ipc.cjs";

const { registerSafetyIpc, BYPASS_CONSENT } = safety;

function harness({ health, trust, sandboxTools, onPermissionRules } = {}) {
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
    ...(trust ? { projectTrust: () => trust } : {}),
    ...(sandboxTools ? { sandboxTools } : {}),
    ...(onPermissionRules ? { onPermissionRules } : {}),
  });
  const call = (name, input, event = { trusted: true }) => Promise.resolve().then(() => handlers.get("safety:" + name)(event, input));
  return { handlers, call, records, dispose, settings: () => settings, notified: () => notified };
}

test("Bypass unlocks only with the explicit consent token and cannot be locked while a window uses it", async () => {
  const h = harness();
  assert.deepEqual([...h.handlers.keys()].sort(), [
    "permission-rules:import-apply",
    "permission-rules:import-preview",
    "permission-rules:plan-state",
    "permission-rules:project-inspect",
    "permission-rules:project-save",
    "safety:revoke-trust",
    "safety:set-bypass",
    "safety:set-permission-rules",
    "safety:status",
  ]);
  assert.deepEqual(await h.call("status"), { bypassUnlocked: false, bypassInUse: false, settings: { state: "ok" }, trust: [],
    permissionRules: { deny: [], ask: [], allow: [] } });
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

test("Settings lists trusted folders and revokes only a folder it lists", async () => {
  let entries = [{ decision: "trusted", path: "D:/repo", at: 2 }, { decision: "untrusted", path: "D:/other", at: 1 }];
  const trust = { list: () => entries, revoke(folder) { entries = entries.filter((entry) => entry.path !== folder); return entries; } };
  const h = harness({ trust });
  assert.deepEqual((await h.call("status")).trust.map(({ path }) => path), ["D:/repo", "D:/other"]);
  await assert.rejects(h.call("revoke-trust", { path: "D:/unknown" }), /safety_trust_unknown/);
  await assert.rejects(h.call("revoke-trust", { path: "D:/repo", extra: true }), /safety_request_invalid/);
  const after = await h.call("revoke-trust", { path: "D:/repo" });
  assert.deepEqual(after.trust.map(({ path }) => path), ["D:/other"]);
  assert.equal(h.notified(), 1);
});

test("sandbox tools: consent goes to the service, an administrator-only folder returns its command, and requests are strict", async () => {
  const calls = [];
  let inherit = "core";
  const service = {
    async status() { return { inherit, variables: [], stripped: [], toolchains: [] }; },
    async allow(directory) {
      calls.push(["allow", directory]);
      if (directory === "C:/Program Files/nodejs") {
        throw Object.assign(new Error("sandbox_toolchain_needs_administrator"), { code: "sandbox_toolchain_needs_administrator",
          command: 'icacls "C:/Program Files/nodejs" /grant "*S-1-15-3-1024-1-2-3-4-5-6-7-8:(OI)(CI)(RX)"' });
      }
      if (directory === "C:/Users") throw Object.assign(new Error("sandbox_toolchain_invalid"), { code: "sandbox_toolchain_invalid" });
      return { directory, access: "granted" };
    },
    async recheck(directory) { calls.push(["recheck", directory]); return { directory, access: "granted" }; },
    async revoke(directory) { calls.push(["revoke", directory]); return { directory, removed: true }; },
    setInherit(value) { inherit = value; },
  };
  const h = harness({ sandboxTools: () => service });
  assert.ok(["safety:sandbox-tools", "safety:allow-toolchain", "safety:recheck-toolchain", "safety:revoke-toolchain",
    "safety:set-sandbox-environment"].every((name) => h.handlers.has(name)));
  assert.deepEqual(await h.call("sandbox-tools"), { inherit: "core", variables: [], stripped: [], toolchains: [] });
  const granted = await h.call("allow-toolchain", { directory: "D:/tools/node" });
  assert.deepEqual(granted.outcome, { ok: true, directory: "D:/tools/node", access: "granted" });
  const admin = await h.call("allow-toolchain", { directory: "C:/Program Files/nodejs" });
  assert.deepEqual(admin.outcome, { ok: false, code: "safety_toolchain_needs_administrator",
    command: 'icacls "C:/Program Files/nodejs" /grant "*S-1-15-3-1024-1-2-3-4-5-6-7-8:(OI)(CI)(RX)"' });
  await assert.rejects(h.call("allow-toolchain", { directory: "C:/Users" }), /safety_toolchain_invalid/);
  for (const input of [undefined, {}, { directory: 5 }, { directory: "C:/x", extra: 1 }, { directory: "x".repeat(401) }]) {
    await assert.rejects(h.call("allow-toolchain", input), /safety_request_invalid/);
  }
  await assert.rejects(h.call("set-sandbox-environment", { inherit: "secrets" }), /safety_request_invalid/);
  assert.equal((await h.call("set-sandbox-environment", { inherit: "none" })).inherit, "none");
  assert.equal((await h.call("revoke-toolchain", { directory: "D:/tools/node" })).outcome.removed, true);
  await assert.rejects(h.call("sandbox-tools", undefined, { trusted: false }), /safety_unavailable/);
  assert.deepEqual(calls.map(([name]) => name), ["allow", "allow", "allow", "revoke"]);
  // Without the Windows sandbox the routes report it plainly.
  const missing = harness({ sandboxTools: () => undefined });
  await assert.rejects(missing.call("sandbox-tools"), /safety_sandbox_unavailable/);
});

test("permission rules are validated, stored atomically through the settings writer and handed to running Pi processes", async () => {
  const published = [];
  const h = harness({ onPermissionRules: (rules) => published.push(rules) });
  assert.deepEqual((await h.call("status")).permissionRules, { deny: [], ask: [], allow: [] });
  const status = await h.call("set-permission-rules", { deny: ["Edit(./private/**)"], ask: ["PowerShell(git push*)"], allow: ["WebSearch", "WebSearch"] });
  assert.deepEqual(status.permissionRules, { deny: ["Edit(private/**)"], ask: ["PowerShell(git push*)"], allow: ["WebSearch"] });
  assert.deepEqual(h.settings().permissionRules, status.permissionRules);
  assert.equal(h.settings().defaults.cwd, "C:\\project", "other settings are kept");
  assert.deepEqual(published, [status.permissionRules]);
  assert.equal(h.notified(), 1);
  await assert.rejects(h.call("set-permission-rules", { allow: ["Bash(rm -rf)"] }), { code: "safety_permission_rule_invalid" });
  await assert.rejects(h.call("set-permission-rules", { always: [] }), { code: "safety_request_invalid" });
  await assert.rejects(h.call("set-permission-rules", { deny: [] }, { trusted: false }), { code: "safety_unavailable" });
  assert.deepEqual(h.settings().permissionRules, status.permissionRules, "a refused change stores nothing");
  assert.equal(published.length, 1);
});
