import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

import { computeMissionDagLayout } from "../src/missionState.ts";
import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { createMissionService, registerMissionIpc } from "../electron/orchestration/mission-ipc.cjs";
import { readMissionTaskDiff } from "../electron/orchestration/task-diff.cjs";
import { AgentProfileStore } from "../electron/agents/store.cjs";

const require = createRequire(import.meta.url);
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const run = promisify(execFile);
const MiB = 1024 * 1024;
const base = fileURLToPath(new URL("..", import.meta.url));
const plannerModel = { provider: "dag-fixture", modelId: "planner-model", thinkingLevel: "high" };
const executorModel = { provider: "dag-fixture", modelId: "executor-model", thinkingLevel: "low" };
const PATCH = "*** Begin Patch\n*** Add File: src/dag-feature.txt\n+line one\n+line two\n*** End Patch";

async function git(cwd, ...args) {
  return (await run("git", ["-C", cwd, ...args], {
    windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" },
  })).stdout.trimEnd();
}

async function until(read, label, timeout = 25_000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(30);
  } while (Date.now() < end);
  assert.fail("Timed out waiting for " + label);
}

const scripts = {
  "persona-audit": ({ turn }) => [
    { delay: 40, tool: { name: "read", arguments: { path: "src/app.ts" } } },
    { text: "Audit finished cleanly." },
  ][Math.min(turn, 1)],
  "persona-build": ({ turn }) => [
    { delay: 40, tool: { name: "apply_patch", arguments: { patch: PATCH } } },
    { text: "Built the new feature file." },
  ][Math.min(turn, 1)],
};

test("computeMissionDagLayout computes deterministic topological layers and Bezier edges", () => {
  assert.deepEqual(computeMissionDagLayout([]), { nodes: [], edges: [], width: 0, height: 0, layers: 0 });

  // Diamond DAG: root -> (left, right) -> join
  const layout = computeMissionDagLayout([
    { id: "t1", key: "root", title: "Architect", role: "Architect", state: "completed", dependsOn: [] },
    { id: "t2", key: "left", title: "Backend", role: "Executor", state: "running", dependsOn: ["root"] },
    { id: "t3", key: "right", title: "Frontend", role: "Executor", state: "running", dependsOn: ["root"] },
    { id: "t4", key: "join", title: "QA Reviewer", role: "QA Reviewer", state: "queued", dependsOn: ["left", "right"] },
  ]);

  assert.equal(layout.layers, 3);
  assert.equal(layout.nodes.length, 4);
  assert.equal(layout.edges.length, 4);
  const byKey = new Map(layout.nodes.map((node) => [node.key, node]));
  assert.equal(byKey.get("root").layer, 0);
  assert.equal(byKey.get("left").layer, 1);
  assert.equal(byKey.get("right").layer, 1);
  assert.equal(byKey.get("join").layer, 2);
  assert.ok(byKey.get("join").x > byKey.get("left").x);
  assert.ok(byKey.get("left").x > byKey.get("root").x);
  assert.ok(layout.edges.every((edge) => edge.path.startsWith("M ") && edge.path.includes(" C ")));
});

test("readMissionTaskDiff reads modified and untracked files via hardened-git", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-task-diff-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await git(root, "init", "-b", "main");
  await git(root, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(root, "tracked.txt"), "hello\nworld\n");
  await git(root, "add", "--", ".");
  await git(root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "init");

  await fs.writeFile(path.join(root, "tracked.txt"), "hello\nbeichen\nworld\n");
  await fs.writeFile(path.join(root, "added.txt"), "brand new\nline 2\n");

  const result = await readMissionTaskDiff({ cwd: root });
  const byPath = new Map(result.files.map((item) => [item.path, item]));
  assert.equal(byPath.get("tracked.txt")?.status, "modified");
  assert.equal(byPath.get("tracked.txt")?.added, 1);
  assert.match(byPath.get("tracked.txt")?.diff, /\+beichen/);
  assert.equal(byPath.get("added.txt")?.status, "added");
  assert.equal(byPath.get("added.txt")?.added, 2);
  assert.match(byPath.get("added.txt")?.diff, /\+brand new/);
});

