"use strict";

const { issue } = require("./git.cjs");

function registerGitPublishIpc({ ipcMain, recordForEvent, scopeForRecord, commit, push, github, message, ci, notify = () => {}, withMutation }) {
  const pending = new Set();
  let closed = false;
  const actions = {
    "git-publish:remotes": (scope) => push.remotes(scope),
    "git-publish:history": (scope) => commit.history(scope),
    "git-publish:preview-commit": (scope, input) => commit.preview(scope, input),
    "git-publish:confirm-commit": (scope, input) => commit.confirm(scope, input),
    "git-publish:commit-details": (scope, input) => commit.details(scope, input),
    ...(message ? {
      "git-publish:preview-message": (scope, input) => message.preview(scope, input),
      "git-publish:confirm-message": (scope, input) => message.confirm(scope, input),
      "git-publish:cancel-message": (scope, input) => message.cancel(scope, input),
      "git-publish:message-details": (scope, input) => message.details(scope, input),
    } : {}),
    "git-publish:preview-push": (scope, input) => push.preview(scope, input),
    "git-publish:confirm-push": (scope, input) => push.confirm(scope, input),
    "git-publish:push-details": (scope, input) => push.details(scope, input),
    "git-publish:preview-pr": (scope, input) => requireGithub().previewPullRequest(scope, input),
    "git-publish:confirm-pr": (scope, input) => requireGithub().confirmPullRequest(scope, input),
    "git-publish:pr-details": (scope, input) => requireGithub().details(scope, input, "pull-request"),
    "git-publish:preview-checks": (scope, input) => requireGithub().previewChecks(scope, input),
    "git-publish:confirm-checks": (scope, input) => requireGithub().confirmChecks(scope, input),
    "git-publish:checks-details": (scope, input) => requireGithub().details(scope, input, "checks"),
    ...(ci ? {
      "git-publish:preview-ci-repair": (scope, input) => ci.preview(scope, input),
      "git-publish:confirm-ci-repair": (scope, input) => ci.confirm(scope, input),
      "git-publish:ci-repair-details": (scope, input) => ci.details(scope, input),
      "git-publish:ci-repair-history": (scope, input) => ci.history(scope, input),
      "git-publish:ci-source": (scope, input) => ci.source(scope, input),
      "git-publish:create-ci-workflow": (scope, input, record) => ci.draft(scope, input, record),
      "git-publish:ci-workflow": (scope, input, record) => ci.workflow(scope, input, record),
      "git-publish:approve-ci-workflow": (scope, input, record) => ci.changeWorkflow(scope, input, record, "approve"),
      "git-publish:start-ci-workflow": (scope, input, record) => ci.changeWorkflow(scope, input, record, "start"),
      "git-publish:cancel-ci-workflow": (scope, input, record) => ci.changeWorkflow(scope, input, record, "cancel"),
    } : {}),
  };

  function requireGithub() {
    if (!github) throw issue("github_operation_not_configured");
    return github;
  }

  for (const [channel, action] of Object.entries(actions)) {
    ipcMain.handle(channel, async (event, input) => {
      const operation = (async () => {
        const record = recordForEvent(event);
        const authorize = () => {
          if (closed || !record || record.closed || record.window?.isDestroyed?.() || record.config?.surface !== "codex" ||
              record.config?.routeTier !== "full") throw issue("scope_unavailable");
        };
        authorize();
        const bound = await scopeForRecord(record);
        const scope = { ...bound, assertCurrent() { authorize(); bound.assertCurrent?.(); } };
        scope.assertCurrent();
        const perform = () => action(scope, input, record);
        const result = await (channel === "git-publish:confirm-commit" && withMutation ? withMutation(record, perform) : perform());
        scope.assertCurrent();
        if (/^git-publish:(?:confirm-|create-ci-|approve-ci-|start-ci-|cancel-ci-)/.test(channel)) {
          try { notify(scope.cwd, scope.sessionId); } catch {}
        }
        return result;
      })();
      pending.add(operation);
      try { return await operation; }
      catch (error) { throw issue(/^git_publish_[a-z_]+$/.test(error?.message ?? "") ? error.message.slice("git_publish_".length) : "unavailable"); }
      finally { pending.delete(operation); }
    });
  }

  return async () => {
    closed = true;
    for (const channel of Object.keys(actions)) ipcMain.removeHandler(channel);
    message?.stopAll();
    await Promise.allSettled(pending);
  };
}

module.exports = { registerGitPublishIpc };
