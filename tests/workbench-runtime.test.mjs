import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ModelRuntime, RpcClient, SessionManager, convertToLlm } from "@earendil-works/pi-coding-agent";
import { WorkbenchRuntime } from "../electron/workbench/runtime.cjs";
import { SessionCatalog } from "../electron/workbench/sessions.cjs";
import { WorkbenchStore } from "../electron/workbench/store.cjs";
import { summaryBoundary, verifySummaryEntry, runNativeBranchSummary } from "../electron/workbench/summary.cjs";
import { WorkspaceCheckpoints } from "../electron/workspace/checkpoints.cjs";
import { DocumentService } from "../electron/documents/document-service.cjs";
import { createPdfEvidenceAuthority } from "../electron/documents/evidence.cjs";
import { makePdf } from "./fixtures/pdf-document.cjs";

const now = Date.now();
const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
const reasoning = { type: "thinking", thinking: "stored reasoning", thinkingSignature: "original-thinking-signature" };
const piRequire = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent"));

function user(text, timestamp = now) {
  return { role: "user", content: [{ type: "text", text }], timestamp };
}

async function localFixture(t) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-workbench-test-"));
  const project = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessions = path.join(agentDir, "sessions");
  const database = path.join(root, "userData", "workbench.sqlite");
  const clients = [];
  const stores = [];
  t.after(async () => {
    await Promise.allSettled(clients.map((client) => client.stop()));
    for (const store of stores) store.close();
    assert.equal(path.dirname(await fs.realpath(root)), temporary);
    await fs.rm(root, { recursive: true, force: true });
  });
  await Promise.all([fs.mkdir(project), fs.mkdir(sessions, { recursive: true })]);
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({
    providers: {
      "workbench-fixture": {
        api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1", apiKey: "offline-fixture",
        models: [{ id: "fixture-model", name: "Offline fixture", input: ["text"], reasoning: true, contextWindow: 32768, maxTokens: 8192, cost: zero }],
      },
    },
  }));

  function openStore() {
    const store = new WorkbenchStore(database);
    stores.push(store);
    return store;
  }
  const store = openStore();
  const catalog = new SessionCatalog({ getRoots: () => [sessions], store });
  const checkpoints = new WorkspaceCheckpoints({ stateDir: path.join(root, "userData", "workspace") });

  async function rpc(file, blockedSwitch = false) {
    const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js");
    const guard = path.join(root, "cancel-switch.cjs");
    if (blockedSwitch) await fs.writeFile(guard, "module.exports = (pi) => pi.on('session_before_switch', () => ({ cancel: true }));");
    const client = new RpcClient({
      cliPath,
      cwd: project,
      provider: "workbench-fixture",
      model: "fixture-model",
      args: ["--offline", "--no-context-files", "--no-skills", "--no-extensions", "--no-prompt-templates", "--no-tools", "--session-dir", sessions,
        ...(blockedSwitch ? ["--extension", guard] : []),
        ...(file ? ["--session", file] : [])],
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: sessions, PI_OFFLINE: "1" },
    });
    clients.push(client);
    await client.start();
    return client;
  }

  return { root, project, sessions, store, openStore, catalog, checkpoints, rpc };
}

test("binding a verified managed workspace is durable, idempotent and preserves session metadata", async (t) => {
  const f = await localFixture(t);
  const sessionId = "settled-mission-session";
  const existing = f.store.updateSession(sessionId, { title: "Saved Mission session", pinned: true, color: "clay" });
  const bound = f.store.bindManagedSession(sessionId, "workspace-one");
  assert.deepEqual(bound, { ...existing, workspaceId: "workspace-one" });
  assert.deepEqual(f.store.bindManagedSession(sessionId, "workspace-one"), bound);
  assert.throws(() => f.store.bindManagedSession(sessionId, "workspace-two"), /其他受控工作树/);
  assert.deepEqual(f.openStore().session(sessionId), bound);
});

test("reference labels use explicit titles or IDs while ordinary session search still sees the conversation", async (t) => {
  const fixture = await localFixture(t);
  const id = "opaque-unnamed-session";
  const marker = "Private first-turn canary 189";
  const stamp = new Date(now).toISOString();
  await fs.writeFile(path.join(fixture.sessions, "opaque.jsonl"), [
    { type: "session", version: 3, id, cwd: fixture.project, timestamp: stamp },
    { type: "message", id: "first", parentId: null, timestamp: stamp, message: user(marker) },
  ].map((value) => JSON.stringify(value)).join("\n") + "\n");
  const regular = await fixture.catalog.list({ query: "CANARY 189" });
  assert.equal(regular[0]?.title, marker);
  assert.equal((await fixture.catalog.list(undefined, { referenceTitles: true }))[0]?.title, id);
  fixture.store.updateSession(id, { title: "Explicit reference title" });
  assert.equal((await fixture.catalog.list(undefined, { referenceTitles: true }))[0]?.title, "Explicit reference title");
});

