import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { openNativeArtifactStore } from "../electron/artifacts/native.cjs";
import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { createMissionService } from "../electron/orchestration/mission-ipc.cjs";
import { WorkflowService } from "../electron/workflows/runtime.cjs";
import { createWorkflowMissionAdapter } from "../electron/workflows/mission-adapter.cjs";
import { createWorkflowWorkspaceBridge, resumeLayout } from "../electron/workflows/resume.cjs";

// Fan-out: steps of one dependency component that can run side by side get
// their own checkouts, start from their prerequisites' joined results, and
// return to the project through the Integrate stage as one change.
const require = createRequire(import.meta.url);
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const { seedStepCheckout, recordStepResult, joinCommits, squashOnto } = require("../electron/orchestration/step-checkout.cjs");
const { createWorkflowIntegration } = require("../electron/workflows/integration.cjs");
const { compileWorkflow } = require("../electron/workflows/compiler.cjs");
const run = promisify(execFile);
const source = fileURLToPath(new URL("..", import.meta.url));
const MiB = 1024 * 1024;
const executor = { provider: "fanout-fixture", modelId: "executor-fixture", thinkingLevel: "low" };
const reviewer = { provider: "fanout-fixture", modelId: "reviewer-fixture", thinkingLevel: "off" };
const patch = (body) => "*** Begin Patch\n" + body + "\n*** End Patch";
const CANARY = "FANOUT-CANARY-5813";
const windows = process.platform === "win32" && process.arch === "x64";

async function git(cwd, ...args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function until(read, label, timeout = 60_000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(40);
  } while (Date.now() < end);
  assert.fail("Timed out waiting for " + label);
}

async function temporaryRoot(t, prefix) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, prefix));
  const closes = [];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    assert(path.basename(resolved).startsWith(prefix));
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { root, closes };
}

async function repository(root) {
  const repo = path.join(root, "repo");
  await fs.mkdir(path.join(repo, "src"), { recursive: true });
  await fs.mkdir(path.join(repo, "docs"), { recursive: true });
  await git(repo, "init", "-b", "main");
  await git(repo, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(repo, "src", "core.ts"), "export const core = 1;\nexport const stable = true;\n");
  await fs.writeFile(path.join(repo, "docs", "index.md"), "# Fixture\n");
  await git(repo, "add", "--", ".");
  await git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "baseline");
  return { repo, base: await git(repo, "rev-parse", "HEAD") };
}

