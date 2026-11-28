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

import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { createMissionService, registerMissionIpc } from "../electron/orchestration/mission-ipc.cjs";
import { openNativeArtifactStore } from "../electron/artifacts/native.cjs";

const require = createRequire(import.meta.url);
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const run = promisify(execFile);
const MiB = 1024 * 1024;
const base = fileURLToPath(new URL("..", import.meta.url));
const AGENTS_MARKER = "AGENTS-FIXTURE-RULE-41b7";
const planner = { provider: "deck-fixture", modelId: "planner-model", thinkingLevel: "high" };
const executor = { provider: "deck-fixture", modelId: "executor-model", thinkingLevel: "low" };
const PATCH = "*** Begin Patch\n*** Add File: src/feature.txt\n+executor change\n*** End Patch";

async function git(cwd, ...args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function until(read, label, timeout = 20_000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(25);
  } while (Date.now() < end);
  assert.fail("Timed out waiting for " + label);
}

const scripts = {
  // A read-only Planner tries to write, then reads the project instructions.
  "plan-read": ({ turn }) => [
    { delay: 60, tool: { name: "apply_patch", arguments: { patch: PATCH.replace("src/feature.txt", "planner-wrote.txt") } } },
    { delay: 60, tool: { name: "read", arguments: { path: "AGENTS.md" } } },
    { text: "The implementation plan is ready." },
  ][Math.min(turn, 2)],
  "exec-patch": ({ turn }) => [
    { delay: 60, tool: { name: "apply_patch", arguments: { patch: PATCH } } },
    { text: "Applied the scoped change." },
  ][Math.min(turn, 1)],
  decision: ({ turn, lastToolResult }) => turn === 0
    ? { tool: { name: "request_decision", arguments: { question: "Which scope should this task keep?", options: ["Keep scope", "Expand scope"] } } }
    : { text: "Continuing with: " + (lastToolResult ?? "none") },
  artifact: ({ turn }) => turn === 0 ? { tool: { name: "publish_artifact", arguments: { kind: "plan", title: "Fixture blueprint", content: {
    overview: "Modules, impact and checks for the fixture.",
    sections: [{ id: "core", title: "Core module", body: "Change the core module.", files: [{ path: "src/app.ts" }],
      verification: ["Run the fixture test"], dependsOn: [] }],
  } } } } : { text: "Published the blueprint." },
  hold: ({ turn }) => turn === 0 ? { delay: 450, tool: { name: "ls", arguments: { path: "." } } } : { delay: 250, text: "Listed." },
};

async function fixture(t, options = {}) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-mission-control-test-"));
  const repo = path.join(root, "repository");
  const app = path.join(root, "app");
  const state = path.join(app, "workspace");
  const agentDir = path.join(root, "pi");
  const provider = await startScriptedProvider({ scripts, defaultScript: "hold" });
  const closes = [];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    await provider.close();
    assert.equal(path.dirname(await fs.realpath(root)), temporary);
    await fs.rm(root, { recursive: true, force: true });
  });
  await Promise.all([path.join(repo, "src"), app, agentDir].map((folder) => fs.mkdir(folder, { recursive: true })));
  await git(repo, "init", "-b", "main");
  await git(repo, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(repo, "AGENTS.md"), "# Project rules\n" + AGENTS_MARKER + ": keep edits inside src/.\n");
  await fs.writeFile(path.join(repo, "src", "app.ts"), "export const ready = true;\n");
  await git(repo, "add", "--", ".");
  await git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  const models = ["planner-model", "executor-model"].map((id) => ({ id, name: id, input: ["text"], reasoning: true,
    contextWindow: 32_768, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
    "deck-fixture": { baseUrl: provider.url, api: "openai-completions", apiKey: "loopback-fixture", models },
  } }));
  await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const registry = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
  const databasePath = path.join(app, "missions.sqlite");
  const artifactPath = path.join(app, "artifacts.sqlite");
  const artifacts = openNativeArtifactStore(artifactPath, state);
  const worker = {
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    resolveScopeExtension: () => path.join(base, "resources", "pi-extensions", "mission-scope.ts"),
    resolveWorkspaceExtension: () => path.join(base, "resources", "pi-extensions", "workbench-tools.ts"),
    resolveArtifactExtension: () => path.join(base, "resources", "pi-extensions", "artifacts.ts"),
    resolveArtifactDatabase: () => artifactPath,
    workspaceStateDirectory: () => state,
    sessionDirectory: (task) => path.join(app, "mission-sessions", task.id),
    childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" }),
    offline: true,
  };
  const record = { config: { cwd: repo, surface: "codex", routeTier: "full" } };
  const errors = [];
  const open = (extra = {}) => {
    const service = createMissionService({
      databasePath, workspace: createWorkspaceBridge(state), worker, artifacts: { list: (scope) => artifacts.list(scope),
        read: (scope, id, revision) => artifacts.read(scope, id, revision) },
      settingsPath: path.join(app, "mission-scheduler.json"),
      readSelectedState: async () => ({ model: registry.getModel(planner.provider, planner.modelId), thinkingLevel: planner.thinkingLevel }),
      resolveConfiguredModel: async (_record, model) => registry.getModel(model.provider, model.modelId),
      schedulerOptions: { pollMs: 25, reserveBytes: 0, memoryBudgetBytes: 16_384 * MiB, freeMemory: () => 16_384 * MiB,
        onError: (error) => errors.push(error), ...options.scheduler },
      ...extra,
    });
    closes.push(() => service.close());
    return service;
  };
  closes.push(() => artifacts.close());
  return { root, repo, app, provider, record, open, errors, databasePath };
}

