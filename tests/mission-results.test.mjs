import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { createMissionService } from "../electron/orchestration/mission-ipc.cjs";
import { openNativeArtifactStore } from "../electron/artifacts/native.cjs";

const require = createRequire(import.meta.url);
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const { checkoutState, checkoutDelta } = require("../electron/orchestration/checkout-delta.cjs");
const { normalizeReport, bindChecks, normalizeLedger, upstreamBlock } = require("../electron/orchestration/task-result.cjs");
const { compileWorkflow } = require("../electron/workflows/compiler.cjs");
const { nativeDraft } = require("../electron/workflows/mission-adapter.cjs");
const run = promisify(execFile);
const MiB = 1024 * 1024;
const base = fileURLToPath(new URL("..", import.meta.url));
const executor = { provider: "results-fixture", modelId: "executor-model", thinkingLevel: "low" };
const reviewer = { provider: "results-fixture", modelId: "reviewer-model", thinkingLevel: "off" };
const sha = (text) => createHash("sha256").update(text).digest("hex");
const patch = (body) => "*** Begin Patch\n" + body + "\n*** End Patch";

async function git(cwd, ...args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function until(read, label, timeout = 30_000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(25);
  } while (Date.now() < end);
  assert.fail("Timed out waiting for " + label);
}

const FINISH = {
  summary: "Added the feature file and raised the count.",
  changedFiles: [{ path: "src/feature.txt", note: "new" }, { path: "src/app.ts" }, { path: "src/claimed-only.txt" }],
  checks: [
    { label: "feature file reads back", state: "passed", toolCallId: "call-read-feature" },
    { label: "unit tests pass", state: "passed", toolCallId: "call-forged-test" },
    { label: "lint is clean", state: "passed" },
  ],
  openIssues: ["The README does not mention the feature yet."],
  handoff: "Review src/feature.txt against the request.",
};

const scripts = {
  "exec-finish": ({ turn }) => [
    { delay: 40, tool: { id: "call-patch-1", name: "apply_patch", arguments: { patch: patch([
      "*** Add File: src/feature.txt", "+feature on",
      "*** Update File: src/app.ts", "@@", "-export const count = 1;", "+export const count = 2;",
    ].join("\n")) } } },
    { delay: 40, tool: { id: "call-read-feature", name: "read", arguments: { path: "src/feature.txt" } } },
    // An invalid report is refused by the worker's own validation, then corrected.
    { delay: 40, tool: { id: "call-finish-bad", name: "finish_task", arguments: { summary: "   " } } },
    { delay: 40, tool: { id: "call-finish", name: "finish_task", arguments: FINISH } },
    { text: "Done." },
  ][Math.min(turn, 4)],
  "review-read": ({ turn }) => [
    { delay: 40, tool: { id: "call-review-read", name: "read", arguments: { path: "src/feature.txt" } } },
    { delay: 40, tool: { id: "call-review-finish", name: "finish_task", arguments: { summary: "The feature file matches the request.",
      checks: [{ label: "read the feature file", state: "passed", toolCallId: "call-review-read" }] } } },
    { text: "Reviewed." },
  ][Math.min(turn, 2)],
  "no-finish": ({ turn }) => turn === 0 ? { delay: 40, tool: { name: "ls", arguments: { path: "." } } } : { text: "Finished without a report." },
  // The sandboxed shell: reviewed commands run directly, others ask the owner,
  // a write outside the worktree and a network probe are refused by the kernel.
  "shell-checks": ({ turn }) => [
    { tool: { id: "sh-read", name: "beichen_powershell", arguments: { command: "Get-Content -LiteralPath 'src/app.ts'" } } },
    { tool: { id: "sh-escape", name: "beichen_powershell", arguments: { command: `New-Item -ItemType File -Path '${shellTargets.outside}'` } } },
    { tool: { id: "sh-network", name: "beichen_powershell", arguments: { command: `Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri '${shellTargets.url}/models'` } } },
    { tool: { id: "sh-approved", name: "beichen_powershell", arguments: { command: "Set-Content -LiteralPath 'made-by-shell.txt' -Value 'sandboxed'" } } },
    { tool: { id: "sh-declined", name: "beichen_powershell", arguments: { command: "Get-Content -LiteralPath 'src/app.ts'; Remove-Item -LiteralPath 'src/app.ts'" } } },
    { tool: { id: "sh-finish", name: "finish_task", arguments: { summary: "Ran the checks in the sandbox.", checks: [
      { label: "app.ts reads back", state: "passed", toolCallId: "sh-read" },
      { label: "network is reachable", state: "passed", toolCallId: "sh-network" },
    ] } } },
    { text: "Done." },
  ][Math.min(turn, 6)],
};
const shellTargets = { outside: "", url: "" };