test("step checkouts seed from prerequisites, join on real history, stop on conflicts and keep a resumed seed", async (t) => {
  const { root } = await temporaryRoot(t, "beichen-step-checkout-");
  const { repo, base } = await repository(root);
  const worktree = async (name) => {
    const directory = path.join(root, "steps", name);
    await git(repo, "worktree", "add", "-b", "step/" + name, "--", directory, base);
    return directory;
  };
  const file = (directory, name) => fs.readFile(path.join(directory, ...name.split("/")), "utf8");
  const [a, b, c, d, e] = await Promise.all(["a", "b", "c", "d", "e"].map(worktree));

  // A root step starts from HEAD; its result is a commit on top of its seed.
  assert.deepEqual(await seedStepCheckout({ cwd: a, workspaceId: "ws-a" }), { seed: base });
  await fs.writeFile(path.join(a, "src", "core.ts"), "export const core = 2;\nexport const stable = true;\n");
  const resultA = await recordStepResult({ cwd: a, workspaceId: "ws-a", label: "a" });
  assert.equal(resultA.seed, base);
  assert.equal(await git(a, "rev-parse", resultA.commit + "^"), base);

  // A dependent starts from its prerequisite's files as uncommitted changes; HEAD and the index stay on the base.
  const seededB = await seedStepCheckout({ cwd: b, workspaceId: "ws-b", sources: [{ label: "a", commit: resultA.commit }] });
  assert.deepEqual(seededB, { seed: resultA.commit });
  assert.equal(await file(b, "src/core.ts"), "export const core = 2;\nexport const stable = true;\n");
  assert.equal(await git(b, "rev-parse", "HEAD"), base);
  assert.equal(await git(b, "diff", "--cached", "--name-only"), "");
  assert.equal(await git(b, "status", "--porcelain"), " M src/core.ts");
  // B builds on A's own line; C adds a file. Cherry-picking both from the base would conflict; the join does not.
  await fs.writeFile(path.join(b, "src", "core.ts"), "export const core = 3;\nexport const stable = true;\n");
  await fs.writeFile(path.join(b, "src", "b.ts"), "export const b = true;\n");
  const resultB = await recordStepResult({ cwd: b, workspaceId: "ws-b", label: "b" });
  assert.equal(await git(b, "rev-parse", resultB.commit + "^"), resultA.commit, "the step's result sits on its seed");
  await seedStepCheckout({ cwd: c, workspaceId: "ws-c", sources: [{ label: "a", commit: resultA.commit }] });
  await fs.writeFile(path.join(c, "docs", "c.md"), "# C\n");
  const resultC = await recordStepResult({ cwd: c, workspaceId: "ws-c", label: "c" });

  const seededD = await seedStepCheckout({ cwd: d, workspaceId: "ws-d", sources: [{ label: "b", commit: resultB.commit }, { label: "c", commit: resultC.commit }] });
  assert.equal(seededD.joined, 2);
  assert.deepEqual((await git(d, "rev-list", "--parents", "-n", "1", seededD.seed)).split(" ").slice(1), [resultB.commit, resultC.commit]);
  assert.equal(await file(d, "src/core.ts"), "export const core = 3;\nexport const stable = true;\n");
  assert.equal(await file(d, "src/b.ts"), "export const b = true;\n");
  assert.equal(await file(d, "docs/c.md"), "# C\n");
  // A resumed attempt keeps the seed and the work on top of it.
  await fs.writeFile(path.join(d, "src", "d.ts"), "partial\n");
  assert.deepEqual(await seedStepCheckout({ cwd: d, workspaceId: "ws-d", sources: [{ label: "b", commit: resultB.commit }] }),
    { seed: seededD.seed, reused: true });
  assert.equal(await file(d, "src/d.ts"), "partial\n");

  // Two prerequisites that changed the same line stop the join; the step's checkout stays untouched.
  await git(e, "checkout", "-q", "--detach", resultA.commit);
  await fs.writeFile(path.join(e, "src", "core.ts"), "export const core = 4;\nexport const stable = true;\n");
  await git(e, "-c", "user.name=X", "-c", "user.email=x@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qam", "x");
  const other = await git(e, "rev-parse", "HEAD");
  await git(e, "checkout", "-q", "step/e");
  const conflicted = await seedStepCheckout({ cwd: e, workspaceId: "ws-e", sources: [{ label: "b", commit: resultB.commit }, { label: "x", commit: other }] });
  assert.deepEqual(conflicted, { conflicts: [{ path: "src/core.ts", from: ["b", "x"] }] });
  assert.equal(await git(e, "status", "--porcelain"), "");
  assert.equal(await git(e, "rev-parse", "-q", "--verify", "refs/beichen/step-checkouts/ws-e/seed").catch(() => ""), "");

  // The whole component as one change on the base (Integrate), from the join of its last steps.
  const joined = await joinCommits(repo, [{ label: "b", commit: resultB.commit }, { label: "c", commit: resultC.commit }]);
  const squashed = await squashOnto(repo, base, joined.commit, "b, c");
  assert.equal(await git(repo, "rev-parse", squashed.commit + "^"), base);
  assert.deepEqual((await git(repo, "diff", "--name-only", base, squashed.commit)).split("\n"), ["docs/c.md", "src/b.ts", "src/core.ts"]);
  const integration = createWorkflowIntegration({ stateDirectory: path.join(root, "state") });
  const id = randomUUID();
  const ready = await integration.prepare({ id, project: repo, base, title: "Fan-out", checkouts: [
    { commits: [{ label: "b", commit: resultB.commit }, { label: "c", commit: resultC.commit }], label: "a, b, c" }] });
  assert.equal(ready.state, "ready");
  assert.deepEqual(ready.files.map(({ path: name }) => name), ["docs/c.md", "src/b.ts", "src/core.ts"]);
  await integration.discard({ id, project: repo });
  const conflictId = randomUUID();
  const stopped = await integration.prepare({ id: conflictId, project: repo, base, title: "Overlap", checkouts: [
    { commits: [{ label: "b", commit: resultB.commit }, { label: "x", commit: other }], label: "b, x" }] });
  assert.deepEqual([stopped.state, stopped.conflicts], ["conflicts", [{ path: "src/core.ts", from: "b + x" }]]);
  await integration.discard({ id: conflictId, project: repo });
  assert.equal(await git(repo, "status", "--porcelain"), "", "the project is untouched");
});

