"use strict";

const { MissionStore } = require("../orchestration/mission-store.cjs");
const { pathsEqual } = require("../runtime-utils.cjs");
const { issue } = require("./compiler.cjs");
const { normalizeMissionWriteScope } = require("../workspace/mission-write-scope.cjs");

function nativeDraft(body, layout) {
  const pinnedSource = body.origin?.kind === "ci-repair" ? {
    expectedBaseCommit: body.origin.commit, expectedSourceRef: body.origin.sourceRef,
  } : undefined;
  return {
    id: body.activeAttemptId, cwd: body.cwd, title: body.title, createdAt: Date.now(),
    tasks: (layout?.tasks ?? body.tasks).map(({ key, title, role, text, model, dependsOn, workspaceKey, fileScope, writeScope, commands, component, seeds }) => ({
      key, title, role, text, workspaceKey, dependsOn, model, fileScope, ...(commands?.length ? { commandAllowlist: commands } : {}),
      // r3-missions: a fan-out step runs in its own checkout seeded with its prerequisites' results.
      ...(component ? { stepCheckout: { seeds: seeds ?? [] } } : {}),
      ...(role === "executor" ? { workflowWriteScope: normalizeMissionWriteScope(writeScope ?? fileScope.map((file) => ({ path: file, kind: "file" }))) } : {}),
      ...(pinnedSource ? { workflowCheckoutPin: pinnedSource } : {}),
    })),
  };
}

function createWorkflowMissionAdapter({ databasePath, missions, plannerArtifacts = false, resume = false, ownsMissions = false,
  verifyResume = async () => {} }) {
  const store = new MissionStore(databasePath);
  return {
    plannerArtifacts: plannerArtifacts === true,
    resume: resume === true,
    verifyResume,
    ensureDraft(body, layout) {
      const plan = nativeDraft(body, layout);
      return store.transaction(() => {
        const existing = store.plans().find((entry) => entry.id === plan.id);
        if (existing) {
          if (!pathsEqual(existing.cwd, body.cwd) || existing.title !== body.title || JSON.stringify(existing.tasks) !== JSON.stringify(plan.tasks)) {
            throw issue("native_plan_conflict");
          }
          return existing;
        }
        store.addPlan(plan);
        return plan;
      });
    },
    async find(record, id) {
      return (await missions.list(record)).find((entry) => entry.id === id);
    },
    start(record, id) { return missions.start(record, id); },
    async cancel(record, id) {
      if (!(await this.find(record, id))) return undefined;
      return missions.cancel(record, id);
    },
    approvals(record, id) { return missions.approvals(record, id); },
    // r3-missions: the native run log (workers' started events carry their rules and hooks digests).
    events(record, id) { return missions.events(record, { missionId: id, limit: 400 }); },
    // r3-missions: Planner revisions continue the Planner's own task and session.
    reviseTask(record, taskId, input) { return missions.reviseTask(record, taskId, input); },
    cancelTask(record, taskId) { return missions.cancelTask(record, taskId); },
    reply(record, input) { return missions.reply(record, input); },
    async close() {
      try { if (ownsMissions) await missions.close(); }
      finally { store.close(); }
    },
  };
}

module.exports = { createWorkflowMissionAdapter, nativeDraft };
