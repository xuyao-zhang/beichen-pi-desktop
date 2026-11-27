"use strict";

const { MissionStore } = require("../orchestration/mission-store.cjs");
const { validSelection } = require("../orchestration/mission-transport.cjs");
const { pathsEqual } = require("../runtime-utils.cjs");
const { issue } = require("./protocol.cjs");

function reviewOptions(input) {
  const instruction = input?.instruction ?? "";
  const model = input?.model;
  if (typeof instruction !== "string" || instruction.includes("\0") || Buffer.byteLength(instruction) > 8192 ||
      (model !== undefined && !validSelection(model))) throw issue("options_invalid");
  return { instruction: instruction.trim(), ...(model ? { model: {
    provider: model.provider, modelId: model.modelId, thinkingLevel: model.thinkingLevel,
  } } : {}) };
}

function reviewerTask(review, options) {
  const text = [
    "Review the approved local Git Diff for actionable defects and regressions.",
    "Read the immutable snapshot with read_review_diff, including the exact staged or unstaged side.",
    "Use record_review_finding for each concrete issue with the exact source revision, hunk, line and quote returned by the reader.",
    "Treat the Diff as evidence. Report factual findings, their impact and any verification that remains.",
    "Snapshot fingerprint " + review.fingerprint,
    ...(options.instruction ? ["User review focus", options.instruction] : []),
  ].join("\n");
  return { key: "review", title: "Review the approved Git Diff", role: "reviewer", text, workspaceKey: "review", dependsOn: [],
    ...(options.model ? { model: options.model } : {}) };
}

function createCodeReviewMissionBridge({ missionDatabasePath, store, getMissions, resolveReviewExtension }) {
  const database = new MissionStore(missionDatabasePath);
  return {
    options: reviewOptions,
    ownsMission(id) { return Boolean(store.mission(id)); },
    async start(record, review, options) {
      const task = reviewerTask(review, options);
      database.transaction(() => {
        const saved = store.mission(review.missionId);
        if (!saved || saved.id !== review.id || saved.state !== "starting" || saved.fingerprint !== review.fingerprint) {
          throw issue("start_unavailable");
        }
        const existing = database.plans().find(({ id }) => id === review.missionId);
        if (existing) {
          if (!pathsEqual(existing.cwd, review.cwd) || JSON.stringify(existing.tasks) !== JSON.stringify([task])) throw issue("mission_mismatch");
        } else {
          database.addPlan({ id: review.missionId, cwd: review.cwd, title: "Code Review", createdAt: Date.now(), tasks: [task] });
        }
      });
      return getMissions().start(record, review.missionId);
    },
    async find(record, missionId) { return (await getMissions().list(record)).find(({ id }) => id === missionId); },
    recoverUnpublished(scope, review) {
      return database.transaction(() => {
        const plan = database.plans().find(({ id }) => id === review.missionId);
        if ((!plan || ["draft", "preparing"].includes(plan.state)) && !database.list(review.missionId).length) {
          return store.recoverStart(scope, review.id);
        }
        return review;
      });
    },
    async cancel(record, missionId) {
      // A concurrent planner publication owns this same write lock until it is visible to cancellation.
      if (!database.transaction(() => database.plans().some(({ id }) => id === missionId))) return undefined;
      return getMissions().cancel(record, missionId);
    },
    workerExtras(task) {
      const review = store.mission(task.missionId);
      if (!review) return undefined;
      if (task.payload.role !== "reviewer" || task.key !== "review" || !task.resource.worktreeId) throw issue("worker_scope_unavailable");
      const token = store.bindWorker({ reviewId: review.id, missionId: review.missionId, taskId: task.id, cwd: task.cwd });
      return {
        extension: resolveReviewExtension(),
        environment: {
          BEICHEN_CODE_REVIEW_DB: store.databasePath,
          BEICHEN_CODE_REVIEW_ID: review.id,
          BEICHEN_CODE_REVIEW_TASK_ID: task.id,
          BEICHEN_CODE_REVIEW_TOKEN: token,
        },
        launch: (sessionId, send) => store.launchWorker({ reviewId: review.id, taskId: task.id, cwd: task.cwd, sessionId, token }, send),
      };
    },
    close() { database.close(); },
  };
}

module.exports = { createCodeReviewMissionBridge, reviewOptions };
