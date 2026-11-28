"use strict";

// The "this turn" review scope: exactly the file changes between the app
// checkpoint taken when the latest user message started a turn and the one
// taken when Pi settled after it (or the live workspace while the turn runs).
// Both sides are content-addressed checkpoint images, so a sealed turn reads
// the same on every refresh and is unaffected by later edits.

const { createHash } = require("node:crypto");
const { relativePath, pathKey } = require("./workspace-paths.cjs");
const { diffImages } = require("./line-diff.cjs");

const STATS_BYTES = 2 * 1024 * 1024;
const DIFF_BYTES = 8 * 1024 * 1024;
const LIST_LIMIT = 1500;

function hash(...parts) {
  const value = createHash("sha256");
  for (const part of parts) value.update(String(part)).update("\0");
  return value.digest("hex");
}

function action({ before, after }) {
  return !after ? "delete" : !before ? "add" : "update";
}

function summary(turn) {
  return { id: turn.start.id, label: turn.start.label, startedAt: turn.start.createdAt, ...(turn.end ? { endedAt: turn.end.createdAt } : {}) };
}

function createTurnReview({ checkpoints }) {
  if (typeof checkpoints?.turn !== "function") throw new Error("The this-turn review needs app checkpoints");

  async function changes(scope) {
    return checkpoints.turn(scope, async (turn) => {
      if (!turn) return { scope: "turn", state: "none", entries: [], totals: { files: 0, added: 0, removed: 0, binary: 0, uncounted: 0 }, truncated: false };
      const totals = { files: 0, added: 0, removed: 0, binary: 0, uncounted: 0 };
      const entries = [];
      for (const change of turn.changes.slice(0, LIST_LIMIT)) {
        const kind = action(change);
        const entry = { path: change.path, action: kind, indexStatus: " ", worktreeStatus: kind === "add" ? "A" : kind === "delete" ? "D" : "M" };
        totals.files += 1;
        if ((change.before?.size ?? 0) > STATS_BYTES || (change.after?.size ?? 0) > STATS_BYTES) {
          totals.uncounted += 1;
        } else {
          const result = diffImages(await turn.read(change.before), await turn.read(change.after));
          Object.assign(entry, { added: result.added, removed: result.removed, binary: result.binary });
          totals.added += result.added;
          totals.removed += result.removed;
          if (result.binary) totals.binary += 1;
        }
        entries.push(entry);
      }
      return { scope: "turn", state: turn.end ? "sealed" : "live", turn: summary(turn), revision: hash(turn.start.id, turn.revision),
        entries, totals, truncated: turn.changes.length > LIST_LIMIT };
    });
  }

  async function diff(scope, input) {
    const requested = relativePath(input?.path);
    return checkpoints.turn(scope, async (turn) => {
      if (!turn) throw new Error("No turn has started in this session yet.");
      const change = turn.changes.find((item) => pathKey(item.path) === pathKey(requested));
      const revision = hash(turn.start.id, turn.revision, change?.path ?? requested);
      if (input?.knownRevision !== undefined && input.knownRevision === revision) {
        return { scope: "turn", path: change?.path ?? requested, staged: false, ignoreWhitespace: false, revision, unchanged: true };
      }
      const base = { scope: "turn", path: change?.path ?? requested, staged: false, ignoreWhitespace: false, revision, turn: summary(turn),
        state: turn.end ? "sealed" : "live", conflicted: false, canUpdateIndex: false, canStageHunks: false, canDiscard: false, canDiscardHunks: false };
      if (!change) return { ...base, action: "none", untracked: false, binary: false, truncated: false, hunks: [] };
      const kind = action(change);
      if ((change.before?.size ?? 0) > DIFF_BYTES || (change.after?.size ?? 0) > DIFF_BYTES) {
        return { ...base, action: kind, untracked: kind === "add", binary: false, truncated: true, hunks: [] };
      }
      const result = diffImages(await turn.read(change.before), await turn.read(change.after));
      return { ...base, action: kind, untracked: kind === "add", binary: result.binary, truncated: result.truncated, hunks: result.hunks,
        added: result.added, removed: result.removed };
    });
  }

  return { changes, diff };
}

module.exports = { createTurnReview };
