"use strict";

const path = require("node:path");
const { isPathInside, pathsEqual } = require("../runtime-utils.cjs");
const { realDirectory } = require("../workspace/workspace-paths.cjs");
const { readWorkspaceDiff } = require("../workspace/review-service.cjs");
const { captureReview, reviewScope } = require("./capture.cjs");
const { findLine, issue } = require("./protocol.cjs");

function commandIntent(value) {
  if (typeof value !== "string") return undefined;
  const match = /^\/code-review(?:\s+|$)([\s\S]*)$/i.exec(value.trim());
  if (!match) return undefined;
  const mode = /^--(staged|unstaged)(?:\s+|$)/.exec(match[1]);
  return { mode: mode?.[1] ?? "all", instruction: match[1].slice(mode?.[0].length ?? 0).trim().slice(0, 8192) };
}

function sameComment(comment, finding, body) {
  return comment.revision === finding.revision && comment.hunkId === finding.hunkId && comment.side === finding.side &&
    comment.line === finding.line && comment.lineText === finding.quote && comment.body === body;
}

function observedReview(review, mission) {
  if (!mission || mission.id !== review.missionId) return undefined;
  const [entry] = mission.tasks ?? [];
  if (mission.state === "cancelled" && (!entry?.task || !entry.task.resourcesHeld && entry.task.state === "cancelled")) return "cancelled";
  if (!entry?.task) return undefined;
  if (entry.task.resourcesHeld || entry.task.state === "cancelling") return mission.state === "cancelled" ? "cancelling" : "active";
  if (entry.task.state === "completed" || entry.task.state === "cancelled") return entry.task.state;
  if (["failed", "blocked", "interrupted"].includes(entry.task.state)) return "failed";
  return "active";
}

class CodeReviewService {
  constructor({ store, comments, stateDirectory, missions }) {
    if (!path.isAbsolute(stateDirectory)) throw issue("storage_unavailable");
    this.store = store;
    this.comments = comments;
    this.stateDirectory = stateDirectory;
    this.missions = missions;
  }

  async scope(input) {
    const scope = await reviewScope(input?.cwd, input?.sessionId);
    const state = await realDirectory(this.stateDirectory);
    if (pathsEqual(scope.cwd, state) || isPathInside(scope.cwd, state)) throw issue("storage_unavailable");
    input.assertCurrent?.();
    return { ...scope, assertCurrent: input.assertCurrent };
  }

  async create(input, selection, options) {
    const scope = await this.scope(input);
    const snapshot = await captureReview(scope, selection, options);
    scope.assertCurrent?.();
    return this.store.create(scope, snapshot);
  }

  async observed(scope, record, review, mission) {
    if (!this.missions || !record || !review.missionId || !["starting", "active", "cancelling"].includes(review.state)) return review;
    const current = mission ?? await this.missions.find(record, review.missionId);
    scope.assertCurrent?.();
    const state = observedReview(review, current);
    if (review.state === "cancelling" && current?.state !== "cancelled") return this.finishCancellation(scope, review, record);
    if (review.state === "starting" && !state) return this.missions.recoverUnpublished(scope, review);
    return state && state !== review.state ? this.store.settle(review.id, review.missionId, state,
      state === "failed" ? "code_review_worker_failed" : undefined) : review;
  }

  async list(input, record) {
    const scope = await this.scope(input);
    const reviews = this.store.list(scope);
    return Promise.all(reviews.map((review) => this.observed(scope, record, review)));
  }

  async details(input, id, record) {
    const scope = await this.scope(input);
    const prior = this.store.details(scope, id);
    const review = await this.observed(scope, record, prior.review);
    return { ...prior, review };
  }

  async prepareStart(input, { id, fingerprint }, options) {
    const scope = await this.scope(input);
    const review = this.store.scoped(scope, id);
    if (review.fingerprint !== fingerprint || review.state !== "draft") throw issue("start_unavailable");
    const prior = this.store.snapshot(review);
    const current = await captureReview(scope, prior.selection, options);
    scope.assertCurrent?.();
    if (current.fingerprint !== prior.fingerprint) throw issue("source_changed");
    options?.signal?.throwIfAborted();
    return this.store.begin(scope, id, fingerprint);
  }

  async start(input, request, { record, signal } = {}) {
    if (!this.missions || !record) throw issue("native_unavailable");
    const options = this.missions.options(request);
    const prepared = await this.prepareStart(input, request, { signal });
    try {
      input.assertCurrent?.();
      signal?.throwIfAborted();
      const mission = await this.missions.start(record, prepared, options);
      const state = observedReview(prepared, mission);
      if (!state) throw issue("receipt_unavailable");
      return this.store.settle(prepared.id, prepared.missionId, state, state === "failed" ? "code_review_worker_failed" : undefined);
    } catch (error) {
      let actual;
      try { actual = await this.missions.find(record, prepared.missionId); }
      catch { throw issue("receipt_unavailable"); }
      const state = observedReview(prepared, actual);
      if (state) return this.store.settle(prepared.id, prepared.missionId, state, state === "failed" ? "code_review_worker_failed" : undefined);
      const stored = this.store.details(input, prepared.id).review;
      if (stored.state === "cancelling") return stored;
      return this.store.settle(prepared.id, prepared.missionId, "failed", /^code_review_[a-z_]+$/.test(error?.message ?? "") ? error.message : "code_review_dispatch_failed");
    } finally {
      this.store.releaseLaunch(prepared.id);
    }
  }

  async cancel(input, id, record) {
    const scope = await this.scope(input);
    if (!this.missions || !record) throw issue("cancel_unavailable");
    scope.assertCurrent?.();
    return this.finishCancellation(scope, this.store.requestCancellation(scope, id), record);
  }

  async finishCancellation(scope, review, record) {
    const mission = await this.missions.cancel(record, review.missionId);
    scope.assertCurrent?.();
    return this.store.settle(review.id, review.missionId, observedReview(review, mission) ?? (mission ? "cancelling" : "cancelled"));
  }

  async attachComment(input, { id, findingId, fingerprint }) {
    const scope = await this.scope(input);
    if (!this.comments) throw issue("follow_up_unavailable");
    const { finding, claim } = this.store.claimComment(scope, id, findingId, fingerprint);
    if (!claim) return { commentId: finding.commentId };
    let saved;
    try {
      const selected = { path: finding.path, staged: finding.staged };
      const live = await readWorkspaceDiff(scope.cwd, selected);
      scope.assertCurrent?.();
      if (live.revision !== finding.revision || live.truncated || live.binary || live.conflicted) throw issue("source_changed");
      findLine(live, finding);
      const body = `[${finding.severity}] ${finding.title}\n\n${finding.body}`;
      const existing = await this.comments.list(scope.cwd, selected);
      scope.assertCurrent?.();
      saved = existing.find((entry) => sameComment(entry, finding, body)) ?? await this.comments.save(scope.cwd, {
        ...selected, revision: live.revision, hunkId: finding.hunkId, side: finding.side, line: finding.line, body,
      });
      scope.assertCurrent?.();
      return { commentId: saved.id };
    } finally {
      this.store.releaseComment(finding.id, claim, saved?.id);
    }
  }
}

module.exports = { CodeReviewService, commandIntent };
