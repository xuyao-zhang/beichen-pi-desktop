import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { RpcClient, SessionManager, buildSessionContext } from "@earendil-works/pi-coding-agent";
import { captureParent, replayPlan } from "../electron/side-chat/snapshot.cjs";
import { createSideChatTransport } from "../electron/side-chat/transport.cjs";
import { SideChatService } from "../electron/side-chat/runtime.cjs";
import { registerSideChatIpc } from "../electron/side-chat/ipc.cjs";
import sideChatScope from "../resources/pi-extensions/side-chat-scope.ts";

const base = fileURLToPath(new URL("..", import.meta.url));
const piCli = path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js");
const resource = (name) => path.join(base, "resources", "pi-extensions", name);
const choice = { provider: "side-fixture", id: "side-model", api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1" };
const user = (content) => ({ role: "user", content, timestamp: 100 });
const usage = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (content, stopReason = "stop") => ({ role: "assistant", provider: choice.provider, model: choice.id,
  api: choice.api, timestamp: 101, content, stopReason, usage });
const text = (value) => ({ type: "text", text: value });

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-side-chat-test-"));
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessions = path.join(root, "sessions");
  const outside = path.join(root, "outside");
  const cleanups = [];
  await Promise.all([cwd, agentDir, outside].map((dir) => fs.mkdir(dir)));
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({
    providers: { [choice.provider]: { baseUrl: choice.baseUrl, api: choice.api, apiKey: "offline-test",
      models: [{ id: choice.id, name: "Offline side chat fixture", input: ["text", "image"], reasoning: true,
        contextWindow: 32_768, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } },
  }));
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await fs.rm(root, { recursive: true, force: true });
  });
  const childEnvironment = () => ({ ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1",
    BEICHEN_CONTEXT_POLICY: "on", BEICHEN_CONTEXT_TARGET_TOKENS: "9000" });
  const openTransport = createSideChatTransport({
    resolveNodeRuntime: () => process.execPath, resolvePiCli: () => piCli, agentDirectory: () => agentDir, childEnvironment,
    resolveHost: () => resource("side-chat-host.mjs"), resolveScopeExtension: () => resource("side-chat-scope.ts"),
    resolveContextExtension: () => resource("context-modes.ts"),
    settingsForRecord: () => ({ compaction: { enabled: false }, defaultTools: ["bash"], packages: ["never-apply"] }),
  });
  return { root, cwd, agentDir, sessions, outside, cleanups, openTransport, childEnvironment };
}

function sourceBranch(f) {
  const manager = SessionManager.create(f.cwd, f.sessions);
  manager.appendModelChange(choice.provider, choice.id);
  manager.appendThinkingLevelChange("medium");
  const shared = manager.appendMessage(user("Older ancestor"));
  manager.appendMessage(assistant([text("Abandoned sibling")]));
  manager.branch(shared);
  const cutoff = manager.appendMessage(user([{ type: "text", text: "Active branch" }, {
    type: "image", mimeType: "image/png", data: "YWN0dWFsIHByaW9yIGJsb2I=",
  }]));
  manager.appendMessage(assistant([
    { type: "thinking", thinking: "Preserved past analysis", thinkingSignature: "opaque-signed-block" },
    text("Proof from the live branch"),
  ]));
  manager.appendCompaction("Native prior summary", cutoff, 18_400);
  const last = manager.appendMessage(user("Current source request"));
  return { manager, last };
}

async function openParent(f, source) {
  const client = new RpcClient({
    cwd: f.cwd, cliPath: piCli, env: f.childEnvironment(),
    args: ["--offline", "--no-extensions", "--no-context-files", "--no-skills", "--no-prompt-templates",
      "--session", source.manager.getSessionFile(), "--session-dir", f.sessions, "--thinking", "medium"],
    provider: choice.provider, model: choice.id,
  });
  f.cleanups.push(() => client.stop());
  await client.start();
  const calls = [];
  const backend = {
    async command(request) {
      calls.push(request.type);
      if (request.type === "get_state") return client.getState();
      if (request.type === "get_entries") return client.getEntries();
      assert.fail("Side chat issued an unexpected command against the original conversation");
    },
  };
  return { client, backend, calls, record: { backend, config: { surface: "codex", routeTier: "full", cwd: f.cwd } } };
}

