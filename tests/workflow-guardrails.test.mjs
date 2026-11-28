import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { SessionManager } from "@earendil-works/pi-coding-agent";

import { ArtifactStore } from "../electron/artifacts/store.cjs";
import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { createMissionService } from "../electron/orchestration/mission-ipc.cjs";
import { MissionScheduler } from "../electron/orchestration/mission-scheduler.cjs";
import { createProcessTaskAdapter } from "../electron/orchestration/process-adapter.cjs";
import { WorkflowService } from "../electron/workflows/runtime.cjs";
import { createWorkflowMissionAdapter } from "../electron/workflows/mission-adapter.cjs";
import { createWorkflowWorkspaceBridge } from "../electron/workflows/resume.cjs";
import { nextReasoning, parseGuardrails, readGuardrails } from "../electron/workflows/guardrails.cjs";

const run = promisify(execFile);
const source = fileURLToPath(new URL("..", import.meta.url));
const reviewer = { provider: "guard-fixture", modelId: "reviewer-model", thinkingLevel: "low" };

test("GUARDRAILS.md accepts English and Chinese keys and keeps safe defaults for invalid values", () => {
  assert.deepEqual(parseGuardrails("# Policy\n- pause-after: 3\n- escalate-reasoning: yes\n- max-reasoning: `xhigh`\n"),
    { pauseAfter: 3, escalate: true, maxReasoning: "xhigh" });
  assert.deepEqual(parseGuardrails("暂停阈值：4\n升级推理：关闭\n推理上限：medium\n"), { pauseAfter: 4, escalate: false, maxReasoning: "medium" });
  assert.deepEqual(parseGuardrails("pause-after: 1\nescalate-reasoning: maybe\nmax-reasoning: off\n"),
    { pauseAfter: 2, escalate: true, maxReasoning: "high", ignored: ["pause-after", "escalate-reasoning", "max-reasoning"] });
  assert.deepEqual(parseGuardrails("Unrelated prose: with a colon\n"), { pauseAfter: 2, escalate: true, maxReasoning: "high" });
});

test("reasoning escalation climbs only to levels the policy and the configured model allow", () => {
  const policy = { pauseAfter: 2, escalate: true, maxReasoning: "high" };
  assert.equal(nextReasoning("low", policy, { reasoning: true }), "medium");
  assert.equal(nextReasoning("off", policy, { reasoning: true }), "minimal");
  assert.equal(nextReasoning("high", policy, { reasoning: true }), undefined);
  assert.equal(nextReasoning("low", policy, { reasoning: true, thinkingLevelMap: { medium: null } }), "high");
  assert.equal(nextReasoning("low", policy, { reasoning: false }), undefined);
  assert.equal(nextReasoning("low", policy, undefined), undefined);
  assert.equal(nextReasoning("medium", { ...policy, maxReasoning: "xhigh" }, { reasoning: true }), "high");
});