test("the compiler gives parallel steps of one component their own checkouts and keeps chains and explicit checkouts shared", async (t) => {
  const { root } = await temporaryRoot(t, "beichen-fanout-compile-");
  const { repo } = await repository(root);
  await fs.writeFile(path.join(repo, "src", "api.ts"), "");
  await fs.writeFile(path.join(repo, "docs", "notes.md"), "");
  const step = (key, fileScope, dependsOn = [], extra = {}) => ({ key, title: key, role: "executor", text: "Apply the reviewed change.",
    fileScope, dependsOn, model: executor, ...extra });
  const compiled = await compileWorkflow({ root: repo, input: { source: "authored", title: "Fan-out", tasks: [
    step("core", ["src/core.ts"]), step("api", ["src/api.ts"], ["core"]), step("docs", ["docs/notes.md"], ["core"]),
    { key: "verify", title: "verify", role: "reviewer", text: "Review.", dependsOn: ["api", "docs"], fileScope: [], model: reviewer },
    step("chain-1", ["docs/index.md"]), { key: "chain-2", title: "chain-2", role: "reviewer", text: "Review.", dependsOn: ["chain-1"], fileScope: [], model: reviewer },
  ] } });
  assert.deepEqual(compiled.tasks.map(({ key, workspaceKey, component }) => [key, workspaceKey, component ?? null]), [
    ["core", "checkout-1.core", "checkout-1"], ["api", "checkout-1.api", "checkout-1"], ["docs", "checkout-1.docs", "checkout-1"],
    ["verify", "checkout-1.verify", "checkout-1"], ["chain-1", "checkout-2", null], ["chain-2", "checkout-2", null]]);
  const shared = await compileWorkflow({ root: repo, input: { source: "authored", title: "Shared", tasks: [
    step("core", ["src/core.ts"], [], { workspaceKey: "one" }), step("api", ["src/api.ts"], ["core"]), step("docs", ["docs/notes.md"], ["core"]),
  ] } });
  assert.deepEqual(shared.tasks.map(({ workspaceKey, component }) => [workspaceKey, component ?? null]), [["one", null], ["one", null], ["one", null]]);
  // Parallel writers still may not claim the same files.
  await assert.rejects(compileWorkflow({ root: repo, input: { source: "authored", title: "Overlap", tasks: [
    step("core", ["src/core.ts"]), step("api", ["src/core.ts"], ["core"]), step("docs", ["src/core.ts"], ["core"]),
  ] } }), /parallel_file_scope_collision/);
});

test("a resumed fan-out step still starts from every completed prerequisite's recorded checkout", () => {
  const commit = (letter) => letter.repeat(40);
  const step = (key, dependsOn) => ({ key, title: key, role: "executor", text: "x", dependsOn, fileScope: [], workspaceKey: "checkout-1." + key, component: "checkout-1" });
  const workflow = { activeAttemptId: "attempt-1", tasks: [step("core", []), step("api", ["core"]), step("docs", ["core"]), step("verify", ["api", "docs"])] };
  const bound = (key, state, extra = {}) => ({ key, workspaceKey: "checkout-1." + key,
    task: { state, resource: { worktreeId: "ws-" + key }, cwd: path.resolve("checkouts", key), ...extra } });
  const mission = { id: "attempt-1", tasks: [
    bound("core", "completed", { result: { checkout: { seed: commit("0"), commit: commit("a") } } }),
    bound("api", "failed"), bound("docs", "completed", { result: { checkout: { seed: commit("a"), commit: commit("b") } } }),
    bound("verify", "blocked")] };
  const layout = resumeLayout(workflow, mission);
  assert.deepEqual(layout.tasks.map(({ key, dependsOn, seeds }) => [key, dependsOn, seeds]), [
    ["api", [], [{ key: "core", commit: commit("a") }]], ["verify", ["api"], [{ key: "docs", commit: commit("b") }]]]);
  assert.deepEqual(layout.stepCommits, { core: commit("a"), docs: commit("b") });
  // A completed prerequisite without a recorded checkout cannot seed a resumed step.
  const missing = structuredClone(mission);
  delete missing.tasks[0].task.result;
  assert.throws(() => resumeLayout(workflow, missing), /resume_checkout_unavailable/);
});

