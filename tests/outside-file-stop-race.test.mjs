import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { createEscalationService } from "../electron/escalations/service.cjs";
import { startOutsideFileEndpoint } from "../electron/escalations/broker.cjs";
import { sha } from "../electron/escalations/scope.cjs";
import { WorkbenchRuntime } from "../electron/workbench/runtime.cjs";

// A real Pi RPC child runs an Agent turn against a scripted loopback model that asks the desktop broker
// to replace a file outside the Worktree. Stop arrives while the approval card is open, and an approval
// click lands after the Stop request but before Pi has applied its abort. The click must authorize
// nothing, the file must keep its bytes, and no further model request may follow Stop.
const exec = promisify(execFile);
const windowsX64 = process.platform === "win32" && process.arch === "x64";
const extension = fileURLToPath(new URL("../resources/pi-extensions/outside-files.ts", import.meta.url));
const buildHelper = fileURLToPath(new URL("../electron/escalations/build-replace-helper.ps1", import.meta.url));
const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js");
const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const ORIGINAL = Buffer.from("outside fixture before stop\r\n");
const REPLACEMENT = "replacement that must not land\r\n";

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

async function buildNativeHelper(output) {
  await exec(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", buildHelper, "-OutputPath", output],
    { windowsHide: true });
  return output;
}

async function fixture(t, prefix) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, prefix));
  const project = path.join(root, "project");
  const outside = path.join(root, "outside files");
  const agentDir = path.join(root, "agent");
  const sessions = path.join(agentDir, "sessions");
  await Promise.all([fs.mkdir(project), fs.mkdir(outside), fs.mkdir(sessions, { recursive: true })]);
  const target = path.join(outside, "notes.txt");
  await fs.writeFile(target, ORIGINAL);
  const nativeHelper = await buildNativeHelper(path.join(root, "native", "beichen-approved-file.exe"));

  const requests = [];
  const server = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      requests.push({ at: performance.now() });
      if (requests.length === 1) {
        const args = JSON.stringify({ action: "update", path: target, content: REPLACEMENT, expected_sha256: sha(ORIGINAL) });
        sse(response, [
          { id: "r1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [
            { index: 0, id: "call_outside_race", type: "function", function: { name: "beichen_outside_file", arguments: args } }] }, finish_reason: null }] },
          { id: "r1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        ]);
      } else {
        sse(response, [{ id: "r2", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "continued" }, finish_reason: "stop" }] }]);
      }
    });
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { "outside-race": {
    api: "openai-completions", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "offline-fixture",
    models: [{ id: "outside-model", name: "Outside race fixture", input: ["text"], reasoning: false, contextWindow: 16384, maxTokens: 1024,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  } } }));

  const actor = { window: "code" };
  let scope;
  const service = createEscalationService({ stateDir: path.join(root, "app", "outside-approvals"), helperPath: nativeHelper,
    protectedRoots: [path.join(root, "app")], resolveScope: async (who) => who === actor ? scope : null });
  const endpoint = startOutsideFileEndpoint({
    async authorize(request) {
      if (request.sessionId !== scope?.sessionId || path.resolve(request.cwd) !== path.resolve(scope.cwd)) {
        throw Object.assign(new Error("escalation_scope_unavailable"), { code: "escalation_scope_unavailable" });
      }
      return actor;
    },
    propose: (who, request, options) => service.propose(who, request, options),
  });
  await endpoint.ready;
  const client = new RpcClient({ cliPath, cwd: project, provider: "outside-race", model: "outside-model",
    args: ["--no-context-files", "--no-skills", "--no-extensions", "--no-prompt-templates", "--no-approve", "--session-dir", sessions,
      "--extension", extension, "--tools", "beichen_outside_file"],
    env: { ...process.env, ...endpoint.environment, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: sessions } });
  t.after(async () => {
    await client.stop().catch(() => undefined);
    endpoint.close();
    await service.dispose();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), parent);
    assert.match(path.basename(resolved), /^beichen-outside-/);
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await client.start();
  scope = { projectRoot: project, workspaceRoot: project, cwd: project, sessionId: (await client.getState()).sessionId, generation: 1, mode: "auto" };
  const pendingCard = () => until(async () => (await service.list(actor)).pending.find((item) => item.state === "pending"),
    "the model's outside-file update never opened an approval card");
  return { root, project, target, requests, actor, service, endpoint, client, pendingCard };
}

