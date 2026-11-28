import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createOperatorBroker } from "../electron/operator-tools/broker.cjs";
import { createOperatorClient } from "../electron/operator-tools/client.cjs";
import { registerOperatorIpc } from "../electron/operator-tools/ipc.cjs";

const extensionPath = fileURLToPath(new URL("../resources/pi-extensions/operator-tools.ts", import.meta.url));
const clientPath = fileURLToPath(new URL("../electron/operator-tools/client.cjs", import.meta.url));
const exec = promisify(execFile);
const questions = [
  { id: "approach", kind: "single", header: "Approach", question: "Which approach?", options: [{ id: "keep", label: "Keep" }, { id: "move", label: "Move" }] },
  { id: "checks", kind: "multi", header: "Verification", question: "Which checks?", minimum: 2, maximum: 2, allowOther: true,
    options: [{ id: "runtime", label: "Runtime" }, { id: "layout", label: "Layout", description: "Narrow and wide" }] },
  { id: "detail", kind: "text", header: "Detail", question: "Which edge should we cover?" },
];
const submitted = [
  { id: "detail", text: "  实际输入\n下一行  ", choices: [] },
  { id: "checks", choices: ["layout"], text: "Keyboard" },
  { id: "approach", choices: ["keep"] },
];
const expected = [submitted[2], submitted[1], submitted[0]];

