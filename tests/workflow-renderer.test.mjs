import assert from "node:assert/strict";
import test from "node:test";
import { readyAuthoredWorkflow, workflowActions, workflowDecision, workflowEntry } from "../src/workbenchWorkflowState.ts";

const model = { provider: "fixture", modelId: "planner", thinkingLevel: "high" };
const capabilities = { plannerArtifacts: true, resume: true };
const workflow = (state, origin = { kind: "plan", artifact: { id: "artifact", revision: 1, contentHash: "a".repeat(64) } }) => ({
  id: "workflow-fixture", revision: 4, contentHash: "b".repeat(64), state, activeAttemptId: "attempt", origin,
});
const task = (key, dependsOn = [], fileScope = ["src/file.ts"]) => ({
  key, title: key, text: "Validate the requested scope", role: "executor", model, dependsOn, fileScope,
});

test("slash intent opens the actual Planner form or authored DAG without treating drafts as approved", () => {
  assert.equal(workflowEntry({ mode: "planner", initialText: "Review" }), "planner");
  assert.equal(workflowEntry({ mode: "swarm", initialText: "Run review" }), "planner");
  assert.equal(workflowEntry({ mode: "authored", initialText: "Run the workflow" }), "authored");
  const draft = workflow("draft");
  assert.equal(workflowActions(draft, capabilities).review, true);
  assert.equal(workflowActions(draft, capabilities).start, false);
  assert.deepEqual(workflowDecision(draft), { id: draft.id, revision: draft.revision, contentHash: draft.contentHash });
  assert.equal(workflowActions(workflow("approved"), capabilities).start, true);
});

test("controller gates recovery, Guardrails and actual Planner capability", () => {
  const plan = { kind: "planner", goal: "Inspect", models: { planner: model, executor: model } };
  assert.equal(workflowActions(workflow("approved", plan), { ...capabilities, plannerArtifacts: false }).start, false);
  assert.equal(workflowActions(workflow("succeeded", plan), capabilities).adopt, true);
  assert.equal(workflowActions(workflow("succeeded"), capabilities).adopt, false);
  assert.equal(workflowActions(workflow("paused_for_decision"), capabilities).retry, false);
  assert.equal(workflowActions(workflow("paused_for_decision"), capabilities).guardrail, true);
  assert.equal(workflowActions(workflow("failed"), capabilities).resume, true);
  assert.equal(workflowActions(workflow("failed"), { ...capabilities, resume: false }).resume, false);
});

test("authored graph form keeps the assigned model and refuses unresolved or cyclic prerequisites", () => {
  assert.equal(readyAuthoredWorkflow("Apply", [task("first"), task("second", ["first"])]), true);
  assert.equal(readyAuthoredWorkflow("Apply", [task("first"), task("second", ["absent"])]), false);
  assert.equal(readyAuthoredWorkflow("Apply", [task("first", ["second"]), task("second", ["first"])]), false);
  assert.equal(readyAuthoredWorkflow("Apply", [task("first", [], [])]), false);
});
