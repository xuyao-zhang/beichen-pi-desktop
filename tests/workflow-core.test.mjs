import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { SessionManager, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { ArtifactStore } from "../electron/artifacts/store.cjs";
import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { createMissionService } from "../electron/orchestration/mission-ipc.cjs";
import { createMissionTransportFactory } from "../electron/orchestration/mission-transport.cjs";
import { compileWorkflow, commandIntent } from "../electron/workflows/compiler.cjs";
import { WorkflowService } from "../electron/workflows/runtime.cjs";
import { createWorkflowMissionAdapter } from "../electron/workflows/mission-adapter.cjs";
import { registerWorkflowIpc } from "../electron/workflows/ipc.cjs";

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

async function fixture(t) {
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
  const artifacts = new ArtifactStore({ databasePath: path.join(app, "artifacts.sqlite") });
  const scope = { root: cwd, sessionId: SessionManager.inMemory(cwd).getSessionId() };
  const worker = {
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    resolveScopeExtension: () => path.join(source, "resources", "pi-extensions", "mission-scope.ts"),
    resolveWorkspaceExtension: () => path.join(source, "resources", "pi-extensions", "workbench-tools.ts"),
    workspaceStateDirectory: () => workspaceDir,
    childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" }),
    offline: true,
  };
  const closes = [() => artifacts.close()];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const missions = createMissionService({
    databasePath, workspace: worktree, worker, autoDispatch: false,
    resolveConfiguredModel: (_record, model) => registry.getModel(model.provider, model.modelId),
    readSelectedState: () => { assert.fail("Workflow steps require explicit model selection"); },
  });
  closes.push(() => missions.close());
  const record = { config: { cwd, surface: "codex", routeTier: "full" } };
  let current;
  const openService = () => {
    current = new WorkflowService({
      databasePath: path.join(app, "workflows.sqlite"), artifactStore: artifacts,
      missionAdapter: createWorkflowMissionAdapter({ databasePath, missions }),
      scopeForRecord: () => scope,
    });
    return current;
  };
  openService();
  closes.push(() => current.close());
  return { root, cwd, other, scope, record, missions, artifacts, worker, worktree,
    get service() { return current; },
    async reopen() { await current.close(); return openService(); },
  };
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
  assert.equal(edit.task.resource.worktreeId, check.task.resource.worktreeId);
  assert.notEqual(edit.task.resource.worktreeId, standalone.task.resource.worktreeId);
  assert.deepEqual(check.task.dependsOn, [edit.task.id]);
  assert.match(edit.text, /Verification requested[\s\S]+Check that the project TypeScript/);
  assert.equal(await git(f.cwd, ["status", "--porcelain=v2"]), status);
  assert.equal(await fs.readFile(path.join(edit.task.cwd, "src", "shared.ts"), "utf8"), "const snapshot = true;\n");

  // These are actual bound Pi children. Only boot and inspect their native registry state.
  const open = createMissionTransportFactory({ ...f.worker, validateCheckout: async (workspaceId, cwd) => {
    const existing = await f.worktree.status({ workspaceId });
    assert.equal(existing.cwd, cwd);
    assert.equal(existing.registered, true);
  } });
  for (const step of [edit, check]) {
    const transport = await open({ ...step.task, payload: { role: step.role, selection: step.model } }, { signal: new AbortController().signal });
    try {
      const state = await transport.command({ type: "get_state" });
      assert.equal(state.model.id, step.model.modelId);
      assert.equal(state.thinkingLevel, step.model.thinkingLevel);
      assert.equal(state.messageCount, 0);
    } finally {
      await transport.stop();
    }
  }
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
