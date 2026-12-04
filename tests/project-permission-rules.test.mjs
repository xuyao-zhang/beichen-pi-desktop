import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { permissionRulesCopy } from "../src/permissionCopy.ts";

const require = createRequire(import.meta.url);
const {
  projectRulesPath,
  readProjectRules,
  saveProjectRules,
  mergePermissionRules,
  resolveWorkspaceRules,
  mergeImportedRules,
  previewRuleImport,
  mapClaudeRule,
  parseCodexStarlarkRules,
  parseCodexToml,
} = require("../electron/workbench/project-permission-rules.cjs");
const { buildEffectiveRules } = require("../electron/workbench/effective-rules.cjs");
const { registerSafetyIpc } = require("../electron/workbench/safety-ipc.cjs");
const { createPermissionModes } = require("../electron/workbench/permission-modes.cjs");
const { readModeChannel } = require("../electron/workbench/permission-mode-channel.cjs");
const { applyRules } = require("../electron/workbench/permission-rules.cjs");
const { POWERSHELL_TOOL } = require("../electron/workbench/permissions.cjs");

function scratch(t, prefix = "beichen-project-rules-") {
  const base = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(base, prefix));
  t.after(() => {
    const real = fs.realpathSync(dir);
    assert.equal(path.dirname(real).toLowerCase(), base.toLowerCase());
    fs.rmSync(real, { recursive: true, force: true });
  });
  return dir;
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

test("per-project .beichen/permissions.json is trust-gated and merges with strict deny-wins precedence", (t) => {
  const dir = scratch(t);
  const cwd = path.join(dir, "repo");
  fs.mkdirSync(cwd, { recursive: true });

  const projectInput = {
    deny: ["Edit(secrets/**)", "PowerShell(git push*)"],
    ask: ["Edit(config/**)"],
    allow: ["Edit(src/**)", "PowerShell(npm test*)", "Edit(secrets/**)", "Edit(private/**)"],
  };
  const saved = saveProjectRules(cwd, projectInput);
  assert.equal(saved.path, projectRulesPath(cwd));
  assert.ok(fs.existsSync(saved.path));
  assert.deepEqual(readProjectRules(cwd), projectInput);

  // Invalid rules are refused on save.
  assert.throws(() => saveProjectRules(cwd, { allow: ["Bash(ls)"] }), { code: "permission_rule_invalid" });
  assert.throws(() => saveProjectRules(cwd, { allow: ["Edit(../outside/**)"] }), { code: "permission_rule_invalid" });

  const userRules = {
    deny: ["Edit(private/**)"],
    ask: ["PowerShell(npm test*)"],
    allow: ["Edit(docs/**)", "PowerShell(git push*)"],
  };

  // UNTRUSTED workspace: project rules are completely ignored — NEVER grant extra allow rules!
  const untrustedMerged = mergePermissionRules(userRules, readProjectRules(cwd), { trusted: false });
  assert.deepEqual(untrustedMerged, userRules);
  assert.ok(!untrustedMerged.allow.includes("Edit(src/**)"));
  assert.ok(!untrustedMerged.allow.includes("PowerShell(npm test*)"));

  const untrustedEffective = buildEffectiveRules({
    mode: "manual",
    settings: { permissionRules: userRules },
    cwd,
    workbench: true,
    trust: { state: "untrusted", resources: [] },
  });
  assert.deepEqual(untrustedEffective.rules, { ...userRules, source: "settings" });

  // TRUSTED workspace: strict deny-wins merge (deny > ask > allow).
  const trustedMerged = mergePermissionRules(userRules, readProjectRules(cwd), { trusted: true });
  assert.deepEqual(trustedMerged.deny, ["Edit(private/**)", "Edit(secrets/**)", "PowerShell(git push*)"]);
  assert.deepEqual(trustedMerged.ask, ["PowerShell(npm test*)", "Edit(config/**)"]);
  // Notice:
  // - PowerShell(git push*) was in user.allow, but project.deny wins -> removed from allow!
  // - Edit(private/**) was in project.allow, but user.deny wins -> removed from allow!
  // - Edit(secrets/**) was in project.allow, but project.deny wins -> removed from allow!
  // - PowerShell(npm test*) was in project.allow, but user.ask wins -> removed from allow!
  assert.deepEqual(trustedMerged.allow, ["Edit(docs/**)", "Edit(src/**)"]);

  // Runtime rule enforcement agrees: deny beats everything.
  assert.equal(
    applyRules(trustedMerged, "allow", { tool: POWERSHELL_TOOL, input: { command: "git push origin main" }, cwd }).decision,
    "deny",
  );
  assert.equal(
    applyRules(trustedMerged, "confirm", { tool: "write", input: { path: "src/app.ts", content: "x" }, cwd }).decision,
    "allow",
  );

  const trustedEffective = buildEffectiveRules({
    mode: "manual",
    settings: { permissionRules: userRules },
    cwd,
    workbench: true,
    trust: { state: "trusted", decidedAt: 100, resources: [] },
  });
  assert.deepEqual(trustedEffective.rules, { ...trustedMerged, source: "settings" });
  assert.deepEqual(resolveWorkspaceRules(userRules, cwd, true), trustedMerged);
  assert.deepEqual(resolveWorkspaceRules(userRules, cwd, false), userRules);
});

