import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { createMissionService, registerMissionIpc } from "../electron/orchestration/mission-ipc.cjs";
import { createMissionTransportFactory } from "../electron/orchestration/mission-transport.cjs";
import { MissionScheduler } from "../electron/orchestration/mission-scheduler.cjs";

const run = promisify(execFile);
const MiB = 1024 * 1024;
const base = fileURLToPath(new URL("..", import.meta.url));
const defaultSelection = { provider: "mission-fixture", modelId: "planner-fixture", thinkingLevel: "medium" };
const configured = { provider: "mission-fixture", modelId: "executor-fixture", thinkingLevel: "low" };

async function git(cwd, ...args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function until(read) {
  const end = Date.now() + 6_000;
  do {
    const result = read();
    if (result) return result;
    await delay(20);
  } while (Date.now() < end);
  assert.fail("Mission state did not arrive");
}

async function fixture(t) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-mission-ipc-test-"));
  const repo = path.join(root, "repository");
  const outside = path.join(root, "other-project");
  const state = path.join(root, "appdata", "workspace");
  const agentDir = path.join(root, "pi");
  const cleanups = [];
  t.after(async () => {
    await Promise.allSettled(cleanups.map((close) => close()));
    assert.equal(path.dirname(await fs.realpath(root)), temporary);
    await fs.rm(root, { recursive: true, force: true });
  });
  await Promise.all([repo, outside, agentDir].map((folder) => fs.mkdir(folder)));
  await git(repo, "init", "-b", "original");
  await fs.writeFile(path.join(repo, "tracked.txt"), "committed checkpoint\n");
  await git(repo, "add", "--", "tracked.txt");
  await git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  const models = ["planner-fixture", "executor-fixture"].map((model) => ({ id: model, name: model, input: ["text"], reasoning: true,
    contextWindow: 32768, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
    "mission-fixture": { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "offline-only", models },
  } }));
  const registry = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
  const workspace = createWorkspaceBridge(state);
  const worker = {
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    resolveScopeExtension: () => path.join(base, "resources", "pi-extensions", "mission-scope.ts"),
    resolveWorkspaceExtension: () => path.join(base, "resources", "pi-extensions", "workbench-tools.ts"),
    workspaceStateDirectory: () => state,
    childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" }),
    offline: true,
  };
  function config(cwd) { return { config: { cwd, surface: "codex", routeTier: "full" } }; }
  return { root, repo, outside, workspace, worker, config, registry, cleanups };
}

test("sender-scoped Mission drafts start into authentic isolated checkouts with role-aware native Pi workers", { timeout: 25_000 }, async (t) => {
  const f = await fixture(t);
  const records = new Map([["source", f.config(f.repo)], ["other", f.config(f.outside)]]);
  const channels = new Map();
  let notifications = 0;
  const bound = registerMissionIpc({ ipcMain: { handle: (channel, handler) => channels.set(channel, handler), removeHandler: (channel) => channels.delete(channel) },
    recordForEvent: (event) => records.get(event.sender), createService: () => createMissionService({
      databasePath: path.join(f.root, "appdata", "missions.sqlite"), workspace: f.workspace, worker: f.worker,
      readSelectedState: async () => ({ model: f.registry.getModel(defaultSelection.provider, defaultSelection.modelId), thinkingLevel: defaultSelection.thinkingLevel }),
      resolveConfiguredModel: async (_record, model) => f.registry.getModel(model.provider, model.modelId),
      notify: () => { notifications++; }, autoDispatch: false,
    }) });
  f.cleanups.push(() => bound.dispose());
  const invoke = (channel, input, sender = "source") => channels.get(`workbench:mission-${channel}`)({ sender }, input);
  const plan = await invoke("create", { title: "Review isolated work", tasks: [
    { key: "plan", title: "Plan", text: "Do not send during this offline test", role: "planner" },
    { key: "implement", title: "Implement", text: "Do not send during this offline test", role: "executor", model: configured, dependsOn: ["plan"] },
    { key: "other", title: "Independent review", text: "Do not send during this offline test", role: "reviewer", workspaceKey: "independent" },
  ] });
  assert.equal(plan.state, "draft");
  assert.ok(plan.tasks.every((task) => task.task === null));
  assert.deepEqual(await invoke("list", undefined, "other"), []);
  await assert.rejects(invoke("start", plan.id, "other"), /does not belong/);
  const changed = path.join(f.repo, "tracked.txt");
  await fs.writeFile(changed, "staged user work\n");
  await git(f.repo, "add", "--", "tracked.txt");
  await fs.writeFile(changed, "unstaged user work\n");
  const originalStatus = await git(f.repo, "status", "--porcelain=v2");
  const started = await invoke("start", plan.id);
  assert.equal(started.state, "active");
  const [planner, executor, reviewer] = started.tasks;
  assert.equal(planner.task.resource.worktreeId, executor.task.resource.worktreeId);
  assert.notEqual(executor.task.resource.worktreeId, reviewer.task.resource.worktreeId);
  assert.deepEqual(executor.task.dependsOn, [planner.task.id]);
  assert.equal(await git(f.repo, "status", "--porcelain=v2"), originalStatus);
  assert.match(await fs.readFile(path.join(executor.task.cwd, "tracked.txt"), "utf8"), /committed checkpoint/);
  assert.deepEqual((await invoke("start", plan.id)).tasks.map(({ task }) => task.id), started.tasks.map(({ task }) => task.id));
  assert.equal((await f.workspace.list()).length, 2);

  // These are the same on-disk managed task worktrees. Boot only, never submit a prompt.
  const open = createMissionTransportFactory({ ...f.worker, validateCheckout: async (workspaceId, cwd) => {
    const status = await f.workspace.status({ workspaceId });
    assert.equal(status.cwd, cwd);
    assert.equal(status.registered, true);
  } });
  for (const [task, selection] of [[planner, defaultSelection], [executor, configured]]) {
    const transport = await open({ ...task.task, payload: { role: task.role, selection } }, { signal: new AbortController().signal });
    try {
      const state = await transport.command({ type: "get_state" });
      assert.equal(state.model.id, selection.modelId);
      assert.equal(state.thinkingLevel, selection.thinkingLevel);
      assert.equal(state.messageCount, 0);
    } finally { await transport.stop(); }
  }
  assert.deepEqual(await invoke("approvals", plan.id), []);
  assert.equal(bound.listTasks().length, 3);
  assert.equal(bound.usesWorktree(executor.task.resource.worktreeId), true);
  await assert.rejects(invoke("cancel-task", executor.task.id, "other"), /does not belong/);
  const cancelled = await invoke("cancel", plan.id);
  assert.equal(cancelled.state, "cancelled");
  assert.ok(cancelled.tasks.every(({ task }) => task.state === "cancelled"));
  assert.equal(bound.usesWorktree(executor.task.resource.worktreeId), false);
  assert.ok(notifications > 0);
  assert.equal(await git(f.repo, "status", "--porcelain=v2"), originalStatus);
});