async function realFixture(t, prefix, scripts, options = {}) {
  const { root, closes } = await temporaryRoot(t, prefix);
  const { repo, base } = await repository(root);
  await fs.writeFile(path.join(repo, "src", "api.ts"), "export const api = 0;\n");
  await fs.writeFile(path.join(repo, "docs", "notes.md"), "# Notes\n");
  // O07: every sub-task carries the project's AGENTS.md through the rules extension.
  if (options.rules) await fs.writeFile(path.join(repo, "AGENTS.md"), "# Agents\n" + CANARY + ": keep each change inside its reviewed files.\n");
  await git(repo, "add", "--", ".");
  await git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "files");
  const app = path.join(root, "app");
  const state = path.join(app, "workspace");
  const agentDir = path.join(root, "agent");
  await Promise.all([app, agentDir].map((folder) => fs.mkdir(folder, { recursive: true })));
  const provider = await startScriptedProvider({ scripts, defaultScript: "fan" });
  closes.push(() => provider.close());
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { "fanout-fixture": {
    baseUrl: provider.url, api: "openai-completions", apiKey: "loopback-fixture",
    models: ["executor-fixture", "reviewer-fixture"].map((id) => ({ id, name: id, input: ["text"], reasoning: true,
      contextWindow: 32_768, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })),
  } } }));
  await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const registry = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
  const artifactPath = path.join(app, "artifacts.sqlite");
  const artifacts = openNativeArtifactStore(artifactPath, state);
  closes.push(() => artifacts.close());
  let rules = {};
  if (options.rules) {
    const helperPath = path.join(root, "beichen-windows-sandbox.exe");
    const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    await run(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(source, "tools", "build-windows-sandbox.ps1"),
      "-OutputPath", helperPath], { windowsHide: true });
    rules = { env: { BEICHEN_WORKBENCH_SANDBOX_HELPER: helperPath, BEICHEN_WORKBENCH_SESSION_DATABASE: path.join(app, "state.sqlite") },
      options: { resolveRulesExtension: () => path.join(source, "resources", "pi-extensions", "workbench-rules.ts"), rulesStateDirectory: () => path.join(app, "rules") } };
  }
  const worker = {
    ...rules.options,
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    resolveScopeExtension: () => path.join(source, "resources", "pi-extensions", "mission-scope.ts"),
    resolveWorkspaceExtension: () => path.join(source, "resources", "pi-extensions", "workbench-tools.ts"),
    resolveArtifactExtension: () => path.join(source, "resources", "pi-extensions", "artifacts.ts"),
    resolveArtifactDatabase: () => artifactPath,
    workspaceStateDirectory: () => state,
    sessionDirectory: (task) => path.join(app, "mission-sessions", task.id),
    childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", ...rules.env }),
    offline: true,
  };
  const databasePath = path.join(app, "missions.sqlite");
  const workflowPath = path.join(app, "workflows.sqlite");
  const errors = [];
  const workspace = createWorkspaceBridge(state);
  const missions = createMissionService({ databasePath, worker,
    workspace: createWorkflowWorkspaceBridge({ workspace, databasePath: workflowPath, isCheckoutBusy: async () => false }),
    artifacts: { list: (scope) => artifacts.list(scope), read: (scope, id, revision) => artifacts.read(scope, id, revision) },
    resolveConfiguredModel: async (_record, model) => registry.getModel(model.provider, model.modelId),
    readSelectedState: async () => ({ model: registry.getModel(executor.provider, executor.modelId), thinkingLevel: executor.thinkingLevel }),
    schedulerOptions: { concurrency: 4, localModelConcurrency: 4, pollMs: 25, reserveBytes: 0, memoryBudgetBytes: 16_384 * MiB,
      freeMemory: () => 16_384 * MiB, onError: (error) => errors.push(error) },
  });
  closes.push(() => missions.close());
  const record = { config: { cwd: repo, surface: "codex", routeTier: "full" } };
  const service = options.workflow ? new WorkflowService({ databasePath: workflowPath, artifactStore: artifacts,
    missionAdapter: createWorkflowMissionAdapter({ databasePath, missions, resume: true }),
    scopeForRecord: async () => ({ root: await fs.realpath(repo), sessionId: "main-session" }),
    integration: { service: createWorkflowIntegration({ stateDirectory: state }), status: (workspaceId) => workspace.status({ workspaceId }),
      projectWrite: (_record, _label, operation) => operation() } }) : undefined;
  if (service) closes.push(() => service.close());
  return { root, repo, base, provider, missions, service, record, errors };
}