async function git(cwd, args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function fixture(t, { guardrails, model = { reasoning: true } } = {}) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-guardrail-test-"));
  const cwd = path.join(root, "repo");
  const app = path.join(root, "app");
  await fs.mkdir(cwd);
  await fs.mkdir(app);
  await git(cwd, ["init", "-b", "main"]);
  await fs.writeFile(path.join(cwd, "README.md"), "fixture\n");
  if (guardrails !== undefined) await fs.writeFile(path.join(cwd, "GUARDRAILS.md"), guardrails);
  await git(cwd, ["add", "--", "."]);
  await git(cwd, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "baseline"]);
  const databasePath = path.join(app, "missions.sqlite");
  const workflowPath = path.join(app, "workflows.sqlite");
  const workspaceDir = path.join(app, "workspace");
  const artifacts = new ArtifactStore({ databasePath: path.join(app, "artifacts.sqlite") });
  const closes = [() => artifacts.close()];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    assert.equal(path.dirname(await fs.realpath(root)), await fs.realpath(os.tmpdir()));
    await fs.rm(root, { recursive: true, force: true });
  });
  const missions = createMissionService({
    databasePath, workspace: createWorkflowWorkspaceBridge({ workspace: createWorkspaceBridge(workspaceDir), databasePath: workflowPath }),
    worker: { resolveScopeExtension: () => path.join(source, "resources", "pi-extensions", "mission-scope.ts") }, autoDispatch: false,
    resolveConfiguredModel: async (_record, selection) => ({ provider: selection.provider, id: selection.modelId, baseUrl: "http://127.0.0.1:9/v1", ...model }),
    readSelectedState: () => assert.fail("Workflow steps carry explicit models"),
  });
  closes.push(() => missions.close());
  const scope = { root: cwd, sessionId: SessionManager.inMemory(cwd).getSessionId() };
  const service = new WorkflowService({ databasePath: workflowPath, artifactStore: artifacts,
    missionAdapter: createWorkflowMissionAdapter({ databasePath, missions, resume: true }), scopeForRecord: () => scope,
    resolveModel: async (selection) => ({ provider: selection.provider, id: selection.modelId, ...model }) });
  closes.push(() => service.close());
  const script = path.join(root, "fail.cjs");
  await fs.writeFile(script, "process.stderr.write('guardrail fixture'); process.exitCode = 7;");
  const adapter = createProcessTaskAdapter({ executables: [process.execPath] });
  const selections = [];
  const scheduler = new MissionScheduler({ databasePath, pollMs: 20, reserveBytes: 0, freeMemory: () => 8192 * 1024 * 1024,
    memoryBudgetBytes: 8192 * 1024 * 1024, adapters: { pi: { prepare(task, context) {
      selections.push(task.payload.selection);
      return adapter.prepare({ ...task, payload: { executable: process.execPath, args: [script] } }, context);
    } } } });
  closes.push(() => scheduler.close());
  scheduler.start();
  return { cwd, record: { config: { cwd, surface: "codex", routeTier: "full" } }, service, scheduler, selections, workflowPath };
}

const decision = ({ id, revision, contentHash }) => ({ id, revision, contentHash });

async function settle(f, id, attemptId) {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    const tasks = f.scheduler.list(attemptId);
    if (tasks.length && tasks.every((task) => ['failed', 'blocked', 'completed'].includes(task.state))) return f.service.details(f.record, id);
    await delay(25);
  }
  assert.fail('The native attempt did not settle');
}

