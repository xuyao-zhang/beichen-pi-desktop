import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { ArtifactStore } from "../electron/artifacts/store.cjs";
import { registerArtifactIpc } from "../electron/artifacts/ipc.cjs";
import { createArtifactDelivery } from "../electron/artifacts/steering.cjs";
import { createFeedbackIdleQueue } from "../electron/artifacts/idle-queue.cjs";
import { BrowserArtifactStore } from "../electron/browser/browser-artifacts.cjs";
import { MissionStore } from "../electron/orchestration/mission-store.cjs";

async function fixture(t) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-artifacts-test-"));
  const project = path.join(root, "project");
  const outside = path.join(root, "outside");
  const dbPath = path.join(root, "data", "artifacts.sqlite");
  const stores = [];
  await Promise.all([project, outside].map((folder) => fs.mkdir(folder)));
  t.after(async () => {
    for (const store of stores) store.close();
    assert.equal(path.dirname(await fs.realpath(root)), temporary);
    await fs.rm(root, { recursive: true, force: true });
  });
  const scope = { root: project, sessionId: "artifact-session", taskId: "owned-task" };
  function open(resolveRecording) {
    const store = new ArtifactStore({ databasePath: dbPath, resolveRecording });
    stores.push(store);
    return store;
  }
  return { root, project, outside, dbPath, scope, open };
}

function plan(body = "Find the parser.\nUpdate its callers.\nVerify tests.") {
  return { kind: "plan", title: "Parser milestones", content: { overview: "Make the parser durable.", sections: [
    { id: "inspect", title: "Inspect", body }, { id: "verify", title: "Verify", body: "Run the focused tests.", dependsOn: ["inspect"] },
  ] } };
}

function identity(artifact) { return { artifactId: artifact.id, revision: artifact.revision, contentHash: artifact.contentHash }; }

test("SQLite versions keep exact comment anchors, reject stale writes, and enforce session plus task scope", async (t) => {
  const f = await fixture(t);
  const store = f.open();
  const first = await store.publish(f.scope, plan());
  const anchor = { kind: "lines", sectionId: "inspect", startLine: 2, endLine: 2, quote: "Update its callers." };
  await assert.rejects(store.addComment(f.scope, { ...identity(first), anchor: { ...anchor, quote: "different" }, body: "Review" }), /no longer match/);
  const comment = await store.addComment(f.scope, { ...identity(first), anchor, body: "Add a cancellation check." });
  const reopened = f.open();
  const outcomes = await Promise.allSettled([store, reopened].map((candidate) => candidate.publish(f.scope, { ...plan("One revised line"), id: first.id, baseRevision: 1 })));
  assert.equal(outcomes.filter(({ status }) => status === "fulfilled").length, 1);
  const second = await reopened.read(f.scope, first.id);
  assert.equal(second.revision, 2);
  assert.equal((await reopened.read(f.scope, first.id, 1)).content.sections[0].body, first.content.sections[0].body);
  assert.deepEqual(await reopened.comments(f.scope, first.id, 1), [comment]);
  assert.deepEqual(await reopened.list({ ...f.scope, taskId: undefined }), []);
  await assert.rejects(reopened.read({ ...f.scope, sessionId: "other-session" }, first.id), /unavailable/);
  await assert.rejects(reopened.addComment(f.scope, { ...identity(first), anchor, body: "Old reply" }), /revision has changed/);
  const resolved = await reopened.resolveComment(f.scope, { ...identity(second), id: comment.id, expectedVersion: 1, resolution: "Implemented in revision 2" });
  assert.equal(resolved.resolution.revision, 2);
  assert.equal(resolved.version, 2);
});