test("1-click Claude Code and Codex rule import parses valid rules, skips unsafe ones, and NEVER modifies source files", (t) => {
  const dir = scratch(t);
  const cwd = path.join(dir, "workspace");
  const fakeHome = path.join(dir, "home");
  fs.mkdirSync(path.join(cwd, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(cwd, ".codex", "rules"), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });

  const claudeProject = path.join(cwd, ".claude", "settings.json");
  const claudeLocal = path.join(cwd, ".claude", "settings.local.json");
  const codexToml = path.join(cwd, ".codex", "config.toml");
  const codexStarlark = path.join(cwd, ".codex", "rules", "default.rules");

  fs.writeFileSync(claudeProject, JSON.stringify({
    permissions: {
      deny: ["Read(.env)", "Bash(rm -rf:*)"],
      ask: ["WebFetch(domain:api.example.com)", "Edit(../escape/**)"],
      allow: ["Bash(npm test:*)", "Write(src/**)", "Grep(docs/**)", "mcp__github__search_issues", "WebSearch"],
    },
  }, null, 2));

  fs.writeFileSync(claudeLocal, JSON.stringify({
    permissions: {
      allow: ["Bash(git status)", "Read(README.md)"],
    },
  }, null, 2));

  fs.writeFileSync(codexToml, [
    "[permissions]",
    'deny = ["PowerShell(git push*)"]',
    'allowed_commands = ["npm run lint*"]',
    "",
  ].join("\n"));

  fs.writeFileSync(codexStarlark, [
    "# Codex prefix rules",
    'prefix_rule(pattern = ["git", ["status", "diff"]], decision = "allow")',
    'prefix_rule(pattern = ["git", "push"], decision = "forbidden")',
    'prefix_rule(pattern = ["npm", "publish"], decision = "prompt")',
    "",
  ].join("\n"));

  const beforeHashes = new Map([
    [claudeProject, sha256File(claudeProject)],
    [claudeLocal, sha256File(claudeLocal)],
    [codexToml, sha256File(codexToml)],
    [codexStarlark, sha256File(codexStarlark)],
  ]);

  const preview = previewRuleImport({ cwd, homeDir: fakeHome });
  assert.equal(preview.sources.length, 4);

  const byPath = new Map(preview.sources.map((entry) => [entry.path, entry]));
  const claudeRules = byPath.get(claudeProject);
  assert.equal(claudeRules.source, "claude");
  assert.deepEqual(claudeRules.rules, {
    deny: ["Read(.env)", "PowerShell(rm -rf*)"],
    ask: ["WebFetch(domain:api.example.com)"],
    allow: ["PowerShell(npm test*)", "Edit(src/**)", "Read(docs/**)", "MCP(search_issues)", "WebSearch"],
  });

  const localRules = byPath.get(claudeLocal);
  assert.deepEqual(localRules.rules, { deny: [], ask: [], allow: ["PowerShell(git status)", "Read(README.md)"] });

  const tomlRules = byPath.get(codexToml);
  assert.equal(tomlRules.source, "codex");
  assert.deepEqual(tomlRules.rules, { deny: ["PowerShell(git push*)"], ask: [], allow: ["PowerShell(npm run lint*)"] });

  const starlarkRules = byPath.get(codexStarlark);
  assert.equal(starlarkRules.source, "codex");
  assert.deepEqual(starlarkRules.rules, {
    deny: ["PowerShell(git push*)"],
    ask: ["PowerShell(npm publish*)"],
    allow: ["PowerShell(git status*)", "PowerShell(git diff*)"],
  });

  // Verify helper functions directly.
  assert.equal(mapClaudeRule("Bash(pnpm test:*)"), "PowerShell(pnpm test*)");
  assert.equal(mapClaudeRule("Edit(../escape)"), undefined);
  assert.deepEqual(parseCodexStarlarkRules('prefix_rule(pattern=["cargo", "test"], decision="allow")'), {
    deny: [], ask: [], allow: ["PowerShell(cargo test*)"],
  });
  assert.deepEqual(parseCodexToml('[rules]\nforbidden = ["WebSearch"]\n'), {
    deny: ["WebSearch"], ask: [], allow: [],
  });

  // Merge deduplicates and reports exact `added` count.
  const first = mergeImportedRules({ deny: ["Read(.env)"], ask: [], allow: [] }, claudeRules.rules);
  assert.equal(first.added, 7);
  const second = mergeImportedRules(first.rules, claudeRules.rules);
  assert.equal(second.added, 0);

  // Source files MUST remain byte-for-byte untouched!
  for (const [file, expectedHash] of beforeHashes.entries()) {
    assert.equal(sha256File(file), expectedHash, `source file must remain read-only: ${file}`);
  }
});