test("the installed Pi scope extension blocks non-read tools and resolves read paths inside the checkout", async (t) => {
  const f = await fixture(t);
  const original = process.env.BEICHEN_MISSION_ROLE;
  process.env.BEICHEN_MISSION_ROLE = "planner";
  t.after(() => {
    if (original === undefined) delete process.env.BEICHEN_MISSION_ROLE;
    else process.env.BEICHEN_MISSION_ROLE = original;
  });
  const data = path.join(f.root, "pi");
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({ cwd: f.repo, agentDir: data, settingsManager, noExtensions: true,
    noSkills: true, additionalExtensionPaths: [f.worker.resolveScopeExtension()] });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const { session } = await createAgentSession({ cwd: f.repo, agentDir: data, settingsManager, resourceLoader,
    modelRuntime: f.registry, sessionManager: SessionManager.inMemory(f.repo), tools: ["read", "grep", "find", "ls"] });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: "rpc" });
  const call = (toolName, input) => session.extensionRunner.emitToolCall({ type: "tool_call", toolName, toolCallId: "fixture", input });
  assert.equal(await call("read", { path: "tracked.txt" }), undefined);
  assert.equal((await call("read", { path: path.join(f.outside, "never-read") })).block, true);
  assert.equal((await call("read", { path: ".git/config" })).block, true);
  assert.equal((await call("apply_patch", { patch: "never executed" })).block, true);
  assert.equal((await call("powershell", { command: "never executed" })).block, true);
});

