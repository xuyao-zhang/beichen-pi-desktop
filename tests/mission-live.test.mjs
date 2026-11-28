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

// P1: a running Mission worker's live output tail (streamed text, tool starts,
// the owner's messages as they reach it) and owner messages that steer the run.
const require = createRequire(import.meta.url);
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const run = promisify(execFile);
const source = fileURLToPath(new URL("..", import.meta.url));
const MiB = 1024 * 1024;
const executor = { provider: "live-fixture", modelId: "live-model", thinkingLevel: "off" };
const OWNER = "Also check README.md before you finish.";

async function git(cwd, ...args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function until(read, label, timeout = 60_000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(20);
  } while (Date.now() < end);
  assert.fail("Timed out waiting for " + label);
}

test("a running worker streams a bounded live tail and acts on the owner's message at its next step", { timeout: 120_000 }, async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-mission-live-"));
  const closes = [];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const repo = path.join(root, "repo");
  const app = path.join(root, "app");
  const agentDir = path.join(root, "agent");
  await Promise.all([path.join(repo, "src"), app, agentDir].map((folder) => fs.mkdir(folder, { recursive: true })));
  await git(repo, "init", "-b", "main");
  await git(repo, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(repo, "src", "app.ts"), "export const ready = true;\n");
  await fs.writeFile(path.join(repo, "README.md"), "# Live fixture\n");
  await git(repo, "add", "--", ".");
  await git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "baseline");

  const sent = Promise.withResolvers();
  const provider = await startScriptedProvider({ defaultScript: "live", scripts: { live: async ({ lastUser, toolResults }) => {
    const readme = toolResults.some(({ id }) => id === "read-readme");
    if (lastUser === OWNER && !readme) return { delay: 200, tool: { id: "read-readme", name: "read", arguments: { path: "README.md" } } };
    if (readme) return { delay: 200, text: "Checked README.md as asked. Done." };
    if (!toolResults.length) return { text: "Inspecting src/app.ts first.", tool: { id: "read-app", name: "read", arguments: { path: "src/app.ts" } } };
    // The worker keeps working until the owner has written to it.
    await Promise.race([sent.promise, delay(30_000)]);
    return { delay: 100, tool: { id: "list-src", name: "ls", arguments: { path: "src" } } };
  } } });
  closes.push(() => provider.close());
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { "live-fixture": { baseUrl: provider.url, api: "openai-completions",
    apiKey: "loopback-fixture", models: [{ id: "live-model", name: "live-model", input: ["text"], reasoning: false, contextWindow: 32_768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const registry = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
  const state = path.join(app, "workspace");
  const service = createMissionService({
    databasePath: path.join(app, "missions.sqlite"), workspace: createWorkspaceBridge(state),
    worker: {
      resolveNodeRuntime: () => process.execPath,
      resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
      resolveScopeExtension: () => path.join(source, "resources", "pi-extensions", "mission-scope.ts"),
      resolveWorkspaceExtension: () => path.join(source, "resources", "pi-extensions", "workbench-tools.ts"),
      workspaceStateDirectory: () => state,
      sessionDirectory: (task) => path.join(app, "mission-sessions", task.id),
      childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" }),
      offline: true,
    },
    readSelectedState: async () => ({ model: registry.getModel(executor.provider, executor.modelId), thinkingLevel: "off" }),
    resolveConfiguredModel: async (_record, selection) => registry.getModel(selection.provider, selection.modelId),
    schedulerOptions: { pollMs: 25, reserveBytes: 0, memoryBudgetBytes: 16_384 * MiB, freeMemory: () => 16_384 * MiB },
  });
  closes.push(() => service.close());
  const record = { config: { cwd: repo, surface: "codex", routeTier: "full" } };
  const plan = await service.create(record, { title: "Live survey", tasks: [
    { key: "survey", title: "Survey the exports", role: "executor", text: "[[script:live]] Survey the exports.", model: executor }] });
  await service.start(record, plan.id);
  const taskId = (await until(async () => (await service.list(record))[0].tasks[0].task?.id, "the task")).toString();

  // The tail shows what the worker streamed and the tool it started, while it runs.
  const first = await until(async () => {
    const live = await service.liveOutput(record, taskId);
    return live.running && live.text.includes("Inspecting src/app.ts first.") && live.text.includes("› read") && live;
  }, "the live tail");
  assert.equal(first.state, "running");
  await assert.rejects(service.messageWorker(record, { taskId, text: "   " }), /Invalid Mission message/);
  await assert.rejects(service.messageWorker(record, { taskId, text: "x".repeat(2001) }), /Invalid Mission message/);
  assert.deepEqual(await service.messageWorker(record, { taskId, text: OWNER }), { queued: true });
  assert.equal((await service.liveOutput(record, taskId)).pending, 1);
  sent.resolve();
  // The message reaches the worker's conversation at its next step, and the tail shows it.
  await until(async () => (await service.liveOutput(record, taskId)).text.includes("» " + OWNER), "the owner message in the tail");
  const done = await until(async () => {
    const task = (await service.list(record))[0].tasks[0].task;
    return ["completed", "failed"].includes(task?.state) && task;
  }, "the worker to finish");
  assert.equal(done.state, "completed");
  const steered = provider.requests.find((request) => request.lastUser === OWNER);
  assert.ok(steered, "the model received the owner's message as a user turn");
  assert(steered.firstUser.includes("Survey the exports."), "in the same worker conversation");
  assert.deepEqual(done.result.ledger.map(({ id }) => id), ["read-app", "list-src", "read-readme"]);
  // Only a running worker takes messages; the tail is bounded and ends with the run.
  await assert.rejects(service.messageWorker(record, { taskId, text: "Too late." }), /not running/);
  const after = await service.liveOutput(record, taskId);
  assert.deepEqual([after.running, after.text], [false, ""]);
});
