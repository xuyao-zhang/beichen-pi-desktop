import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { SessionManager, ModelRuntime, createAgentSession, DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { ArtifactStore } from "../electron/artifacts/store.cjs";
import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { createMissionService, registerMissionIpc } from "../electron/orchestration/mission-ipc.cjs";
import { MissionScheduler } from "../electron/orchestration/mission-scheduler.cjs";
import { createProcessTaskAdapter } from "../electron/orchestration/process-adapter.cjs";
import { createMissionTransportFactory } from "../electron/orchestration/mission-transport.cjs";
import { createPiTaskAdapter } from "../electron/orchestration/pi-adapter.cjs";
import { WorkbenchRuntime } from "../electron/workbench/runtime.cjs";
import { compileWorkflow, commandIntent } from "../electron/workflows/compiler.cjs";
import { WorkflowService } from "../electron/workflows/runtime.cjs";
import { createWorkflowMissionAdapter } from "../electron/workflows/mission-adapter.cjs";
import { registerWorkflowIpc } from "../electron/workflows/ipc.cjs";
import { createWorkflowWorkspaceBridge } from "../electron/workflows/resume.cjs";
import { hasWorkflowAttempt } from "../electron/workflows/store.cjs";

const run = promisify(execFile);
const source = fileURLToPath(new URL("..", import.meta.url));
const selected = {
  planner: { provider: "workflow-fixture", modelId: "planner-fixture", thinkingLevel: "medium" },
  executor: { provider: "workflow-fixture", modelId: "executor-fixture", thinkingLevel: "low" },
  reviewer: { provider: "workflow-fixture", modelId: "planner-fixture", thinkingLevel: "off" },
};

async function git(cwd, args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function fixture(t, { verifyResume, isCheckoutBusy, worktreeAuthority } = {}) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-workflow-test-"));
  const cwd = path.join(root, "repo");
  const other = path.join(root, "other");
  const agentDir = path.join(root, "agent");
  const app = path.join(root, "app");
  const workspaceDir = path.join(app, "workspace");
  await Promise.all([cwd, other, agentDir, app].map((dir) => fs.mkdir(dir)));
  await fs.mkdir(path.join(cwd, "src"));
  await git(cwd, ["init", "-b", "main"]);
  await git(cwd, ["config", "core.autocrlf", "false"]);
  await fs.writeFile(path.join(cwd, "src", "shared.ts"), "const snapshot = true;\n");
  await git(cwd, ["add", "--", "src"]);
  await git(cwd, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "baseline"]);
  const models = [...new Set(Object.values(selected).map((model) => model.modelId))].map((id) => ({
    id, name: id, input: ["text"], reasoning: true, contextWindow: 32_768, maxTokens: 8192,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }));
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
    "workflow-fixture": { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "offline", models },
  } }));
  const registry = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"),
    modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
  const worktree = createWorkspaceBridge(workspaceDir);
  const databasePath = path.join(app, "missions.sqlite");
  const workflowPath = path.join(app, "workflows.sqlite");
  const artifacts = new ArtifactStore({ databasePath: path.join(app, "artifacts.sqlite") });
  const scope = { root: cwd, sessionId: SessionManager.inMemory(cwd).getSessionId() };
  const worker = {
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    resolveScopeExtension: () => path.join(source, "resources", "pi-extensions", "mission-scope.ts"),
    resolveWorkspaceExtension: () => path.join(source, "resources", "pi-extensions", "workbench-tools.ts"),
    workspaceStateDirectory: () => workspaceDir,
    resolveArtifactExtension: () => path.join(source, "resources", "pi-extensions", "artifacts.ts"),
    resolveArtifactDatabase: () => path.join(app, "artifacts.sqlite"),
    childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" }),
    offline: true,
  };
  const closes = [() => artifacts.close()];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const missions = createMissionService({
    databasePath, workspace: createWorkflowWorkspaceBridge({ workspace: worktree, databasePath: workflowPath, isCheckoutBusy }), worker, autoDispatch: false,
    workflowAccess: worktreeAuthority && { ownsAttempt: (id) => hasWorkflowAttempt(workflowPath, id), ...worktreeAuthority },
    resolveConfiguredModel: (_record, model) => registry.getModel(model.provider, model.modelId),
    readSelectedState: () => { assert.fail("Workflow steps require explicit model selection"); },
  });
  closes.push(() => missions.close());
  const record = { config: { cwd, surface: "codex", routeTier: "full" } };
  let current;
  const openService = () => {
    current = new WorkflowService({
      databasePath: workflowPath, artifactStore: artifacts,
      missionAdapter: createWorkflowMissionAdapter({ databasePath, missions, plannerArtifacts: true, resume: true,
        verifyResume: verifyResume && ((layout) => verifyResume(layout, worktree)) }),
      scopeForRecord: () => scope,
    });
    return current;
  };
  openService();
  closes.push(() => current.close());
  return { root, cwd, other, scope, record, missions, artifacts, worker, worktree, databasePath, workflowPath, closes,
    get service() { return current; },
    async reopen() { await current.close(); return openService(); },
  };
}

