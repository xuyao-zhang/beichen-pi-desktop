"use strict";

// Desktop binding for Git publication: app-owned state, lazily opened native services and the
// Code-window IPC surface. Authority (scopeForRecord), the native write lease (withMutation) and
// window routing (notify) are supplied by the Electron main process.

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createGit, resolveGitExecutable, issue } = require("./git.cjs");
const { GitCommitService } = require("./commit.cjs");
const { GitPushService } = require("./push.cjs");
const { GitHubPublicationService } = require("./github.cjs");
const { GitMessageService } = require("./message.cjs");
const { GithubCredentials, protectedGithubVault } = require("./github-credentials.cjs");
const { GitCiRepairService } = require("./ci-repair.cjs");
const { registerGitPublishIpc } = require("./ipc.cjs");
const { isInside, pathKey } = require("../workspace/workspace-paths.cjs");

const CODE = /^git_publish_[a-z_]+$/;
const METHODS = {
  commit: ["history", "preview", "confirm", "details"],
  push: ["remotes", "preview", "confirm", "details"],
  github: ["previewPullRequest", "confirmPullRequest", "details", "previewChecks", "confirmChecks"],
  message: ["preview", "confirm", "cancel", "details"],
  ci: ["preview", "confirm", "details", "history", "source", "draft", "workflow", "changeWorkflow"],
};

function facade(load, name, unavailable) {
  return Object.fromEntries(METHODS[name].map((method) => [method, async (...args) => {
    const service = (await load())[name];
    if (!service) throw issue(unavailable);
    return service[method](...args);
  }]));
}

function createGitPublishHost({ ipcMain, stateDir, workspaceStateDir, safeStorage, getModelRuntime, getWorkflows,
  recordForEvent, scopeForRecord, withMutation, notify, protectedRoots = [], resolveGit = resolveGitExecutable }) {
  if (!path.isAbsolute(stateDir ?? "") || !path.isAbsolute(workspaceStateDir ?? "")) throw issue("storage_unavailable");
  const storeFile = path.join(stateDir, "git-publication.sqlite");
  const owned = [stateDir, workspaceStateDir, ...protectedRoots].filter((entry) => path.isAbsolute(entry ?? ""));
  let services;
  let opened;
  let closed = false;

  // A local bare remote is offered only when it is an ordinary directory outside every app-owned root;
  // the user still has to select it, preview the exact destination and approve that push.
  async function allowLocalRemote(directory) {
    for (const root of owned) {
      const real = await fsp.realpath(root).catch(() => path.resolve(root));
      if (pathKey(real) === pathKey(directory) || isInside(real, directory) || isInside(directory, real)) return false;
    }
    return true;
  }

  function load() {
    if (closed) return Promise.reject(issue("scope_unavailable"));
    if (services) return services;
    const pending = (async () => {
      const git = createGit({ executable: await resolveGit() });
      if (closed) throw issue("scope_unavailable");
      const commit = new GitCommitService({ git, stateDir, workspaceStateDir });
      let credentials;
      try {
        credentials = new GithubCredentials(path.join(stateDir, "credentials.sqlite"), protectedGithubVault(safeStorage));
      } catch { credentials = undefined; }
      const github = credentials ? new GitHubPublicationService({ git, store: commit.store, credentials }) : undefined;
      const push = new GitPushService({ git, store: commit.store, stateDir, allowLocalRemote,
        // HTTPS pushes only ever carry a sealed, project-bound token configured for the push operation.
        authorizationHeader: credentials ? (input) => credentials.headerForPush(input) : undefined });
      const message = new GitMessageService({ commit, getModelRuntime });
      const ci = github ? new GitCiRepairService({ commit, github, getWorkflows }) : undefined;
      const bundle = { commit, push, github, message, ci, credentials };
      if (closed) { close(bundle); throw issue("scope_unavailable"); }
      opened = bundle;
      return bundle;
    })();
    services = pending;
    pending.catch(() => { if (services === pending && !opened) services = undefined; });
    return pending;
  }

  function close(bundle) {
    try { bundle.credentials?.close(); } catch {}
    try { bundle.commit.store.close(); } catch {}
  }

  const disposeIpc = registerGitPublishIpc({
    ipcMain, recordForEvent, scopeForRecord, notify,
    withMutation: async (record, operation) => {
      let entered = false;
      try {
        return await withMutation(record, () => { entered = true; return operation(); });
      } catch (error) {
        if (!entered && !CODE.test(error?.message ?? "")) throw Object.assign(issue("workspace_busy"), { cause: error });
        throw error;
      }
    },
    commit: facade(load, "commit", "unavailable"),
    push: facade(load, "push", "unavailable"),
    github: facade(load, "github", "github_operation_not_configured"),
    message: { ...facade(load, "message", "unavailable"), stopAll: () => opened?.message.stopAll() },
    ci: facade(load, "ci", "github_operation_not_configured"),
  });

  return {
    stateDir,
    // The existing Workflow service re-verifies every CI repair origin through the same evidence store.
    async verifyCiEvidence(scope, origin) {
      const { ci } = await load();
      if (!ci) throw issue("ci_evidence_unavailable");
      return ci.verifyWorkflowSource(scope, origin);
    },
    // Stop: cancel reviewer requests of that Code session; later writes are fenced by the run generation.
    stopScope(scope) {
      if (!scope?.sessionId) return 0;
      return opened?.message.stopScope(scope) ?? 0;
    },
    // Leaving a Code session cancels its reviewers and retires its unapproved previews.
    leaveScope(scope) {
      if (!scope?.sessionId || closed) return;
      opened?.message.stopScope(scope);
      if (!opened && !fs.existsSync(storeFile)) return;
      void load().then((bundle) => bundle.commit.store.expirePreviews(scope)).catch(() => undefined);
    },
    async dispose() {
      if (closed) return;
      closed = true;
      try { await disposeIpc(); } catch {}
      await services?.catch(() => undefined);
      const bundle = opened;
      opened = undefined;
      if (bundle) close(bundle);
    },
  };
}

module.exports = { createGitPublishHost };