const settled = (task) => ["completed", "failed", "cancelled", "blocked", "interrupted"].includes(task?.state);

// O01/O02/O07: a real /swarm run. Sub-tasks run in isolated, parallel checkouts with their own model
// and thinking budget (run records), carry AGENTS.md, stay inside their file boundaries, and their
// diffs merge into one reviewed change.
test("a real fan-out /swarm runs sibling steps in parallel checkouts within their file boundaries, joins them and integrates one change", {
  timeout: 240_000, skip: windows ? false : "Windows AppContainer only" }, async (t) => {
  const arrived = new Map();
  const barrier = Promise.withResolvers();
  const step = (info) => info.variant;
  const scripts = { fan: async (info) => {
    const key = step(info);
    const turn = info.turn;
    if (key === "core") return [
      { tool: { id: "core-patch", name: "apply_patch", arguments: { patch: patch("*** Update File: src/core.ts\n@@\n-export const core = 1;\n+export const core = 2;") } } },
      { tool: { id: "core-finish", name: "finish_task", arguments: { summary: "Raised core to 2." } } },
      { text: "Done." }][Math.min(turn, 2)];
    if (key === "api" || key === "docs") {
      if (turn === 0) {
        // Siblings meet here: each waits until the other's worker is also talking to the model.
        arrived.set(key, Date.now());
        if (arrived.size === 2) barrier.resolve();
        await Promise.race([barrier.promise, delay(30_000)]);
        return { tool: { id: key + "-read-core", name: "read", arguments: { path: "src/core.ts" } } };
      }
      const file = key === "api" ? "src/api.ts" : "docs/notes.md";
      const line = key === "api" ? "+export const api = 'built on core 2';" : "+Core is 2 now.";
      const own = { tool: { id: key + "-patch", name: "apply_patch", arguments: { patch: patch("*** Update File: " + file + "\n@@\n" +
        (key === "api" ? "-export const api = 0;\n" : " # Notes\n") + line) } } };
      const finishStep = { tool: { id: key + "-finish", name: "finish_task", arguments: { summary: "Updated " + file + ".",
        checks: [{ label: "saw core 2", state: "passed", toolCallId: key + "-read-core" }] } } };
      // docs first tries to change a file outside its reviewed boundary.
      const escape = { tool: { id: "docs-escape", name: "apply_patch", arguments: { patch: patch("*** Update File: src/core.ts\n@@\n-export const core = 2;\n+export const core = 99;") } } };
      return (key === "docs" ? [null, escape, own, finishStep, { text: "Done." }] : [null, own, finishStep, { text: "Done." }])[Math.min(turn, key === "docs" ? 4 : 3)];
    }
    return [
      { tool: { id: "verify-api", name: "read", arguments: { path: "src/api.ts" } } },
      { tool: { id: "verify-notes", name: "read", arguments: { path: "docs/notes.md" } } },
      { tool: { id: "verify-finish", name: "finish_task", arguments: { summary: "Both siblings' changes are present.",
        checks: [{ label: "api built on core", state: "passed", toolCallId: "verify-api" }, { label: "notes updated", state: "passed", toolCallId: "verify-notes" }] } } },
      { text: "Reviewed." }][Math.min(turn, 3)];
  } };
  const f = await realFixture(t, "beichen-fanout-real-", scripts, { workflow: true, rules: true });
  const task = (key, role, fileScope, dependsOn, model) => ({ key, title: key, role, text: `[[script:fan:${key}]] Do the ${key} step.`, fileScope, dependsOn, model });
  const draft = await f.service.create(f.record, { source: "swarm", title: "Fan-out feature", tasks: [
    task("core", "executor", ["src/core.ts"], [], executor), task("api", "executor", ["src/api.ts"], ["core"], executor),
    task("docs", "executor", ["docs/notes.md"], ["core"], executor), task("verify", "reviewer", [], ["api", "docs"], reviewer),
  ] });
  assert.deepEqual(draft.tasks.map(({ workspaceKey }) => workspaceKey), ["checkout-1.core", "checkout-1.api", "checkout-1.docs", "checkout-1.verify"]);
  const decision = (workflow) => ({ revision: workflow.revision, contentHash: workflow.contentHash });
  await f.service.start(f.record, draft.id, decision(await f.service.approve(f.record, draft.id, decision(draft))));
  const details = await until(async () => {
    const current = await f.service.details(f.record, draft.id);
    return ["succeeded", "failed"].includes(current.workflow.state) && current;
  }, "the fan-out workflow to settle", 150_000);
  assert.equal(details.workflow.state, "succeeded", JSON.stringify(details.mission.tasks.map(({ key, task: item }) => [key, item?.state, item?.reason])) +
    JSON.stringify(f.errors.map(String)));
  const tasks = Object.fromEntries(details.mission.tasks.map(({ key, task: item }) => [key, item]));

  // Each step ran in its own checkout; the siblings were in flight at the same time.
  assert.equal(new Set(Object.values(tasks).map((item) => item.resource.worktreeId)).size, 4);
  assert.equal(new Set(Object.values(tasks).map((item) => item.cwd)).size, 4);
  assert.equal(arrived.size, 2);
  assert(tasks.api.startedAt < tasks.docs.finishedAt && tasks.docs.startedAt < tasks.api.finishedAt, "api and docs overlapped");
  // Each sibling started from core's result, and measured only its own change.
  for (const key of ["api", "docs"]) {
    const sawCore = f.provider.requests.find((request) => request.variant === key && request.turn === 1);
    assert.match(sawCore.lastToolResult, /export const core = 2;/, key + " saw core's change");
    assert.equal(tasks[key].result.checkout.seed, tasks.core.result.checkout.commit);
    assert.deepEqual(tasks[key].result.changes.map(({ path: name, status }) => [name, status]), [[key === "api" ? "src/api.ts" : "docs/notes.md", "modified"]]);
    assert.equal(tasks[key].result.checks[0].evidence, "bound");
  }
  // The join started from both siblings' results.
  assert.equal(tasks.verify.result.checkout.joined, 2);
  const reads = f.provider.requests.filter((request) => request.variant === "verify").flatMap((request) => request.toolResults.map(({ text }) => text));
  assert(reads.some((text) => text.includes("built on core 2")), "verify read api's change");
  assert(reads.some((text) => text.includes("Core is 2 now.")), "verify read docs' change");
  assert.deepEqual(tasks.verify.result.changes, []);
  assert.equal(await git(f.repo, "status", "--porcelain"), "", "nothing reached the project before Integrate");
  // O07: file boundaries hold in a sub-task's own checkout; every worker carried AGENTS.md.
  assert.equal(tasks.docs.result.ledger.find(({ id }) => id === "docs-escape").isError, true);
  assert.match(await fs.readFile(path.join(tasks.docs.cwd, "src", "core.ts"), "utf8"), /core = 2;/);
  const workerRequests = f.provider.requests.filter((request) => request.variant);
  assert(workerRequests.length >= 12 && workerRequests.every((request) => request.system.includes(CANARY)), "AGENTS.md reached every sub-task");
  // O01/O02: each role ran with its own model and thinking budget, recorded in the run records; the
  // Executors could write (scoped) while the read-only Reviewer had no write tools.
  assert.deepEqual(Object.fromEntries(Object.entries(tasks).map(([key, item]) => [key, [item.run.role, item.run.model.modelId, item.run.model.thinkingLevel]])), {
    core: ["executor", "executor-fixture", "low"], api: ["executor", "executor-fixture", "low"], docs: ["executor", "executor-fixture", "low"],
    verify: ["reviewer", "reviewer-fixture", "off"] });
  const sent = (key) => f.provider.requests.filter((request) => request.variant === key);
  assert(sent("core").every((request) => request.model === "executor-fixture" && request.reasoningEffort === "low" && request.tools.includes("apply_patch")));
  assert(sent("verify").every((request) => request.model === "reviewer-fixture" && !request.reasoningEffort && !request.tools.includes("apply_patch")));
  assert.equal(details.workflow.origin.kind, "swarm");

  // Integrate: the component returns as one reviewed change, all or nothing.
  const prepared = await f.service.prepareIntegration(f.record, draft.id);
  assert.equal(prepared.state, "ready", JSON.stringify(prepared));
  assert.deepEqual(prepared.files.map(({ path: name }) => name), ["docs/notes.md", "src/api.ts", "src/core.ts"]);
  assert.deepEqual(prepared.sources, ["core, api, docs, verify"]);
  const applied = await f.service.applyIntegration(f.record, draft.id, { integrationId: prepared.id, head: prepared.head });
  assert.equal(applied.state, "applied");
  assert.equal(await fs.readFile(path.join(f.repo, "src", "core.ts"), "utf8"), "export const core = 2;\nexport const stable = true;\n");
  assert.match(await fs.readFile(path.join(f.repo, "src", "api.ts"), "utf8"), /built on core 2/);
  assert.match(await fs.readFile(path.join(f.repo, "docs", "notes.md"), "utf8"), /Core is 2 now\./);
  assert.deepEqual(f.errors.map(String), []);
  assert.deepEqual(f.provider.rejected, []);
});

