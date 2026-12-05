import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildEffectiveRules, createEffectiveRules } = require("../electron/workbench/effective-rules.cjs");
const permissions = require("../electron/workbench/permissions.cjs");

const decisions = (rules) => Object.fromEntries(rules.actions.map(({ action, decision }) => [action, decision]));
const cwd = "C:\\work\\project";

test("each mode's action rows are the enforced policy", () => {
  assert.deepEqual(decisions(buildEffectiveRules({ mode: "manual", settings: {}, cwd, workbench: true })), {
    read: "confirm", search: "confirm", edit: "confirm", "protected-edit": "confirm", "read-only-command": "confirm", command: "confirm",
    web: "confirm", mcp: "confirm" });
  assert.deepEqual(decisions(buildEffectiveRules({ mode: "accept-edits", settings: {}, cwd, workbench: true })), {
    read: "allow", search: "allow", edit: "allow", "protected-edit": "confirm", "read-only-command": "confirm", command: "confirm",
    web: "confirm", mcp: "confirm" });
  assert.deepEqual(decisions(buildEffectiveRules({ mode: "plan", settings: {}, cwd, workbench: true })), {
    read: "allow", search: "allow", edit: "deny", "protected-edit": "deny", "read-only-command": "allow", command: "deny", web: "deny", mcp: "deny" });
  assert.deepEqual(decisions(buildEffectiveRules({ mode: "auto", settings: {}, cwd, workbench: true })), {
    read: "allow", search: "allow", edit: "allow", "protected-edit": "confirm", "read-only-command": "allow", command: "confirm",
    web: "allow", mcp: "allow" });
  assert.deepEqual(new Set(Object.values(decisions(buildEffectiveRules({ mode: "bypass", settings: {}, cwd, workbench: true })))), new Set(["allow"]));
  // An unknown mode is described as the Manual it fails closed to.
  assert.equal(buildEffectiveRules({ mode: "yolo", settings: {}, cwd, workbench: true }).mode.value, "manual");
  // Rows come from permissionFor itself.
  assert.equal(permissions.permissionFor("auto", permissions.POWERSHELL_TOOL, { command: "npm test" }), "confirm");
});

test("each row names its source and says when a fact is unavailable", () => {
  const remembered = { permissionModes: { [cwd.toLowerCase()]: { mode: "accept-edits", at: 1 } }, defaults: { permissionMode: "auto" } };
  const folder = buildEffectiveRules({ mode: "accept-edits", settings: remembered, cwd, workbench: true });
  assert.ok(["folder", "default"].includes(folder.mode.source), folder.mode.source);
  assert.equal(buildEffectiveRules({ mode: "plan", settings: remembered, cwd, workbench: true }).mode.source, "session");
  assert.equal(buildEffectiveRules({ mode: "manual", settings: {}, cwd, workbench: true }).mode.source, "session");
  const bare = buildEffectiveRules({ mode: "manual", settings: {}, cwd, workbench: false });
  assert.deepEqual(bare.actions, []);
  assert.deepEqual(bare.network, { policy: "blocked", granted: "blocked", source: "default", unavailable: true });
  assert.equal(bare.trust.state, "unavailable");
  assert.equal(bare.sandbox.available, false);
  const granted = buildEffectiveRules({ mode: "auto", settings: {}, cwd, workbench: true,
    shell: { managedWorktree: true, shell: { available: true } },
    network: { policy: "blocked", granted: "internet-client", grantId: "g1", reason: "native_internet_client_unavailable" },
    trust: { state: "trusted", decidedAt: 5, resources: [{ id: "skills", path: ".pi/skills", effect: "text" }] },
    environment: { inherit: "all", toolchains: [{ directory: "C:\\Tools\\node", tools: ["node"], access: "granted" }] } });
  assert.deepEqual(granted.network, { policy: "blocked", granted: "internet-client", source: "session-grant", reason: "native_internet_client_unavailable" });
  assert.deepEqual(granted.trust, { state: "trusted", source: "folder", resources: [{ id: "skills", effect: "text" }] });
  assert.deepEqual(granted.sandbox, { available: true, managedWorktree: true, isolation: "windows-appcontainer", writable: [cwd], inherit: "all",
    toolchains: [{ directory: "C:\\Tools\\node", tools: ["node"] }], source: "settings" });
  const reasons = granted.protected.categories.map((category) => category.reason);
  assert.deepEqual(reasons, ["secrets", "instructions", "configuration", "dependencies", "automation"]);
  assert.ok(granted.protected.categories.find((category) => category.reason === "dependencies").names.includes("package-lock.json"));
  assert.equal(granted.protected.git, "denied");
  // Every listed name is one the policy really protects.
  for (const category of granted.protected.categories) {
    for (const name of category.names.filter((value) => !value.includes("*"))) assert.ok(permissions.sensitiveEditReason(name), name);
  }
});

test("describe gathers the window's facts and survives each failing source", async () => {
  const record = { config: { surface: "codex", routeTier: "full", cwd, permissionMode: "auto" } };
  const rules = createEffectiveRules({
    readAppSettings: () => ({}),
    workspaceToolsEnabled: (config) => config.surface === "codex",
    sessionIdFor: async () => "session-1",
    powerShellHost: () => ({
      inspect: async ({ sessionId }) => { assert.equal(sessionId, "session-1"); return { managedWorktree: true, shell: { available: true } }; },
      networkPolicy: async () => { throw new Error("database locked"); },
      sandboxEnvironmentSummary: async () => ({ inherit: "core", toolchains: [] }),
    }),
    trustView: () => { throw new Error("unreadable"); },
  });
  const described = await rules.describe(record);
  assert.equal(described.sessionId, "session-1");
  assert.equal(described.sandbox.available, true);
  assert.equal(described.network.unavailable, true);
  assert.equal(described.trust.state, "unavailable");
  assert.equal(described.mode.value, "auto");
});
