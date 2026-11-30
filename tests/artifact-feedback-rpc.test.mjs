import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { ArtifactStore } from "../electron/artifacts/store.cjs";
import { registerArtifactIpc } from "../electron/artifacts/ipc.cjs";
import { createArtifactDelivery } from "../electron/artifacts/steering.cjs";
import { createFeedbackIdleQueue } from "../electron/artifacts/idle-queue.cjs";
import { resolveArtifactScope } from "../electron/artifacts/native.cjs";
import { WorkbenchRuntime } from "../electron/workbench/runtime.cjs";

// O14 end to end on a real Pi RPC child and a loopback model: comments on an
// idle session's plan reach Pi as a tracked prompt (a run the runtime records),
// the revision cites the delivered request, both comments resolve, and
// feedback sent while the session is busy waits for the run to settle. Stop
// forgets the wait and no further model request follows it.
const require = createRequire(import.meta.url);
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");
const extension = fileURLToPath(new URL("../resources/pi-extensions/artifacts.ts", import.meta.url));
const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js");

// The only deadline is the test's own timeout (its signal), so a loaded machine cannot beat a clock of this helper's making.
// The reads poll Pi's state or the artifact store, which announce nothing; every negative claim below is checked by state
// the code under test owns (the idle queue), not by waiting out a sleep.
let testSignal;
async function until(read, message) {
  for (;;) {
    testSignal?.throwIfAborted();
    const value = await read();
    if (value) return value;
    try { await delay(25, undefined, { signal: testSignal }); } catch { throw new Error(message); }
  }
}

const planContent = (body) => ({ overview: "Make the parser durable.", sections: [
  { id: "inspect", title: "Inspect", body, dependsOn: [], files: [], verification: [] },
  { id: "verify", title: "Verify", body: "Run the focused tests.", dependsOn: ["inspect"], files: [], verification: ["parser tests pass"] },
] });

// The feedback envelope is the prompt text: a header line, an instruction line, then the request JSON.
function envelopeOf(text) {
  const match = /^Artifact feedback ([0-9a-f-]{36}) \(([0-9a-f-]{36})\)\n[^\n]*\n([\s\S]+)$/.exec(text);
  return match ? { requestId: match[1], attempt: match[2], body: JSON.parse(match[3]) } : undefined;
}

