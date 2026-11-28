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
import { AutomationService } from "../electron/automations/runtime.cjs";
import { createNativeAutomationRunner } from "../electron/automations/managed-runner.cjs";
import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";

// W05: an Automation runs its real Pi worker in its own managed worktree with
// the AppContainer shell (reviewed commands only, network blocked, writes kept
// inside the worktree) while the project and its main session keep working.
const require = createRequire(import.meta.url);
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const { definition } = require("../electron/automations/schema.cjs");
const run = promisify(execFile);
const source = fileURLToPath(new URL("..", import.meta.url));
const MiB = 1024 * 1024;
const windows = process.platform === "win32" && process.arch === "x64";
const selection = { provider: "automation-fixture", modelId: "automation-model", thinkingLevel: "off" };
const patch = (body) => "*** Begin Patch\n" + body + "\n*** End Patch";

async function git(cwd, ...args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function until(read, label, timeout = 90_000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(40);
  } while (Date.now() < end);
  assert.fail("Timed out waiting for " + label);
}

test("an Automation's commands are reviewed prefixes only and only for Executors", () => {
  const base = { title: "Nightly", instructions: "Check it.", role: "executor", selection, triggers: {} };
  assert.deepEqual(definition({ ...base, commands: [" npm test ", "npm test", "Get-Content"] }).commands, ["npm test", "Get-Content"]);
  assert.equal(definition(base).commands, undefined);
  for (const bad of [{ ...base, commands: ["npm test\nrm -rf ."] }, { ...base, commands: ["  "] }, { ...base, role: "reviewer", commands: ["npm test"] },
    { ...base, commands: Array.from({ length: 21 }, (_, index) => "cmd" + index) }]) {
    assert.throws(() => definition(bad), /invalid_automation_commands/);
  }
});