async function eventually(predicate) {
  const until = Date.now() + 6_000;
  do {
    if (predicate()) return;
    await delay(25);
  } while (Date.now() < until);
  assert.fail("Native workflow receipt did not arrive");
}

function planInput() {
  return { kind: "plan", title: "Reviewed workflow", content: {
    overview: "Project modifications with individual approvals.",
    sections: [
      { id: "edit", title: "Implement", body: "Use the reviewed file plan.", files: [{ path: "src/shared.ts" }],
        verification: ["Check that the project TypeScript is valid."], dependsOn: [] },
      { id: "check", title: "Review", body: "Read the changed artifact.", files: [{ path: "src/shared.ts" }],
        verification: [], dependsOn: ["edit"] },
      { id: "unrelated", title: "Independent document update", body: "Update the second file.", files: [{ path: "src/doc.ts" }],
        verification: [], dependsOn: [] },
    ],
  } };
}

const pointer = (artifact) => ({ id: artifact.id, revision: artifact.revision, contentHash: artifact.contentHash });
const decision = (workflow) => ({ revision: workflow.revision, contentHash: workflow.contentHash });

function workerPayload(fixture, task) {
  const database = new DatabaseSync(fixture.databasePath, { readOnly: true });
  try { return JSON.parse(database.prepare("SELECT payload_json FROM tasks WHERE id=?").get(task.id).payload_json); }
  finally { database.close(); }
}

