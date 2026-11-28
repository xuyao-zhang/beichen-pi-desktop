import assert from "node:assert/strict";
import test from "node:test";
import { canCancelMissionTask, canOpenMissionTask, missionDraftIssue } from "../src/missionState.ts";

function task(key, dependsOn = [], workspaceKey = "main") {
  return { key, title: key, text: "Inspect fixed fixture files", role: "planner", dependsOn, workspaceKey };
}

test("mission drafts validate real dependency keys, cycles and workspace identifiers", () => {
  assert.equal(missionDraftIssue("Review", [task("plan"), task("execute", ["plan"]), task("review", ["plan"], "reviewer")]), null);
  assert.equal(missionDraftIssue("Review", [task("plan", ["review"]), task("review", ["plan"])]), "cycle");
  assert.equal(missionDraftIssue("Review", [task("execute", ["missing"])]), "dependency");
  assert.equal(missionDraftIssue("Review", [task("plan", [], "../elsewhere")]), "fields");
  assert.equal(missionDraftIssue("Review", [{ ...task("plan"), text: "/run-workflow" }]), "fields");
});

test("mission task controls follow the worker state and release of its session resources", () => {
  assert.equal(canCancelMissionTask({ state: "running" }), true);
  assert.equal(canCancelMissionTask({ state: "awaiting_input" }), true);
  assert.equal(canCancelMissionTask({ state: "cancelling" }), false);
  assert.equal(canCancelMissionTask({ state: "completed" }), false);
  assert.equal(canOpenMissionTask({ state: "running", sessionId: "actual" }), false);
  assert.equal(canOpenMissionTask({ state: "completed", sessionId: "actual" }), true);
  assert.equal(canOpenMissionTask({ state: "interrupted", sessionId: "actual", resourcesHeld: true }), false);
  assert.equal(canOpenMissionTask({ state: "failed" }), false);
});

test("the command deck counts native states and plan progress from observed tasks only", async () => {
  const { missionDeckSummary, missionPlanProgress, formatMissionElapsed } = await import("../src/missionState.ts");
  assert.deepEqual(missionDeckSummary([
    { state: "running", missionState: "running" }, { state: "running", missionState: "cancelling" }, { state: "queued", missionState: "starting" },
    { state: "awaiting_input", missionState: "awaiting_input" }, { state: "failed", missionState: "blocked" }, { state: "queued" },
  ]), { running: 2, waiting: 1, queued: 2, finished: 1, total: 6 });
  assert.deepEqual(missionPlanProgress([{ task: null }, { task: { state: "completed" } }, { task: { state: "blocked" } }, { task: { state: "running" } }]),
    { completed: 1, failed: 1, active: 1, total: 4 });
  assert.equal(formatMissionElapsed(65_400), "1:05");
  assert.equal(formatMissionElapsed(3_726_000), "1:02:06");
  assert.equal(formatMissionElapsed(-1), "");
});

test("one decision inbox orders worker questions, Guardrail pauses, workflow input, results and reviews", async () => {
  const { missionInboxEntries } = await import("../src/missionState.ts");
  const question = (id, extra = {}) => ({ id, taskId: "task-" + id, missionId: "mission", title: "Q " + id, taskTitle: "Task", planTitle: "Plan",
    state: "pending", createdAt: 10, connected: true, workflowAttempt: false, ...extra });
  const entries = missionInboxEntries({
    questions: [question("b", { createdAt: 20 }), question("a"), question("closed", { state: "submitted" }),
      question("flow", { missionId: "attempt", workflowAttempt: true }), question("orphan", { missionId: "gone", workflowAttempt: true })],
    workflows: [
      { id: "w1", title: "Flow", state: "awaiting_input", activeAttemptId: "attempt", updatedAt: 5 },
      { id: "w2", title: "Paused", state: "paused_for_decision", updatedAt: 3 },
      { id: "w3", title: "Draft", state: "draft", updatedAt: 1 },
      { id: "w4", title: "Waiting elsewhere", state: "awaiting_input", updatedAt: 2 },
      { id: "w5", title: "Done", state: "succeeded", updatedAt: 1 },
    ],
    triage: [{ state: "pending", updatedAt: 9, receipt: { id: "r1", jobTitle: "Nightly", finishedAt: 8 } }, { state: "merged", updatedAt: 9, receipt: { id: "r2", jobTitle: "Old" } }],
  });
  assert.deepEqual(entries.map(({ kind, id }) => kind + ":" + id), [
    "question:q:task-a:a", "workflow-question:wq:task-flow:flow", "question:q:task-b:b", "guardrail:w:guardrail:w2",
    "workflow-input:w:workflow-input:w4", "automation:a:r1", "review:w:review:w3",
  ]);
  assert.equal(entries[1].workflowId, "w1");
});

test("Mission Control remembers its plan and filter per normalized project path", async () => {
  const { recallMissionView, rememberMissionView, missionSchedulerIssue, missionThinkingLevels } = await import("../src/missionState.ts");
  rememberMissionView("C:\\Work\\Project\\", { plan: "plan-1" });
  rememberMissionView("c:/work/project", { filter: "waiting" });
  assert.deepEqual(recallMissionView("C:/WORK/PROJECT"), { plan: "plan-1", filter: "waiting" });
  assert.deepEqual(recallMissionView("/srv/Project"), {});
  assert.equal(missionSchedulerIssue({ concurrency: 3, localModelConcurrency: 4 }), "schedulerInvalid");
  assert.equal(missionSchedulerIssue({ concurrency: 0, localModelConcurrency: 1 }), "fields");
  assert.equal(missionSchedulerIssue({ concurrency: 10, localModelConcurrency: 10 }), null);
  const models = [{ provider: "p", id: "think", reasoning: true }, { provider: "p", id: "plain", reasoning: false }];
  assert.deepEqual(missionThinkingLevels({ provider: "p", modelId: "think", thinkingLevel: "off" }, models, undefined, []),
    ["off", "minimal", "low", "medium", "high"]);
  assert.deepEqual(missionThinkingLevels({ provider: "p", modelId: "plain", thinkingLevel: "off" }, models, undefined, []), ["off"]);
  assert.deepEqual(missionThinkingLevels({ provider: "p", modelId: "plain", thinkingLevel: "off" }, models, { provider: "p", modelId: "plain" },
    ["xhigh", "low"]), ["off", "low", "xhigh"]);
});