const settled = (task) => ["completed", "failed", "cancelled", "blocked", "interrupted"].includes(task?.state);

test("Planner and Executor run actual Pi workers on their own model and thinking budget, recorded in the run log", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t);
  const service = f.open();
  const plan = await service.create(f.record, { title: "Role split", tasks: [
    { key: "plan", title: "Plan the change", role: "planner", text: "[[script:plan-read]] Plan the fixture change.", model: planner, workspaceKey: "plan" },
    { key: "build", title: "Apply the change", role: "executor", text: "[[script:exec-patch]] Apply the fixture change.", model: executor,
      dependsOn: ["plan"], workspaceKey: "plan" },
  ] });
  const started = await service.start(f.record, plan.id);
  assert.equal(started.state, "active");
  const done = await until(async () => {
    const [current] = await service.list(f.record);
    return current.tasks.every(({ task }) => settled(task)) && current;
  }, "both role workers to settle");
  const [planned, built] = done.tasks;
  assert.deepEqual([planned.task.state, built.task.state], ["completed", "completed"], JSON.stringify(f.errors.map(String)));

  // The run log carries the assignment Pi reported after loading each worker.
  assert.deepEqual(planned.task.run.model, planner);
  assert.deepEqual(built.task.run.model, executor);
  assert.equal(planned.task.run.role, "planner");
  assert.equal(built.task.run.role, "executor");
  assert.equal(planned.task.run.toolCalls, 2);
  assert.equal(planned.task.run.turns, 3);
  assert.equal(built.task.run.toolCalls, 1);
  assert.ok(planned.task.run.tokens.input > 0 && planned.task.run.tokens.output > 0);
  const events = await service.events(f.record, plan.id);
  const assignments = events.filter((event) => event.kind === "started").map(({ taskKey, data }) => ({ taskKey, ...data }));
  assert.deepEqual(assignments, [{ taskKey: "plan", role: "planner", ...planner }, { taskKey: "build", role: "executor", ...executor }]);
  // Tool starts carry the running call count; tool ends clear the active tool.
  assert.deepEqual(events.filter((event) => event.kind === "tool" && event.data?.toolCalls).map(({ taskKey, data }) => [taskKey, data.activeTool, data.toolCalls]),
    [["plan", "apply_patch", 1], ["plan", "read", 2], ["build", "apply_patch", 1]]);
  assert.ok(events.some((event) => event.kind === "tool" && event.taskKey === "plan" && !event.data), "tool end clears the active tool");
  const completedPlan = events.find((event) => event.taskKey === "plan" && event.kind === "completed").sequence;
  assert.ok(completedPlan < events.find((event) => event.taskKey === "build" && event.kind === "started").sequence);

  // The provider fixture saw each role's own model and reasoning budget.
  const byRole = (role) => f.provider.requests.filter((request) => request.role === role);
  assert.deepEqual([...new Set(byRole("planner").map((request) => request.model))], ["planner-model"]);
  assert.deepEqual([...new Set(byRole("planner").map((request) => request.reasoningEffort))], ["high"]);
  assert.deepEqual([...new Set(byRole("executor").map((request) => request.model))], ["executor-model"]);
  assert.deepEqual([...new Set(byRole("executor").map((request) => request.reasoningEffort))], ["low"]);
  assert.ok(f.provider.requests.every((request) => request.system.includes(AGENTS_MARKER)), "AGENTS.md reached every worker");

  // Planner is read-only: no write tool is offered and its attempted patch is refused.
  assert.ok(byRole("planner").every((request) => !request.tools.includes("apply_patch")));
  assert.ok(byRole("executor").every((request) => request.tools.includes("apply_patch")));
  assert.match(byRole("planner")[1].lastToolResult, /apply_patch|not found|unavailable|unknown/i);
  const checkout = planned.task.cwd;
  await assert.rejects(fs.stat(path.join(checkout, "planner-wrote.txt")), { code: "ENOENT" });
  assert.equal(await fs.readFile(path.join(checkout, "src", "feature.txt"), "utf8"), "executor change\n");
  await assert.rejects(fs.stat(path.join(f.repo, "src", "feature.txt")), { code: "ENOENT" });
  assert.deepEqual(f.provider.rejected, []);
});