test("an actual published and exact reviewed Plan controls native Pi Mission creation and checkout boundaries", { timeout: 25_000 }, async (t) => {
  const f = await fixture(t);
  const artifact = await f.artifacts.publish(f.scope, planInput());
  const draft = await f.service.create(f.record, { source: "plan", artifact: pointer(artifact), models: selected,
    overrides: { check: { role: "reviewer" } } });
  assert.equal(draft.state, "draft");
  assert.equal(draft.origin.artifact.contentHash, artifact.contentHash);
  assert.deepEqual(await f.missions.list(f.record), []);
  await assert.rejects(f.service.start(f.record, draft.id, decision(draft)), /workflow_start_requires_review/);
  await assert.rejects(f.service.approve(f.record, draft.id, { ...decision(draft), contentHash: "a".repeat(64) }), /workflow_stale_intent/);
  const approved = await f.service.approve(f.record, draft.id, decision(draft));
  assert.equal(approved.state, "approved");
  assert.deepEqual(await f.missions.list(f.record), []);

  await fs.writeFile(path.join(f.cwd, "src", "shared.ts"), "const user's local edit = true;\n");
  const status = await git(f.cwd, ["status", "--porcelain=v2"]);
  const active = await f.service.start(f.record, draft.id, decision(approved));
  assert.equal(active.state, "active");
  const details = await f.service.details(f.record, active.id);
  const [edit, check, standalone] = details.mission.tasks;
  assert.equal(details.mission.id, active.activeAttemptId);
  const routes = new Map();
  const missionIpc = registerMissionIpc({ ipcMain: { handle: (channel, handler) => routes.set(channel, handler),
    removeHandler: (channel) => routes.delete(channel) }, recordForEvent: () => f.record,
    isWorkflowAttempt: (id) => hasWorkflowAttempt(f.workflowPath, id), createService: () => ({ ...f.missions, close: () => {} }) });
  await assert.rejects(routes.get("workbench:mission-start")({}, active.activeAttemptId), /从工作流审核/);
  await assert.rejects(routes.get("workbench:mission-approvals")({}, active.activeAttemptId), /工作流面板处理/);
  await assert.rejects(routes.get("workbench:mission-approval-reply")({}, { taskId: edit.task.id, requestId: "fixture-authority", confirmed: true }), /工作流面板处理/);
  assert.deepEqual(await routes.get("workbench:mission-list")({}), []);
  assert.equal(missionIpc.listTasks().length, 3);
  await missionIpc.dispose();
  assert.equal(edit.task.resource.worktreeId, check.task.resource.worktreeId);
  assert.notEqual(edit.task.resource.worktreeId, standalone.task.resource.worktreeId);
  assert.deepEqual(check.task.dependsOn, [edit.task.id]);
  assert.match(edit.text, /Verification requested[\s\S]+Check that the project TypeScript/);
  assert.equal(await git(f.cwd, ["status", "--porcelain=v2"]), status);
  assert.equal(await fs.readFile(path.join(edit.task.cwd, "src", "shared.ts"), "utf8"), "const snapshot = true;\n");
  assert.deepEqual(workerPayload(f, edit.task).workflowWriteScope, [{ path: "src/shared.ts", kind: "file" }]);
  assert.equal(workerPayload(f, check.task).workflowWriteScope, undefined);

  // These are actual bound Pi children. Only boot and inspect their native registry state.
  const open = createMissionTransportFactory({ ...f.worker, validateCheckout: async (workspaceId, cwd) => {
    const existing = await f.worktree.status({ workspaceId });
    assert.equal(existing.cwd, cwd);
    assert.equal(existing.registered, true);
  } });
  for (const step of [edit, check]) {
    const transport = await open({ ...step.task, payload: workerPayload(f, step.task) }, { signal: new AbortController().signal });
    try {
      const state = await transport.command({ type: "get_state" });
      assert.equal(state.model.id, step.model.modelId);
      assert.equal(state.thinkingLevel, step.model.thinkingLevel);
      assert.equal(state.messageCount, 0);
    } finally {
      await transport.stop();
    }
  }
  let transport;
  let released = true;
  const adapter = createPiTaskAdapter({
    async open(...args) { return transport = await open(...args); },
    beforePrompt() { if (!released) throw new Error("checkout-release-changed"); },
  });
  const signal = new AbortController().signal;
  const job = await adapter.prepare({ ...edit.task, payload: workerPayload(f, edit.task) }, { signal });
  try {
    released = false;
    await assert.rejects(job.run({ signal, report: () => assert.fail("Native run entered despite new hold") }), /checkout-release-changed/);
    assert.deepEqual((await transport.command({ type: "get_messages" })).messages, []);
  } finally { await job.stop(); }
  await f.reopen();
  const recovered = await f.service.details(f.record, active.id);
  assert.equal(recovered.workflow.activeAttemptId, active.activeAttemptId);
  assert.equal(recovered.attempts.length, 1);
  assert.deepEqual(recovered.events.map((entry) => entry.kind), ["drafted", "review_approved", "start_requested", "active"]);
  const cancelled = await f.service.cancel(f.record, active.id);
  assert.equal(cancelled.state, "cancelled");
  assert.ok((await f.service.details(f.record, active.id)).mission.tasks.every(({ task }) => task.state === "cancelled"));
});

test("reviewed source revisions, out-of-scope routes and parallel writers fail before native dispatch", async (t) => {
  const f = await fixture(t);
  const artifact = await f.artifacts.publish(f.scope, planInput());
  const draft = await f.service.create(f.record, { source: "plan", artifact: pointer(artifact), models: selected,
    overrides: { check: { role: "reviewer" } } });
  const approved = await f.service.approve(f.record, draft.id, decision(draft));
  await f.artifacts.publish(f.scope, { ...planInput(), id: artifact.id, baseRevision: artifact.revision, title: "Different revision" });
  await assert.rejects(f.service.start(f.record, approved.id, decision(approved)), /workflow_stale_plan_artifact/);
  await assert.rejects(f.service.details({ config: { ...f.record.config, cwd: f.other } }, approved.id), /workflow_not_found/);
  assert.deepEqual(await f.missions.list(f.record), []);

  const task = (key, fileScope, dependsOn = [], workspaceKey) => ({ key, title: key, role: "executor", text: "Apply the reviewed operation.",
    fileScope, dependsOn, workspaceKey });
  const input = { source: "swarm", title: "Explicit DAG", models: selected };
  await assert.rejects(compileWorkflow({ root: f.cwd, input: { ...input, tasks: [task("first", ["src"]), task("second", ["src/shared.ts"])] } }),
    /workflow_parallel_file_scope_collision/);
  await assert.rejects(compileWorkflow({ root: f.cwd, input: { ...input, tasks: [
    task("first", ["src/shared.ts"], [], "one"), task("second", ["src/shared.ts"], ["first"], "two"),
  ] } }), /workflow_dependency_checkout_collision/);
  await assert.rejects(compileWorkflow({ root: f.cwd, input: { ...input, tasks: [task("first", ["../out.ts"])] } }), /workflow_file_claim_invalid/);
  await assert.rejects(compileWorkflow({ root: f.cwd, input: { ...input, tasks: [task("first", ["src/one.ts"], ["second"]), task("second", ["src/two.ts"], ["first"])] } }),
    /workflow_dependency_invalid/);
});