test("a join whose prerequisites changed the same line stops before its worker starts and names both", { timeout: 120_000 }, async (t) => {
  const scripts = { fan: (info) => {
    if (info.variant === "join") return { text: "The join must never reach the model." };
    const value = info.variant === "left" ? "10" : "20";
    return [{ tool: { id: info.variant + "-patch", name: "apply_patch", arguments: { patch: patch(
      "*** Update File: src/core.ts\n@@\n-export const core = 1;\n+export const core = " + value + ";") } } },
    { tool: { id: info.variant + "-finish", name: "finish_task", arguments: { summary: "Set core to " + value + "." } } },
    { text: "Done." }][Math.min(info.turn, 2)];
  } };
  const f = await realFixture(t, "beichen-fanout-conflict-", scripts);
  const plan = await f.missions.create(f.record, { title: "Overlapping siblings", tasks: [
    { key: "left", title: "Left", role: "executor", text: "[[script:fan:left]] Edit core.", model: executor, workspaceKey: "s.left", stepCheckout: { seeds: [] } },
    { key: "right", title: "Right", role: "executor", text: "[[script:fan:right]] Edit core.", model: executor, workspaceKey: "s.right", stepCheckout: {} },
    { key: "join", title: "Join", role: "reviewer", text: "[[script:fan:join]] Review.", model: reviewer, workspaceKey: "s.join",
      dependsOn: ["left", "right"], stepCheckout: {} },
  ] });
  await f.missions.start(f.record, plan.id);
  const done = await until(async () => {
    const [current] = await f.missions.list(f.record);
    return current.tasks.every(({ task }) => settled(task)) && current;
  }, "the conflicting join to settle", 100_000);
  const [left, right, join] = done.tasks.map(({ task }) => task);
  assert.deepEqual([left.state, right.state], ["completed", "completed"]);
  assert.deepEqual([join.state, join.reason], ["failed", "join-conflict"]);
  assert.deepEqual(join.result.join, { conflicts: [{ path: "src/core.ts", from: ["left", "right"] }] });
  assert.equal(f.provider.requests.some((request) => request.variant === "join"), false, "the join's worker never reached the model");
  assert.equal(await git(join.cwd, "status", "--porcelain"), "", "the join's checkout was left untouched");
  await assert.rejects(f.missions.create(f.record, { title: "Bad seed", tasks: [{ key: "x", title: "X", role: "executor", text: "Do it.",
    stepCheckout: { seeds: [{ key: "core", commit: "not-a-commit" }] } }] }), /Invalid Mission step checkout/);
});