function prepareHistory(fixture) {
  const manager = SessionManager.create(fixture.project, fixture.sessions);
  const modelId = manager.appendModelChange("workbench-fixture", "fixture-model");
  const thinkingId = manager.appendThinkingLevelChange("high");
  const question = user("Start inspection\u2028during the first turn");
  const userId = manager.appendMessage(question);
  const toolMessage = {
    role: "assistant", api: "openai-completions", provider: "workbench-fixture", model: "fixture-model", stopReason: "toolUse", timestamp: now + 1,
    usage: { input: 5, output: 4, cacheRead: 0, cacheWrite: 0, totalTokens: 9, cost: zero },
    content: [reasoning,
      { type: "toolCall", name: "powershell", id: "tool-one", arguments: { command: "Write-Output historical-call-1" }, thoughtSignature: "signature-one" },
      { type: "toolCall", name: "powershell", id: "tool-two", arguments: { command: "Write-Output historical-call-2" }, thoughtSignature: "signature-two" }],
  };
  const callId = manager.appendMessage(toolMessage);
  const result = {
    role: "toolResult", toolCallId: "tool-one", toolName: "powershell", isError: false, timestamp: now + 2,
    content: [{ type: "text", text: "tool one verbatim evidence\r\n精确" }], details: { recordedBy: "Pi" },
  };
  const resultId = manager.appendMessage(result);
  const lateId = manager.appendMessage({ ...result, toolCallId: "tool-two", content: [{ type: "text", text: "tool two later result" }] });
  const tailId = manager.appendMessage({ ...toolMessage, stopReason: "stop", timestamp: now + 3, content: [{ type: "text", text: "A distant searchable identifier: cobalt-raven-72" }] });
  manager.appendSessionInfo("Native Pi title");
  return { file: manager.getSessionFile(), id: manager.getSessionId(), modelId, thinkingId, userId, callId, resultId, result, lateId, tailId, toolMessage };
}

function createRuntime(fixture, backends, options = {}) {
  const records = [];
  const opened = [];
  let invalidations = 0;
  const runtime = new WorkbenchRuntime({
    store: fixture.store,
    catalog: fixture.catalog,
    checkpoints: fixture.checkpoints,
    getWindows: () => records,
    ensureBackend: (record) => record.backend,
    invalidateTasks: () => { invalidations++; },
    openForkWindow: (_record, session) => opened.push(session),
    ...options,
  });
  for (const backend of backends) {
    records.push({ backend, config: { cwd: fixture.project, surface: "codex", routeTier: "full" }, window: { isDestroyed: () => false, isMinimized: () => false, focus: () => opened.push("focus") } });
  }
  return { runtime, records, opened, invalidations: () => invalidations };
}

function rpcBackend(client) {
  const commands = {
    get_state: () => client.getState(), get_entries: () => client.getEntries(), get_messages: () => client.getMessages(),
    switch_session: (payload) => client.switchSession(payload.sessionPath), new_session: (payload) => client.newSession(payload.parentSession),
    clear_queue: () => client.clearQueue(), abort: () => client.abort(), abort_bash: () => client.abortBash(), bash: (payload) => client.bash(payload.command),
  };
  return {
    command(payload) {
      assert.ok(commands[payload.type], `Unsupported offline RPC command ${payload.type}`);
      return commands[payload.type](payload);
    },
    stop: () => client.stop(),
  };
}

async function providerView(messages, model) {
  const adapter = piRequire.resolve.paths("@earendil-works/pi-ai")
    .map((modules) => path.join(modules, "@earendil-works", "pi-ai", "dist", "api", "transform-messages.js"))
    .find(existsSync);
  assert.ok(adapter);
  const { transformMessages } = await import(pathToFileURL(adapter));
  return transformMessages(convertToLlm(messages), model);
}

