import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

import {
  buildAgentPromptEnvelope,
  buildSwarmDraftFromGoal,
  parseAgentMention,
  parseSwarmCommand,
  resolveAgentPromptPrefix,
} from "../src/agents/agentMentionCommand.ts";

const require = createRequire(import.meta.url);
const {
  BUILTIN_AGENTS,
  clampPermissionCeiling,
  missionRoleForAgent,
  normalizeAgentProfile,
} = require("../electron/agents/schema.cjs");
const { AgentProfileStore } = require("../electron/agents/store.cjs");
const { installAgentStudioDomain, IPC_CHANNELS } = require("../electron/agents/desktop.cjs");

function mkTempWorkspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-agent-studio-test-"));
  const userData = path.join(root, "userData");
  const project = path.join(root, "project");
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, userData, project };
}

test("schema ships 4 starter personas and enforces permission ceiling clamping", () => {
  assert.equal(BUILTIN_AGENTS.length, 4);
  assert.deepEqual(
    BUILTIN_AGENTS.map((a) => a.id),
    ["architect", "security-auditor", "deep-researcher", "qa-reviewer"],
  );

  // Never elevate above active session mode.
  assert.equal(clampPermissionCeiling("auto", "plan"), "plan");
  assert.equal(clampPermissionCeiling("auto", "manual"), "manual");
  assert.equal(clampPermissionCeiling("accept-edits", "manual"), "manual");
  assert.equal(clampPermissionCeiling("plan", "auto"), "plan");
  assert.equal(clampPermissionCeiling("acceptEdits", "auto"), "accept-edits");
  assert.equal(clampPermissionCeiling("default", "auto"), "manual");

  // Plan ceiling strips write tools automatically.
  const normalized = normalizeAgentProfile({
    name: "Strict Analyst",
    systemPrompt: "Inspect code only.",
    permissionCeiling: "plan",
    allowedTools: ["read", "grep", "apply_patch", "beichen_powershell"],
  });
  assert.equal(normalized.id, "strict-analyst");
  assert.deepEqual(normalized.allowedTools, ["read", "grep"]);
  assert.equal(missionRoleForAgent(normalized), "planner");

  const editor = normalizeAgentProfile({
    name: "Patch Worker",
    systemPrompt: "Fix bugs cleanly.",
    permissionCeiling: "accept-edits",
    allowedTools: ["read", "apply_patch", "finish_task"],
  });
  assert.equal(missionRoleForAgent(editor), "executor");
});

test("AgentProfileStore persists user agents atomically and protects builtins", (t) => {
  const { userData, project } = mkTempWorkspace(t);
  const store = new AgentProfileStore({ userDataDir: userData, isProjectTrusted: () => false });

  // Builtins are present and read-only.
  const initial = store.list(project);
  assert.equal(initial.length, 4);
  assert.throws(() => store.save({ id: "architect", name: "Override", systemPrompt: "Hack" }), /read-only|conflicts/i);
  assert.throws(() => store.remove("architect"), /cannot be deleted/i);

  // Create custom user agent.
  const created = store.save({
    id: "perf-tuner",
    name: "Performance Tuner",
    nameZh: "性能优化师",
    description: "Profiles bundle size and hot paths.",
    systemPrompt: "Profile startup latency and memory usage.",
    allowedTools: ["read", "grep", "find", "ls"],
    permissionCeiling: "plan",
    memoryScope: "global",
    tags: ["perf", "bundle"],
  });
  assert.equal(created.scope, "user");
  assert.equal(fs.existsSync(path.join(userData, "agents", "perf-tuner.json")), true);

  // Reopen store to confirm durable persistence.
  const reopened = new AgentProfileStore({ userDataDir: userData, isProjectTrusted: () => false });
  const loaded = reopened.get("perf-tuner");
  assert.equal(loaded?.name, "Performance Tuner");
  assert.equal(loaded?.nameZh, "性能优化师");
  assert.equal(loaded?.memoryScope, "global");

  // Duplicate builtin into editable user copy.
  const dup = reopened.duplicate("architect");
  assert.equal(dup.scope, "user");
  assert.equal(dup.id, "architect-copy");
  assert.ok(reopened.get("architect-copy"));

  // Export & import JSON round-trip.
  const exportedJson = reopened.serializeProfile("perf-tuner");
  const imported = reopened.importProfileJson(exportedJson);
  assert.equal(imported.id, "perf-tuner");
  assert.throws(() => reopened.importProfileJson("{not-json"), /not valid JSON/i);

  // Remove user agents cleanly.
  assert.deepEqual(reopened.remove("perf-tuner"), { ok: true });
  assert.equal(reopened.get("perf-tuner"), null);
});

