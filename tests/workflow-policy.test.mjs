import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// The reviewed command allowlist is frozen from the Planner's plan sections at
// adoption, and the project rules and hooks workers carry are part of what is
// approved (contentHash) and visible in the review.
const require = createRequire(import.meta.url);
const { validatePublication } = require("../electron/artifacts/schema.cjs");
const { compileWorkflow, compilePlanner } = require("../electron/workflows/compiler.cjs");
const { workerPolicy, policyReceipts } = require("../electron/workflows/worker-policy.cjs");
const { createHookStore } = require("../electron/workbench-rules/hook-store.cjs");
const { projectId } = require("../electron/workbench-rules/hook-runtime.cjs");
const { workspaceScope } = require("../electron/workbench-rules/rule-files.cjs");

const models = { executor: { provider: "fixture", modelId: "executor", thinkingLevel: "low" },
  reviewer: { provider: "fixture", modelId: "reviewer", thinkingLevel: "off" } };

async function project(t) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-workflow-policy-"));
  t.after(async () => {
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const repo = path.join(root, "repo");
  await fs.mkdir(path.join(repo, "src"), { recursive: true });
  await fs.writeFile(path.join(repo, "src", "parser.ts"), "export const parse = 1;\n");
  await fs.writeFile(path.join(repo, "src", "cli.ts"), "export const cli = 1;\n");
  return { root, repo };
}

const section = (id, files, extra = {}) => ({ id, title: id, body: "Change " + id + ".", files: files.map((file) => ({ path: file })),
  verification: [id + " works"], dependsOn: [], ...extra });

test("adopting a plan freezes each section's commands as the Executor's reviewed allowlist", async (t) => {
  const { repo } = await project(t);
  const scope = { root: repo, sessionId: "planner-session" };
  const publication = await validatePublication(scope, { kind: "plan", title: "Parser", content: { overview: "Harden the parser.", sections: [
    section("parser", ["src/parser.ts"], { commands: [" npm test -- parser ", "npx tsc --noEmit", "npm test -- parser"] }),
    section("cli", ["src/cli.ts"], { dependsOn: ["parser"] }),
  ] } });
  const published = { content: JSON.parse(publication.json) };
  assert.deepEqual(published.content.sections.map((item) => item.commands ?? null), [["npm test -- parser", "npx tsc --noEmit"], null],
    "trimmed, deduplicated, and absent when a section names none (older plans hash the same)");
  await assert.rejects(validatePublication(scope, { kind: "plan", title: "Bad", content: { overview: "x", sections: [
    section("parser", ["src/parser.ts"], { commands: ["npm test\nrm -rf ."] })] } }), /section command/);
  await assert.rejects(validatePublication(scope, { kind: "plan", title: "Bad", content: { overview: "x", sections: [
    section("parser", ["src/parser.ts"], { commands: Array.from({ length: 21 }, (_, index) => "cmd " + index) })] } }), /section commands/);

  const artifact = { id: "plan-1", revision: 1, contentHash: "a".repeat(64), kind: "plan", content: published.content };
  const pointer = { id: "plan-1", revision: 1, contentHash: "a".repeat(64) };
  const adopt = (overrides) => compileWorkflow({ root: repo, artifact, input: { source: "plan", artifact: pointer, title: "Parser", models, overrides } });
  const adopted = await adopt();
  assert.deepEqual(adopted.tasks.map(({ key, commands }) => [key, commands ?? null]), [["parser", ["npm test -- parser", "npx tsc --noEmit"]], ["cli", null]]);
  // The owner may replace them at adoption; a section turned Reviewer runs none; either changes the approved hash.
  const replaced = await adopt({ parser: { commands: ["npm run lint"] } });
  assert.deepEqual(replaced.tasks[0].commands, ["npm run lint"]);
  const reviewed = await adopt({ parser: { role: "reviewer" } });
  assert.equal(reviewed.tasks[0].commands, undefined);
  assert.equal(new Set([adopted.contentHash, replaced.contentHash, reviewed.contentHash]).size, 3);
  // The Planner is told to propose them.
  const planner = await compilePlanner(repo, { title: "Plan", goal: "Harden the parser.", models: { planner: models.reviewer, executor: models.executor } });
  assert.match(planner.tasks[0].text, /commands \(the exact project-root command prefixes/);
});

test("the rules and hooks workers carry are reviewed with the Workflow and part of its content hash", async (t) => {
  const { root, repo } = await project(t);
  const stateDir = path.join(root, "rules");
  await fs.writeFile(path.join(repo, "AGENTS.md"), "# Agents\nKeep the parser pure.\n");
  await fs.mkdir(path.join(repo, "src", "deep"), { recursive: true });
  const empty = await workerPolicy({ stateDir, cwd: repo });
  assert.deepEqual([empty.rules.count, empty.hooks.count], [1, 0]);
  assert.deepEqual(empty.rules.sources.map(({ source, standard }) => [source, standard]), [["AGENTS.md", "agents"]]);
  // An enabled, approved hook joins the reviewed policy; a disabled draft does not.
  const hooks = createHookStore(stateDir);
  const key = await projectId(await workspaceScope({ cwd: repo }));
  const enabled = hooks.saveDraft(key, { label: "Guard legacy", event: "PreToolUse", tool: "apply_patch", script: "exit 0" });
  hooks.enable(key, { id: enabled.id, expectedRevision: enabled.revision, enabled: true });
  hooks.saveDraft(key, { label: "Draft only", event: "Stop", script: "exit 0" });
  const policy = await workerPolicy({ stateDir, cwd: repo });
  assert.deepEqual(policy.hooks.hooks.map(({ label, event, tool, revision }) => [label, event, tool, revision]),
    [["Guard legacy", "PreToolUse", "apply_patch", enabled.revision]]);
  assert.equal(policy.rules.digest, empty.rules.digest);
  assert.notEqual(policy.hooks.digest, empty.hooks.digest);

  const input = { source: "authored", title: "Policy", tasks: [{ key: "parser", title: "Parser", role: "executor", text: "Change it.",
    fileScope: ["src/parser.ts"], model: models.executor }] };
  const withPolicy = await compileWorkflow({ root: repo, input, policy });
  const without = await compileWorkflow({ root: repo, input });
  assert.deepEqual(withPolicy.policy, policy);
  assert.notEqual(withPolicy.contentHash, without.contentHash);
  await fs.writeFile(path.join(repo, "AGENTS.md"), "# Agents\nKeep the parser pure and small.\n");
  const changed = await compileWorkflow({ root: repo, input, policy: await workerPolicy({ stateDir, cwd: repo }) });
  assert.notEqual(changed.contentHash, withPolicy.contentHash, "a rules edit changes what is approved");

  // A worker's started event is checked against the reviewed digests.
  const events = [
    { kind: "started", taskKey: "parser", data: { rulesDigest: policy.rules.digest, hooksDigest: policy.hooks.digest } },
    { kind: "started", taskKey: "cli", data: { rulesDigest: "f".repeat(64), hooksDigest: policy.hooks.digest } },
    { kind: "started", taskKey: "plain", data: {} },
  ];
  assert.deepEqual(policyReceipts(policy, events).map(({ taskKey, rules, hooks }) => [taskKey, rules, hooks]),
    [["parser", "reviewed", "reviewed"], ["cli", "changed", "reviewed"], ["plain", "unrecorded", "unrecorded"]]);
  assert.deepEqual(policyReceipts(undefined, events), []);
});