test("slash intents and unauthorized senders never launch a plan", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(commandIntent("/swarm Review the project"), { mode: "swarm", initialText: "Review the project" });
  assert.deepEqual(commandIntent("/plan Check the boundaries"), { mode: "planner", initialText: "Check the boundaries" });
  assert.deepEqual(commandIntent("/run-workflow"), { mode: "authored", initialText: "" });
  assert.equal(commandIntent("/run-workflowX"), undefined);
  const handlers = new Map();
  const dispose = registerWorkflowIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), removeHandler: (channel) => handlers.delete(channel) },
    recordForEvent: ({ sender }) => sender === 1 ? f.record : undefined,
    createService: () => f.service,
  });
  await assert.rejects(handlers.get("workflow:command")({ sender: 2 }, { text: "/swarm Example" }), /workflow_scope_unavailable/);
  const intent = await handlers.get("workflow:command")({ sender: 1 }, { text: "/swarm Example" });
  assert.equal(intent.mode, "swarm");
  assert.deepEqual(await f.missions.list(f.record), []);
  await dispose();
});


test("an explicitly started read-only Planner binds published Plan and verification evidence to its native task", { timeout: 25_000 }, async (t) => {
  const f = await fixture(t);
  // The Reviewer model is optional: an unset role arrives as an undefined property over IPC.
  const optional = await f.service.createPlanner(f.record, { title: "Planner without reviewer", goal: "Plan without a reviewer.",
    models: { planner: selected.planner, executor: selected.executor, reviewer: undefined } });
  assert.deepEqual(Object.keys(optional.origin.models).sort(), ["executor", "planner"]);
  await assert.rejects(f.service.createPlanner(f.record, { title: "Bad reviewer", goal: "Plan.",
    models: { planner: selected.planner, executor: selected.executor, reviewer: { provider: "x" } } }), /workflow_model_configuration_invalid/);
  const planner = await f.service.createPlanner(f.record, { title: "Planner flow", goal: "Inspect and plan the requested project changes.", models: selected });
  assert.equal(planner.tasks.length, 1);
  assert.equal(planner.tasks[0].role, "planner");
  assert.deepEqual(planner.tasks[0].fileScope, []);
  assert.match(planner.tasks[0].text, /Publish a Plan artifact through publish_artifact/);
  assert.deepEqual(await f.missions.list(f.record), []);
  const accepted = await f.service.approve(f.record, planner.id, decision(planner));
  const active = await f.service.start(f.record, planner.id, decision(accepted));
  await assert.rejects(f.service.plannerArtifacts(f.record, planner.id), /workflow_task_artifacts_unavailable/);
  const published = Promise.withResolvers();
  const native = createMissionTransportFactory({ ...f.worker, validateCheckout: async (id, cwd) => {
    const binding = await f.worktree.status({ workspaceId: id });
    assert.equal(binding.cwd, cwd);
    assert.equal(binding.registered, true);
  } });
  const scheduler = new MissionScheduler({ databasePath: f.databasePath, pollMs: 20, reserveBytes: 0,
    memoryBudgetBytes: 8192 * 1024 * 1024, freeMemory: () => 8192 * 1024 * 1024,
    adapters: { pi: {
      async prepare(task, { signal }) {
        const worker = await native(task, { signal });
        const state = await worker.command({ type: "get_state" });
        assert.equal(task.payload.role, "planner");
        assert.equal(state.model.id, selected.planner.modelId);
        assert.equal(state.thinkingLevel, selected.planner.thinkingLevel);
        assert.equal(state.messageCount, 0);
        return {
          pid: worker.pid,
          // The disposable fixture publishes evidence from the real registered
          // checkout/session binding. No provider prompt is submitted.
          async run({ report }) {
            try {
              report({ kind: "started", sessionId: state.sessionId, workerPid: worker.pid });
              const scope = { root: task.cwd, sessionId: state.sessionId, taskId: task.id };
              const plan = await f.artifacts.publish(scope, planInput());
              const checks = await f.artifacts.publish(scope, { kind: "verification", title: "Fixture verification",
                content: { overview: "Native registry and scoped artifact were observed.",
                  checks: [{ id: "started", label: "Native Pi child started", state: "passed", toolCallId: "call-observed" },
                    { id: "claimed", label: "Unproven claim", state: "passed", toolCallId: "call-never-made" }], recordingIds: [] } });
              published.resolve({ plan, checks, scope, taskId: task.id });
              // The host ledger: only this call was actually observed.
              return { state: "completed", ledger: [{ id: "call-observed", name: "read", startedAt: 1, endedAt: 2, isError: false,
                outputSha256: "a".repeat(64) }] };
            } catch (error) {
              published.reject(error);
              throw error;
            }
          },
          stop: () => worker.stop(),
        };
      },
    } },
  });
  f.closes.push(() => scheduler.close());
  scheduler.start();
  const { plan, checks, taskId } = await published.promise;
  await eventually(() => scheduler.list(active.activeAttemptId)[0].state === "completed");
  const actual = await f.service.plannerArtifacts(f.record, planner.id);
  assert.deepEqual(actual.map((entry) => entry.id), [plan.id]);
  const transferred = await f.service.adoptPlan(f.record, planner.id, { artifact: pointer(plan), overrides: { check: { role: "reviewer" } } });
  assert.equal(transferred.state, "draft");
  assert.equal(transferred.cwd, f.cwd);
  assert.deepEqual(transferred.origin.planner, { id: planner.id, attemptId: active.activeAttemptId, taskId });
  assert.equal(transferred.origin.artifact.contentHash, plan.contentHash);
  assert.equal(transferred.tasks[0].model.modelId, selected.executor.modelId);
  assert.equal(transferred.tasks[1].model.thinkingLevel, selected.reviewer.thinkingLevel);
  assert.equal((await f.missions.list(f.record)).length, 1);

  const foreign = await f.artifacts.publish(f.scope, { kind: "verification", title: "Different source",
    content: { overview: "This was not produced by the task.", checks: [{ id: "self", label: "Manual check", state: "skipped" }], recordingIds: [] } });
  await assert.rejects(f.service.linkVerification(f.record, planner.id, { taskKey: "plan", artifact: pointer(foreign) }),
    /workflow_verification_artifact_unavailable/);
  assert.deepEqual((await f.service.verificationArtifacts(f.record, planner.id, "plan")).map((artifact) => artifact.id), [checks.id]);
  const linked = await f.service.linkVerification(f.record, planner.id, { taskKey: "plan", artifact: pointer(checks) });
  // Only the check bound to a host-recorded call counts as passed; the other stays a claim.
  assert.deepEqual(linked.summary, { title: "Fixture verification", passed: 1, failed: 0, skipped: 0, claimed: 1, contradicted: 0, recordings: 0,
    checks: [{ id: "started", label: "Native Pi child started", state: "passed", evidence: "bound", toolCallId: "call-observed", tool: "read", taskKey: "plan" },
      { id: "claimed", label: "Unproven claim", state: "passed", evidence: "claimed", toolCallId: "call-never-made" }] });
  await f.reopen();
  assert.deepEqual((await f.service.details(f.record, planner.id)).verification, [linked]);
  assert.equal((await f.service.approve(f.record, transferred.id, decision(transferred))).state, "approved");
});