async function fixture(t, { helperPath } = {}) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-mission-results-test-"));
  const repo = path.join(root, "repository");
  const app = path.join(root, "app");
  const state = path.join(app, "workspace");
  const agentDir = path.join(root, "pi");
  const provider = await startScriptedProvider({ scripts, defaultScript: "no-finish" });
  const closes = [];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    await provider.close();
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    assert.match(path.basename(resolved), /^beichen-mission-results-test-/);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  await Promise.all([path.join(repo, "src"), app, agentDir].map((folder) => fs.mkdir(folder, { recursive: true })));
  await git(repo, "init", "-b", "main");
  await git(repo, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(repo, "src", "app.ts"), "export const count = 1;\n");
  await git(repo, "add", "--", ".");
  await git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  const models = ["executor-model", "reviewer-model"].map((id) => ({ id, name: id, input: ["text"], reasoning: true,
    contextWindow: 32_768, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
    "results-fixture": { baseUrl: provider.url, api: "openai-completions", apiKey: "loopback-fixture", models },
  } }));
  await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const registry = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
  const artifactPath = path.join(app, "artifacts.sqlite");
  const artifacts = openNativeArtifactStore(artifactPath, state);
  closes.push(() => artifacts.close());
  const worker = {
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    resolveScopeExtension: () => path.join(base, "resources", "pi-extensions", "mission-scope.ts"),
    resolveWorkspaceExtension: () => path.join(base, "resources", "pi-extensions", "workbench-tools.ts"),
    resolveArtifactExtension: () => path.join(base, "resources", "pi-extensions", "artifacts.ts"),
    resolveArtifactDatabase: () => artifactPath,
    workspaceStateDirectory: () => state,
    sessionDirectory: (task) => path.join(app, "mission-sessions", task.id),
    childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1",
      ...(helperPath ? { BEICHEN_WORKBENCH_SANDBOX_HELPER: helperPath, BEICHEN_WORKBENCH_SESSION_DATABASE: path.join(app, "state.sqlite") } : {}) }),
    offline: true,
  };
  const record = { config: { cwd: repo, surface: "codex", routeTier: "full" } };
  const errors = [];
  const service = createMissionService({
    databasePath: path.join(app, "missions.sqlite"), workspace: createWorkspaceBridge(state), worker,
    artifacts: { list: (scope) => artifacts.list(scope), read: (scope, id, revision) => artifacts.read(scope, id, revision) },
    readSelectedState: async () => ({ model: registry.getModel(executor.provider, executor.modelId), thinkingLevel: executor.thinkingLevel }),
    resolveConfiguredModel: async (_record, model) => registry.getModel(model.provider, model.modelId),
    schedulerOptions: { pollMs: 25, reserveBytes: 0, memoryBudgetBytes: 16_384 * MiB, freeMemory: () => 16_384 * MiB, onError: (error) => errors.push(error) },
  });
  closes.push(() => service.close());
  return { root, repo, provider, record, service, errors };
}

const settled = (task) => ["completed", "failed", "cancelled", "blocked", "interrupted"].includes(task?.state);