test("a reviewed GUARDRAILS.md threshold pauses repeated failures and escalation raises reasoning for the next attempt", { timeout: 40_000 }, async (t) => {
  const f = await fixture(t, { guardrails: "# Guardrails\n- pause-after: 3\n- max-reasoning: medium\n" });
  const draft = await f.service.create(f.record, { source: "authored", title: "Repeated failure", models: { reviewer }, tasks: [
    { key: "check", title: "Verify the checkout", role: "reviewer", text: "Verify the checkout." },
  ] });
  assert.deepEqual(draft.guardrails, { pauseAfter: 3, escalate: true, maxReasoning: "medium", source: "GUARDRAILS.md",
    contentHash: draft.guardrails.contentHash });
  assert.match(draft.guardrails.contentHash, /^[a-f0-9]{64}$/);
  // The reviewed policy is a snapshot. Later edits apply only to new drafts.
  await fs.writeFile(path.join(f.cwd, "GUARDRAILS.md"), "pause-after: 9\n");
  let current = await f.service.approve(f.record, draft.id, decision(draft));
  current = await f.service.start(f.record, draft.id, decision(current));
  let details = await settle(f, draft.id, current.activeAttemptId);
  assert.equal(details.workflow.state, "failed");
  current = await f.service.start(f.record, draft.id, decision(details.workflow), "retry");
  details = await settle(f, draft.id, current.activeAttemptId);
  assert.equal(details.workflow.state, "failed", "two matching failures stay below the reviewed threshold of three");
  current = await f.service.start(f.record, draft.id, decision(details.workflow), "retry");
  details = await settle(f, draft.id, current.activeAttemptId);
  assert.equal(details.workflow.state, "paused_for_decision");
  assert.equal(details.workflow.issue, "workflow_repeated_failure");
  assert.equal(new Set(details.failures.map(({ signature }) => signature)).size, 1);
  assert.deepEqual(details.guardrail.steps, [{ taskKey: "check", title: "Verify the checkout", from: "low", to: "medium", streak: 3 }]);
  assert.equal(details.guardrail.canEscalate, true);
  assert.equal(details.guardrail.policy.pauseAfter, 3);
  await assert.rejects(f.service.start(f.record, draft.id, decision(details.workflow), "retry"), /workflow_guardrail_confirmation_required/);

  const escalated = await f.service.resolveGuardrail(f.record, draft.id, { ...decision(details.workflow), decision: "escalate", note: "Raise once." });
  assert.equal(escalated.state, "failed");
  assert.equal(escalated.tasks[0].model.thinkingLevel, "medium");
  assert.notEqual(escalated.contentHash, details.workflow.contentHash);
  const receipt = (await f.service.details(f.record, draft.id)).events.at(-1);
  assert.equal(receipt.kind, "guardrail_decision");
  assert.deepEqual(receipt.detail.changes, [{ taskKey: "check", from: "low", to: "medium" }]);
  assert.equal(receipt.detail.note, "Raise once.");
  await assert.rejects(f.service.resolveGuardrail(f.record, draft.id, { ...decision(details.workflow), decision: "escalate" }), /workflow_stale_intent/);

  current = await f.service.start(f.record, draft.id, decision(escalated), "retry");
  details = await settle(f, draft.id, current.activeAttemptId);
  assert.equal(f.selections.at(-1).thinkingLevel, "medium", "the next native attempt uses the escalated reasoning level");
  assert.deepEqual(f.selections.slice(0, 3).map(({ thinkingLevel }) => thinkingLevel), ["low", "low", "low"]);
  assert.equal(details.workflow.state, "failed", "the escalated definition starts a new failure streak");
  const database = new DatabaseSync(f.workflowPath, { readOnly: true });
  try { assert.equal(database.prepare("SELECT COUNT(*) AS n FROM workflow_attempts").get().n, 4); }
  finally { database.close(); }
});

test("escalation is refused when the model has no higher level and the default policy pauses after two", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t, { model: { reasoning: false } });
  assert.deepEqual(await readGuardrails(f.cwd), { pauseAfter: 2, escalate: true, maxReasoning: "high", source: null });
  const draft = await f.service.create(f.record, { source: "authored", title: "No escalation", models: { reviewer: { ...reviewer, thinkingLevel: "off" } }, tasks: [
    { key: "check", title: "Verify", role: "reviewer", text: "Verify the checkout." },
  ] });
  let current = await f.service.start(f.record, draft.id, decision(await f.service.approve(f.record, draft.id, decision(draft))));
  let details = await settle(f, draft.id, current.activeAttemptId);
  current = await f.service.start(f.record, draft.id, decision(details.workflow), "retry");
  details = await settle(f, draft.id, current.activeAttemptId);
  assert.equal(details.workflow.state, "paused_for_decision");
  assert.equal(details.guardrail.canEscalate, false);
  assert.deepEqual(details.guardrail.steps.map(({ to }) => to), [undefined]);
  await assert.rejects(f.service.resolveGuardrail(f.record, draft.id, { ...decision(details.workflow), decision: "escalate" }), /workflow_escalation_unavailable/);
  assert.equal((await f.service.resolveGuardrail(f.record, draft.id, { ...decision(details.workflow), decision: "stop" })).state, "cancelled");
});