test("an Automation runs a real Pi worker with the sandboxed shell in its own worktree while the project keeps working", {
  timeout: 240_000, skip: windows ? false : "Windows AppContainer only",
}, async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-automation-sandbox-"));
  const closes = [];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    assert(path.basename(resolved).startsWith("beichen-automation-sandbox-"));
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const project = path.join(root, "project");
  const app = path.join(root, "app");
  const agentDir = path.join(root, "agent");
  const outside = path.join(root, "outside-the-worktree.txt");
  await Promise.all([project, app, agentDir].map((folder) => fs.mkdir(folder, { recursive: true })));
  await git(project, "init", "-b", "main");
  await git(project, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(project, "status.txt"), "nightly: unknown\n");
  await git(project, "add", "--", ".");
  await git(project, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "baseline");
  const helperPath = path.join(root, "beichen-windows-sandbox.exe");
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await run(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(source, "tools", "build-windows-sandbox.ps1"),
    "-OutputPath", helperPath], { windowsHide: true });

  // The worker's model holds its first step until the project has moved on, as a main session would.
  const projectMoved = Promise.withResolvers();
  const provider = await startScriptedProvider({ defaultScript: "nightly", scripts: { nightly: async ({ turn }) => {
    if (turn === 0) await Promise.race([projectMoved.promise, delay(30_000)]);
    return [
      { tool: { id: "sh-read", name: "beichen_powershell", arguments: { command: "Get-Content -LiteralPath 'status.txt'" } } },
      { tool: { id: "sh-escape", name: "beichen_powershell", arguments: { command: `New-Item -ItemType File -Path '${outside}'` } } },
      { tool: { id: "sh-network", name: "beichen_powershell", arguments: { command: `Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri '${provider.url}/models'` } } },
      { tool: { id: "sh-unlisted", name: "beichen_powershell", arguments: { command: "Remove-Item -LiteralPath 'status.txt'" } } },
      { tool: { id: "patch-status", name: "apply_patch", arguments: { patch: patch("*** Update File: status.txt\n@@\n-nightly: unknown\n+nightly: checked") } } },
      { text: "Nightly check recorded." },
    ][Math.min(turn, 5)];
  } } });
  closes.push(() => provider.close());
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { "automation-fixture": { baseUrl: provider.url,
    api: "openai-completions", apiKey: "loopback-fixture", models: [{ id: "automation-model", name: "automation-model", input: ["text"], reasoning: false,
      contextWindow: 32_768, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const registry = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
  const state = path.join(app, "workspace");
  const workspace = createWorkspaceBridge(state);
  const runner = createNativeAutomationRunner({
    schedulerOptions: { databasePath: path.join(app, "missions.sqlite"), pollMs: 25, reserveBytes: 0, memoryBudgetBytes: 16_384 * MiB, freeMemory: () => 16_384 * MiB },
    worker: {
      resolveNodeRuntime: () => process.execPath,
      resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
      resolveScopeExtension: () => path.join(source, "resources", "pi-extensions", "mission-scope.ts"),
      resolveWorkspaceExtension: () => path.join(source, "resources", "pi-extensions", "workbench-tools.ts"),
      workspaceStateDirectory: () => state,
      sessionDirectory: (task) => path.join(app, "mission-sessions", task.id),
      childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", BEICHEN_WORKBENCH_SANDBOX_HELPER: helperPath,
        BEICHEN_WORKBENCH_SESSION_DATABASE: path.join(app, "state.sqlite") }),
      offline: true,
    },
    workspace,
    resolveConfiguredModel: async ({ selection: chosen }) => registry.getModel(chosen.provider, chosen.modelId),
  });
  const service = new AutomationService({ databasePath: path.join(app, "automation.sqlite"), runner, pollMs: 80 });
  closes.push(() => service.close());
  runner.startDispatcher();
  service.start();
  const job = service.create(project, { title: "Nightly status", role: "executor", instructions: "Record the nightly status.", selection,
    triggers: {}, commands: ["Get-Content", "New-Item", "Invoke-WebRequest"] });
  const enabled = await service.setEnabled(project, { id: job.id, revision: job.revision, enabled: true });
  const { receipt } = service.run(project, { id: enabled.id, revision: enabled.revision, requestId: "nightly-1" });
  // The main session keeps working in the project while the Automation runs.
  await until(() => service.list(project).receipts.find((item) => item.id === receipt.id && item.state === "running"), "the automation to run");
  await fs.writeFile(path.join(project, "notes.txt"), "main session kept working\n");
  await fs.writeFile(path.join(project, "status.txt"), "nightly: being edited by the main session\n");
  projectMoved.resolve();
  const item = await until(() => service.list(project).triage.find((entry) => entry.receipt.id === receipt.id), "the inbox report");
  assert.equal(item.receipt.state, "succeeded", JSON.stringify(item.report));
  const calls = new Map(item.report.result.ledger.map((entry) => [entry.id, entry]));
  assert.equal(calls.get("sh-read").exitCode, 0, "a reviewed command ran in the sandbox");
  assert.notEqual(calls.get("sh-escape").exitCode, 0, "a write outside the worktree is refused");
  assert.notEqual(calls.get("sh-network").exitCode, 0, "the network is blocked");
  assert.equal(calls.get("sh-unlisted").isError, true, "unattended, an unlisted command is refused");
  assert.equal(calls.get("sh-unlisted").exitCode, undefined, "and never ran");
  await assert.rejects(fs.stat(outside), { code: "ENOENT" });
  assert.equal(provider.requests.filter((request) => !request.model).length, 0);
  assert.deepEqual(provider.rejected, [], "the network probe never reached the loopback server");
  // The worker's change lives in its own worktree; the project is exactly as the main session left it.
  const worktree = item.receipt.binding.cwd;
  assert.notEqual(path.resolve(worktree), path.resolve(project));
  assert.equal(await fs.readFile(path.join(worktree, "status.txt"), "utf8"), "nightly: checked\n");
  assert.equal(await fs.readFile(path.join(project, "status.txt"), "utf8"), "nightly: being edited by the main session\n");
  assert.equal(await fs.readFile(path.join(project, "notes.txt"), "utf8"), "main session kept working\n");
  assert.equal(item.diff.changes, 1);
  assert.match(item.diff.preview, /\+nightly: checked/);
  const registered = await workspace.status({ workspaceId: item.receipt.binding.workspaceId });
  assert.equal(registered.entryId, "automation");
});
