"use strict";

// The project rules and lifecycle hooks a Mission or Workflow worker carries,
// as reviewable identities: each effective rule source (project-relative file
// or global label, standard, SHA-256) and each enabled, approved hook revision
// (label, event, tool, revision), with one digest for each list. The Workflow
// review shows them and includes them in contentHash; a worker's 'started'
// event records the digests the host measured for its own checkout at launch,
// so a run can be checked against what was reviewed.

const path = require("node:path");
const { createRulesService } = require("../workbench-rules/rules-service.cjs");
const { createHookStore } = require("../workbench-rules/hook-store.cjs");
const { hash, workspaceScope } = require("../workbench-rules/rule-files.cjs");
const { projectId } = require("../workbench-rules/hook-runtime.cjs");

const DIGEST = /^[a-f\d]{64}$/;
const MAX_LISTED = 40;

/**
 * stateDir: the app-owned rules directory; cwd: the checkout (project or
 * worker worktree); repository: the worktree's source repository, whose
 * identity keys the hooks (defaults to cwd's own repository).
 */
async function workerPolicy({ stateDir, cwd, repository }) {
  if (!path.isAbsolute(stateDir ?? "") || !path.isAbsolute(cwd ?? "")) throw new Error("worker_policy_unavailable");
  const rules = await createRulesService({ stateDir }).discover({ cwd });
  const sources = rules.sources.filter(({ state }) => state === "active").map((source) => ({
    // A project source's file is already relative to the checkout root.
    source: source.origin === "global" ? "global:" + source.label
      : (path.isAbsolute(source.file) ? path.relative(rules.root, source.file) : source.file).split(path.sep).join("/"),
    standard: source.standard, sha256: source.sha256 }));
  const scope = await workspaceScope(repository ? { cwd: repository, projectRoot: repository } : { cwd });
  const hooks = createHookStore(stateDir).list(await projectId(scope)).filter(({ enabled, approved }) => enabled && approved)
    .map(({ label, event, tool, revision }) => ({ label, event, ...(tool ? { tool } : {}), revision }));
  return {
    rules: { digest: hash(JSON.stringify(sources)), sources: sources.slice(0, MAX_LISTED), count: sources.length },
    hooks: { digest: hash(JSON.stringify(hooks)), hooks: hooks.slice(0, MAX_LISTED), count: hooks.length },
  };
}

/** The digests alone, as a worker's 'started' event records them. */
function policyDigests(value) {
  return DIGEST.test(value?.rules ?? "") && DIGEST.test(value?.hooks ?? "") ? { rules: value.rules, hooks: value.hooks } : undefined;
}

/**
 * Compares the digests each task's worker started with to the reviewed
 * policy: "reviewed" (equal), "changed", or "unrecorded" (no digest).
 */
function policyReceipts(policy, events) {
  if (!policy) return [];
  const started = new Map();
  for (const event of events ?? []) if (event.kind === "started" && event.taskKey) started.set(event.taskKey, event.data ?? {});
  return [...started].map(([taskKey, data]) => ({ taskKey,
    rules: !data.rulesDigest ? "unrecorded" : data.rulesDigest === policy.rules.digest ? "reviewed" : "changed",
    hooks: !data.hooksDigest ? "unrecorded" : data.hooksDigest === policy.hooks.digest ? "reviewed" : "changed" }));
}

module.exports = { workerPolicy, policyDigests, policyReceipts };