test("graph links and browser proof stay in the authoritative scope and cannot accept external paths", async (t) => {
  const f = await fixture(t);
  const recording = path.join(f.root, "saved-recording.json");
  await fs.writeFile(recording, JSON.stringify({ id: "recording-one", events: [{ type: "navigation", timestamp: 1 }] }));
  const proof = async (_scope, recordingId) => {
    const actual = JSON.parse(await fs.readFile(recording, "utf8"));
    return actual.id === recordingId ? { ...f.scope, id: actual.id, available: true } : undefined;
  };
  const store = f.open(proof);
  await fs.writeFile(path.join(f.project, "source.ts"), "export {};\n");
  const graph = { kind: "architecture", title: "Runtime", content: { overview: "Directed reports", nodes: [
    { id: "client", label: "Client", source: { path: "source.ts", line: 1 } }, { id: "worker", label: "Worker" },
  ], edges: [{ from: "client", to: "worker" }] } };
  assert.equal((await store.publish(f.scope, graph)).content.nodes[0].source.path, "source.ts");
  const open = path.join(f.project, "external");
  await fs.symlink(f.outside, open, process.platform === "win32" ? "junction" : "dir");
  await fs.writeFile(path.join(f.outside, "private.txt"), "fixture data");
  const invalidGraph = structuredClone(graph);
  invalidGraph.content.nodes[0].source.path = "external/private.txt";
  await assert.rejects(store.publish(f.scope, invalidGraph), /Unsafe parent/);
  invalidGraph.content.nodes[0].source.path = "../private.txt";
  await assert.rejects(store.publish(f.scope, invalidGraph), /Unsafe workspace path/);
  const verification = { kind: "verification", title: "Browser", content: { overview: "Navigation observed", checks: [
    { id: "boot", label: "Open the page", state: "passed" },
  ], recordingIds: ["recording-one"] } };
  assert.deepEqual((await store.publish(f.scope, verification)).content.recordingIds, ["recording-one"]);
  await assert.rejects(store.publish({ ...f.scope, sessionId: "other" }, verification), /unavailable browser recording/);
  await assert.rejects(f.open().publish(f.scope, verification), /unavailable browser recording/);
});

test("interactive artifacts compute bounded typed filters and metrics and reject executable fields", async (t) => {
  const f = await fixture(t);
  const store = f.open();
  const input = { title: "Example", kind: "interactive", content: {
    controls: [{ id: "min", label: "Minimum", kind: "slider", min: 0, max: 20, step: 1, initial: 0 }],
    datasets: [{ id: "test", columns: [{ id: "name", label: "Name", type: "string" }, { id: "value", label: "Value", type: "number" }], rows: [["first", 4], ["second", 12]] }],
    views: [{ id: "total", title: "Total", kind: "metric", datasetId: "test", valueColumn: "value", aggregate: "sum", filter: { controlId: "min", columnId: "value", op: "gte" } }],
  } };
  const record = await store.publish(f.scope, input);
  assert.equal((await store.evaluate(f.scope, { id: record.id, revision: record.revision, contentHash: record.contentHash, controls: {} })).views[0].value, 16);
  assert.equal((await store.evaluate(f.scope, { id: record.id, revision: record.revision, contentHash: record.contentHash, controls: { min: 10 } })).views[0].value, 12);
  await assert.rejects(store.evaluate(f.scope, { id: record.id, revision: record.revision, contentHash: record.contentHash, controls: { min: "script" } }), /slider value/);
  const executable = structuredClone(input);
  executable.content.views[0].script = "invalid field";
  await assert.rejects(store.publish(f.scope, executable), /Invalid artifact view/);
});

test("feedback records a durable exact native receipt and never retries unconfirmed attempts", async (t) => {
  const f = await fixture(t);
  const store = f.open();
  const first = await store.publish(f.scope, plan());
  const comment = await store.addComment(f.scope, { ...identity(first), anchor: { kind: "section", sectionId: "inspect" }, body: "Preserve existing inputs." });
  const queued = await store.queueFeedback(f.scope, { ...identity(first), commentIds: [comment.id] });
  const envelope = await store.prepareDelivery(f.scope, queued.id);
  await assert.rejects(store.confirmDelivery(f.scope, { requestId: envelope.requestId, attempt: envelope.attempt,
    receipt: { sessionId: "different", taskId: f.scope.taskId, event: { type: "message_start", message: { role: "user", content: envelope.message } } } }), /does not match/);
  await store.markUnconfirmed(f.scope, envelope);
  const reopened = f.open();
  assert.equal((await reopened.feedback(f.scope, first.id))[0].state, "unconfirmed");
  await assert.rejects(reopened.prepareDelivery(f.scope, queued.id), /already been submitted/);
  const retry = await reopened.queueFeedback(f.scope, { ...identity(first), commentIds: [comment.id] });
  const next = await reopened.prepareDelivery(f.scope, retry.id);
  const receipt = { sessionId: f.scope.sessionId, taskId: f.scope.taskId, event: { type: "message_start", message: { role: "user", content: [{ type: "text", text: next.message }] } } };
  const received = await reopened.confirmDelivery(f.scope, { requestId: next.requestId, attempt: next.attempt, receipt });
  assert.equal(received.state, "delivered");
  assert.ok(received.receivedAt);
  assert.equal((await reopened.publish(f.scope, { ...plan("Inputs are preserved"), id: first.id, baseRevision: 1, sourceRequestId: retry.id })).sourceRequestId, retry.id);
});