test("matching real process failures stop retries until an explicit Guardrail decision", { timeout: 25_000 }, async (t) => {
  const f = await fixture(t);
  const script = path.join(f.root, "controlled-failure.cjs");
  await fs.writeFile(script, 'process.stderr.write("bounded fixture output"); process.exitCode = 7;');
  const adapter = createProcessTaskAdapter({ executables: [process.execPath] });
  const scheduler = new MissionScheduler({
    databasePath: f.databasePath, pollMs: 20, reserveBytes: 0, freeMemory: () => 8192 * 1024 * 1024, memoryBudgetBytes: 8192 * 1024 * 1024,
    adapters: { pi: {
      prepare(task, context) {
        return adapter.prepare({ ...task, payload: { executable: process.execPath, args: [script] } }, context);
      },
    } },
  });
  f.closes.push(() => scheduler.close());
  scheduler.start();
  const draft = await f.service.create(f.record, { source: "authored", title: "Real failing task", models: selected, tasks: [
    { key: "check", title: "Failing verification", role: "reviewer", text: "Verify the checkout." },
    { key: "blocked", title: "Dependent verification", role: "reviewer", text: "Verify after the first check.", dependsOn: ["check"] },
  ] });
  const approved = await f.service.approve(f.record, draft.id, decision(draft));
  const start = await f.service.start(f.record, draft.id, decision(approved));
  await eventually(() => scheduler.list(start.activeAttemptId).every((task) => ["failed", "blocked"].includes(task.state)));
  const first = await f.service.details(f.record, draft.id);
  assert.equal(first.workflow.state, "failed");
  assert.equal(first.failures.length, 1);
  assert.equal(first.failures[0].evidence.exitCode, 7);
  assert.equal(first.mission.tasks[1].task.state, "blocked");

  const retried = await f.service.start(f.record, draft.id, decision(first.workflow), "retry");
  await eventually(() => scheduler.list(retried.activeAttemptId).every((task) => ["failed", "blocked"].includes(task.state)));
  const paused = await f.service.details(f.record, draft.id);
  assert.equal(paused.workflow.state, "paused_for_decision");
  assert.equal(paused.workflow.issue, "workflow_repeated_failure");
  assert.equal(paused.attempts.length, 2);
  assert.equal(paused.failures.length, 2);
  assert.equal(paused.failures[0].signature, paused.failures[1].signature);
  assert.equal(paused.events.at(-1).detail.repeated[0].priorAttemptId, start.activeAttemptId);
  await assert.rejects(f.service.start(f.record, draft.id, decision(paused.workflow), "retry"), /workflow_guardrail_confirmation_required/);

  await f.reopen();
  assert.equal((await f.service.details(f.record, draft.id)).workflow.state, "paused_for_decision");
  const decisionReceipt = await f.service.resolveGuardrail(f.record, draft.id, { ...decision(paused.workflow), decision: "retry", note: "Reviewed the exact failure." });
  assert.equal(decisionReceipt.state, "failed");
  assert.equal((await f.missions.list(f.record)).length, 2);
  const after = await f.service.details(f.record, draft.id);
  assert.equal(after.events.at(-1).kind, "guardrail_decision");
  assert.equal(after.events.at(-1).detail.decision, "retry");
  assert.equal(after.attempts.length, 2);
});


