import assert from "node:assert/strict";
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
const { createHookRuntime } = require("../electron/workbench-rules/hook-runtime.cjs");
const { workerPolicy, policyReceipts } = require("../electron/workflows/worker-policy.cjs");
const run = promisify(execFile);
const MiB = 1024 * 1024;
const base = fileURLToPath(new URL("..", import.meta.url));
const executor = { provider: "rules-fixture", modelId: "rules-model", thinkingLevel: "off" };
const CANARY = "GUARDRAILS-CANARY-7731";
const patch = (body) => "*** Begin Patch\n" + body + "\n*** End Patch";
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

const scripts = {
  "exec-guarded": ({ turn }) => [
    { delay: 40, tool: { id: "patch-legacy", name: "apply_patch", arguments: { patch: patch("*** Update File: src/legacy/old.ts\n@@\n-export const old = 1;\n+export const old = 2;") } } },
    { delay: 40, tool: { id: "patch-app", name: "apply_patch", arguments: { patch: patch("*** Update File: src/app.ts\n@@\n-export const count = 1;\n+export const count = 2;") } } },
    { delay: 40, tool: { name: "finish_task", arguments: { summary: "Changed src/app.ts; the legacy module is protected." } } },
    { text: "Done." },
  ][Math.min(turn, 3)],
  "review-read": ({ turn }) => turn === 0 ? { delay: 40, tool: { name: "read", arguments: { path: "src/app.ts" } } } : { text: "Reviewed." },
};