async function until(operation, message) {
  const ends = Date.now() + 8_000;
  do {
    const result = await operation();
    if (result) return result;
    await delay(15);
  } while (Date.now() < ends);
  throw new Error(message);
}

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-operator-fixture-"));
  const cwd = path.join(root, "checkout");
  const stateDir = path.join(root, "appState", "operator");
  await fs.mkdir(cwd);
  const events = [];
  const instances = [];
  const manager = SessionManager.inMemory(cwd);
  const scope = { cwd, sessionId: manager.getSessionId(), taskId: "native-task-42" };
  async function server() {
    const broker = createOperatorBroker({ stateDir, notify: (event) => events.push(event) });
    instances.push(broker);
    await broker.start();
    return broker;
  }
  t.after(async () => {
    await Promise.allSettled(instances.map((broker) => broker.dispose()));
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const broker = await server();
  const binding = broker.bind({ resolveScope: () => scope });
  return { root, scope, manager, broker, binding, events, server };
}

const newClient = ({ environment }) => createOperatorClient({ endpoint: environment.BEICHEN_OPERATOR_SOCKET, auth: environment.BEICHEN_OPERATOR_AUTH });

async function bootOffline(t, f) {
  const agentDir = path.join(f.root, "agent");
  await fs.mkdir(agentDir);
  for (const [key, value] of Object.entries(f.binding.environment)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const settingsManager = SettingsManager.inMemory();
  const resources = new DefaultResourceLoader({ cwd: f.scope.cwd, agentDir, settingsManager, noExtensions: true,
    additionalExtensionPaths: [extensionPath], noSkills: true, noPromptTemplates: true, noContextFiles: true });
  await resources.reload();
  const { session } = await createAgentSession({ cwd: f.scope.cwd, agentDir, resourceLoader: resources,
    sessionManager: f.manager, settingsManager, tools: ["AskUserQuestion", "TodoWrite"] });
  const runner = session.extensionRunner;
  await session.bindExtensions({ mode: "rpc" });
  return { runner, session };
}

test("real Pi tool registrations round-trip typed and selected answers and retain the scoped checklist after reopen", async (t) => {
  const f = await fixture(t);
  const { broker, scope } = f;
  const { runner, session } = await bootOffline(t, f);
  assert.ok(runner.getRegisteredCommands().some(({ name }) => name === "beichen-workbench-operator"));
  assert.ok(session.getActiveToolNames().includes("AskUserQuestion"));
  assert.ok(session.getActiveToolNames().includes("TodoWrite"));
  const ask = runner.getToolDefinition("AskUserQuestion");
  const todo = runner.getToolDefinition("TodoWrite");
  const context = runner.createContext();
  let resolved = false;
  const asker = ask.execute("disposable-question-123", { questions }, new AbortController().signal, undefined, context)
    .then((result) => { resolved = true; return result; });
  const card = await until(() => broker.view(scope).pending, "question never opened");
  assert.equal(resolved, false);
  const foreign = { ...scope, taskId: "other-native-task" };
  assert.equal(broker.view(foreign).pending, undefined);
  await assert.rejects(broker.answer(foreign, { id: card.id, responses: submitted }), { code: "operator_question_closed" });
  await assert.rejects(broker.answer(scope, { id: card.id, responses: [...submitted.slice(0, 2), { id: "approach", choices: ["unknown"] }] }),
    { code: "operator_answer_invalid" });
  assert.equal(broker.view(scope).pending.id, card.id);
  await broker.answer(scope, { id: card.id, responses: submitted });
  const { content, details } = await asker;
  assert.deepEqual(JSON.parse(content[0].text), { id: card.id, status: "answered", responses: expected });
  assert.deepEqual(details.responses, expected);
  await assert.rejects(broker.answer(scope, { id: card.id, responses: submitted }), { code: "operator_question_closed" });
  assert.deepEqual(f.events.slice(0, 2).map(({ type }) => type), ["question-open", "question-closed"]);

  const items = [{ content: "Verify package layout", status: "pending" }, { id: "restore", content: "Restore selected files", status: "in_progress", activeForm: "Restoring" }];
  const a = await todo.execute("todo-a", { todos: items, expectedRevision: 0 }, undefined, undefined, context);
  assert.equal(a.details.revision, 1);
  assert.equal(a.details.items[1].activeForm, "Restoring");
  const done = [{ ...items[0], status: "completed" }, items[1]];
  const b = await todo.execute("todo-b", { todos: done, expectedRevision: 1 }, undefined, undefined, context);
  assert.equal(b.details.revision, 2);
  assert.equal(a.details.items[0].id, b.details.items[0].id);
  const replay = await todo.execute("todo-a", { todos: items, expectedRevision: 0 }, undefined, undefined, context);
  assert.deepEqual(replay.details, a.details);
  await assert.rejects(todo.execute("todo-c", { todos: [], expectedRevision: 1 }, undefined, undefined, context), { code: "operator_todos_revision_changed" });
  assert.deepEqual(broker.view(foreign).checklist.items, []);
  await broker.dispose();
  const reopened = await f.server();
  assert.deepEqual(reopened.view(scope).checklist, b.details);
  assert.deepEqual(reopened.view(scope).latest[0].responses, expected);
  assert.deepEqual(reopened.view({ ...scope, cwd: path.dirname(scope.cwd) }).latest, []);
});

test("the actual Pi /grill-me command asks for a real topic, stores it, and prepares the same decision mode without provider calls", async (t) => {
  const f = await fixture(t);
  const { runner } = await bootOffline(t, f);
  const entry = runner.getCommand("grill-me");
  assert.equal(entry.invocationName, "grill-me");
  const start = entry.handler("", runner.createCommandContext());
  const pending = await until(() => f.broker.view(f.scope).pending, "grill topic not requested");
  assert.equal(pending.source, "grill");
  const topic = "Archive the staged changes";
  await f.broker.answer(f.scope, { id: pending.id, responses: [{ id: "topic", text: topic, choices: [] }] });
  await start;
  assert.deepEqual(f.broker.view(f.scope).interview, { enabled: true, topic });
  const system = await runner.emitBeforeAgentStart("Offline test only", undefined, "Original system prompt", { cwd: f.scope.cwd });
  assert.match(system.systemPrompt, /Archive the staged changes/);
  assert.match(system.systemPrompt, /AskUserQuestion.*TodoWrite/s);
  await entry.handler("off", runner.createCommandContext());
  assert.deepEqual(f.broker.view(f.scope).interview, { enabled: false });
  assert.equal(await runner.emitBeforeAgentStart("Offline follow-up", undefined, "Original", { cwd: f.scope.cwd }), undefined);
});

test("bound native transport denies foreign requests, handles timeout/cancel and blocks a late ask after Stop", async (t) => {
  const f = await fixture(t);
  const client = newClient(f.binding);
  const { broker, scope } = f;
  const request = (requestId, timeoutSeconds) => ({ requestId, questions: [questions[0]], timeoutSeconds });
  const wrong = createOperatorClient({ endpoint: f.binding.environment.BEICHEN_OPERATOR_SOCKET, auth: "0".repeat(64) });
  await assert.rejects(wrong.request("ask", scope, request("wrong-token")), { code: "operator_unauthorized" });
  await assert.rejects(client.request("ask", { ...scope, sessionId: "wrong-native-session" }, request("wrong-session")), { code: "operator_scope_unavailable" });
  assert.equal(broker.view(scope).latest.length, 0);

  const timed = await client.request("ask", scope, request("expire-one", 1));
  assert.deepEqual({ status: timed.status, cause: timed.cause }, { status: "timed_out", cause: "timeout" });
  const one = client.request("ask", scope, request("cancel-one"));
  const first = await until(() => broker.view(scope).pending, "cancelled question not presented");
  await broker.cancel(scope, { id: first.id });
  assert.deepEqual(await one, { id: first.id, status: "cancelled", cause: "operator" });

  const childProbe = `const {createOperatorClient}=require(${JSON.stringify(clientPath)});const client=createOperatorClient({endpoint:process.env.BEICHEN_OPERATOR_SOCKET,auth:process.env.BEICHEN_OPERATOR_AUTH});
    client.request('ask',${JSON.stringify(scope)},${JSON.stringify(request("real-node-child"))}).then((result)=>console.log(JSON.stringify(result)),()=>process.exit(3));`;
  const file = path.join(f.root, "child.cjs");
  await fs.writeFile(file, childProbe);
  const child = exec(process.execPath, [file], { env: { ...process.env, ...f.binding.environment }, windowsHide: true });
  const fromChild = await until(() => broker.view(scope).pending, "actual child question not presented");
  assert.equal(broker.cancelScope(scope, "stop"), 1);
  assert.deepEqual(JSON.parse((await child).stdout), { id: fromChild.id, status: "cancelled", cause: "stop" });

  const stop = new AbortController();
  const native = assert.rejects(client.request("ask", scope, request("native-abort"), stop.signal), { code: "operator_request_aborted" });
  const aborted = await until(() => broker.view(scope).pending, "aborted question not presented");
  stop.abort();
  await native;
  assert.equal((await until(() => broker.view(scope).latest.find((entry) => entry.id === aborted.id), "abort not durable")).cause, "disconnect");

  const reached = Promise.withResolvers();
  const release = Promise.withResolvers();
  const stalled = broker.bind({ async resolveScope() { reached.resolve(); await release.promise; return scope; } });
  const late = assert.rejects(newClient(stalled).request("ask", scope, request("late-after-stop")), { code: "operator_scope_unavailable" });
  const other = { ...scope, taskId: "another-authoritative-task" };
  const otherReached = Promise.withResolvers();
  const otherBinding = broker.bind({ async resolveScope() { otherReached.resolve(); await release.promise; return other; } });
  const keep = newClient(otherBinding).request("ask", scope, request("other-task-remains"));
  await reached.promise;
  await otherReached.promise;
  broker.cancelScope(scope, "stop");
  release.resolve();
  await late;
  assert.equal(broker.view(scope).pending, undefined);
  assert.ok(!broker.view(scope).latest.some(({ requestId }) => requestId === "late-after-stop"));
  const unrelated = await until(() => broker.view(other).pending, "another task was incorrectly cancelled");
  await broker.cancel(other, { id: unrelated.id });
  assert.equal((await keep).cause, "operator");
});

test("renderer IPC can only answer the authenticated current scope and cannot issue a new tool call", async (t) => {
  const f = await fixture(t);
  const handlers = new Map();
  const original = { ...f.scope };
  let selected = original;
  let changeAfter = 0;
  let reads = 0;
  const dispose = registerOperatorIpc({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: (name) => handlers.delete(name) }, broker: f.broker,
    recordForEvent: ({ owner }) => ({ owner }), canAccess: (record) => record.owner === 42,
    scopeForRecord() { return ++reads === changeAfter ? { ...selected, taskId: "switch-during-action" } : selected; },
  });
  const ask = newClient(f.binding).request("ask", original, { requestId: "ui-tool-call", questions: [questions[0]] });
  const pending = await until(() => f.broker.view(original).pending, "UI question not presented");
  const request = { id: pending.id, responses: [{ id: "approach", choices: ["move"] }] };
  const invoke = (name, input, owner = 42) => handlers.get(`operator:${name}`)({ owner }, input);
  assert.deepEqual([...handlers.keys()], ["operator:view", "operator:answer", "operator:cancel"]);
  await assert.rejects(invoke("view", undefined, 50), { code: "operator_scope_unavailable" });
  await assert.rejects(invoke("answer", { ...request, cwd: original.cwd }), { code: "operator_invalid" });
  selected = { ...original, taskId: "different-active-task" };
  assert.equal((await invoke("view")).pending, undefined);
  await assert.rejects(invoke("answer", request), { code: "operator_question_closed" });
  selected = original;
  changeAfter = reads + 2;
  await assert.rejects(invoke("answer", request), { code: "operator_scope_unavailable" });
  assert.equal((await invoke("view")).pending.id, pending.id);
  await invoke("answer", request);
  assert.deepEqual((await ask).responses, request.responses);
  dispose();
  assert.equal(handlers.size, 0);
});

test("renderer IPC rejects delayed replies after an A to B to A scope or native child replacement", async () => {
  const handlers = new Map();
  const scope = { sessionId: "native-session", taskId: "native-task", cwd: path.resolve(os.tmpdir(), "canonical-root") };
  let binding = { backend: {}, child: {}, generation: 7, key: "A" };
  let finishView;
  const broker = {
    view: () => new Promise((resolve) => { finishView = () => resolve({ pending: { id: "secret" } }); }),
    answer: async () => ({ accepted: true }), cancel: async () => ({ cancelled: true }),
  };
  registerOperatorIpc({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: (name) => handlers.delete(name) },
    broker, recordForEvent: () => ({}), canAccess: () => true,
    scopeForRecord: async () => ({ scope, ...binding }),
    assertCurrent: async (_record, initial) => binding.backend === initial.backend && binding.child === initial.child &&
      binding.generation === initial.generation && binding.key === initial.key,
  });
  const invoke = handlers.get("operator:view")({});
  await until(() => finishView, "view did not reach delayed broker");
  // Return to the same visible scope after A -> B -> A and a child restart.
  // Tuple-only validation would incorrectly release the stale response.
  binding = { ...binding, key: "B" };
  binding = { ...binding, generation: 9, child: {}, key: "A" };
  finishView();
  await assert.rejects(invoke, { code: "operator_scope_unavailable" });
});

