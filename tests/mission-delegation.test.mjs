import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import { createConnection } from "node:net";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { createMissionService } from "../electron/orchestration/mission-ipc.cjs";
import { openNativeArtifactStore } from "../electron/artifacts/native.cjs";

const require = createRequire(import.meta.url);
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const { createDelegation, composeBindings, delegationRequest } = require("../electron/orchestration/delegation.cjs");
const { permissionFor, prepareTool } = require("../electron/workbench/permissions.cjs");
const run = promisify(execFile);
const MiB = 1024 * 1024;
const base = fileURLToPath(new URL("..", import.meta.url));
const model = { provider: "delegate-fixture", modelId: "delegate-model", thinkingLevel: "off" };
const piCli = path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js");

async function git(cwd, ...args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function until(read, label, timeout = 45_000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(40);
  } while (Date.now() < end);
  assert.fail("Timed out waiting for " + label);
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; } };
const delegate = (id, role, title, script) => ({ id, name: "delegate_task", arguments: { role, title, instructions: `[[script:${script}]] Investigate src/app.ts and report.` } });

const scripts = {
  // The parent delegates two read-only tasks in one assistant message.
  "parent-two": ({ stepInTurn }) => stepInTurn === 0
    ? { tools: [delegate("call-a", "research", "Map the exports", "child-research"), delegate("call-b", "reviewer", "Review the count", "child-review")] }
    : { text: "Both delegations returned." },
  "parent-stop": ({ stepInTurn }) => stepInTurn === 0
    ? { tools: [delegate("call-c", "research", "Slow research", "child-slow"), delegate("call-d", "reviewer", "Slow review", "child-slow")] }
    : { text: "Stopped." },
  "child-research": ({ turn }) => [
    { delay: 40, tool: { id: "child-read", name: "read", arguments: { path: "src/app.ts" } } },
    { delay: 40, tool: { name: "finish_task", arguments: { summary: "src/app.ts exports count = 1.", checks: [{ label: "read src/app.ts", state: "passed", toolCallId: "child-read" }] } } },
    { text: "Done." },
  ][Math.min(turn, 2)],
  "child-review": ({ turn }) => [
    { delay: 40, tool: { name: "finish_task", arguments: { summary: "The count export looks correct.", openIssues: ["No test covers count."] } } },
    { text: "Done." },
  ][Math.min(turn, 1)],
  "child-slow": () => ({ delay: 8_000, text: "Too late." }),
};

/** A minimal JSONL RPC client for the parent Pi process. */
function rpc(child) {
  let buffer = "";
  let sequence = 0;
  const waiting = new Map();
  const events = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === "response" && waiting.has(event.id)) {
        const { resolve, reject } = waiting.get(event.id);
        waiting.delete(event.id);
        if (event.success) resolve(event.data); else reject(new Error(event.error));
      } else events.push(event);
    }
  });
  child.stderr.resume();
  return {
    events,
    command(payload) {
      const id = "test-" + ++sequence;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ ...payload, id }) + "\n");
      });
    },
  };
}