test("native Pi opens the active compacted ancestry in an in-memory side child and genuinely stops without affecting the parent", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const source = sourceBranch(f);
  const parent = await openParent(f, source);
  const before = await parent.client.getState();
  assert.equal(before.model.id, choice.id);
  const sourcePath = source.manager.getSessionFile();
  const original = await fs.readFile(sourcePath);
  const catalogBefore = await fs.readdir(f.sessions);
  const fullParent = await parent.client.getMessages();
  assert.equal(fullParent[0].role, "compactionSummary");
  assert.ok(fullParent.some(({ content }) => typeof content === "string" && content === "Current source request"));
  const captured = [];
  const notifications = [];
  const runtime = new SideChatService({
    sendEvent: (_record, event) => notifications.push(event),
    async openTransport(...params) {
      const child = await f.openTransport(...params);
      captured.push(child);
      return child;
    },
  });
  f.cleanups.push(() => runtime.dispose());
  const status = await runtime.open(parent.record);
  assert.equal(status.state, "ready");
  assert.equal(status.parentSessionId, before.sessionId);
  assert.equal(status.parentLeafId, source.last);
  assert.notEqual(status.sessionId, before.sessionId);
  assert.equal(status.model.thinkingLevel, "medium");
  assert.equal(status.parentWasBusy, false);
  assert.equal(status.inheritedMessageCount, fullParent.length);
  const worker = captured[0];
  const childState = await worker.command({ type: "get_state" });
  assert.equal(childState.sessionFile, undefined);
  assert.equal(childState.autoCompactionEnabled, false);
  const restored = (await worker.command({ type: "get_messages" })).messages;
  assert.equal(restored[0].role, "compactionSummary");
  assert.equal(restored[0].summary, "Native prior summary");
  assert.deepEqual(restored.slice(1), fullParent.slice(1));
  assert.doesNotMatch(JSON.stringify(restored), /Abandoned sibling|Older ancestor/);
  assert.equal(restored[1].content[1].type, "image");
  assert.equal(restored[2].content[0].thinkingSignature, "opaque-signed-block");
  assert.ok(notifications.some(({ type, status: value }) => type === "status" && value.state === "opening"));
  assert.deepEqual(parent.calls, ["get_state", "get_entries", "get_state"]);

  const stopped = await runtime.stop(parent.record, { id: status.id });
  assert.equal(stopped.state, "ready");
  assert.equal((await worker.command({ type: "get_state" })).isStreaming, false);
  await assert.rejects(runtime.ask(parent.record, { id: status.id, text: "/new" }), /side_chat_question_invalid/);
  await runtime.close(parent.record, { id: status.id });
  assert.equal(runtime.status(parent.record), undefined);
  await assert.rejects(worker.command({ type: "get_state" }), /side_chat_worker_unavailable/);
  assert.equal((await parent.client.getState()).sessionId, before.sessionId);
  assert.deepEqual(await parent.client.getMessages(), fullParent);
  assert.deepEqual(await fs.readFile(sourcePath), original);
  assert.deepEqual(await fs.readdir(f.sessions), catalogBefore);
  await assert.rejects(fs.stat(path.join(f.agentDir, "sessions")), { code: "ENOENT" });
});

test("snapshot handles a busy parent at a partial tool batch, and rejects a concurrent source change", async (t) => {
  const f = await fixture(t);
  const manager = SessionManager.inMemory(f.cwd);
  manager.appendMessage(user("Prior question"));
  manager.appendMessage(assistant([text("Prior response")]));
  const fresh = manager.appendMessage(user("This turn is active"));
  manager.appendMessage(assistant([
    { type: "toolCall", id: "first", name: "read", arguments: { path: "first.txt" } },
    { type: "toolCall", id: "second", name: "apply_patch", arguments: { patch: "historical-only" } },
  ], "toolUse"));
  manager.appendMessage({ role: "toolResult", toolCallId: "first", toolName: "read", content: [text("partial batch")], isError: false, timestamp: 103 });
  const snapshot = { entries: manager.getEntries(), leafId: manager.getLeafId() };
  assert.equal(buildSessionContext(snapshot.entries, snapshot.leafId).messages.length, 5);
  const status = { sessionId: manager.getSessionId(), isStreaming: true, model: choice, thinkingLevel: "medium" };
  let commands = 0;
  const parent = { cwd: f.cwd, backend: { command(request) {
    commands++;
    return request.type === "get_entries" ? snapshot : status;
  } } };
  const copied = await captureParent(parent);
  assert.equal(commands, 3);
  assert.equal(copied.parentWasBusy, true);
  assert.equal(copied.omittedUnsettledToolBatch, true);
  assert.equal(copied.entries.at(-1).id, fresh);
  assert.doesNotMatch(JSON.stringify(copied.entries), /apply_patch|partial batch/);
  await assert.rejects(captureParent({ ...parent, stillCurrent: () => false }), /side_chat_parent_changed/);
  const broken = snapshot.entries.map((entry) => entry.id === snapshot.leafId ? { ...entry, parentId: snapshot.leafId } : entry);
  assert.throws(() => replayPlan({ entries: broken, leafId: snapshot.leafId }), /side_chat_snapshot_invalid/);
});