test("a worker's finish_task report, the host's tool ledger and measured file changes persist with the task and reach its dependent", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t);
  const plan = await f.service.create(f.record, { title: "Structured results", tasks: [
    { key: "build", title: "Build the feature", role: "executor", text: "[[script:exec-finish]] Add the feature file.", model: executor, workspaceKey: "shared" },
    { key: "review", title: "Review the feature", role: "reviewer", text: "[[script:review-read]] Review the feature.", model: reviewer,
      dependsOn: ["build"], workspaceKey: "shared" },
  ] });
  await f.service.start(f.record, plan.id);
  const done = await until(async () => {
    const [current] = await f.service.list(f.record);
    return current.tasks.every(({ task }) => settled(task)) && current;
  }, "both workers to settle");
  const [built, reviewed] = done.tasks.map(({ task }) => task);
  assert.deepEqual([built.state, reviewed.state], ["completed", "completed"], JSON.stringify(f.errors.map(String)));

  // The report is the validated finish_task payload (the empty one was refused).
  const result = built.result;
  assert.deepEqual(result.report, {
    summary: FINISH.summary, handoff: FINISH.handoff, openIssues: FINISH.openIssues,
    changedFiles: [{ path: "src/feature.txt", note: "new" }, { path: "src/app.ts" }, { path: "src/claimed-only.txt" }],
    checks: FINISH.checks,
  });
  // The ledger is what Pi actually executed, including the refused report.
  assert.deepEqual(result.ledger.map(({ id, name, isError }) => [id, name, isError]), [
    ["call-patch-1", "apply_patch", false], ["call-read-feature", "read", false], ["call-finish-bad", "finish_task", true], ["call-finish", "finish_task", false],
  ]);
  assert(result.ledger.every((entry) => /^[a-f\d]{64}$/.test(entry.outputSha256) && entry.settled));
  // Checks count as evidence only when bound to a real, successful tool call.
  assert.deepEqual(result.checks.map(({ label, evidence, tool, reason }) => ({ label, evidence, ...(tool ? { tool } : {}), ...(reason ? { reason } : {}) })), [
    { label: "feature file reads back", evidence: "bound", tool: "read" },
    { label: "unit tests pass", evidence: "claimed", reason: "unknown-tool-call" },
    { label: "lint is clean", evidence: "claimed" },
  ]);
  // Changed files come from the checkout, with hashes of the actual bytes; a
  // file the model only claimed is not among them.
  const checkout = built.cwd;
  assert.deepEqual(result.changes, [
    { path: "src/app.ts", status: "modified", sha256: sha(await fs.readFile(path.join(checkout, "src", "app.ts"))) },
    { path: "src/feature.txt", status: "added", sha256: sha(await fs.readFile(path.join(checkout, "src", "feature.txt"))) },
  ]);
  // The read-only Reviewer shares the checkout but changed nothing itself.
  assert.deepEqual(reviewed.result.changes, []);
  assert.equal(reviewed.result.checks[0].evidence, "bound");

  // The Reviewer's first message carries the Executor's recorded result.
  const firstReview = f.provider.requests.find((request) => request.role === "reviewer");
  assert.match(firstReview.firstUser, /^Upstream results \(recorded by the host/);
  for (const text of [FINISH.summary, "Handoff: " + FINISH.handoff, "- passed: feature file reads back [call-read-feature]",
    "- passed (claimed): unit tests pass [call-forged-test]", "- added src/feature.txt", "- modified src/app.ts", FINISH.openIssues[0]]) {
    assert(firstReview.firstUser.includes(text), text + "\n" + firstReview.firstUser);
  }
  assert(firstReview.firstUser.trimEnd().endsWith("[[script:review-read]] Review the feature."));
  // The worker was offered finish_task and told to use it; the event log keeps counts only.
  assert(f.provider.requests.filter((request) => request.role === "executor").every((request) => request.tools.includes("finish_task")));
  assert.match(firstReview.system, /call finish_task exactly once/);
  const events = await f.service.events(f.record, plan.id);
  const completed = events.find((event) => event.taskKey === "build" && event.kind === "completed");
  assert.deepEqual(completed.data, { counts: { reported: true, toolCalls: 4, changedFiles: 2, checks: { bound: 1, claimed: 2 } } });
  assert.deepEqual(f.provider.rejected, []);
});