test("provider tool-call IDs outside the host identifier grammar still open, answer and replay idempotently", async (t) => {
  const f = await fixture(t);
  const { runner } = await bootOffline(t, f);
  const ask = runner.getToolDefinition("AskUserQuestion");
  const todo = runner.getToolDefinition("TodoWrite");
  const context = runner.createContext();
  // OpenAI Responses joins call and item IDs with "|"; other providers may send an empty ID.
  const responsesId = "call_9Xr2kQ|fc_0a1b2c3d4e5f";
  const asker = ask.execute(responsesId, { questions: questions.slice(0, 1) }, new AbortController().signal, undefined, context);
  const card = await until(() => f.broker.view(f.scope).pending, "question with a Responses tool-call ID never opened");
  await f.broker.answer(f.scope, { id: card.id, responses: [{ id: "approach", choices: ["move"] }] });
  assert.equal((await asker).details.status, "answered");
  const first = await todo.execute(responsesId, { todos: [{ content: "Keep provider IDs", status: "pending" }], expectedRevision: 0 }, undefined, undefined, context);
  const replay = await todo.execute(responsesId, { todos: [{ content: "Keep provider IDs", status: "pending" }], expectedRevision: 0 }, undefined, undefined, context);
  assert.deepEqual(replay.details, first.details);
  const empty = await todo.execute("", { todos: [{ content: "Empty ID update", status: "completed" }], expectedRevision: 1 }, undefined, undefined, context);
  assert.equal(empty.details.revision, 2);
});