test("resume queues only unfinished native steps on the original managed checkout", { timeout: 25_000 }, async (t) => {
  const foreground = [];
  const windows = new WorkbenchRuntime({ getWindows: () => foreground });
  let automationLease = false;
  const isCheckoutBusy = ({ checkoutRoot }) => windows.hasWindowInWorkspace(checkoutRoot) || automationLease !== false;
  const f = await fixture(t, { isCheckoutBusy,
    async verifyResume(layout, workspace) {
      for (const binding of layout.checkouts) {
        const owned = await workspace.status({ workspaceId: binding.workspaceId });
        if (isCheckoutBusy({ checkoutRoot: owned.cwd })) throw new Error("workflow_checkout_authority_unavailable");
      }
    },
  });
  const script = path.join(f.root, "resume-step.cjs");
  const gate = path.join(f.root, "allow-verification");
  await fs.writeFile(script, [
    'const fs = require("node:fs");',
    'if (process.argv[2] === "prepare") fs.appendFileSync("src/result.txt", "completed step\\n");',
    'else if (!fs.existsSync(process.argv[3])) process.exitCode = 7;',
    'else if (fs.readFileSync("src/result.txt", "utf8") !== "completed step\\n") process.exitCode = 8;',
  ].join("\n"));
  const workers = createProcessTaskAdapter({ executables: [process.execPath] });
  const scheduler = new MissionScheduler({
    databasePath: f.databasePath, pollMs: 20, reserveBytes: 0, freeMemory: () => 8192 * 1024 * 1024, memoryBudgetBytes: 8192 * 1024 * 1024,
    adapters: { pi: {
      prepare(task, context) {
        return workers.prepare({ ...task, payload: { executable: process.execPath, args: [script, task.key, gate] } }, context);
      },
    } },
  });
  f.closes.push(() => scheduler.close());
  scheduler.start();
  const draft = await f.service.create(f.record, { source: "authored", title: "Resume incomplete checks", models: selected,
    tasks: [
      { key: "prepare", title: "Prepare a local result", role: "executor", text: "Prepare the reviewed result.", fileScope: ["src/result.txt"] },
      { key: "verify", title: "Verify the result", role: "reviewer", text: "Verify the generated result.", dependsOn: ["prepare"] },
    ],
  });
  assert.equal((await f.service.capabilities(f.record)).resume, true);
  const approved = await f.service.approve(f.record, draft.id, decision(draft));
  const first = await f.service.start(f.record, approved.id, decision(approved));
  await eventually(() => scheduler.list(first.activeAttemptId).some((task) => task.state === "failed"));
  const failed = await f.service.details(f.record, first.id);
  assert.equal(failed.workflow.state, "failed");
  const original = failed.mission.tasks[0].task;
  assert.equal(original.state, "completed");
  assert.equal(await fs.readFile(path.join(original.cwd, "src", "result.txt"), "utf8"), "completed step\n");
  assert.equal((await f.worktree.list()).length, 1);
  await fs.writeFile(gate, "authorized test input");

  await f.reopen();
  foreground.push({ config: { cwd: path.join(original.cwd, "src") } });
  await assert.rejects(f.service.start(f.record, first.id, decision(failed.workflow), "resume"), /workflow_checkout_authority_unavailable/);
  foreground.pop();
  automationLease = undefined;
  await assert.rejects(f.service.start(f.record, first.id, decision(failed.workflow), "resume"), /workflow_checkout_authority_unavailable/);
  assert.equal((await f.service.details(f.record, first.id)).attempts.length, 1);
  assert.equal((await f.worktree.list()).length, 1);
  automationLease = false;
  const resumed = await f.service.start(f.record, first.id, decision(failed.workflow), "resume");
  assert.notEqual(resumed.activeAttemptId, first.activeAttemptId);
  await eventually(() => scheduler.list(resumed.activeAttemptId).some((task) => task.state === "completed"));
  const done = await f.service.details(f.record, first.id);
  assert.equal(done.workflow.state, "succeeded");
  assert.deepEqual(done.mission.tasks.map(({ key }) => key), ["verify"]);
  const only = done.mission.tasks[0].task;
  assert.equal(only.resource.worktreeId, original.resource.worktreeId);
  assert.equal(only.cwd, original.cwd);
  assert.deepEqual(only.dependsOn, []);
  assert.equal(done.attempts[1].resumedFrom, first.activeAttemptId);
  assert.deepEqual(done.attempts[1].carriedSteps, ["prepare"]);
  assert.equal((await f.worktree.list()).length, 1);
  assert.equal(await fs.readFile(path.join(original.cwd, "src", "result.txt"), "utf8"), "completed step\n");
  await assert.rejects(fs.stat(path.join(f.cwd, "src", "result.txt")), { code: "ENOENT" });
});