test("a task that must report a result fails without finish_task and blocks its dependent", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t);
  const plan = await f.service.create(f.record, { title: "Required result", tasks: [
    { key: "silent", title: "Finish silently", role: "executor", text: "[[script:no-finish]] Do the work.", model: executor, resultPolicy: "required" },
    { key: "after", title: "Depends on the result", role: "reviewer", text: "[[script:review-read]] Review.", model: reviewer, dependsOn: ["silent"] },
  ] });
  await f.service.start(f.record, plan.id);
  const done = await until(async () => {
    const [current] = await f.service.list(f.record);
    return current.tasks.every(({ task }) => settled(task)) && current;
  }, "required-result tasks to settle");
  const [silent, after] = done.tasks.map(({ task }) => task);
  assert.deepEqual([silent.state, silent.reason], ["failed", "no-result"]);
  assert.equal(silent.result.report, undefined);
  assert.deepEqual(silent.result.ledger.map(({ name }) => name), ["ls"]);
  assert.deepEqual([after.state, after.reason], ["blocked", "dependency"]);
  assert.equal(f.provider.requests.some((request) => request.role === "reviewer"), false);
  await assert.rejects(f.service.create(f.record, { title: "Bad policy", tasks: [{ key: "x", title: "X", role: "executor", text: "Do it.", resultPolicy: "maybe" }] }),
    /Invalid Mission result policy/);
});