test("Mission workers carry the project rules, and an enabled hook blocks an Executor patch in the worker's own sandbox", {
  timeout: 180_000, skip: windows ? false : "Windows AppContainer only",
}, async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-mission-rules-test-"));
  const provider = await startScriptedProvider({ scripts });
  const closes = [];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    await provider.close();
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    assert.match(path.basename(resolved), /^beichen-mission-rules-test-/);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const repo = path.join(root, "repository");
  const app = path.join(root, "app");
  const state = path.join(app, "workspace");
  const rulesState = path.join(app, "rules");
  const agentDir = path.join(root, "pi");
  const sessionDatabase = path.join(app, "state.sqlite");
  const helperPath = path.join(root, "beichen-windows-sandbox.exe");
  await Promise.all([path.join(repo, "src", "legacy"), app, agentDir].map((folder) => fs.mkdir(folder, { recursive: true })));
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await run(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(base, "tools", "build-windows-sandbox.ps1"),
    "-OutputPath", helperPath], { windowsHide: true });
  await git(repo, "init", "-b", "main");
  await git(repo, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(repo, "GUARDRAILS.md"), `# Guardrails\n${CANARY}: never change src/legacy.\n`);
  await fs.writeFile(path.join(repo, "src", "app.ts"), "export const count = 1;\n");
  await fs.writeFile(path.join(repo, "src", "legacy", "old.ts"), "export const old = 1;\n");
  await git(repo, "add", "--", ".");
  await git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { "rules-fixture": { baseUrl: provider.url, api: "openai-completions",
    apiKey: "loopback-fixture", models: [{ id: "rules-model", name: "rules-model", input: ["text"], reasoning: true, contextWindow: 32_768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const registry = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });

  // The owner approves a project hook that refuses changes under src/legacy.
  const owner = { sessionId: "owner-session", cwd: repo };
  const hooks = createHookRuntime({ stateDir: rulesState, workspaceStateDir: state, sessionDatabase, helperPath });
  const draft = await hooks.saveDraft(owner, { label: "Protect the legacy module", event: "PreToolUse", tool: "apply_patch",
    script: "if ($BeichenHook.path -like 'src/legacy/*') { exit 2 }" });
  await hooks.enable(owner, { id: draft.id, expectedRevision: draft.revision, enabled: true });

  const artifactPath = path.join(app, "artifacts.sqlite");
  const artifacts = openNativeArtifactStore(artifactPath, state);
  closes.push(() => artifacts.close());
  const worker = (rulesExtension) => ({
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    resolveScopeExtension: () => path.join(base, "resources", "pi-extensions", "mission-scope.ts"),
    resolveWorkspaceExtension: () => path.join(base, "resources", "pi-extensions", "workbench-tools.ts"),
    resolveArtifactExtension: () => path.join(base, "resources", "pi-extensions", "artifacts.ts"),
    resolveArtifactDatabase: () => artifactPath, workspaceStateDirectory: () => state,
    sessionDirectory: (task) => path.join(app, "mission-sessions", task.id),
    childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1",
      BEICHEN_WORKBENCH_SANDBOX_HELPER: helperPath, BEICHEN_WORKBENCH_SESSION_DATABASE: sessionDatabase }),
    offline: true,
    resolveRulesExtension: () => rulesExtension, rulesStateDirectory: () => rulesState,
  });
  const open = (databaseName, rulesExtension) => {
    const service = createMissionService({
      databasePath: path.join(app, databaseName), workspace: createWorkspaceBridge(state), worker: worker(rulesExtension),
      artifacts: { list: (scope) => artifacts.list(scope), read: (scope, id, revision) => artifacts.read(scope, id, revision) },
      readSelectedState: async () => ({ model: registry.getModel(executor.provider, executor.modelId), thinkingLevel: "off" }),
      resolveConfiguredModel: async (_record, selection) => registry.getModel(selection.provider, selection.modelId),
      schedulerOptions: { pollMs: 25, reserveBytes: 0, memoryBudgetBytes: 16_384 * MiB, freeMemory: () => 16_384 * MiB },
    });
    closes.push(() => service.close());
    return service;
  };
  const record = { config: { cwd: repo, surface: "codex", routeTier: "full" } };
  const settled = (task) => ["completed", "failed", "cancelled", "blocked", "interrupted"].includes(task?.state);

  const service = open("missions.sqlite", path.join(base, "resources", "pi-extensions", "workbench-rules.ts"));
  const plan = await service.create(record, { title: "Guarded change", tasks: [
    { key: "build", title: "Change the app", role: "executor", text: "[[script:exec-guarded]] Change the app.", model: executor, workspaceKey: "shared" },
    { key: "check", title: "Check the app", role: "reviewer", text: "[[script:review-read]] Check the app.", model: executor, dependsOn: ["build"], workspaceKey: "shared" },
  ] });
  await service.start(record, plan.id);
  const done = await until(async () => {
    const [current] = await service.list(record);
    return current.tasks.every(({ task }) => settled(task)) && current;
  }, "both workers to settle", 120_000);
  const [built, checked] = done.tasks.map(({ task }) => task);
  assert.deepEqual([built.state, checked.state], ["completed", "completed"]);

  // Rules reached both roles' system prompts.
  const byRole = (role) => provider.requests.filter((request) => request.role === role);
  assert(byRole("executor").length && byRole("executor").every((request) => request.system.includes(CANARY)));
  assert(byRole("reviewer").length && byRole("reviewer").every((request) => request.system.includes(CANARY)));
  // The hook refused the legacy patch; the other patch went through.
  const calls = new Map(built.result.ledger.map((entry) => [entry.id, entry]));
  assert.equal(calls.get("patch-legacy").isError, true);
  assert.equal(calls.get("patch-app").isError, false);
  assert.equal(await fs.readFile(path.join(built.cwd, "src", "legacy", "old.ts"), "utf8"), "export const old = 1;\n");
  assert.equal(await fs.readFile(path.join(built.cwd, "src", "app.ts"), "utf8"), "export const count = 2;\n");
  assert.deepEqual(built.result.changes.map(({ path: file, status }) => [file, status]), [["src/app.ts", "modified"]]);
  // The hook ran natively in the Executor's own worktree and left receipts: one block, one allow.
  const audit = (await hooks.inspect(owner)).audit.filter((entry) => entry.sessionId === built.sessionId);
  assert.deepEqual(audit.map(({ event, state, code, workspaceId }) => [event, state, code, workspaceId]).sort(), [
    ["PreToolUse", "allowed", "ok", built.resource.worktreeId], ["PreToolUse", "blocked", "exit-2", built.resource.worktreeId]]);

  // Each worker's started event records the rules and hooks digests it launched with; they equal
  // what a Workflow review of the project shows, and a later rules change reads as changed.
  const reviewed = await workerPolicy({ stateDir: rulesState, cwd: repo });
  assert.deepEqual(reviewed.rules.sources.map(({ source }) => source), ["GUARDRAILS.md"]);
  assert.deepEqual(reviewed.hooks.hooks.map(({ label, event, tool }) => [label, event, tool]), [["Protect the legacy module", "PreToolUse", "apply_patch"]]);
  const events = await service.events(record, { missionId: plan.id });
  const started = events.filter(({ kind }) => kind === "started");
  assert.deepEqual(started.map(({ taskKey, data }) => [taskKey, data.rulesDigest, data.hooksDigest]),
    [["build", reviewed.rules.digest, reviewed.hooks.digest], ["check", reviewed.rules.digest, reviewed.hooks.digest]]);
  assert.deepEqual(policyReceipts(reviewed, events).map(({ taskKey, rules, hooks }) => [taskKey, rules, hooks]),
    [["build", "reviewed", "reviewed"], ["check", "reviewed", "reviewed"]]);
  await fs.writeFile(path.join(repo, "GUARDRAILS.md"), "# Guardrails\nEdited after the run.\n");
  const edited = await workerPolicy({ stateDir: rulesState, cwd: repo });
  assert.notEqual(edited.rules.digest, reviewed.rules.digest);
  assert.equal(edited.hooks.digest, reviewed.hooks.digest);
  assert.deepEqual(policyReceipts(edited, events).map(({ rules, hooks }) => [rules, hooks]), [["changed", "reviewed"], ["changed", "reviewed"]]);

  // Fail closed: a worker whose rules extension cannot load never runs.
  const broken = open("missions-broken.sqlite", path.join(root, "missing-rules-extension.ts"));
  const brokenPlan = await broken.create(record, { title: "No rules", tasks: [
    { key: "build", title: "Change the app", role: "executor", text: "[[script:exec-guarded]] Change the app.", model: executor },
  ] });
  await broken.start(record, brokenPlan.id);
  const failed = await until(async () => {
    const current = (await broken.list(record)).find((item) => item.id === brokenPlan.id);
    return settled(current?.tasks[0].task) && current.tasks[0].task;
  }, "the rule-less worker to settle");
  assert.deepEqual([failed.state, failed.reason], ["failed", "worker-start-failed"]);
});
