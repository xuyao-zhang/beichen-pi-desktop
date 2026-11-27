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