test("checkout deltas give each task sharing a checkout exactly its own changes", async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-checkout-delta-test-"));
  t.after(async () => {
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  await git(root, "init", "-b", "main");
  await fs.writeFile(path.join(root, "kept.txt"), "kept\n");
  await fs.writeFile(path.join(root, "gone.txt"), "gone\n");
  await git(root, "add", "--", ".");
  await git(root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "base");
  const start = await checkoutState(root);
  await fs.writeFile(path.join(root, "first.txt"), "one\n");
  const middle = await checkoutState(root);
  assert.deepEqual(checkoutDelta(start, middle).changes, [{ path: "first.txt", status: "added", sha256: sha("one\n") }]);
  await fs.writeFile(path.join(root, "first.txt"), "two\n");
  await fs.writeFile(path.join(root, "kept.txt"), "changed\n");
  await fs.rm(path.join(root, "gone.txt"));
  const end = await checkoutState(root);
  assert.deepEqual(checkoutDelta(middle, end).changes, [
    { path: "first.txt", status: "added", sha256: sha("two\n") }, { path: "gone.txt", status: "deleted", sha256: null },
    { path: "kept.txt", status: "modified", sha256: sha("changed\n") },
  ]);
  await fs.writeFile(path.join(root, "kept.txt"), "kept\n");
  assert.deepEqual(checkoutDelta(end, await checkoutState(root)).changes, [{ path: "kept.txt", status: "reverted", sha256: null }]);
});

test("reports are validated, checks bind only to settled successful calls and upstream text stays bounded", () => {
  assert.throws(() => normalizeReport({ summary: "" }), /non-empty summary/);
  assert.throws(() => normalizeReport({ summary: "x", changedFiles: [{ path: "../outside" }] }), /project-relative/);
  assert.throws(() => normalizeReport({ summary: "x", checks: [{ label: "y", state: "great" }] }), /passed, failed or skipped/);
  assert.deepEqual(normalizeReport({ summary: " ok ", changedFiles: [{ path: "a\\b.ts" }, { path: "A/B.ts" }] }).changedFiles, [{ path: "A/B.ts" }]);
  const ledger = normalizeLedger([
    { id: "ok", name: "powershell", startedAt: 1, endedAt: 2, isError: false, exitCode: 0, outputSha256: "a".repeat(64) },
    { id: "bad-exit", name: "powershell", startedAt: 1, endedAt: 2, isError: false, exitCode: 1 },
    { id: "running", name: "read", startedAt: 1 },
    { id: "bad name!", name: "read", startedAt: 1, endedAt: 2 },
  ]);
  assert.deepEqual(ledger.map(({ id }) => id), ["ok", "bad-exit", "running"]);
  assert.deepEqual(bindChecks([
    { label: "a", state: "passed", toolCallId: "ok" }, { label: "b", state: "passed", toolCallId: "bad-exit" },
    { label: "c", state: "failed", toolCallId: "bad-exit" }, { label: "d", state: "passed", toolCallId: "running" },
  ], ledger).map(({ label, evidence, exitCode }) => [label, evidence, exitCode]), [
    ["a", "bound", 0], ["b", "contradicted", 1], ["c", "bound", 1], ["d", "claimed", undefined],
  ]);
  const huge = upstreamBlock(Array.from({ length: 30 }, (_, index) => ({ key: "k" + index, title: "T", state: "completed",
    result: { report: { summary: "s".repeat(2000), checks: [], openIssues: [] }, changes: [] } })));
  assert(Buffer.byteLength(huge, "utf8") <= 8 * 1024 + 16);
  assert.equal(upstreamBlock([]), "");
});

test("an Executor runs commands only in its sandboxed worktree: reviewed ones directly, others after the owner approves", {
  timeout: 120_000, skip: process.platform !== "win32" || process.arch !== "x64" ? "Windows AppContainer only" : false,
}, async (t) => {
  // Build the native helper from source into this test's temp root.
  const temporary = await fs.realpath(os.tmpdir());
  const helperRoot = await fs.mkdtemp(path.join(temporary, "beichen-mission-shell-helper-"));
  t.after(async () => {
    const resolved = await fs.realpath(helperRoot);
    assert.equal(path.dirname(resolved), temporary);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const helperPath = path.join(helperRoot, "beichen-windows-sandbox.exe");
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await run(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(base, "tools", "build-windows-sandbox.ps1"),
    "-OutputPath", helperPath], { windowsHide: true });
  const f = await fixture(t, { helperPath });
  shellTargets.outside = path.join(f.repo, "escape.txt");
  shellTargets.url = f.provider.url;
  const plan = await f.service.create(f.record, { title: "Sandboxed checks", tasks: [
    { key: "checks", title: "Run the checks", role: "executor", text: "[[script:shell-checks]] Run the checks.", model: executor,
      commandAllowlist: ["Get-Content", "New-Item", "Invoke-WebRequest"] },
  ] });
  await f.service.start(f.record, plan.id);
  // Two commands are outside the reviewed list: the owner approves one and declines the chained one.
  const answers = [];
  for (const confirmed of [true, false]) {
    const [request] = await until(async () => {
      const items = (await f.service.inbox(f.record)).filter((item) => !answers.includes(item.id));
      return items.length ? items : undefined;
    }, "an approval request", 60_000);
    assert.equal(request.method, "confirm");
    assert.equal(request.title, "Mission PowerShell · approval");
    assert.equal(request.taskTitle, "Run the checks");
    answers.push(request.id);
    assert.deepEqual(await f.service.reply(f.record, { taskId: request.taskId, requestId: request.id, confirmed }), { submitted: true });
  }
  const done = await until(async () => {
    const [current] = await f.service.list(f.record);
    return settled(current.tasks[0].task) && current;
  }, "the sandboxed worker to settle", 60_000);
  const task = done.tasks[0].task;
  assert.equal(task.state, "completed", JSON.stringify(f.errors.map(String)));
  const calls = new Map(task.result.ledger.map((entry) => [entry.id, entry]));
  assert.equal(calls.get("sh-read").exitCode, 0);
  assert.notEqual(calls.get("sh-escape").exitCode, 0, "a write outside the worktree is refused");
  assert.notEqual(calls.get("sh-network").exitCode, 0, "the network is blocked");
  assert.equal(calls.get("sh-approved").exitCode, 0);
  assert.equal(calls.get("sh-declined").isError, true, "a declined command never runs");
  assert.equal(calls.get("sh-declined").exitCode, undefined);
  // The kernel kept every effect inside the worktree.
  await assert.rejects(fs.stat(shellTargets.outside), { code: "ENOENT" });
  assert.equal(await fs.readFile(path.join(task.cwd, "made-by-shell.txt"), "utf8"), "sandboxed\r\n");
  assert.equal(await fs.readFile(path.join(task.cwd, "src", "app.ts"), "utf8"), "export const count = 1;\n");
  assert.equal(f.provider.requests.some((request) => request.role === undefined), false, "the probe never reached the loopback server");
  assert.deepEqual(f.provider.rejected, []);
  // Exit codes decide the evidence: the failed probe contradicts its claimed pass.
  assert.deepEqual(task.result.checks.map(({ label, evidence, exitCode }) => [label, evidence, exitCode]),
    [["app.ts reads back", "bound", 0], ["network is reachable", "contradicted", calls.get("sh-network").exitCode]]);
  assert.deepEqual(task.result.changes.map(({ path: file, status }) => [file, status]), [["made-by-shell.txt", "added"]]);
  const worker = f.provider.requests.find((request) => request.role === "executor");
  assert(worker.tools.includes("beichen_powershell") && worker.tools.includes("finish_task"));
  assert.match(worker.system, /beichen_powershell inside this checkout's sandbox/);
});

test("reviewed command lists are part of the reviewed Workflow content and reach only Executors", async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-workflow-commands-test-"));
  t.after(async () => {
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, "src"));
  await fs.writeFile(path.join(root, "src", "app.ts"), "export const count = 1;\n");
  const step = (extra) => ({ key: "build", title: "Build", role: "executor", text: "Build it.", fileScope: ["src/app.ts"], model: executor, ...extra });
  const plain = await compileWorkflow({ root, input: { source: "authored", title: "Commands", tasks: [step({})] } });
  const reviewed = await compileWorkflow({ root, input: { source: "authored", title: "Commands", tasks: [step({ commands: [" npm test ", "npm test", "npx tsc --noEmit"] })] } });
  assert.deepEqual(reviewed.tasks[0].commands, ["npm test", "npx tsc --noEmit"]);
  assert.equal(plain.tasks[0].commands, undefined);
  assert.notEqual(reviewed.contentHash, plain.contentHash, "the reviewed command list is covered by the content hash");
  await assert.rejects(compileWorkflow({ root, input: { source: "authored", title: "Commands", tasks: [
    { key: "look", title: "Look", role: "reviewer", text: "Look.", model: executor, commands: ["npm test"] }] } }), /workflow_commands_invalid/);
  await assert.rejects(compileWorkflow({ root, input: { source: "authored", title: "Commands", tasks: [step({ commands: ["npm test\nrm -rf ."] })] } }),
    /workflow_commands_invalid/);
  const native = nativeDraft({ activeAttemptId: "attempt-1", cwd: root, title: "Commands", tasks: reviewed.tasks });
  assert.deepEqual(native.tasks[0].commandAllowlist, ["npm test", "npx tsc --noEmit"]);
  assert.equal(nativeDraft({ activeAttemptId: "attempt-2", cwd: root, title: "Commands", tasks: plain.tasks }).tasks[0].commandAllowlist, undefined);
});

test("Mission drafts accept a command list only for Executors", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t);
  const plan = await f.service.create(f.record, { title: "Commands", tasks: [
    { key: "build", title: "Build", role: "executor", text: "Build.", commandAllowlist: ["npm test", " npm test "] },
  ] });
  assert.deepEqual(plan.tasks[0].commandAllowlist, ["npm test"]);
  await assert.rejects(f.service.create(f.record, { title: "Bad", tasks: [
    { key: "look", title: "Look", role: "reviewer", text: "Look.", commandAllowlist: ["npm test"] }] }), /Invalid Mission command list/);
  await assert.rejects(f.service.create(f.record, { title: "Bad", tasks: [
    { key: "build", title: "Build", role: "executor", text: "Build.", commandAllowlist: ["npm test\r\nrm"] }] }), /Invalid Mission command list/);
});