test("control: an approval before Stop replaces the outside file and the same turn continues", {
  skip: !windowsX64, timeout: 90_000,
}, async (t) => {
  const f = await fixture(t, "beichen-outside-control-");
  await f.client.prompt("Update the outside notes file.");
  const card = await f.pendingCard();
  assert.equal(card.action, "update");
  assert.equal(card.file, f.target);
  assert.equal(card.expectedSha, sha(ORIGINAL));
  await f.service.decide(f.actor, { id: card.id, decision: "once" });
  await until(() => f.requests.length === 2, "the approved turn did not continue");
  await until(async () => !(await f.client.getState()).isStreaming, "the turn did not finish");
  assert.equal(await fs.readFile(f.target, "utf8"), REPLACEMENT);
});

for (const round of [1, 2, 3]) {
  test(`Stop fences an open outside-file approval: a late click authorizes nothing and no model request follows (round ${round})`, {
    skip: !windowsX64, timeout: 90_000,
  }, async (t) => {
    const f = await fixture(t, "beichen-outside-stop-race-");
    let lateClick;
    const backend = {
      async command({ type }) {
        switch (type) {
          // The approval click lands after the Stop request and before Pi's abort, during the control round trip.
          case "clear_queue": {
            const [card] = (await f.service.list(f.actor)).pending;
            lateClick = await f.service.decide(f.actor, { id: card.id, decision: "once" }).then(() => "authorized", (error) => error.code);
            await delay(60);
            return f.client.clearQueue();
          }
          case "abort": return f.client.abort();
          case "abort_bash": return f.client.abortBash();
          case "get_state": return f.client.getState();
          default: throw new Error(`unexpected ${type}`);
        }
      },
      async raw() {},
      async stop() { await f.client.stop(); },
    };
    const record = { backend, config: { cwd: f.project, surface: "codex", routeTier: "full" }, window: { isDestroyed: () => false } };
    const order = [];
    const runtime = new WorkbenchRuntime({ store: { putTask() {} }, catalog: {}, getWindows: () => [record], ensureBackend: (r) => r.backend,
      invalidateTasks() {},
      // The desktop's projectEnvironment.onStopRequested / onStop pair.
      onStopRequested: () => { order.push("fence"); f.service.fence(f.actor); },
      onStopAborted: () => { order.push("settle"); f.service.cancel(f.actor); f.endpoint.cancelCurrent(); } });

    await f.client.prompt("Update the outside notes file.");
    const card = await f.pendingCard();
    assert.equal(f.requests.length, 1);
    const stopAt = performance.now();
    await runtime.stop(record);
    await until(async () => !(await f.client.getState()).isStreaming, "Pi never became idle after Stop");
    await delay(750);
    assert.deepEqual(order, ["fence", "settle"]);
    assert.equal(lateClick, "escalation_stopped");
    assert.equal(f.requests.length, 1, `model requests after Stop: ${JSON.stringify(f.requests.map(({ at }) => Math.round(at - stopAt)))}`);
    assert.deepEqual(await fs.readFile(f.target), ORIGINAL);
    const view = await f.service.list(f.actor);
    assert.deepEqual(view.pending, []);
    assert.equal(view.stopping, false);
    const history = view.audit.filter(({ id }) => id === card.id).map(({ state }) => state);
    assert.ok(history.includes("cancelled"), JSON.stringify(history));
    assert.ok(!history.includes("approved") && !history.includes("completed"), JSON.stringify(history));
  });
}