test("feedback goes to an idle owning session as a tracked prompt, waits while it is busy, and Stop forgets the wait", async (t) => {
  const f = await fixture(t);
  const store = f.open();
  const artifact = await store.publish(f.scope, plan());
  const comment = await store.addComment(f.scope, { ...identity(artifact), anchor: { kind: "section", sectionId: "inspect" }, body: "Review" });
  const second = await store.addComment(f.scope, { ...identity(artifact), anchor: { kind: "section", sectionId: "verify" }, body: "Name the test" });
  const queued = await store.queueFeedback(f.scope, { ...identity(artifact), commentIds: [comment.id] });
  const prompts = [];
  let listener;
  let busy = false;
  const deliver = createArtifactDelivery({ bind: () => ({ root: f.scope.root, taskId: f.scope.taskId,
    onEvent(callback) { listener = callback; return () => { listener = undefined; }; },
    async command(payload) {
      assert.equal(payload.type, "get_state");
      return { sessionId: f.scope.sessionId, isStreaming: false };
    },
    // The host routes this through the window runtime (tracked run, Stop fence), never a raw RPC write.
    async prompt(message) {
      prompts.push(message);
      queueMicrotask(() => {
        listener?.({ type: "message_start", message: { role: "user", content: "unrelated" } });
        listener?.({ type: "message_start", message: { role: "user", content: [{ type: "text", text: message }] } });
      });
    },
  }) });
  const idleQueue = createFeedbackIdleQueue();
  const handlers = new Map();
  const record = { config: { surface: "codex", routeTier: "full" } };
  const dispose = registerArtifactIpc({ ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), removeHandler: (channel) => handlers.delete(channel) },
    recordForEvent: (event) => event.surface ? { config: { surface: event.surface, routeTier: "full" } } : record, scopeForRecord: () => f.scope,
    createStore: () => new ArtifactStore({ databasePath: f.dbPath }), dispatchSteering: deliver, idleQueue,
    authorizeDelivery: async () => ({ busy }) });
  t.after(dispose);
  assert.equal((await handlers.get("workbench:artifact-list")({}, { root: f.outside }))[0].id, artifact.id);
  await assert.rejects(handlers.get("workbench:artifact-list")({ surface: "chatgpt" }), /full Code/);
  const feedback = () => handlers.get("workbench:artifact-feedback")({}, artifact.id);

  // Busy: the request waits in this process and keeps its stored state.
  busy = true;
  const held = await handlers.get("workbench:artifact-feedback-deliver")({}, queued.id);
  assert.deepEqual([held.state, held.waiting], ["queued", true]);
  assert.deepEqual((await feedback()).map(({ state, waiting }) => [state, waiting ?? false]), [["queued", true]]);
  assert.equal(prompts.length, 0);
  // Stop forgets the wait: the settled (cancelled) run must not start another model request.
  idleQueue.fence(record);
  assert.equal(await idleQueue.settled(record), false);
  assert.equal(prompts.length, 0);
  assert.deepEqual((await feedback()).map(({ state, waiting }) => [state, waiting ?? false]), [["queued", false]]);

  // Busy again, then the run settles on its own: exactly one prompt with the envelope.
  await handlers.get("workbench:artifact-feedback-deliver")({}, queued.id);
  busy = false;
  assert.equal(await idleQueue.settled(record), true);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], new RegExp("^Artifact feedback " + queued.id));
  const [received] = await feedback();
  assert.deepEqual([received.state, received.waiting ?? false], ["delivered", false]);

  // Idle: an explicit send goes out at once through the same receipt.
  const next = await store.queueFeedback(f.scope, { ...identity(artifact), commentIds: [second.id] });
  assert.equal((await handlers.get("workbench:artifact-feedback-deliver")({}, next.id)).state, "delivered");
  assert.equal(prompts.length, 2);
  await assert.rejects(handlers.get("workbench:artifact-feedback-deliver")({}, next.id), /already been submitted/);
  await dispose();
});

