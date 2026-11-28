import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { createOperatorBroker } from "../electron/operator-tools/broker.cjs";
import { WorkbenchRuntime } from "../electron/workbench/runtime.cjs";

// A real Pi RPC child runs an Agent turn against a scripted loopback model that calls AskUserQuestion.
// Stop arrives while the question is open. No further model request may follow, which requires the host
// to release the question only after Pi has applied its abort.
const extension = fileURLToPath(new URL("../resources/pi-extensions/operator-tools.ts", import.meta.url));
const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js");

function sse(response, chunks) {
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "close" });
  for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  response.end("data: [DONE]\n\n");
}

async function until(read, message, timeout = 15_000) {
  const ends = Date.now() + timeout;
  while (Date.now() < ends) {
    const value = await read();
    if (value) return value;
    await delay(20);
  }
  throw new Error(message);
}

for (const round of [1, 2, 3]) {
  test(`Stop during an open AskUserQuestion issues no further model request (round ${round})`, { timeout: 45_000 }, async (t) => {
    const parent = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(parent, "beichen-operator-stop-race-"));
    const project = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const sessions = path.join(agentDir, "sessions");
    await Promise.all([fs.mkdir(project), fs.mkdir(sessions, { recursive: true })]);
    const requests = [];
    const server = http.createServer((request, response) => {
      const parts = [];
      request.on("data", (chunk) => parts.push(chunk));
      request.on("end", () => {
        requests.push({ at: performance.now(), url: request.url });
        if (requests.length === 1) {
          const args = JSON.stringify({ questions: [{ id: "path", kind: "single", header: "Path", question: "Which path?",
            options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] });
          sse(response, [
            { id: "r1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [
              { index: 0, id: "call_stop_race", type: "function", function: { name: "AskUserQuestion", arguments: args } }] }, finish_reason: null }] },
            { id: "r1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
          ]);
        } else {
          sse(response, [{ id: "r2", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "continued after stop" }, finish_reason: "stop" }] }]);
        }
      });
    });
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { "race-fixture": {
      api: "openai-completions", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "offline-fixture",
      models: [{ id: "race-model", name: "Race fixture", input: ["text"], reasoning: false, contextWindow: 16384, maxTokens: 1024,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    } } }));

    const broker = createOperatorBroker({ stateDir: path.join(root, "app", "operator") });
    await broker.start();
    let scope;
    const binding = broker.bind({ resolveScope: () => scope });
    const client = new RpcClient({ cliPath, cwd: project, provider: "race-fixture", model: "race-model",
      args: ["--no-context-files", "--no-skills", "--no-extensions", "--no-prompt-templates", "--session-dir", sessions,
        "--extension", extension, "--tools", "AskUserQuestion,TodoWrite"],
      env: { ...process.env, ...binding.environment, PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: sessions } });
    t.after(async () => {
      await client.stop().catch(() => undefined);
      await broker.dispose();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      assert.equal(path.dirname(await fs.realpath(root)), parent);
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });
    await client.start();
    const state = await client.getState();
    scope = { sessionId: state.sessionId, cwd: project, taskId: null };

    const backend = {
      async command({ type }) {
        switch (type) {
          // A slower control round trip widens the window in which a released tool result could start another turn.
          case "clear_queue": await delay(60); return client.clearQueue();
          case "abort": return client.abort();
          case "abort_bash": return client.abortBash();
          case "get_state": return client.getState();
          default: throw new Error(`unexpected ${type}`);
        }
      },
      async raw() {},
      async stop() { await client.stop(); },
    };
    const record = { backend, config: { cwd: project, surface: "codex", routeTier: "full" }, window: { isDestroyed: () => false } };
    const runtime = new WorkbenchRuntime({ store: { putTask() {} }, catalog: {}, getWindows: () => [record], ensureBackend: (r) => r.backend,
      invalidateTasks() {}, onStopRequested: () => binding.fence("stop"), onStopAborted: () => binding.cancel("stop") });

    await client.prompt("Ask me which path to take.");
    const card = await until(() => broker.view(scope).pending, "the model's AskUserQuestion never opened");
    assert.equal(requests.length, 1);
    const stopAt = performance.now();
    await runtime.stop(record);
    await until(async () => !(await client.getState()).isStreaming, "Pi never became idle after Stop");
    await delay(750);
    assert.equal(requests.length, 1, `model requests after Stop: ${JSON.stringify(requests.map(({ at }) => Math.round(at - stopAt)))}`);
    const closed = broker.view(scope).latest.find(({ id }) => id === card.id);
    assert.equal(closed.status, "cancelled");
    assert.equal(closed.cause, "stop");
    assert.equal(broker.view(scope).pending, undefined);
    // The same child accepts the next ordinary operator request after Stop completes.
    const reply = await (await import("../electron/operator-tools/client.cjs")).createOperatorClient({
      endpoint: binding.environment.BEICHEN_OPERATOR_SOCKET, auth: binding.environment.BEICHEN_OPERATOR_AUTH,
    }).request("todo", { sessionId: scope.sessionId, cwd: project }, { requestId: "after-stop", items: [] });
    assert.equal(reply.revision, 1);
  });
}