test("side tool handlers only read the bound checkout and cannot walk links, protected paths or opaque hardlinks", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.cwd, "normal.txt"), "needle from source code\n");
  await fs.writeFile(path.join(f.cwd, ".env"), "needle secret\n");
  await fs.writeFile(path.join(f.outside, "private.txt"), "needle external secret\n");
  await fs.symlink(f.outside, path.join(f.cwd, "junction"), process.platform === "win32" ? "junction" : "dir");
  await fs.link(path.join(f.outside, "private.txt"), path.join(f.cwd, "hard.txt"));
  const old = process.env.BEICHEN_SIDE_CHAT;
  const original = process.cwd();
  const tools = new Map();
  const events = new Map();
  process.env.BEICHEN_SIDE_CHAT = "1";
  process.chdir(f.cwd);
  try {
    sideChatScope({ registerTool: (tool) => tools.set(tool.name, tool), registerCommand() {},
      on: (name, handler) => events.set(name, handler) });
  } finally {
    process.chdir(original);
    if (old === undefined) delete process.env.BEICHEN_SIDE_CHAT;
    else process.env.BEICHEN_SIDE_CHAT = old;
  }
  assert.deepEqual([...tools.keys()], ["read", "ls", "find", "grep"]);
  const run = async (tool, args) => (await tools.get(tool).execute("fixture", args)).content[0].text;
  assert.match(await run("read", { path: "normal.txt" }), /needle from source code/);
  assert.match(await run("grep", { pattern: "needle" }), /normal\.txt:1/);
  assert.doesNotMatch(await run("grep", { pattern: "needle" }), /secret/);
  assert.doesNotMatch(await run("ls", {}), /junction|\.env/);
  assert.doesNotMatch(await run("find", { pattern: "*.txt" }), /private|junction/);
  await assert.rejects(run("read", { path: "junction/private.txt" }), /cannot be read/);
  await assert.rejects(run("read", { path: "hard.txt" }), /cannot be read/);
  await assert.rejects(run("read", { path: ".env" }), /inside this project/);
  await assert.rejects(run("read", { path: "../outside/private.txt" }), /inside this project/);
  assert.equal(events.get("tool_call")({ toolName: "apply_patch" }).block, true);
  assert.equal(await fs.readFile(path.join(f.outside, "private.txt"), "utf8"), "needle external secret\n");
});

test("IPC teardown never accepts a foreign window's opaque side chat id", async (t) => {
  const f = await fixture(t);
  const original = { config: { surface: "codex", routeTier: "full", cwd: f.cwd },
    backend: { command: async ({ type }) => type === "get_entries" ? { entries: [], leafId: null }
      : { sessionId: "parent", isStreaming: false, model: choice, thinkingLevel: "medium" } } };
  const other = { ...original };
  const handlers = new Map();
  const service = new SideChatService({ openTransport: f.openTransport });
  const ipc = registerSideChatIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), removeHandler: (name) => handlers.delete(name) },
    createService: () => service, recordForEvent: ({ sender }) => sender === 1 ? original : sender === 2 ? other : undefined,
  });
  f.cleanups.push(() => ipc.dispose());
  const invoke = (name, sender, input) => handlers.get("side-chat:" + name)({ sender }, input);
  const state = await invoke("open", 1);
  assert.equal((await invoke("status", 2)), undefined);
  await assert.rejects(invoke("stop", 2, { id: state.id }), /side_chat_not_found/);
  await assert.rejects(invoke("status", 9), /side_chat_scope_unavailable/);
  await invoke("close", 1, { id: state.id });
});


test("native thinking changes on the same parent session reject a stale question and reseed on explicit open", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const source = sourceBranch(f);
  const parent = await openParent(f, source);
  parent.record.config.thinkingLevel = "medium";
  const forwarded = [];
  const runtime = new SideChatService({
    async openTransport(...parameters) {
      const worker = await f.openTransport(...parameters);
      return { ...worker, command(request, timeout) {
        if (request.type === "prompt") {
          forwarded.push(request.type);
          throw new Error("The offline fixture must never forward a prompt");
        }
        return worker.command(request, timeout);
      } };
    },
  });
  f.cleanups.push(() => runtime.dispose());
  const original = await runtime.open(parent.record);
  assert.equal(original.model.thinkingLevel, "medium");

  await parent.client.setThinkingLevel("high");
  const actual = await parent.client.getState();
  assert.equal(actual.sessionId, original.parentSessionId);
  assert.equal(actual.thinkingLevel, "high");
  assert.equal(parent.record.config.thinkingLevel, "medium");
  const sourcePath = source.manager.getSessionFile();
  const afterParentSelection = await fs.readFile(sourcePath);
  await assert.rejects(runtime.ask(parent.record, { id: original.id, text: "Read-only proof fixture" }), /side_chat_parent_changed/);
  assert.deepEqual(forwarded, []);
  assert.equal(runtime.status(parent.record).turns.at(-1).state, "failed");

  const reopened = await runtime.open(parent.record);
  assert.notEqual(reopened.id, original.id);
  assert.notEqual(reopened.sessionId, original.sessionId);
  assert.equal(reopened.parentSessionId, original.parentSessionId);
  assert.equal(reopened.model.thinkingLevel, "high");
  assert.deepEqual(reopened.turns, []);
  assert.deepEqual(await fs.readFile(sourcePath), afterParentSelection);
  assert.deepEqual(forwarded, []);
});