test("Pi registers actual artifact scopes without inference and the explicit read-only scope cannot publish", async (t) => {
  const f = await fixture(t);
  const agentDir = path.join(f.root, "pi-fixture");
  await fs.mkdir(agentDir);
  const stateDirectory = path.join(path.dirname(f.dbPath), "workspace");
  const mission = new MissionStore(path.join(path.dirname(f.dbPath), "missions.sqlite"));
  const owner = { id: "offline-fixture", pid: process.pid };
  try {
    const now = Date.now();
    mission.enqueue({ id: "fixture-plan", title: "Offline evidence" }, [{
      id: f.scope.taskId, key: "evidence", title: "Evidence", cwd: f.project, kind: "pi", payloadJson: "{}",
      worktreeId: "fixture-checkout", memoryBytes: 1, localModel: false, timeoutMs: 0, dependsOn: [],
    }], now);
    assert.equal(mission.claim({ owner, now, leaseMs: 30000, concurrency: 1, localModelConcurrency: 1,
      freeBytes: 1024, reserveBytes: 0, budgetBytes: 1024, adapters: new Map([["pi", {}]]) }).id, f.scope.taskId);
    assert(mission.observe(f.scope.taskId, owner.id, { kind: "started", sessionId: f.scope.sessionId }, now));
  } finally { mission.close(); }
  const recording = await new BrowserArtifactStore(stateDirectory, f.project, f.scope).write({
    kind: "recording", origin: "http://127.0.0.1:41", steps: [{ type: "navigate", path: "/" }],
  });
  const env = ["BEICHEN_ARTIFACT_DATABASE", "BEICHEN_ARTIFACT_ACCESS", "BEICHEN_ARTIFACT_TASK_ID",
    "BEICHEN_WORKBENCH_WORKSPACE_STATE"].map((key) => [key, process.env[key]]);
  process.env.BEICHEN_ARTIFACT_DATABASE = f.dbPath;
  process.env.BEICHEN_ARTIFACT_TASK_ID = f.scope.taskId;
  process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE = stateDirectory;
  t.after(() => {
    for (const [key, value] of env) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  const modelRuntime = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
  async function create(access) {
    process.env.BEICHEN_ARTIFACT_ACCESS = access;
    const settingsManager = SettingsManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({ cwd: f.project, agentDir, settingsManager, noExtensions: true, noSkills: true,
      additionalExtensionPaths: [fileURLToPath(new URL("../resources/pi-extensions/artifacts.ts", import.meta.url))] });
    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);
    const { session } = await createAgentSession({ cwd: f.project, agentDir, settingsManager, resourceLoader, modelRuntime,
      sessionManager: SessionManager.inMemory(f.project, { id: f.scope.sessionId }), tools: ["publish_artifact", "read_artifact"] });
    await session.bindExtensions({ mode: "rpc" });
    return session;
  }
  const writer = await create("publish");
  try {
    const tools = new Map(writer.agent.state.tools.map((tool) => [tool.name, tool]));
    assert.ok(tools.has("publish_artifact") && tools.has("read_artifact"));
    const published = await tools.get("publish_artifact").execute("fixture", plan());
    assert.equal(published.details.revision, 1);
    assert.equal((await f.open().list(f.scope))[0].id, published.details.id);
    const verification = await tools.get("publish_artifact").execute("fixture", { kind: "verification", title: "Recorded evidence",
      content: { overview: "Observed navigation", checks: [{ id: "home", label: "Home", state: "passed" }], recordingIds: [recording.id] } });
    assert.equal(verification.details.kind, "verification");
  } finally { await writer.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); writer.dispose(); }
  const reader = await create("read");
  try {
    assert.deepEqual(reader.getActiveToolNames(), ["read_artifact"]);
    const only = await reader.agent.state.tools[0].execute("fixture", {});
    assert.deepEqual(only.details.map(({ title }) => title).sort(), ["Parser milestones", "Recorded evidence"]);
    assert(only.details.every(({ content }) => content === undefined));
  } finally { await reader.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); reader.dispose(); }
  process.env.BEICHEN_ARTIFACT_TASK_ID = "unrelated-task";
  const rejected = await create("read");
  try {
    await assert.rejects(rejected.agent.state.tools[0].execute("fixture", {}), /does not own this artifact session/);
  } finally { await rejected.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); rejected.dispose(); }
});