test("an answered AskUserQuestion returns structured choices to the same Agent turn's next model request", { timeout: 45_000 }, async (t) => {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-operator-answer-turn-"));
  const project = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessions = path.join(agentDir, "sessions");
  await Promise.all([fs.mkdir(project), fs.mkdir(sessions, { recursive: true })]);
  const bodies = [];
  const server = http.createServer((request, response) => {
    const parts = [];
    request.on("data", (chunk) => parts.push(chunk));
    request.on("end", () => {
      bodies.push(JSON.parse(Buffer.concat(parts).toString("utf8")));
      if (bodies.length === 1) {
        const args = JSON.stringify({ questions: [
          { id: "path", kind: "single", header: "Path", question: "Which path?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
          { id: "checks", kind: "multi", header: "Checks", question: "Which checks?", minimum: 1, maximum: 2,
            options: [{ id: "unit", label: "Unit" }, { id: "desktop", label: "Desktop" }, { id: "package", label: "Package" }] },
        ] });
        sse(response, [
          { id: "q", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [
            { index: 0, id: "call_answer|fc_turn", type: "function", function: { name: "AskUserQuestion", arguments: args } }] }, finish_reason: null }] },
          { id: "q", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        ]);
      } else {
        sse(response, [{ id: "a", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "Proceeding with B." }, finish_reason: "stop" }] }]);
      }
    });
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { "answer-fixture": {
    api: "openai-completions", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "offline-fixture",
    models: [{ id: "answer-model", name: "Answer fixture", input: ["text"], reasoning: false, contextWindow: 16384, maxTokens: 1024,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  } } }));
  const broker = createOperatorBroker({ stateDir: path.join(root, "app", "operator") });
  await broker.start();
  let scope;
  const binding = broker.bind({ resolveScope: () => scope });
  const client = new RpcClient({ cliPath, cwd: project, provider: "answer-fixture", model: "answer-model",
    args: ["--no-context-files", "--no-skills", "--no-extensions", "--no-prompt-templates", "--session-dir", sessions,
      "--extension", extension, "--tools", "AskUserQuestion,TodoWrite"],
    env: { ...process.env, ...binding.environment, PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: sessions } });
  t.after(async () => {
    await client.stop().catch(() => undefined);
    await broker.dispose();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await client.start();
  scope = { sessionId: (await client.getState()).sessionId, cwd: project, taskId: null };
  await client.prompt("Ask which path and checks to use.");
  const card = await until(() => broker.view(scope).pending, "the model's AskUserQuestion never opened");
  assert.deepEqual(card.questions.map(({ kind }) => kind), ["single", "multi"]);
  await broker.answer(scope, { id: card.id, responses: [{ id: "checks", choices: ["package", "unit"] }, { id: "path", choices: ["b"] }] });
  await until(() => bodies.length === 2, "the answered turn did not continue");
  await until(async () => !(await client.getState()).isStreaming, "the turn did not finish");
  const toolMessage = bodies[1].messages.find(({ role }) => role === "tool");
  assert.ok(toolMessage, JSON.stringify(bodies[1].messages.map(({ role }) => role)));
  const returned = JSON.parse(typeof toolMessage.content === "string" ? toolMessage.content : toolMessage.content.map(({ text }) => text).join(""));
  assert.deepEqual(returned, { id: card.id, status: "answered", responses: [{ id: "path", choices: ["b"] }, { id: "checks", choices: ["unit", "package"] }] });
  assert.equal(bodies.length, 2);
});