test("Mission Control runs custom agent personas, reports telemetry, and returns worktree task diffs", { timeout: 60_000 }, async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-dag-telemetry-test-"));
  const repo = path.join(root, "repo");
  const appDir = path.join(root, "app");
  const stateDir = path.join(appDir, "workspace");
  const agentDir = path.join(root, "pi");
  const provider = await startScriptedProvider({ scripts, defaultScript: "persona-audit" });
  const closes = [];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    await provider.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  await Promise.all([path.join(repo, "src"), appDir, agentDir].map((dir) => fs.mkdir(dir, { recursive: true })));
  await git(repo, "init", "-b", "main");
  await git(repo, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(repo, "src", "app.ts"), "export const ok = true;\n");
  await git(repo, "add", "--", ".");
  await git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "seed");

  const models = ["planner-model", "executor-model"].map((id) => ({
    id, name: id, input: ["text"], reasoning: true,
    contextWindow: 32_768, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }));
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({
    providers: { "dag-fixture": { baseUrl: provider.url, api: "openai-completions", apiKey: "loopback", models } },
  }));
  await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const registry = await ModelRuntime.create({
    authPath: path.join(agentDir, "auth.json"),
    modelsPath: path.join(agentDir, "models.json"),
    allowModelNetwork: false,
  });

  const agentStore = new AgentProfileStore({ userDataDir: appDir, isProjectTrusted: () => false });
  const CUSTOM_MARKER = "CUSTOM-AUDITOR-PROMPT-91a3";
  agentStore.save({
    id: "custom-auditor",
    name: "Custom Auditor",
    description: "Read-only custom auditor persona.",
    systemPrompt: `${CUSTOM_MARKER}: inspect files without writing.`,
    permissionCeiling: "plan",
    allowedTools: ["read", "ls"],
    memoryScope: "project",
  });
  agentStore.save({
    id: "custom-builder",
    name: "Custom Builder",
    description: "Worktree patch builder.",
    systemPrompt: "Apply scoped patches cleanly.",
    permissionCeiling: "accept-edits",
    allowedTools: ["read", "apply_patch", "finish_task"],
    memoryScope: "project",
  });

  const worker = {
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    resolveScopeExtension: () => path.join(base, "resources", "pi-extensions", "mission-scope.ts"),
    resolveWorkspaceExtension: () => path.join(base, "resources", "pi-extensions", "workbench-tools.ts"),
    workspaceStateDirectory: () => stateDir,
    sessionDirectory: (task) => path.join(appDir, "mission-sessions", task.id),
    childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" }),
    offline: true,
  };
  const record = { config: { cwd: repo, surface: "codex", routeTier: "full" } };
  const errors = [];
  const channels = new Map();
  const bound = registerMissionIpc({
    ipcMain: { handle: (ch, fn) => channels.set(ch, fn), removeHandler: (ch) => channels.delete(ch) },
    recordForEvent: () => record,
    createService: () => createMissionService({
      databasePath: path.join(appDir, "missions.sqlite"),
      workspace: createWorkspaceBridge(stateDir),
      worker,
      resolveAgent: (id, cwd) => agentStore.get(id, cwd),
      readSelectedState: async () => ({ model: registry.getModel(plannerModel.provider, plannerModel.modelId), thinkingLevel: "high" }),
      resolveConfiguredModel: async (_record, selection) => registry.getModel(selection.provider, selection.modelId),
      schedulerOptions: { pollMs: 25, reserveBytes: 0, memoryBudgetBytes: 16_384 * MiB, freeMemory: () => 16_384 * MiB, onError: (err) => errors.push(err) },
    }),
  });
  closes.push(() => bound.dispose());

  assert.ok(channels.has("workbench:mission-task-diff"));
  assert.ok(channels.has("workbench:mission-telemetry"));

  const invoke = (suffix, input) => channels.get("workbench:mission-" + suffix)({}, input);

  // Create a 2-step DAG using custom personas via both `role: "agent:<id>"` and `agentId`.
  const plan = await invoke("create", {
    title: "Custom Persona Swarm",
    tasks: [
      { key: "audit", title: "Audit source", role: "agent:custom-auditor", text: "[[script:persona-audit]] Inspect src/app.ts.", model: plannerModel, workspaceKey: "wt-main" },
      { key: "build", title: "Write feature", role: "executor", agentId: "custom-builder", text: "[[script:persona-build]] Add feature file.", model: executorModel, dependsOn: ["audit"], workspaceKey: "wt-main" },
    ],
  });

  await invoke("start", plan.id);
  const done = await until(async () => {
    const [current] = await invoke("list");
    return current.tasks.every(({ task }) => task && ["completed", "failed", "cancelled", "blocked", "interrupted"].includes(task.state)) && current;
  }, "custom persona swarm to finish");

  const [auditRow, buildRow] = done.tasks;
  assert.equal(auditRow.task.state, "completed", `audit failed: ${JSON.stringify(auditRow.task)} errors=${errors.map(String)}`);
  assert.equal(buildRow.task.state, "completed", `build failed: ${JSON.stringify(buildRow.task)} errors=${errors.map(String)}`);

  // Custom auditor system prompt reached Pi and read-only ceiling excluded write/shell tools!
  const auditorReqs = provider.requests.filter((req) => req.system.includes(CUSTOM_MARKER));
  assert.ok(auditorReqs.length >= 1, "custom persona systemPrompt reached worker");
  assert.ok(auditorReqs.every((req) => !req.tools.includes("apply_patch") && !req.tools.includes("beichen_powershell")));

  // Telemetry IPC returns per-worker tokens, latency, dependencies, and totals.
  const telemetry = await invoke("telemetry", plan.id);
  assert.equal(telemetry.missionId, plan.id);
  assert.equal(telemetry.tasks.length, 2);
  assert.equal(telemetry.tasks[0].role, "agent:custom-auditor");
  assert.equal(telemetry.tasks[1].role, "agent:custom-builder");
  assert.deepEqual(telemetry.tasks[1].dependsOn, [auditRow.task.id]);
  assert.ok(telemetry.totalInputTokens > 0);
  assert.ok(telemetry.totalOutputTokens > 0);
  assert.ok(telemetry.elapsedMs >= 0);

  // Task Diff IPC returns the real worktree Git diff for the builder task.
  const diff = await invoke("task-diff", buildRow.task.id);
  assert.ok(diff.files.some((file) => file.path === "src/dag-feature.txt" && file.status === "added" && file.added === 2));
});