test("a Pi child spawned through a junction path is accepted for the canonical checkout and nothing else", { skip: process.platform !== "win32" }, async (t) => {
  const f = await fixture(t);
  const alias = path.join(f.root, "checkout-alias");
  await fs.symlink(f.scope.cwd, alias, "junction");
  const agentDir = path.join(f.root, "agent");
  await fs.mkdir(agentDir);
  for (const [key, value] of Object.entries(f.binding.environment)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const settingsManager = SettingsManager.inMemory();
  const resources = new DefaultResourceLoader({ cwd: alias, agentDir, settingsManager, noExtensions: true,
    additionalExtensionPaths: [extensionPath], noSkills: true, noPromptTemplates: true, noContextFiles: true });
  await resources.reload();
  const { session } = await createAgentSession({ cwd: alias, agentDir, resourceLoader: resources,
    sessionManager: f.manager, settingsManager, tools: ["AskUserQuestion", "TodoWrite"] });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: "rpc" });
  const runner = session.extensionRunner;
  const context = runner.createContext();
  assert.equal(context.cwd, alias);
  const written = await runner.getToolDefinition("TodoWrite").execute("junction-todo", { todos: [{ content: "Canonical scope", status: "in_progress" }] }, undefined, undefined, context);
  assert.equal(written.details.revision, 1);
  assert.equal(f.broker.view(f.scope).checklist.revision, 1);
  const client = newClient(f.binding);
  await assert.rejects(client.request("todo", { sessionId: f.scope.sessionId, cwd: f.root }, { requestId: "outer", items: [] }), { code: "operator_scope_unavailable" });
});