test("an observed approval remains pending until the validated response is submitted to the real worker", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  const scheduler = new MissionScheduler({ databasePath: path.join(f.root, "appdata", "approval.sqlite"), pollMs: 25,
    reserveBytes: 0, memoryBudgetBytes: 512 * MiB, freeMemory: () => 1024 * MiB, adapters: {
      gate: { async prepare(task) {
        const child = spawn(process.execPath, ["-e", "process.stdin.once('data', value => { process.exitCode = value.toString() === 'allow' ? 0 : 1; });"],
          { cwd: task.cwd, windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
        const exited = once(child, "exit");
        await once(child, "spawn");
        let replied = false;
        return { pid: child.pid,
          async run({ report }) {
            report({ kind: "started" });
            report({ kind: "awaiting_input", request: { id: "fixture-gate", method: "confirm", title: "Continue the local fixture?" } });
            const [exitCode] = await exited;
            return { state: exitCode === 0 ? "completed" : "failed", exitCode };
          },
          async reply(response) { replied = true; child.stdin.end(response.confirmed ? "allow" : "deny"); },
          async stop() { if (!replied && child.exitCode === null && !child.killed) child.kill("SIGKILL"); await exited; },
        };
      } },
    } });
  f.cleanups.push(() => scheduler.close());
  const mission = await scheduler.enqueue({ title: "Approval fixture", tasks: [{ key: "task", title: "Gate", kind: "gate", cwd: f.repo }] });
  scheduler.start();
  const approval = await until(() => scheduler.approvals(mission.missionId).find((item) => item.state === "pending"));
  assert.equal(scheduler.list(mission.missionId)[0].state, "awaiting_input");
  await assert.rejects(scheduler.replyApproval(approval.taskId, approval.id, { value: "incorrect method" }), /does not match/);
  assert.equal(scheduler.approvals(mission.missionId)[0].state, "pending");
  assert.deepEqual(await scheduler.replyApproval(approval.taskId, approval.id, { confirmed: true }), { submitted: true });
  await until(() => scheduler.list(mission.missionId)[0].state === "completed");
  assert.equal(scheduler.approvals(mission.missionId)[0].state, "submitted");
});


test("cancelling during the last real worktree creation prevents queue publication and persists across reopen", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const ready = Promise.withResolvers();
  const release = Promise.withResolvers();
  const originalGit = await git(f.repo, "worktree", "list", "--porcelain");
  let attemptedDispatch = 0;
  const databasePath = path.join(f.root, "appdata", "missions.sqlite");
  const record = f.config(f.repo);
  const options = {
    databasePath,
    workspace: {
      ...f.workspace,
      async create(input) {
        const worktree = await f.workspace.create(input);
        if (input.entryId === "tail") {
          ready.resolve(worktree);
          await release.promise;
        }
        return worktree;
      },
    },
    worker: {
      ...f.worker,
      resolveNodeRuntime() {
        attemptedDispatch++;
        throw new Error("This cancellation test never starts a model worker");
      },
    },
    readSelectedState: async () => ({
      model: f.registry.getModel(defaultSelection.provider, defaultSelection.modelId),
      thinkingLevel: defaultSelection.thinkingLevel,
    }),
    schedulerOptions: { pollMs: 20, reserveBytes: 0, memoryBudgetBytes: 16_384 * MiB, freeMemory: () => 16_384 * MiB },
  };
  const service = createMissionService(options);
  f.cleanups.push(() => service.close());
  const plan = await service.create(record, { title: "Cancel two checkouts", tasks: [
    { key: "head", title: "Head", role: "planner", workspaceKey: "head", text: "This fixture will not be dispatched" },
    { key: "tail", title: "Tail", role: "executor", workspaceKey: "tail", text: "This fixture will not be dispatched" },
  ] });
  const start = service.start(record, plan.id);
  const cancelledStart = assert.rejects(start, /preparation was cancelled/);
  try {
    const tail = await Promise.race([ready.promise, start]);
    assert.equal((await fs.stat(path.join(tail.cwd, "tracked.txt"))).isFile(), true);
    assert.equal((await f.workspace.list()).length, 0);
    const cancelled = await service.cancel(record, plan.id);
    assert.equal(cancelled.state, "cancelled");
    assert.ok(cancelled.tasks.every(({ task }) => task === null));
  } finally {
    release.resolve();
  }
  await cancelledStart;
  assert.deepEqual(service.listTasks(), []);
  assert.deepEqual(await f.workspace.list(), []);
  assert.equal(await git(f.repo, "worktree", "list", "--porcelain"), originalGit);
  assert.equal(attemptedDispatch, 0);
  await service.close();

  const reopened = createMissionService(options);
  f.cleanups.push(() => reopened.close());
  const [restored] = await reopened.list(record);
  assert.equal(restored.id, plan.id);
  assert.equal(restored.state, "cancelled");
  assert.ok(restored.tasks.every(({ task }) => task === null));
  await assert.rejects(reopened.start(record, plan.id), /plan is cancelled/);
  assert.equal(attemptedDispatch, 0);
});

test("the queue transaction rejects a preparation cancelled from a second SQLite connection", async (t) => {
  const f = await fixture(t);
  const ready = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  const databasePath = path.join(f.root, "appdata", "missions.sqlite");
  const local = new MissionScheduler({ databasePath, adapters: {
    fixture: {
      async validate(payload) {
        ready.resolve();
        await proceed.promise;
        return payload;
      },
      async prepare() { assert.fail("A cancelled preparation must not publish a task"); },
    },
  } });
  const concurrent = new MissionScheduler({ databasePath });
  f.cleanups.push(() => local.close(), () => concurrent.close());
  const plan = { id: "cancel-at-publish", cwd: f.repo, title: "Publication guard", tasks: [], createdAt: Date.now() };
  local.store.addPlan(plan);
  assert.equal(local.store.claimPlan(plan.id), true);
  const attempt = local.enqueue({ id: plan.id, title: plan.title, tasks: [{
    key: "only", kind: "fixture", cwd: f.repo, title: "Never publish",
  }] });
  const rejected = assert.rejects(attempt, /preparation was cancelled/);
  try {
    await Promise.race([ready.promise, attempt]);
    concurrent.cancelPlan(plan.id);
  } finally {
    proceed.resolve();
  }
  await rejected;
  assert.equal(local.store.plans()[0].state, "cancelled");
  assert.deepEqual(local.list(plan.id), []);
  assert.deepEqual(local.events(), []);
});