test("safety-ipc registers all 5 frozen permission-rules:* IPCs and updates live Pi channels on trust/rule changes", async (t) => {
  const dir = scratch(t);
  const cwd = path.join(dir, "proj");
  fs.mkdirSync(path.join(cwd, ".claude"), { recursive: true });
  const claudeSettings = path.join(cwd, ".claude", "settings.json");
  fs.writeFileSync(claudeSettings, JSON.stringify({ permissions: { allow: ["Bash(npm test:*)"], deny: ["Edit(.env)"] } }));
  const claudeHash = sha256File(claudeSettings);

  let storedSettings = { permissionRules: { deny: ["WebSearch"], ask: [], allow: [] } };
  let trustState = "untrusted";
  const trustEntries = [{ decision: "trusted", path: cwd, at: 1 }];
  const handlers = new Map();
  const ipcMain = {
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); },
  };
  const life = { stop: null, transition: null, generation: 1 };
  const config = { surface: "codex", routeTier: "full", cwd, permissionMode: "plan" };
  const backend = { config, child: {}, async command() { return { sessionId: "ipc-session-1" }; } };
  const record = { config, backend, closed: false };

  const modes = createPermissionModes({
    directory: path.join(dir, "modes"),
    runtime: () => ({ life: () => life }),
    readAppSettings: () => storedSettings,
    writeAppSettings: (fn) => { storedSettings = fn(storedSettings); },
    workspaceToolsEnabled: () => true,
    raw: async () => {},
  });

  let notifications = 0;
  const cleanup = registerSafetyIpc({
    ipcMain,
    recordForEvent: () => record,
    readSettings: () => storedSettings,
    writeSettings: (fn) => { storedSettings = fn(storedSettings); },
    settingsHealth: () => null,
    windows: () => [record],
    projectTrust: () => ({
      view: () => ({ state: trustState, resources: [] }),
      list: () => trustState === "trusted" ? trustEntries : [],
      revoke: () => { trustState = "untrusted"; },
    }),
    permissionModes: () => modes,
    onPermissionRules: (rules) => modes.publishRules(record, rules),
    notify: () => { notifications++; },
  });
  t.after(() => cleanup());

  const binding = modes.bindBackend(record, backend);
  const channelFile = binding.environment.BEICHEN_WORKBENCH_PERMISSION_CHANNEL;
  t.after(() => binding.close());

  const invoke = (channel, input) => handlers.get(channel)({}, input);

  // 1. project-save + project-inspect (untrusted -> merged ignores project allow!)
  const saveRes = await invoke("permission-rules:project-save", { deny: ["Edit(lock/**)"], ask: [], allow: ["Edit(src/**)"] });
  assert.equal(saveRes.ok, true);
  const untrustedInspect = await invoke("permission-rules:project-inspect");
  assert.equal(untrustedInspect.trusted, false);
  assert.deepEqual(untrustedInspect.rules, { deny: ["Edit(lock/**)"], ask: [], allow: ["Edit(src/**)"] });
  assert.deepEqual(untrustedInspect.merged, { deny: ["WebSearch"], ask: [], allow: [] });
  assert.deepEqual(readModeChannel(channelFile).rules, { deny: ["WebSearch"], ask: [], allow: [] });

  // Flip trust to trusted -> project-inspect and live channel merge with deny-wins!
  trustState = "trusted";
  const trustedInspect = await invoke("permission-rules:project-inspect");
  assert.equal(trustedInspect.trusted, true);
  assert.deepEqual(trustedInspect.merged, { deny: ["WebSearch", "Edit(lock/**)"], ask: [], allow: ["Edit(src/**)"] });

  // 2. import-preview + import-apply (to project and to user)
  const preview = await invoke("permission-rules:import-preview");
  assert.ok(preview.sources.some((s) => s.path === claudeSettings));
  const claudeSource = preview.sources.find((s) => s.path === claudeSettings);

  const importProject = await invoke("permission-rules:import-apply", { target: "project", rules: claudeSource.rules });
  assert.deepEqual(importProject, { ok: true, added: 2 });
  assert.deepEqual(readModeChannel(channelFile).rules.allow, ["Edit(src/**)", "PowerShell(npm test*)"]);

  // Re-importing the same rules adds 0 duplicates.
  const importAgain = await invoke("permission-rules:import-apply", { target: "project", rules: claudeSource.rules });
  assert.deepEqual(importAgain, { ok: true, added: 0 });

  const importUser = await invoke("permission-rules:import-apply", { target: "user", rules: { deny: ["Read(.env)"], ask: [], allow: [] } });
  assert.deepEqual(importUser, { ok: true, added: 1 });
  assert.ok(storedSettings.permissionRules.deny.includes("Read(.env)"));

  // Source .claude/settings.json remained completely untouched!
  assert.equal(sha256File(claudeSettings), claudeHash);

  // 3. Revoking trust immediately strips project allow rules from the running Pi channel!
  await invoke("safety:revoke-trust", { path: cwd });
  assert.deepEqual(readModeChannel(channelFile).rules.allow, []);

  // 4. plan-state returns active Plan mode & approved plan metadata.
  assert.deepEqual(await invoke("permission-rules:plan-state"), { active: true });
  modes.setApprovedPlan(record, {
    id: "plan-9#1",
    title: "IPC Plan",
    summary: "Run steps 1 and 2",
    steps: ["Step 1", "Step 2"],
    updatedAt: 123456,
    sessionId: "ipc-session-1",
  });
  const planState = await invoke("permission-rules:plan-state");
  assert.equal(planState.active, true);
  assert.deepEqual(planState.approvedPlan, {
    id: "plan-9#1",
    title: "IPC Plan",
    summary: "Run steps 1 and 2",
    updatedAt: 123456,
  });
  assert.ok(notifications > 0);
});

test("WorkbenchPermissionRules copy has full native zh/en parity", () => {
  assert.deepEqual(Object.keys(permissionRulesCopy.en).sort(), Object.keys(permissionRulesCopy.zh).sort());
  assert.deepEqual(Object.keys(permissionRulesCopy.en.scopes).sort(), Object.keys(permissionRulesCopy.zh.scopes).sort());
  assert.deepEqual(Object.keys(permissionRulesCopy.en.importSourceLabel).sort(), Object.keys(permissionRulesCopy.zh.importSourceLabel).sort());
  assert.match(permissionRulesCopy.zh.projectTrusted, /[\u4e00-\u9fff]/);
  assert.match(permissionRulesCopy.zh.projectUntrusted, /[\u4e00-\u9fff]/);
  assert.match(permissionRulesCopy.zh.importTitle, /[\u4e00-\u9fff]/);
  assert.doesNotMatch(permissionRulesCopy.en.projectTrusted, /[\u4e00-\u9fff]/);
  assert.doesNotMatch(permissionRulesCopy.en.importTitle, /[\u4e00-\u9fff]/);
});