test("arbitrary tool-call and mid-batch forks reopen with real Pi ancestry and retain the original bytes", { timeout: 25_000 }, async (t) => {
  const fixture = await localFixture(t);
  const source = prepareHistory(fixture);
  const original = await fs.readFile(source.file);
  const rpc = await fixture.rpc(source.file);
  const events = [];
  rpc.onEvent((event) => events.push(event.type));
  const { runtime, records } = createRuntime(fixture, [rpcBackend(rpc)]);
  const record = records[0];
  const nodes = await runtime.nodes(record);
  assert.equal(nodes.sessionId, source.id);
  assert.ok(nodes.nodes.some((node) => node.id === source.callId && node.role === "assistant" && node.active));
  assert.equal(nodes.nodes.find((node) => node.id === source.userId).messageTimestamp, now);

  const first = await runtime.fork(record, { entryId: source.callId });
  assert.equal(first.cancelled, false);
  assert.notEqual(first.session.id, source.id);
  assert.equal(first.session.parentSessionId, source.id);
  assert.equal(first.session.forkEntryId, source.callId);
  assert.equal((await rpc.getState()).thinkingLevel, "high");
  const firstEntries = await rpc.getEntries();
  assert.equal(firstEntries.leafId, source.callId);
  assert.deepEqual(firstEntries.entries.map((entry) => entry.id), [source.modelId, source.thinkingId, source.userId, source.callId]);
  assert.deepEqual((await rpc.getMessages()).at(-1), source.toolMessage);
  const firstProviderView = await providerView(await rpc.getMessages(), (await rpc.getState()).model);
  const unmatched = firstProviderView.filter((message) => message.role === "toolResult");
  assert.deepEqual(unmatched.map((message) => message.toolCallId), ["tool-one", "tool-two"]);
  assert.ok(unmatched.every((message) => message.isError && message.content[0].text === "No result provided"));
  assert.equal((await rpc.getMessages()).filter((message) => message.role === "toolResult").length, 0);

  const second = await runtime.fork(record, { entryId: source.resultId, sessionId: source.id });
  assert.equal(second.cancelled, false);
  assert.equal(second.session.parentSessionId, source.id);
  const reopened = await fixture.rpc(second.session.path);
  assert.equal((await reopened.getState()).sessionId, second.session.id);
  const secondEntries = await reopened.getEntries();
  assert.equal(secondEntries.leafId, source.resultId);
  assert.deepEqual(secondEntries.entries.map((entry) => entry.id), [source.modelId, source.thinkingId, source.userId, source.callId, source.resultId]);
  assert.deepEqual((await reopened.getMessages()).at(-1), source.result);
  const secondProviderView = await providerView(await reopened.getMessages(), (await reopened.getState()).model);
  assert.deepEqual(secondProviderView.filter((message) => message.role === "toolResult").map(({ toolCallId, isError }) => [toolCallId, isError]), [["tool-one", false], ["tool-two", true]]);
  assert.deepEqual(await fs.readFile(source.file), original);
  assert.ok(!events.includes("agent_start") && !events.includes("tool_execution_start"));
});

