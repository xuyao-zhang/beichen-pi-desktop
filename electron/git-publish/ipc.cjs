"use strict";

const { issue } = require("./git.cjs");

function registerGitPublishIpc({ ipcMain, recordForEvent, scopeForRecord, commit, push, github, notify = () => {}, withMutation }) {
  const pending = new Set();
  let closed = false;
  const actions = {
    "git-publish:remotes": (scope) => push.remotes(scope),
    "git-publish:preview-commit": (scope, input) => commit.preview(scope, input),
    "git-publish:confirm-commit": (scope, input) => commit.confirm(scope, input),
    "git-publish:commit-details": (scope, input) => commit.details(scope, input),
    "git-publish:preview-push": (scope, input) => push.preview(scope, input),
    "git-publish:confirm-push": (scope, input) => push.confirm(scope, input),
    "git-publish:push-details": (scope, input) => push.details(scope, input),
    "git-publish:preview-pr": (scope, input) => requireGithub().previewPullRequest(scope, input),
    "git-publish:confirm-pr": (scope, input) => requireGithub().confirmPullRequest(scope, input),
    "git-publish:pr-details": (scope, input) => requireGithub().details(scope, input, "pull-request"),
    "git-publish:preview-checks": (scope, input) => requireGithub().previewChecks(scope, input),
    "git-publish:confirm-checks": (scope, input) => requireGithub().confirmChecks(scope, input),
    "git-publish:checks-details": (scope, input) => requireGithub().details(scope, input, "checks"),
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
        const perform = () => action(scope, input);
        const result = await (channel === "git-publish:confirm-commit" && withMutation ? withMutation(record, perform) : perform());
        scope.assertCurrent();
        if (channel.startsWith("git-publish:confirm-")) { try { notify(scope.cwd, scope.sessionId); } catch {} }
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
    await Promise.allSettled(pending);
  };
}

module.exports = { registerGitPublishIpc };