test("project-scoped agents in .beichen/agents are strictly project-trust gated", (t) => {
  const { userData, project } = mkTempWorkspace(t);
  const projectAgentsDir = path.join(project, ".beichen", "agents");
  fs.mkdirSync(projectAgentsDir, { recursive: true });
  fs.writeFileSync(
    path.join(projectAgentsDir, "repo-guard.json"),
    JSON.stringify({
      id: "repo-guard",
      scope: "project",
      name: "Repo Guard",
      description: "Project-specific invariant checker.",
      systemPrompt: "Check repository invariants.",
      permissionCeiling: "plan",
      memoryScope: "project",
    }),
  );

  let trusted = false;
  const store = new AgentProfileStore({ userDataDir: userData, isProjectTrusted: () => trusted });

  // Untrusted workspace MUST NOT load or save project agents.
  assert.equal(store.get("repo-guard", project), null);
  assert.equal(store.list(project).some((item) => item.id === "repo-guard"), false);
  assert.throws(
    () => store.save({ id: "untrusted-agent", scope: "project", name: "Sneaky", systemPrompt: "Do stuff" }, project),
    /must be trusted/i,
  );

  // Path traversal IDs are always rejected.
  assert.throws(() => store.save({ id: "../evil", name: "Evil", systemPrompt: "No" }, project), /Invalid|id/i);

  // Once workspace is trusted, project agents load and save cleanly.
  trusted = true;
  const loaded = store.get("repo-guard", project);
  assert.equal(loaded?.scope, "project");
  assert.equal(loaded?.name, "Repo Guard");

  const savedProject = store.save(
    {
      id: "release-helper",
      scope: "project",
      name: "Release Helper",
      systemPrompt: "Verify changelog and release tags.",
      permissionCeiling: "manual",
    },
    project,
  );
  assert.equal(savedProject.scope, "project");
  assert.equal(fs.existsSync(path.join(projectAgentsDir, "release-helper.json")), true);

  // Revoking trust hides project agents immediately.
  trusted = false;
  assert.equal(store.get("release-helper", project), null);
  assert.equal(store.get("repo-guard", project), null);
});

test("installAgentStudioDomain wires frozen IPC channels, emits changes, and disposes cleanly", async (t) => {
  const { userData, project } = mkTempWorkspace(t);
  const handlers = new Map();
  let changedEvents = 0;
  const ipcMain = {
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); },
  };
  const windows = new Map([
    [1, { closed: false, window: { isDestroyed: () => false, webContents: { send(ch) { if (ch === "agents:changed") changedEvents++; } } } }],
  ]);

  const domain = installAgentStudioDomain({
    ipcMain,
    dialog: {
      async showSaveDialog() { return { canceled: false, filePath: path.join(userData, "exported.json") }; },
      async showOpenDialog() { return { canceled: false, filePaths: [path.join(userData, "exported.json")] }; },
    },
    userData,
    recordForEvent: () => ({ config: { cwd: project } }),
    windows,
    projectTrust: () => ({ view: () => ({ state: "untrusted" }) }),
  });

  for (const ch of IPC_CHANNELS) {
    assert.ok(handlers.has(ch), `handler registered for ${ch}`);
  }

  const list = await handlers.get("agents:list")({});
  assert.equal(list.length, 4);

  const saved = await handlers.get("agents:save")({}, {
    id: "ipc-agent",
    name: "IPC Agent",
    systemPrompt: "Handle IPC verification.",
    permissionCeiling: "plan",
  });
  assert.equal(saved.id, "ipc-agent");
  assert.equal(changedEvents, 1);

  const exported = await handlers.get("agents:export")({}, "ipc-agent");
  assert.equal(exported.ok, true);
  assert.equal(fs.existsSync(exported.path), true);

  const imported = await handlers.get("agents:import")({});
  assert.equal(imported.ok, true);
  assert.equal(imported.profile.id, "ipc-agent");
  assert.equal(changedEvents, 2);

  domain.dispose();
  assert.equal(handlers.size, 0);
});

test("@agent:<id> and /swarm command helpers resolve personas and build multi-agent drafts", async () => {
  assert.deepEqual(parseAgentMention("@agent:security-auditor Check IPC handlers"), {
    agentId: "security-auditor",
    prompt: "Check IPC handlers",
  });
  assert.equal(parseAgentMention("hello world"), null);

  assert.deepEqual(parseSwarmCommand("/swarm @agent:architect @agent:qa-reviewer Upgrade telemetry"), {
    goal: "Upgrade telemetry",
    agentIds: ["architect", "qa-reviewer"],
  });

  const envelope = buildAgentPromptEnvelope(BUILTIN_AGENTS[1], "Audit store.cjs", "en");
  assert.match(envelope, /id="security-auditor"/);
  assert.match(envelope, /permission_ceiling="plan"/);
  assert.match(envelope, /Audit store\.cjs/);

  const draft = buildSwarmDraftFromGoal("Build DAG view", BUILTIN_AGENTS, "zh", ["architect", "qa-reviewer"]);
  assert.equal(draft.tasks.length, 2);
  assert.equal(draft.tasks[0].agentId, "architect");
  assert.equal(draft.tasks[0].role, "planner");
  assert.equal(draft.tasks[1].agentId, "qa-reviewer");
  assert.equal(draft.tasks[1].role, "executor");
  assert.deepEqual(draft.tasks[1].dependsOn, [draft.tasks[0].key]);

  // Test resolveAgentPromptPrefix against mocked global window.beichen.agentStudio
  const toasts = [];
  const prevWindow = globalThis.window;
  globalThis.window = {
    beichen: {
      agentStudio: {
        async get(id) { return BUILTIN_AGENTS.find((item) => item.id === id) ?? null; },
        async list() { return [...BUILTIN_AGENTS]; },
      },
    },
  };
  try {
    const resolved = await resolveAgentPromptPrefix("@agent:architect Plan Wave 3", {
      locale: "en",
      setToast: (msg) => toasts.push(msg),
    });
    assert.equal(resolved.agentId, "architect");
    assert.match(resolved.message, /<agent_persona id="architect"/);
    assert.match(resolved.message, /Plan Wave 3/);
    assert.equal(toasts.length, 1);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