test("Pi session selection is single-owner and metadata/search survive an app database reopen", { timeout: 25_000 }, async (t) => {
  const fixture = await localFixture(t);
  const source = prepareHistory(fixture);
  const one = await fixture.rpc();
  const two = await fixture.rpc();
  const { runtime, records } = createRuntime(fixture, [rpcBackend(one), rpcBackend(two)]);

  const selected = await Promise.allSettled(records.map((record) => runtime.switchSession(record, source.id)));
  assert.deepEqual(selected.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  const denied = selected.find((result) => result.status === "rejected");
  assert.match(denied.reason.message, /另一个窗口/);
  const allowed = selected.find((result) => result.status === "fulfilled");
  assert.equal(allowed.value.sessionId, source.id);

  assert.equal((await fixture.catalog.list({ query: "COBALT-RAVEN-72" })).length, 1);
  assert.equal((await fixture.catalog.list())[0].title, "Native Pi title");
  const metadata = await runtime.updateSession(source.id, { title: "Durable branch name", color: "olive", pinned: true, archived: true });
  assert.equal(metadata.title, "Durable branch name");
  assert.deepEqual(await fixture.catalog.list(), []);
  const reopened = fixture.openStore();
  assert.deepEqual(reopened.session(source.id), { title: "Durable branch name", color: "olive", pinned: true, archived: true, parentSessionId: undefined, forkEntryId: undefined, workspaceId: undefined });
  await runtime.updateSession(source.id, { color: null, archived: false });
  assert.equal(reopened.session(source.id).color, undefined);
  await assert.rejects(runtime.updateSession(source.id, { parentSessionId: "unauthorized" }), /无法更改/);
});

test("catalog rejects malformed, duplicate and escaping targets before switching", async (t) => {
  const fixture = await localFixture(t);
  const valid = prepareHistory(fixture);
  const second = path.join(fixture.sessions, "second.jsonl");
  await fs.copyFile(valid.file, second);
  await assert.rejects(fixture.catalog.find(valid.id), /重复的会话 ID/);
  const outside = path.join(fixture.root, "outside");
  await fs.mkdir(outside);
  await fs.copyFile(valid.file, path.join(outside, "foreign.jsonl"));
  const alias = path.join(fixture.sessions, "alias");
  await fs.symlink(outside, alias, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(fixture.catalog.details(path.join(alias, "foreign.jsonl")), /超出 Pi 会话目录/);
  const malformed = path.join(fixture.sessions, "bad.jsonl");
  await fs.writeFile(malformed, "malformed\n");
  await assert.rejects(fixture.catalog.details(malformed), /缺少有效的 Pi 会话头/);
  const repeated = path.join(fixture.sessions, "repeated-header.jsonl");
  const header = (await fs.readFile(valid.file, "utf8")).split("\n")[0];
  await fs.writeFile(repeated, `${header}\n${header}\n`);
  await assert.rejects(fixture.catalog.details(repeated), /重复的 Pi 会话头/);
});

test("a committed fork stays discoverable if switching to it fails", async (t) => {
  const fixture = await localFixture(t);
  const source = prepareHistory(fixture);
  const original = await fs.readFile(source.file);
  const backend = {
    async command(payload) {
      if (payload.type === "get_state") return { sessionId: source.id, sessionFile: source.file };
      throw new Error("resume transport failed");
    },
  };
  const { runtime, records } = createRuntime(fixture, [backend]);
  await assert.rejects(runtime.fork(records[0], { entryId: source.userId }), /resume transport failed/);
  const saved = (await fixture.catalog.list()).find((session) => session.parentSessionId === source.id);
  assert.ok(saved);
  assert.equal(fixture.openStore().session(saved.id).forkEntryId, source.userId);
  assert.deepEqual(await fs.readFile(source.file), original);
  assert.ok(!(await fs.readdir(fixture.sessions)).some((name) => name.endsWith(".tmp")));
});

test("Stop aborts a real Pi shell subtree without an Agent prompt", { timeout: 20_000 }, async (t) => {
  const fixture = await localFixture(t);
  const client = await fixture.rpc();
  const { runtime, records } = createRuntime(fixture, [rpcBackend(client)]);
  const record = records[0];
  const marker = "beichen-stop-verification";
  const command = `node -e "console.log('${marker}:' + process.pid); setTimeout(() => {}, 12000)"`;
  const ready = Promise.withResolvers();
  const unsubscribe = client.onEvent((event) => {
    if (event.type === "bash_execution_update" && event.delta?.includes(marker)) ready.resolve();
  });
  t.after(unsubscribe);
  const execution = runtime.command(record, { type: "bash", command });
  await Promise.race([ready.promise, execution.then(() => { throw new Error("Shell ended before cancellation"); })]);
  assert.deepEqual(await runtime.stop(record), { steering: [], followUp: [] });
  const result = await execution;
  assert.equal(result.cancelled, true);
  const pid = Number(new RegExp(`${marker}:(\\d+)`).exec(result.output)?.[1]);
  assert.ok(Number.isSafeInteger(pid) && pid > 0);
  let exited = false;
  for (let attempt = 0; attempt < 20 && !exited; attempt++) {
    try {
      process.kill(pid, 0);
      await delay(50);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
      exited = true;
    }
  }
  assert.ok(exited, "Pi stopped the Node descendant as well as its owning shell");
  assert.equal((await client.getState()).isStreaming, false);
});

test("prompt preflight serializes steering input and Stop retains drafts and cancels real pending actions", async (t) => {
  const fixture = await localFixture(t);
  const source = prepareHistory(fixture);
  const firstWrite = Promise.withResolvers();
  const acceptFirst = Promise.withResolvers();
  const calls = [];
  const backend = {
    async command(payload) {
      calls.push(payload);
      switch (payload.type) {
        case "get_state": return { sessionId: source.id, sessionFile: source.file };
        case "prompt":
          if (payload.message === "Initial task") {
            firstWrite.resolve();
            return acceptFirst.promise;
          }
          break;
        case "clear_queue": return { steering: ["Change direction"], followUp: ["Check again"] };
      }
    },
    async raw(payload) { calls.push(payload); },
  };
  const { runtime, records, invalidations, opened } = createRuntime(fixture, [backend]);
  const record = records[0];
  const initial = runtime.command(record, { type: "prompt", message: "Initial task" });
  const steering = runtime.command(record, { type: "prompt", message: "Change direction", images: [{ type: "image", data: "YQ==", mimeType: "image/png" }] });
  await firstWrite.promise;
  assert.deepEqual(calls.map(({ type }) => type), ["get_state", "prompt"]);
  assert.equal(runtime.listTasks()[0].state, "queued");
  runtime.observe(record, backend, "pi:event", { type: "agent_start" });
  assert.equal(runtime.listTasks()[0].state, "running");
  runtime.observe(record, backend, "pi:event", { type: "tool_execution_start", toolCallId: "tool-a", toolName: "powershell" });
  assert.equal(runtime.listTasks()[0].activeTool, "powershell");
  acceptFirst.resolve();
  await Promise.all([initial, steering]);
  assert.deepEqual(calls.filter(({ type }) => type === "prompt").map(({ streamingBehavior }) => streamingBehavior), ["steer", "steer"]);
  assert.equal(calls.at(-1).images[0].data, "YQ==");

  runtime.observe(record, backend, "pi:event", { type: "agent_end", willRetry: true });
  assert.equal(runtime.listTasks()[0].state, "running");
  runtime.observe(record, backend, "pi:event", { type: "extension_ui_request", method: "confirm", id: "pending-approval" });
  assert.equal(runtime.listTasks()[0].state, "awaiting_input");
  await runtime.openTask(record, source.id);
  assert.deepEqual(opened, ["focus"]);
  await assert.rejects(runtime.raw(record, { type: "switch_session", sessionPath: source.file }), /可靠响应通道/);

  const stopped = await runtime.stop(record);
  assert.deepEqual(stopped, { steering: ["Change direction"], followUp: ["Check again"] });
  // Approval dialogs are released only after Pi has applied the abort, proven by the reply to a later probe.
  assert.deepEqual(calls.slice(-5).map(({ type }) => type), ["clear_queue", "abort", "abort_bash", "get_state", "extension_ui_response"]);
  assert.deepEqual(calls.at(-1), { type: "extension_ui_response", id: "pending-approval", cancelled: true });
  assert.equal(runtime.listTasks()[0].state, "cancelled");
  assert.equal(fixture.openStore().tasks()[0].state, "cancelled");
  assert.ok(invalidations() >= 5);
});

test("Stop prevents a pending desktop preflight from launching a later turn", async (t) => {
  const fixture = await localFixture(t);
  const pending = Promise.withResolvers();
  const stateRequested = Promise.withResolvers();
  const seen = [];
  let preflight = true;
  const backend = {
    async command(payload) {
      seen.push(payload.type);
      if (payload.type === "get_state" && preflight) {
        preflight = false;
        stateRequested.resolve();
        return pending.promise;
      }
    },
  };
  const { runtime, records } = createRuntime(fixture, [backend]);
  const record = records[0];
  const attempted = runtime.command(record, { type: "prompt", message: "Cancelled before preflight" });
  await stateRequested.promise;
  const stopping = runtime.stop(record);
  assert.equal(runtime.stop(record), stopping);
  await stopping;
  pending.resolve({ sessionId: "before-send" });
  await assert.rejects(attempted, /消息发送已取消/);
  assert.deepEqual(seen, ["get_state", "clear_queue", "abort", "abort_bash", "get_state"]);
  assert.deepEqual(runtime.listTasks(), []);
});

test("Stop fences first and releases host-side tool waits only after Pi has applied its abort", async (t) => {
  const fixture = await localFixture(t);
  const order = [];
  const abortHandled = Promise.withResolvers();
  const idle = Promise.withResolvers();
  const backend = {
    async command({ type }) {
      order.push(type);
      if (type === "clear_queue") return { steering: [], followUp: [] };
      // Real Pi answers "abort" only once the run is idle, which can depend on the host releasing a tool wait.
      if (type === "abort") { abortHandled.resolve(); return idle.promise; }
      if (type === "get_state") { await abortHandled.promise; return { sessionId: "after-abort" }; }
      return undefined;
    },
    async raw(payload) { order.push(payload.type); },
  };
  const { runtime, records } = createRuntime(fixture, [backend], {
    onStopRequested: () => order.push("fence"),
    onStopAborted: () => { order.push("release"); idle.resolve(); },
  });
  await runtime.stop(records[0]);
  assert.deepEqual(order, ["fence", "clear_queue", "abort", "abort_bash", "get_state", "release"]);
});

test("a failing Stop still releases host-side tool waits after replacing the Pi process", async (t) => {
  const fixture = await localFixture(t);
  const order = [];
  const backend = {
    async command({ type }) {
      order.push(type);
      if (type === "clear_queue") throw new Error("native transport closed");
    },
    async stop() { order.push("backend-stop"); },
  };
  const { runtime, records } = createRuntime(fixture, [backend], {
    onStopRequested: () => order.push("fence"),
    onStopAborted: () => order.push("release"),
  });
  await assert.rejects(runtime.stop(records[0]), /native transport closed/);
  assert.deepEqual(order, ["fence", "clear_queue", "backend-stop", "release"]);
});

test("selected workspace references are fenced by the native session and Stop before any prompt write", async (t) => {
  const fixture = await localFixture(t);
  const source = prepareHistory(fixture);
  const verifying = Promise.withResolvers();
  const release = Promise.withResolvers();
  const calls = [];
  const backend = {
    async command({ type }) {
      calls.push(type);
      if (type === "get_state") return { sessionId: source.id, sessionFile: source.file };
      if (type === "clear_queue") return { steering: [], followUp: [] };
      assert(["abort", "abort_bash"].includes(type), "No prompt may reach the native transport");
      return undefined;
    },
  };
  const { runtime, records } = createRuntime(fixture, [backend], {
    async prepareWorkspaceReferences(_record, message) {
      verifying.resolve();
      await release.promise;
      return message;
    },
  });
  const [record] = records;
  const prompt = { type: "prompt", message: "Selected source", workspaceReferences: {
    sessionId: "stale-session", targets: [{ kind: "file", path: "source.ts" }],
  } };
  await assert.rejects(runtime.command(record, prompt), /index_scope_unavailable/);
  const active = runtime.command(record, { ...prompt, workspaceReferences: { ...prompt.workspaceReferences, sessionId: source.id } });
  await verifying.promise;
  await runtime.stop(record);
  release.resolve();
  await assert.rejects(active, /消息发送已取消/);
  assert(!calls.includes("prompt"));
});

test("the prepared Pi packet contains only the explicitly attached PDF page and preserves image blocks", async (t) => {
  const fixture = await localFixture(t);
  const source = prepareHistory(fixture);
  const documents = new DocumentService();
  t.after(() => documents.close());
  const bytes = makePdf();
  await fs.writeFile(path.join(fixture.project, "actual.pdf"), bytes);
  const pdf = await documents.read(fixture.project, { path: "actual.pdf", startPage: 2 });
  const authority = createPdfEvidenceAuthority();
  const scope = { cwd: fixture.project, sessionId: source.id, generation: 0, owner: 41 };
  const page = authority.issue(scope, pdf).pages[0].evidence;
  const image = { type: "image", mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQLFgMAAICAT20//3bAAAAAElFTkSuQmCC" };
  const payload = { type: "prompt", message: "Use the attached page.", images: [image], pdfEvidence: { sessionId: source.id, pages: [page] } };
  const calls = [];
  const backend = { async command(packet, _timeout, beforeWrite) {
    if (packet.type === "get_state") return { sessionId: source.id, sessionFile: source.file };
    beforeWrite();
    calls.push(packet);
  } };
  const { runtime, records: [record] } = createRuntime(fixture, [backend], { preparePdfEvidence: authority.prepare });
  record.window.webContents = { id: scope.owner };
  await assert.rejects(runtime.command(record, { ...payload, pdfEvidence: { ...payload.pdfEvidence, sessionId: "previous-session" } }), /document_scope_unavailable/);
  await assert.rejects(runtime.command(record, { ...payload, images: [image, image, image, image] }), /document_evidence_invalid/);
  await assert.rejects(runtime.command(record, { ...payload, pdfEvidence: { sessionId: source.id, pages: [{ ...page, text: "Forged content" }] } }), /document_evidence_invalid/);
  await assert.rejects(runtime.command(record, { ...payload, pdfEvidence: { sessionId: source.id,
    pages: [authority.issue({ ...scope, generation: 1 }, pdf).pages[0].evidence] } }), /document_evidence_invalid/);
  assert.deepEqual(calls, []);
  await runtime.command(record, payload);
  assert.equal(calls.length, 1);
  const [packet] = calls;
  assert.equal(packet.type, "prompt");
  assert.equal(packet.pdfEvidence, undefined);
  assert.deepEqual(packet.images, [image]);
  assert(packet.message.startsWith(payload.message + "\n\n"));
  assert(!packet.message.includes("Café"));
  assert(!packet.message.includes(page.receipt));
  assert.deepEqual(JSON.parse(packet.message.split("\n").at(-1)), [{ name: "actual.pdf", revision: pdf.revision,
    page: 2, pageCount: 2, text: "中文", truncated: false }]);
  assert.deepEqual(await fs.readFile(path.join(fixture.project, "actual.pdf")), bytes);
});

test("Rewind can restore code only or fork the first null entry to a genuinely empty Pi session", { timeout: 20_000 }, async (t) => {
  const f = await localFixture(t);
  const source = prepareHistory(f);
  const original = await fs.readFile(source.file);
  const target = path.join(f.project, "code.txt");
  await fs.writeFile(target, "original code\n");
  const checkpoint = await f.checkpoints.capture({ cwd: f.project, sessionId: source.id, entryId: null, reason: "prompt", label: "First user turn" });
  await fs.writeFile(target, "edited code\n");
  const rpc = await f.rpc(source.file);
  const { runtime, records } = createRuntime(f, [rpcBackend(rpc)]);
  const record = records[0];
  assert.deepEqual(await runtime.listCheckpoints(record), [checkpoint]);
  const preview = await runtime.previewCheckpoint(record, checkpoint.id);
  const code = await runtime.restoreCheckpoint(record, { id: checkpoint.id, revision: preview.revision, mode: "code" });
  assert.ok(code.undoCheckpointId);
  assert.equal(code.codeRestored, true);
  assert.equal(code.conversationRestored, false);
  assert.equal((await rpc.getState()).sessionId, source.id);
  assert.equal(await fs.readFile(target, "utf8"), "original code\n");

  await fs.writeFile(target, "keep for conversation-only\n");
  const conversation = await runtime.restoreCheckpoint(record, { id: checkpoint.id, mode: "conversation" });
  assert.equal(conversation.conversationRestored, true);
  assert.equal(conversation.codeRestored, false);
  assert.equal(conversation.session.parentSessionId, source.id);
  assert.equal(conversation.session.archived, false);
  assert.notEqual(conversation.session.id, source.id);
  assert.equal((await rpc.getState()).sessionId, conversation.session.id);
  assert.deepEqual(await rpc.getMessages(), []);
  assert.equal(await fs.readFile(target, "utf8"), "keep for conversation-only\n");
  assert.deepEqual(await fs.readFile(source.file), original);
});

test("combined Rewind commits real files and the matching Pi branch", { timeout: 20_000 }, async (t) => {
  const f = await localFixture(t);
  const source = prepareHistory(f);
  const original = await fs.readFile(source.file);
  const target = path.join(f.project, "pair.bin");
  await fs.writeFile(target, Buffer.from([0, 255, 13, 10]));
  const checkpoint = await f.checkpoints.capture({ cwd: f.project, sessionId: source.id, entryId: source.resultId, reason: "tool" });
  await fs.writeFile(target, Buffer.from([0, 8, 7]));
  const rpc = await f.rpc(source.file);
  const { runtime, records } = createRuntime(f, [rpcBackend(rpc)]);
  const preview = await runtime.previewCheckpoint(records[0], checkpoint.id);
  const result = await runtime.restoreCheckpoint(records[0], { id: checkpoint.id, mode: "both", revision: preview.revision });
  assert.equal(result.cancelled, false);
  assert.equal(result.session.forkEntryId, source.resultId);
  assert.equal((await rpc.getState()).sessionId, result.session.id);
  assert.equal((await rpc.getEntries()).leafId, source.resultId);
  assert.deepEqual(await fs.readFile(target), Buffer.from([0, 255, 13, 10]));
  assert.deepEqual(await fs.readFile(source.file), original);
});

test("real Pi rejects a combined Rewind; code rolls back and the original session remains active", { timeout: 20_000 }, async (t) => {
  const f = await localFixture(t);
  const source = prepareHistory(f);
  const original = await fs.readFile(source.file);
  const target = path.join(f.project, "pair.txt");
  await fs.writeFile(target, "before snapshot\r\n");
  const checkpoint = await f.checkpoints.capture({ cwd: f.project, sessionId: source.id, entryId: source.resultId, reason: "tool" });
  await fs.writeFile(target, "independent current bytes\r\n");
  const rpc = await f.rpc(source.file, true);
  const { runtime, records } = createRuntime(f, [rpcBackend(rpc)]);
  const preview = await runtime.previewCheckpoint(records[0], checkpoint.id);
  assert.deepEqual(await runtime.restoreCheckpoint(records[0], { id: checkpoint.id, mode: "both", revision: preview.revision }), {
    checkpointId: checkpoint.id, codeRestored: false, conversationRestored: false, cancelled: true,
  });
  assert.equal((await rpc.getState()).sessionId, source.id);
  assert.equal(await fs.readFile(target, "utf8"), "independent current bytes\r\n");
  assert.deepEqual(await fs.readFile(source.file), original);
  assert.deepEqual((await f.catalog.list()).map(({ id }) => id), [source.id]);
  const recovery = (await f.catalog.list({ includeArchived: true })).find((session) => session.parentSessionId === source.id);
  assert.equal(recovery.archived, true);
});

test("summary boundary validates later conversation content, branch ancestry and native parent semantics", async (t) => {
  const fixture = await localFixture(t);
  const source = prepareHistory(fixture);
  const native = await fixture.rpc(source.file);
  const timeline = await native.getEntries();
  const boundary = summaryBoundary(timeline, source.userId);
  assert.equal(boundary.summaryParentId, source.thinkingId);
  assert.equal(boundary.leafId, timeline.leafId);
  assert.throws(() => summaryBoundary(timeline, source.tailId), /没有可摘要/);
  assert.throws(() => summaryBoundary(timeline, null), /已有会话节点/);
  assert.throws(() => summaryBoundary(timeline, "another-branch"), /不在当前 Pi 会话分支/);
  assert.throws(() => verifySummaryEntry({ id: "wrong", type: "branch_summary", summary: "Fixture text" }, boundary,
    { fromId: timeline.leafId, summaryEntryId: "expected" }), /未保存匹配/);
});

test("native summary without the selected provider keeps its recovery copy archived and preserves the source", { timeout: 20_000 }, async (t) => {
  const f = await localFixture(t);
  const source = prepareHistory(f);
  const original = await fs.readFile(source.file);
  const native = await f.rpc(source.file);
  const deniedAgent = path.join(f.root, "no-auth");
  await fs.mkdir(deniedAgent);
  const modelRuntime = await ModelRuntime.create({ agentDir: deniedAgent, allowModelNetwork: false });
  assert.equal(modelRuntime.hasConfiguredAuth("workbench-fixture"), false);
  const checkpoint = await f.checkpoints.capture({ cwd: f.project, sessionId: source.id, entryId: source.userId, reason: "prompt" });
  const runner = createRuntime(f, [rpcBackend(native)], {
    runBranchSummary: (input) => runNativeBranchSummary({ ...input, agentDir: deniedAgent, modelRuntime }),
  });
  const { runtime, records } = runner;
  assert.equal(await runtime.checkpointSummaryAvailable(records[0]), true);
  await assert.rejects(runtime.summarizeCheckpoint(records[0], checkpoint.id), /Unknown provider|API key|credentials|authentication/i);
  assert.equal((await native.getState()).sessionId, source.id);
  assert.deepEqual(await fs.readFile(source.file), original);
  assert.deepEqual((await f.catalog.list()).map(({ id }) => id), [source.id]);
  const recovery = (await f.catalog.list({ includeArchived: true })).find((entry) => entry.parentSessionId === source.id);
  assert.ok(recovery.archived);
  assert.equal((await f.catalog.readFork(recovery, source.tailId)).branch.at(-1).id, source.tailId);
});

test("an unselected model cannot create or publish a summary candidate", async (t) => {
  const f = await localFixture(t);
  const source = prepareHistory(f);
  const native = await f.rpc(source.file);
  const original = await fs.readFile(source.file);
  const adapter = rpcBackend(native);
  const command = adapter.command.bind(adapter);
  adapter.command = async (payload) => {
    const result = await command(payload);
    return payload.type === "get_state" ? { ...result, model: undefined } : result;
  };
  const { runtime, records } = createRuntime(f, [adapter], { runBranchSummary: () => { throw new Error("Unexpected summary"); } });
  assert.equal(await runtime.checkpointSummaryAvailable(records[0]), false);
  await assert.rejects(runtime.summarizeCheckpoint(records[0], "provided-checkpoint"), /请选择可用于摘要的模型/);
  assert.deepEqual((await f.catalog.list({ includeArchived: true })).map(({ id }) => id), [source.id]);
  assert.deepEqual(await fs.readFile(source.file), original);
});

test("explicit cancellation of an in-flight summary keeps the source active and recovery file archived", { timeout: 20_000 }, async (t) => {
  const f = await localFixture(t);
  const source = prepareHistory(f);
  const original = await fs.readFile(source.file);
  const native = await f.rpc(source.file);
  const checkpoint = await f.checkpoints.capture({ cwd: f.project, sessionId: source.id, entryId: source.resultId, reason: "tool" });
  const prepared = Promise.withResolvers();
  const { runtime, records } = createRuntime(f, [rpcBackend(native)], {
    runBranchSummary: ({ candidate, signal }) => new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve({ cancelled: true }), { once: true });
      prepared.resolve(candidate);
    }),
  });
  const operation = runtime.summarizeCheckpoint(records[0], checkpoint.id);
  const candidate = await prepared.promise;
  assert.equal(candidate.archived, true);
  assert.equal(runtime.cancelCheckpointSummary(records[0]), true);
  assert.deepEqual(await operation, { checkpointId: checkpoint.id, cancelled: true });
  assert.equal(runtime.cancelCheckpointSummary(records[0]), false);
  assert.equal((await native.getState()).sessionId, source.id);
  assert.deepEqual(await fs.readFile(source.file), original);
  assert.deepEqual((await f.catalog.list()).map(({ id }) => id), [source.id]);
  assert.ok((await f.catalog.find(candidate.id)).archived);
});
