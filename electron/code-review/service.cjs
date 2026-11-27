"use strict";

const path = require("node:path");
const { isPathInside, pathsEqual } = require("../runtime-utils.cjs");
const { realDirectory } = require("../workspace/workspace-paths.cjs");
const { readWorkspaceDiff } = require("../workspace/review-service.cjs");
const { captureReview, findLine, issue, reviewScope } = require("./capture.cjs");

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

class CodeReviewService {
  constructor({ store, comments, stateDirectory }) {
    if (!path.isAbsolute(stateDirectory)) throw issue("storage_unavailable");
    this.store = store;
    this.comments = comments;
    this.stateDirectory = stateDirectory;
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

  async list(input) { return this.store.list(await this.scope(input)); }

  async details(input, id) { return this.store.details(await this.scope(input), id); }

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