test("artifact comments reach an idle Pi session as a tracked prompt and a revision cites them", { timeout: 240_000 }, async (t) => {
  testSignal = t.signal;
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-artifact-feedback-rpc-"));
  const project = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessions = path.join(agentDir, "sessions");
  const data = path.join(root, "app", "workbench");
  const dbPath = path.join(data, "artifacts.sqlite");
  await Promise.all([fs.mkdir(project), fs.mkdir(sessions, { recursive: true }), fs.mkdir(path.join(data, "workspace"), { recursive: true })]);
  let release;
  const provider = await startScriptedProvider({ defaultScript: "loop", scripts: { loop: async (info) => {
    const feedback = envelopeOf(info.lastUser);
    if (feedback) {
      if (info.stepInTurn > 0) return { text: "Revised the plan." };
      const { artifactId, revision, comments } = feedback.body;
      return { tool: { name: "publish_artifact", arguments: { id: artifactId, baseRevision: revision, sourceRequestId: feedback.requestId,
        kind: "plan", title: "Parser milestones", content: planContent("Find the parser.\nKeep a cancellation check.\nName the test: " +
          comments.map(({ body }) => body).join(" / ")) } } };
    }
    if (/Hold the session/.test(info.lastUser)) {
      await new Promise((resolve) => { release = resolve; });
      return { text: "Held turn finished." };
    }
    if (info.stepInTurn > 0) return { text: "Plan published." };
    return { tool: { name: "publish_artifact", arguments: { kind: "plan", title: "Parser milestones",
      content: planContent("Find the parser.\nUpdate its callers.\nVerify tests.") } } };
  } } });
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
    api: "openai-completions", baseUrl: provider.url, apiKey: "offline-fixture",
    models: [{ id: "fixture-model", name: "Fixture", input: ["text"], reasoning: false, contextWindow: 32768, maxTokens: 2048,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  } } }));
  const client = new RpcClient({ cliPath, cwd: project, provider: "fixture", model: "fixture-model",
    args: ["--no-context-files", "--no-skills", "--no-extensions", "--no-prompt-templates", "--session-dir", sessions,
      "--extension", extension, "--tools", "read_artifact,publish_artifact"],
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: sessions, PI_OFFLINE: "1",
      BEICHEN_ARTIFACT_DATABASE: dbPath, BEICHEN_ARTIFACT_ACCESS: "publish", BEICHEN_ARTIFACT_TASK_ID: "",
      BEICHEN_WORKBENCH_WORKSPACE_STATE: path.join(data, "workspace") } });
  let dispose = async () => {};
  t.after(async () => {
    release?.();
    await dispose();
    await client.stop().catch(() => undefined);
    await provider.close();
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await client.start();

  const tasks = [];
  const backend = {
    async command(payload, _timeout, beforeWrite) {
      beforeWrite?.();
      const response = await client.send(payload);
      if (!response.success) throw new Error(response.error);
      return response.data;
    },
    async raw(payload) { await client.send(payload); },
    onNativeEvent: (listener) => client.onEvent(listener),
    async stop() { await client.stop(); },
  };
  const record = { backend, config: { cwd: project, surface: "codex", routeTier: "full" },
    window: { isDestroyed: () => false, webContents: { id: 1 } } };
  const idleQueue = createFeedbackIdleQueue();
  const runtime = new WorkbenchRuntime({ store: { putTask: (task) => tasks.push(task), session: () => ({}) }, catalog: {},
    getWindows: () => [record], ensureBackend: (owner) => owner.backend, invalidateTasks() {},
    onStopRequested: (owner) => idleQueue.fence(owner) });
  // The host's observer order: run tracking first, then a waiting feedback request.
  client.onEvent((event) => {
    runtime.observe(record, backend, "pi:event", event);
    if (event.type === "agent_settled") void idleQueue.settled(record);
  });
  const scopeForRecord = async (owner) => resolveArtifactScope(dbPath, owner.config.cwd, (await runtime.readState(owner)).sessionId);
  const deliver = createArtifactDelivery({ async bind(owner, target) {
    const scope = await scopeForRecord(owner);
    return { ...scope, onEvent: (listener) => backend.onNativeEvent(listener), command: (payload) => backend.command(payload),
      prompt: (message) => runtime.command(owner, { type: "prompt", message, expectedSessionId: target.sessionId }) };
  } });
  const handlers = new Map();
  dispose = registerArtifactIpc({ ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), removeHandler: (channel) => handlers.delete(channel) },
    recordForEvent: () => record, scopeForRecord,
    createStore: () => new ArtifactStore({ databasePath: dbPath }),
    dispatchSteering: deliver, idleQueue,
    async authorizeDelivery(owner) {
      const state = await runtime.readState(owner);
      const life = runtime.life(owner);
      return { busy: Boolean(state.isStreaming || life.submitting || life.run || life.stop) };
    } });
  const call = (channel, input) => handlers.get(channel)({}, input);
  const idle = () => until(async () => !(await client.getState()).isStreaming && !runtime.life(record).run, "Pi did not settle");

  // Turn 1: the agent publishes a plan and stops for review.
  await runtime.command(record, { type: "prompt", message: "Draft the parser plan." });
  const [listed] = await until(async () => { const items = await call("workbench:artifact-list"); return items.length ? items : undefined; }, "no plan published");
  await idle();
  const first = await call("workbench:artifact-read", { id: listed.id });
  assert.equal(first.revision, 1);
  const identity = { artifactId: first.id, revision: first.revision, contentHash: first.contentHash };
  const lineComment = await call("workbench:artifact-comment", { ...identity, body: "Keep a cancellation check.",
    anchor: { kind: "lines", sectionId: "inspect", startLine: 2, endLine: 2, quote: "Update its callers." } });
  const sectionComment = await call("workbench:artifact-comment", { ...identity, body: "Name the parser test.",
    anchor: { kind: "section", sectionId: "verify" } });
  const queued = await call("workbench:artifact-feedback-queue", { ...identity, commentIds: [lineComment.id, sectionComment.id] });
  const requestsBefore = provider.requests.length;
  const tasksBefore = tasks.length;

  // Idle session: the feedback is a prompt through the runtime, received by Pi.
  const delivered = await call("workbench:artifact-feedback-deliver", queued.id);
  assert.equal(delivered.state, "delivered");
  assert.ok(delivered.receivedAt);
  assert.ok(tasks.slice(tasksBefore).some((task) => task.state === "running"), "the runtime tracked the feedback as a run");
  const second = await until(async () => { const read = await call("workbench:artifact-read", { id: first.id }); return read.revision === 2 ? read : undefined; },
    "the revision citing the feedback was not published");
  await idle();
  assert.equal(second.sourceRequestId, queued.id);
  const feedbackPrompt = provider.requests.slice(requestsBefore).find((request) => envelopeOf(request.lastUser));
  assert.deepEqual(envelopeOf(feedbackPrompt.lastUser).body.comments.map(({ body }) => body), ["Keep a cancellation check.", "Name the parser test."]);
  assert.equal(envelopeOf(feedbackPrompt.lastUser).body.comments[0].anchor.quote, "Update its callers.");
  assert.ok(tasks.slice(tasksBefore).some((task) => task.state === "completed"));
  // The two revisions stay comparable and both comments resolve against the revision.
  assert.notEqual((await call("workbench:artifact-read", { id: first.id, revision: 1 })).contentHash, second.contentHash);
  assert.match(second.content.sections[0].body, /cancellation check/);
  for (const comment of [lineComment, sectionComment]) {
    const resolved = await call("workbench:artifact-comment-resolve", { artifactId: first.id, id: comment.id, revision: 2,
      contentHash: second.contentHash, expectedVersion: 1, resolution: "Addressed in revision 2" });
    assert.deepEqual([resolved.state, resolved.resolution.revision], ["resolved", 2]);
  }

  // Busy session: feedback waits for the held run, then goes out once it settles.
  const comment3 = await call("workbench:artifact-comment", { artifactId: first.id, revision: 2, contentHash: second.contentHash,
    body: "Mention the timeout.", anchor: { kind: "section", sectionId: "inspect" } });
  await runtime.command(record, { type: "prompt", message: "Hold the session while I review." });
  await until(() => release, "the held turn never reached the model");
  const later = await call("workbench:artifact-feedback-queue", { artifactId: first.id, revision: 2, contentHash: second.contentHash, commentIds: [comment3.id] });
  const waiting = await call("workbench:artifact-feedback-deliver", later.id);
  assert.deepEqual([waiting.state, waiting.waiting], ["queued", true]);
  assert.equal((await call("workbench:artifact-feedback", first.id)).find(({ id }) => id === later.id).waiting, true);
  release();
  const third = await until(async () => { const read = await call("workbench:artifact-read", { id: first.id }); return read.revision === 3 ? read : undefined; },
    "the waiting feedback was not delivered after the run settled");
  assert.equal(third.sourceRequestId, later.id);
  await idle();
  assert.equal((await call("workbench:artifact-feedback", first.id)).find(({ id }) => id === later.id).state, "delivered");

  // Stop while feedback waits: Pi gets no further model request and the request stays queued.
  release = undefined;
  const comment4 = await call("workbench:artifact-comment", { artifactId: first.id, revision: 3, contentHash: third.contentHash,
    body: "Drop the timeout.", anchor: { kind: "section", sectionId: "verify" } });
  await runtime.command(record, { type: "prompt", message: "Hold the session again." });
  await until(() => release, "the second held turn never reached the model");
  const stopped = await call("workbench:artifact-feedback-queue", { artifactId: first.id, revision: 3, contentHash: third.contentHash, commentIds: [comment4.id] });
  assert.equal((await call("workbench:artifact-feedback-deliver", stopped.id)).waiting, true);
  const beforeStop = provider.requests.length;
  assert.equal(idleQueue.size(record), 1, "the feedback waits for the held run");
  await runtime.stop(record);
  await idle();
  // Stop fenced the queue before the run settled, so the settle that follows has nothing to send: no sleep needed to
  // prove a request that never happens. This settle is the one the run's own agent_settled event already delivered.
  assert.equal(idleQueue.size(record), 0, "Stop forgot the waiting feedback");
  assert.equal(await idleQueue.settled(record), false, "a settled run has no waiting feedback to send");
  assert.equal(provider.requests.length, beforeStop, "no model request after Stop");
  const after = (await call("workbench:artifact-feedback", first.id)).find(({ id }) => id === stopped.id);
  assert.deepEqual([after.state, after.waiting ?? false], ["queued", false]);
  assert.equal((await call("workbench:artifact-read", { id: first.id })).revision, 3);
});