test("the largest schema-valid multibyte question and checklist fit the bounded transport", async (t) => {
  const f = await fixture(t);
  const { runner } = await bootOffline(t, f);
  const context = runner.createContext();
  const wide = (count, seed) => (seed + "检".repeat(count)).slice(0, count);
  const big = Array.from({ length: 4 }, (_, q) => ({ id: `q${q}`, kind: "multi", header: wide(80, `H${q}`), question: wide(900, `Q${q}`),
    options: Array.from({ length: 8 }, (_, o) => ({ id: `o${o}`, label: wide(120, `L${o}`), description: wide(320, `D${o}`) })) }));
  const asker = runner.getToolDefinition("AskUserQuestion").execute("big-question", { questions: big }, new AbortController().signal, undefined, context);
  const card = await until(() => f.broker.view(f.scope).pending, "large multibyte question never opened");
  assert.equal(card.questions.length, 4);
  await f.broker.answer(f.scope, { id: card.id, responses: big.map(({ id }) => ({ id, choices: ["o0", "o7"] })) });
  assert.equal((await asker).details.status, "answered");
  const items = Array.from({ length: 48 }, (_, index) => ({ id: `s${index}`, content: wide(240, `C${index}`), status: "pending", activeForm: wide(160, `A${index}`) }));
  const written = await runner.getToolDefinition("TodoWrite").execute("big-todo", { todos: items }, undefined, undefined, context);
  assert.equal(written.details.items.length, 48);
});

test("a pending row without a live waiter is hidden and closed instead of blocking the scope", async (t) => {
  const f = await fixture(t);
  const first = newClient(f.binding);
  const claim = { sessionId: f.scope.sessionId, cwd: f.scope.cwd };
  const abandoned = first.request("ask", claim, { requestId: "abandoned", questions: questions.slice(0, 1) }, undefined, 30_000).catch((error) => error);
  const card = await until(() => f.broker.view(f.scope).pending, "first question never opened");
  // A second broker on the same database models a restarted app whose previous PID still looks alive.
  const restarted = await f.server();
  assert.equal(restarted.view(f.scope).pending, undefined);
  const binding = restarted.bind({ resolveScope: () => f.scope });
  const asked = newClient(binding).request("ask", claim, { requestId: "after-restart", questions: questions.slice(0, 1) }, undefined, 30_000);
  const fresh = await until(() => restarted.view(f.scope).pending, "the orphaned row blocked a new question");
  assert.notEqual(fresh.id, card.id);
  assert.equal(restarted.view(f.scope).latest.find(({ id }) => id === card.id)?.status, "interrupted");
  await restarted.answer(f.scope, { id: fresh.id, responses: [{ id: "approach", choices: ["keep"] }] });
  assert.equal((await asked).status, "answered");
  await f.broker.dispose();
  await abandoned;
});