async function fixture(t) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-delegation-test-"));
  const repo = path.join(root, "repository");
  const app = path.join(root, "app");
  const state = path.join(app, "workspace");
  const agentDir = path.join(root, "pi");
  const provider = await startScriptedProvider({ scripts });
  const closes = [];
  t.after(async () => {
    for (const close of closes.reverse()) await close();
    await provider.close();
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    assert.match(path.basename(resolved), /^beichen-delegation-test-/);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  await Promise.all([path.join(repo, "src"), app, agentDir].map((folder) => fs.mkdir(folder, { recursive: true })));
  await git(repo, "init", "-b", "main");
  await git(repo, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(repo, "src", "app.ts"), "export const count = 1;\n");
  await git(repo, "add", "--", ".");
  await git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { "delegate-fixture": { baseUrl: provider.url, api: "openai-completions",
    apiKey: "loopback-fixture", models: [{ id: "delegate-model", name: "delegate-model", input: ["text"], reasoning: false, contextWindow: 32_768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const registry = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
  const artifactPath = path.join(app, "artifacts.sqlite");
  const artifacts = openNativeArtifactStore(artifactPath, state);
  closes.push(() => artifacts.close());
  const databasePath = path.join(app, "missions.sqlite");
  const service = createMissionService({
    databasePath, workspace: createWorkspaceBridge(state),
    worker: {
      resolveNodeRuntime: () => process.execPath, resolvePiCli: () => piCli,
      resolveScopeExtension: () => path.join(base, "resources", "pi-extensions", "mission-scope.ts"),
      resolveWorkspaceExtension: () => path.join(base, "resources", "pi-extensions", "workbench-tools.ts"),
      resolveArtifactExtension: () => path.join(base, "resources", "pi-extensions", "artifacts.ts"),
      resolveArtifactDatabase: () => artifactPath, workspaceStateDirectory: () => state,
      sessionDirectory: (task) => path.join(app, "mission-sessions", task.id),
      childEnvironment: () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" }), offline: true,
    },
    artifacts: { list: (scope) => artifacts.list(scope), read: (scope, id, revision) => artifacts.read(scope, id, revision) },
    readSelectedState: async () => ({ model: registry.getModel(model.provider, model.modelId), thinkingLevel: "off" }),
    resolveConfiguredModel: async (_record, selection) => registry.getModel(selection.provider, selection.modelId),
    schedulerOptions: { pollMs: 25, reserveBytes: 0, memoryBudgetBytes: 16_384 * MiB, freeMemory: () => 16_384 * MiB, concurrency: 4, localModelConcurrency: 4 },
  });
  closes.push(() => service.close());

  // The main session: a real Pi process loading only the delegate extension.
  const backend = { name: "parent-backend" };
  const record = { backend, config: { cwd: repo, surface: "codex", routeTier: "full" } };
  let parentSession;
  let stopping = false;
  const delegation = createDelegation({ extensionPath: path.join(base, "resources", "pi-extensions", "delegate-tasks.ts"), missions: () => service,
    scopeOf: async () => ({ sessionId: parentSession, cwd: repo }), isStopping: () => stopping, pollMs: 50 });
  const own = delegation.bindBackend(record, backend);
  await own.ready;
  // The app composes this binding with the project-env one; undefined parts are skipped.
  const binding = composeBindings(undefined, own);
  closes.push(() => binding.close());
  const child = spawn(process.execPath, [piCli, "--mode", "rpc", "--no-approve", "--no-extensions", "--no-skills", "--no-prompt-templates",
    "--provider", model.provider, "--model", model.modelId, "--thinking", "off", "--session-dir", path.join(app, "parent-sessions"),
    "--extension", binding.extensions[0], "--tools", binding.tools.join(","), "--offline"],
  { cwd: repo, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...binding.environment, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" } });
  closes.push(async () => { child.stdin.end(); if (child.exitCode === null) { child.kill(); await new Promise((resolve) => child.once("exit", resolve)); } });
  const parent = rpc(child);
  parentSession = (await parent.command({ type: "get_state" })).sessionId;
  return { repo, provider, service, record, parent, databasePath, binding, setStopping: (value) => { stopping = value; } };
}

const settled = (task) => ["completed", "failed", "cancelled", "blocked", "interrupted"].includes(task?.state);

test("the main Agent delegates two read-only tasks in parallel and receives only their bounded results", { timeout: 120_000 }, async (t) => {
  const f = await fixture(t);
  await f.parent.command({ type: "prompt", message: "[[script:parent-two]] Investigate with two delegations." });
  await until(() => f.parent.events.some((event) => event.type === "agent_settled"), "the parent to settle");
  const results = f.parent.events.filter((event) => event.type === "tool_execution_end" && event.toolName === "delegate_task");
  assert.equal(results.length, 2);
  assert(results.every((event) => !event.isError), JSON.stringify(results.map((event) => event.result?.content?.[0]?.text)));
  const byId = new Map(results.map((event) => [event.toolCallId, event.result]));
  const research = byId.get("call-a");
  const review = byId.get("call-b");
  assert.equal(research.details.state, "completed");
  assert.equal(research.details.summary, "src/app.ts exports count = 1.");
  assert.deepEqual(research.details.checks, [{ label: "read src/app.ts", state: "passed", evidence: "bound" }]);
  assert.deepEqual(review.details.openIssues, ["No test covers count."]);
  for (const result of [research, review]) assert(Buffer.byteLength(result.content[0].text, "utf8") <= 2048, result.content[0].text);
  assert.match(research.content[0].text, /^Delegated research task "Map the exports" completed\./);

  // The two children ran concurrently as Missions in their own checkouts.
  const missions = (await f.service.list(f.record)).filter((plan) => plan.title.startsWith("Delegated · "));
  assert.deepEqual(missions.map((plan) => plan.title).sort(), ["Delegated · Map the exports", "Delegated · Review the count"]);
  const tasks = missions.map((plan) => plan.tasks[0].task);
  assert(tasks.every((task) => task.state === "completed" && task.run.role === "reviewer"));
  assert(tasks[0].startedAt < tasks[1].finishedAt && tasks[1].startedAt < tasks[0].finishedAt, "the delegations overlapped");
  assert.notEqual(tasks[0].cwd, tasks[1].cwd);
  // Children were read-only and never saw the parent conversation.
  const childRequests = f.provider.requests.filter((request) => request.role === "reviewer");
  assert(childRequests.every((request) => !request.tools.includes("apply_patch") && !request.firstUser.includes("two delegations")));
  assert(childRequests.every((request) => request.firstUser.startsWith("Research request from the main session") ||
    request.firstUser.startsWith("Review request from the main session")));
  // The parent transcript grew by exactly the two calls and their two results.
  const messages = (await f.parent.command({ type: "get_messages" })).messages;
  assert.equal(messages.filter((message) => message.role === "toolResult").length, 2);
  assert.deepEqual(f.provider.rejected, []);
});

test("aborting the parent cancels both running delegations and ends their worker processes", { timeout: 120_000 }, async (t) => {
  const f = await fixture(t);
  await f.parent.command({ type: "prompt", message: "[[script:parent-stop]] Start two slow delegations." });
  const workers = await until(() => {
    const db = new DatabaseSync(f.databasePath, { readOnly: true });
    try {
      const rows = db.prepare("SELECT worker_pid, state FROM tasks WHERE state = 'running' AND worker_pid IS NOT NULL").all();
      return rows.length === 2 && rows.map((row) => row.worker_pid);
    } finally { db.close(); }
  }, "both delegated workers running");
  assert(workers.every(alive));
  // Stop: the app fences new delegations, then Pi applies its abort.
  f.setStopping(true);
  await f.parent.command({ type: "abort" });
  f.binding.cancelCurrent();
  await until(() => workers.every((pid) => !alive(pid)), "the delegated worker processes to exit", 30_000);
  const missions = await until(async () => {
    const list = (await f.service.list(f.record)).filter((plan) => plan.title.startsWith("Delegated · "));
    return list.length === 2 && list.every((plan) => settled(plan.tasks[0].task)) && list;
  }, "both delegations to settle");
  assert.deepEqual(missions.map((plan) => plan.tasks[0].task.state), ["cancelled", "cancelled"]);
  const ends = f.parent.events.filter((event) => event.type === "tool_execution_end" && event.toolName === "delegate_task");
  assert(ends.every((event) => event.isError));
});

test("delegation requests are validated, scoped to the actual session and allowed in every permission mode", async () => {
  assert.throws(() => delegationRequest({ role: "executor", title: "x", instructions: "y" }), /delegation_invalid/);
  assert.throws(() => delegationRequest({ role: "research", title: "x", instructions: "/plan everything" }), /delegation_invalid/);
  assert.throws(() => delegationRequest({ role: "research", title: "x", instructions: "y", extra: true }), /delegation_invalid/);
  assert.deepEqual(delegationRequest({ role: "reviewer", title: " Check ", instructions: " Look. " }), { role: "reviewer", title: "Check", instructions: "Look." });
  for (const mode of ["plan", "manual", "accept-edits", "auto", "bypass"]) assert.equal(permissionFor(mode, "delegate_task", {}), "allow");
  // The permission extension prepares every allowed call; a delegation has no workspace path.
  assert.equal(await prepareTool("delegate_task", { role: "research", title: "x", instructions: "y" }, base), "delegate_task");
});

test("the endpoint refuses a request bound to another session", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t);
  const { BEICHEN_DELEGATE_PIPE: address, BEICHEN_DELEGATE_PROOF: proof } = f.binding.environment;
  const reply = await new Promise((resolve, reject) => {
    const socket = createConnection(address);
    let data = "";
    socket.on("data", (chunk) => { data += chunk; });
    socket.on("close", () => resolve(JSON.parse(data)));
    socket.on("error", reject);
    socket.on("connect", () => socket.write(JSON.stringify({ v: 1, proof, sessionId: "someone-else", cwd: f.repo,
      request: { role: "research", title: "x", instructions: "y" } }) + "\n"));
  });
  assert.deepEqual(reply, { v: 1, ok: false, error: "delegation_scope_unavailable" });
  assert.equal((await f.service.list(f.record)).length, 0, "nothing was started");
});
