"use strict";

const {
  listWorkspaceFiles, readWorkspaceFile, saveWorkspaceFile, listWorkspaceChanges,
  readWorkspaceDiff, pollWorkspaceDiff, updateWorkspaceIndex, discardWorkspaceChange, WorkspaceReviewComments,
} = require("../workspace/review-service.cjs");
const { branchChanges, branchDiff } = require("../workspace/branch-review.cjs");

function inputObject(input) {
  if (input === undefined) return {};
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid review request.");
  return input;
}

function registerReviewIpc({ ipcMain, recordForEvent, getDatabasePath, withMutation, beforeSave, beforeDiscard, turnReview }) {
  let comments;
  const commentStore = () => comments ??= new WorkspaceReviewComments(getDatabasePath());
  const routes = [];
  function checkRecord(record, cwd) {
    if (record.closed || record.window?.isDestroyed?.() || record.config?.surface !== "codex" ||
      record.config.routeTier !== "full" || typeof record.config.cwd !== "string" || record.config.cwd !== cwd) {
      throw new Error("Workspace review requires an active full Code session.");
    }
  }

  function register(channel, read, mutatesFiles = false, beforeMutation = undefined) {
    routes.push(channel);
    ipcMain.handle(channel, async (event, payload) => {
      const record = recordForEvent(event);
      const cwd = record.config?.cwd;
      checkRecord(record, cwd);
      const input = inputObject(payload);
      if (!mutatesFiles) return read(cwd, input);
      const run = async () => {
        checkRecord(record, cwd);
        if (record.backendRestartPromise) throw new Error("Wait for the workspace to finish switching.");
        const state = record.backend ? await record.backend.command({ type: "get_state" }, 15000) : null;
        checkRecord(record, cwd);
        if (record.backendRestartPromise || state?.isStreaming || state?.isCompacting || state?.pendingMessageCount > 0) {
          throw new Error("Wait for the current run to finish before changing files or the Git index.");
        }
        await beforeMutation?.(record, input, state);
        checkRecord(record, cwd);
        return read(cwd, input);
      };
      return withMutation ? withMutation(record, run) : run();
    });
  }

  register("workbench:review-files", listWorkspaceFiles);
  register("workbench:review-read-file", readWorkspaceFile);
  register("workbench:review-save-file", saveWorkspaceFile, true, beforeSave);
  register("workbench:review-changes", listWorkspaceChanges);
  register("workbench:review-diff", readWorkspaceDiff);
  register("workbench:review-diff-poll", pollWorkspaceDiff);
  register("workbench:review-index", updateWorkspaceIndex, true);
  // Discarding rewrites the worktree, so it takes the same run, lease and
  // checkpoint path as an editor save before Git reverses the reviewed range.
  register("workbench:review-discard", discardWorkspaceChange, true, beforeDiscard);
  register("workbench:review-comments", (cwd, input) => commentStore().list(cwd, input));
  register("workbench:review-comments-all", (cwd) => commentStore().listAll(cwd));
  register("workbench:review-comment-save", (cwd, input) => commentStore().save(cwd, input));
  register("workbench:review-comment-remove", (cwd, input) => commentStore().remove(cwd, input));
  register("workbench:review-follow-up", (cwd, input) => commentStore().followUp(cwd, input));
  // "Branch": read-only changes since the merge base with the chosen base branch.
  register("workbench:branch-changes", branchChanges);
  register("workbench:branch-diff", branchDiff);
  // "This turn": read-only, scoped to the window's actual Pi session and folder.
  if (turnReview) {
    for (const [channel, method] of [["workbench:turn-changes", "changes"], ["workbench:turn-diff", "diff"]]) {
      routes.push(channel);
      ipcMain.handle(channel, async (event, payload) => {
        const record = recordForEvent(event);
        const cwd = record.config?.cwd;
        checkRecord(record, cwd);
        const input = inputObject(payload);
        const scope = await turnReview.scope(record);
        checkRecord(record, cwd);
        if (scope.cwd !== cwd) throw new Error("Workspace review requires an active full Code session.");
        return turnReview.service()[method](scope, input);
      });
    }
  }
  return () => {
    for (const channel of routes) ipcMain.removeHandler(channel);
    comments?.close();
    comments = undefined;
  };
}

module.exports = { registerReviewIpc };