test("a worker decision waits in the inbox and the owner's choice returns to the same Pi worker", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t);
  const channels = new Map();
  const bound = registerMissionIpc({ ipcMain: { handle: (channel, handler) => channels.set(channel, handler), removeHandler: (channel) => channels.delete(channel) },
    recordForEvent: () => f.record, createService: () => f.open() });
  t.after(() => bound.dispose());
  const invoke = (channel, input) => channels.get("workbench:mission-" + channel)({}, input);
  const plan = await invoke("create", { title: "Owner decision", tasks: [
    { key: "ask", title: "Ask the owner", role: "reviewer", text: "[[script:decision]] Decide the scope.", model: executor },
  ] });
  await invoke("start", plan.id);
  const [question] = await until(async () => {
    const items = await invoke("inbox");
    return items.length ? items : undefined;
  }, "the decision to reach the inbox");
  assert.equal(question.method, "select");
  assert.equal(question.title, "Which scope should this task keep?");
  assert.deepEqual(question.options, ["Keep scope", "Expand scope"]);
  assert.equal(question.connected, true);
  assert.equal(question.workflowAttempt, false);
  assert.equal(question.planTitle, "Owner decision");
  const waiting = bound.listTasks().find((task) => task.id === question.taskId);
  assert.equal(waiting.missionState, "awaiting_input");
  assert.equal(waiting.activeTool, "request_decision");
  await assert.rejects(invoke("approval-reply", { taskId: question.taskId, requestId: question.id, value: "Something else" }), /does not match/);
  assert.deepEqual(await invoke("approval-reply", { taskId: question.taskId, requestId: question.id, value: "Keep scope" }), { submitted: true });
  await until(() => bound.listTasks().find((task) => task.id === question.taskId)?.missionState === "completed", "the worker to finish");
  assert.deepEqual(await invoke("inbox"), []);
  const final = f.provider.requests.at(-1);
  assert.equal(final.turn, 1);
  assert.match(final.lastToolResult, /Owner decision: Keep scope/);
  const events = await invoke("events", { missionId: plan.id });
  assert.deepEqual(events.map(({ kind }) => kind).filter((kind) => ["awaiting_input", "approval_submitted", "completed"].includes(kind)),
    ["awaiting_input", "approval_submitted", "completed"]);
});

test("task cards read the artifacts their worker published under its own task scope", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t);
  const service = f.open();
  const other = { config: { ...f.record.config, cwd: f.root } };
  const plan = await service.create(f.record, { title: "Artifacts", tasks: [
    { key: "blueprint", title: "Publish blueprint", role: "planner", text: "[[script:artifact]] Publish the blueprint.", model: planner },
  ] });
  await service.start(f.record, plan.id);
  const task = await until(async () => {
    const [current] = await service.list(f.record);
    return settled(current.tasks[0].task) && current.tasks[0].task;
  }, "the artifact worker to settle");
  assert.equal(task.state, "completed");
  const listed = await service.taskArtifacts(f.record, task.id);
  assert.deepEqual(listed.map(({ kind, title, revision }) => ({ kind, title, revision })), [{ kind: "plan", title: "Fixture blueprint", revision: 1 }]);
  const artifact = await service.taskArtifact(f.record, { taskId: task.id, id: listed[0].id });
  assert.deepEqual(artifact.content.sections[0].verification, ["Run the fixture test"]);
  assert.deepEqual(artifact.content.sections[0].files.map(({ path: file }) => file), ["src/app.ts"]);
  await assert.rejects(service.taskArtifacts(other, task.id), /does not belong/);
});

test("scheduler limits apply to the next claim, persist across reopen and admit that many concurrent workers", { timeout: 90_000 }, async (t) => {
  const f = await fixture(t);
  const first = f.open();
  assert.deepEqual(await first.schedulerSettings(f.record), { concurrency: 2, localModelConcurrency: 1 });
  await assert.rejects(first.configureScheduler(f.record, { concurrency: 3, localModelConcurrency: 4 }), /no more local slots/);
  await assert.rejects(first.configureScheduler(f.record, { concurrency: 11, localModelConcurrency: 1 }), /1–10/);
  assert.deepEqual(await first.configureScheduler(f.record, { concurrency: 3, localModelConcurrency: 3 }), { concurrency: 3, localModelConcurrency: 3 });
  await first.close();
  const service = f.open();
  assert.deepEqual(await service.schedulerSettings(f.record), { concurrency: 3, localModelConcurrency: 3 });
  const plan = await service.create(f.record, { title: "Three in parallel", tasks: ["a", "b", "c"].map((key) => ({
    key, title: "Worker " + key, role: "reviewer", text: "[[script:hold]] Inspect the checkout.", model: executor, workspaceKey: key,
  })) });
  await service.start(f.record, plan.id);
  let peak = 0;
  await until(async () => {
    const [current] = await service.list(f.record);
    peak = Math.max(peak, current.tasks.filter(({ task }) => task?.state === "running").length);
    return current.tasks.every(({ task }) => settled(task));
  }, "three workers to finish");
  const [current] = await service.list(f.record);
  assert.deepEqual(current.tasks.map(({ task }) => task.state), ["completed", "completed", "completed"]);
  assert.equal(peak, 3);
  assert.equal(new Set(current.tasks.map(({ task }) => task.resource.worktreeId)).size, 3);
  assert.ok(current.tasks.every(({ task }) => task.run.toolCalls === 1 && task.run.lastTool === "ls"));
});