test("Workflow checkout authority must still be released when a real Git checkout finishes preparing", async (t) => {
  let released = true;
  let verified;
  const f = await fixture(t, { worktreeAuthority: { canUse: () => released, async verify(scope) {
    verified = scope;
    assert.equal(await fs.realpath(scope.checkoutRoot), scope.checkoutRoot);
    released = false;
  } } });
  const draft = await f.service.create(f.record, { source: "authored", title: "Publication authority", models: selected,
    tasks: [{ key: "edit", title: "Edit", role: "executor", text: "Change the approved file.", fileScope: ["src/shared.ts"] }] });
  const approval = await f.service.approve(f.record, draft.id, decision(draft));
  const failed = await f.service.start(f.record, draft.id, decision(approval));
  assert(verified.workspaceId);
  assert.equal(failed.state, "failed");
  assert.equal(failed.issue, "workflow_checkout_authority_unavailable");
  assert.equal(f.missions.listTasks().length, 0);
  assert.deepEqual(await f.worktree.list(), []);
});

test("native Pi enforces exact reviewed sources and rename destinations while ordinary Executor patches remain available", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  const draft = await f.service.create(f.record, { source: "authored", title: "Native write scope", models: selected,
    tasks: [{ key: "edit", title: "Edit", role: "executor", text: "Use the approved directory and file.", fileScope: ["src", "exact.txt"] }] });
  assert.deepEqual(draft.tasks[0].writeScope, [{ path: "src", kind: "directory" }, { path: "exact.txt", kind: "file" }]);
  const approval = await f.service.approve(f.record, draft.id, decision(draft));
  const active = await f.service.start(f.record, draft.id, decision(approval));
  const { task } = (await f.service.details(f.record, active.id)).mission.tasks[0];
  const { workflowWriteScope } = workerPayload(f, task);
  const agentDir = path.join(f.root, "agent");
  const modelRuntime = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"),
    allowModelNetwork: false });
  const env = { BEICHEN_MISSION_ROLE: "executor", BEICHEN_WORKBENCH_WORKSPACE_STATE: path.join(f.root, "app", "workspace"),
    BEICHEN_MISSION_WORKFLOW_WRITE_SCOPE: JSON.stringify(workflowWriteScope), BEICHEN_ARTIFACT_ACCESS: "",
    BEICHEN_WORKBENCH_SESSION_DATABASE: "", BEICHEN_WORKBENCH_SANDBOX_HELPER: "" };
  const given = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [name, value] of Object.entries(given)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });

  async function bind() {
    const settingsManager = SettingsManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({ cwd: task.cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, noContextFiles: true,
      additionalExtensionPaths: [f.worker.resolveScopeExtension(), f.worker.resolveWorkspaceExtension()] });
    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);
    const { session } = await createAgentSession({ cwd: task.cwd, agentDir, settingsManager, resourceLoader, modelRuntime,
      sessionManager: SessionManager.inMemory(task.cwd), tools: ["read", "grep", "find", "ls", "apply_patch"] });
    await session.bindExtensions({ mode: "rpc" });
    f.closes.push(() => session.dispose());
    return session;
  }
  const scoped = await bind();
  const change = (body) => "*** Begin Patch\n" + body + "\n*** End Patch";
  const move = change("*** Update File: src/shared.ts\n*** Move to: outside.txt\n@@\n-const snapshot = true;\n+const snapshot = false;");
  const addChildToExactFile = change("*** Add File: exact.txt/outside.txt\n+not allowed");
  const tool = scoped.agent.state.tools.find(({ name }) => name === "apply_patch");
  assert(tool);
  for (const [index, patch] of [move, addChildToExactFile].entries()) {
    const denial = await scoped.extensionRunner.emitToolCall({ type: "tool_call", toolName: "apply_patch", toolCallId: "scope-" + index, input: { patch } });
    assert.equal(denial?.block, true);
    assert.match(denial.reason, /outside the reviewed Workflow file scope/);
    await assert.rejects(tool.execute("direct-" + index, { patch }), /outside the reviewed Workflow file scope/);
  }
  assert.equal(await fs.readFile(path.join(task.cwd, "src", "shared.ts"), "utf8"), "const snapshot = true;\n");
  await assert.rejects(fs.stat(path.join(task.cwd, "outside.txt")), { code: "ENOENT" });
  const allowed = change("*** Add File: src/within.txt\n+directory claim\n*** Add File: exact.txt\n+exact claim");
  const before = await scoped.extensionRunner.emitToolCall({ type: "tool_call", toolName: "apply_patch", toolCallId: "in-scope", input: { patch: allowed } });
  assert.notEqual(before?.block, true, before?.reason);
  await tool.execute("in-scope", { patch: allowed });
  assert.equal(await fs.readFile(path.join(task.cwd, "src", "within.txt"), "utf8"), "directory claim\n");
  assert.equal(await fs.readFile(path.join(task.cwd, "exact.txt"), "utf8"), "exact claim\n");
  assert.deepEqual(scoped.messages, []);

  delete process.env.BEICHEN_MISSION_WORKFLOW_WRITE_SCOPE;
  const ordinary = await bind();
  const unscoped = ordinary.agent.state.tools.find(({ name }) => name === "apply_patch");
  await unscoped.execute("ordinary", { patch: move });
  assert.equal(await fs.readFile(path.join(task.cwd, "outside.txt"), "utf8"), "const snapshot = false;\n");
  assert.deepEqual(ordinary.messages, []);
  assert.equal(await fs.readFile(path.join(f.cwd, "src", "shared.ts"), "utf8"), "const snapshot = true;\n");
});
