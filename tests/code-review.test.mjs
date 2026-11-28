import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { CodeReviewStore } from "../electron/code-review/store.cjs";
import { CodeReviewService, commandIntent } from "../electron/code-review/service.cjs";
import { WorkspaceReviewComments } from "../electron/workspace/review-service.cjs";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";
import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { createMissionService } from "../electron/orchestration/mission-ipc.cjs";
import { createMissionTransportFactory } from "../electron/orchestration/mission-transport.cjs";
import { createCodeReviewMissionBridge } from "../electron/code-review/mission.cjs";
import { registerCodeReviewIpc } from "../electron/code-review/ipc.cjs";
import { createCodeReviewRecordBinding, createCodeReviewRuntime } from "../electron/code-review/runtime.cjs";

const execute = promisify(execFile);

async function fixture(t) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "beichen-code-review-"));
  const cwd = path.join(root, "source");
  const stateDirectory = path.join(root, "app");
  const scope = { cwd, sessionId: "review-owner" };
  await Promise.all([cwd, stateDirectory].map((folder) => fs.mkdir(folder)));
  const database = path.join(stateDirectory, "review.sqlite");
  const reviews = new WorkspaceReviewComments(path.join(stateDirectory, "line-comments.sqlite"));
  let store = new CodeReviewStore(database);
  const service = () => new CodeReviewService({ store, comments: reviews, stateDirectory });
  const git = async (...args) => (await execute("git", args, { cwd, windowsHide: true, env: {
    ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0",
  } })).stdout;
  await git("init", "--initial-branch=main");
  await git("config", "core.autocrlf", "false");
  const source = path.join(cwd, "math.txt");
  await fs.writeFile(source, "original value\ncommon line\n");
  await git("add", "math.txt");
  await git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgsign=false", "commit", "-m", "Baseline");
  await fs.writeFile(source, "staged change\ncommon line\n");
  await git("add", "math.txt");
  await fs.writeFile(source, "live change\ncommon line\n");
  t.after(async () => {
    reviews.close();
    store.close();
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, cwd, source, stateDirectory, scope, database, reviews, git, service, get store() { return store; },
    reopen() { store.close(); store = new CodeReviewStore(database); return service(); } };
}

async function previewWorker(f, reviewed) {
  const approved = await f.service().prepareStart(f.scope, { id: reviewed.id, fingerprint: reviewed.fingerprint });
  const checkout = await createWorktreeService({ stateDir: f.stateDirectory }).create({ cwd: f.cwd, title: "Reviewer test checkout", sessionId: approved.missionId });
  const prebound = { reviewId: approved.id, taskId: "review-task", missionId: approved.missionId, cwd: checkout.cwd };
  const token = f.store.bindWorker(prebound);
  const worker = { ...prebound, token, sessionId: "reviewer-native" };
  f.store.activate(worker);
  return worker;
}

function anchor(file, text, side) {
  const hunk = file.hunks.find(({ lines }) => lines.some((entry) => entry.text === text));
  const line = hunk.lines.find((entry) => entry.text === text);
  return { fileId: file.id, revision: file.revision, hunkId: hunk.id, side,
    line: side === "old" ? line.oldLine : line.newLine, quote: line.text,
    severity: "medium", title: "Validate the new value", body: "The changed value needs a matching assertion." };
}

test("Code Review freezes actual staged and unstaged hunks without touching the source or starting a worker", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.cwd, ".ssh"));
  await fs.writeFile(path.join(f.cwd, ".ssh", "private.txt"), "protected fixture value");
  await fs.writeFile(path.join(f.cwd, "attachment.bin"), Buffer.from([0, 1, 2, 3]));
  const before = await f.git("status", "--porcelain=v1", "-z");
  const app = f.service();
  const draft = await app.create(f.scope, { mode: "all" });
  assert.equal(draft.state, "draft");
  assert.equal(draft.missionId, undefined);
  assert.deepEqual(draft.files.map(({ path, staged }) => [path, staged]), [["math.txt", true], ["math.txt", false]]);
  assert(draft.skipped.some(({ reason }) => reason === "binary"));
  assert(draft.skipped.some(({ reason }) => reason === "protected"));
  assert(!JSON.stringify(f.store.snapshot(f.store.scoped(f.scope, draft.id))).includes("protected fixture value"));
  assert.equal(await f.git("status", "--porcelain=v1", "-z"), before);
  assert.deepEqual((await f.reopen().list(f.scope)).map(({ id }) => id), [draft.id]);
  await assert.rejects(f.service().details({ ...f.scope, sessionId: "another-session" }, draft.id), /code_review_not_found/);
  await assert.rejects(f.service().create(f.scope, { paths: [".ssh/private.txt"] }), /code_review_path_unavailable/);
  assert.deepEqual(commandIntent("/code-review --staged check Unicode"), { mode: "staged", instruction: "check Unicode" });
  assert.equal(commandIntent("/code-reviewer"), undefined);
});

test("structured findings require exact worker, revision, hunk, line and quote and attach a real comment once", async (t) => {
  const f = await fixture(t);
  const app = f.service();
  const draft = await app.create(f.scope, { mode: "unstaged", paths: ["math.txt"] });
  const worker = await previewWorker(f, draft);
  const file = f.store.workerSnapshot(worker).files[0];
  const input = anchor(file, "live change", "new");
  assert.throws(() => f.store.publish({ ...worker, sessionId: "incorrect" }, input), /code_review_worker_scope_unavailable/);
  assert.throws(() => f.store.publish({ ...worker, cwd: f.cwd }, input), /code_review_worker_scope_unavailable/);
  assert.throws(() => f.store.publish({ ...worker, token: "a".repeat(43) }, input), /code_review_worker_scope_unavailable/);
  assert.throws(() => f.store.publish(worker, { ...input, quote: "inaccurate quote" }), /code_review_anchor_invalid/);
  assert.throws(() => f.store.publish(worker, { ...input, side: "old" }), /code_review_anchor_invalid/);
  assert.throws(() => f.store.publish(worker, { ...input, revision: "0".repeat(64) }), /code_review_anchor_invalid/);
  const finding = f.store.publish(worker, input);
  assert.deepEqual(f.store.publish(worker, input), finding);
  assert.equal(finding.line, 1);
  assert.deepEqual(await f.reviews.list(f.cwd, { path: "math.txt" }), []);
  const request = { id: draft.id, findingId: finding.id, fingerprint: finding.fingerprint };
  const lease = f.store.claimComment(f.scope, request.id, request.findingId, request.fingerprint);
  const observer = new CodeReviewStore(f.database);
  try { assert.throws(() => observer.claimComment(f.scope, request.id, request.findingId, request.fingerprint), /code_review_follow_up_busy/); }
  finally { observer.close(); f.store.releaseComment(finding.id, lease.claim); }
  const attachment = await app.attachComment(f.scope, request);
  const [comment] = await f.reviews.list(f.cwd, { path: "math.txt" });
  assert.equal(attachment.commentId, comment.id);
  assert.equal(comment.lineText, "live change");
  assert.match(comment.body, /Validate the new value/);
  assert.deepEqual(await f.reopen().attachComment(f.scope, request), attachment);
  assert.equal((await f.reviews.list(f.cwd, { path: "math.txt" })).length, 1);
  f.store.settle(draft.id, worker.missionId, "cancelled");
  assert.throws(() => f.store.workerSnapshot(worker), /code_review_worker_scope_unavailable/);
});

test("source changes fence both start and follow-up while retaining the immutable native finding", async (t) => {
  const f = await fixture(t);
  const app = f.service();
  const stale = await app.create(f.scope, { mode: "unstaged" });
  await fs.writeFile(f.source, "changed before approval\ncommon line\n");
  await assert.rejects(app.prepareStart(f.scope, { id: stale.id, fingerprint: stale.fingerprint }), /code_review_source_changed/);
  assert.equal((await app.details(f.scope, stale.id)).review.state, "draft");
  const current = await app.create(f.scope, { mode: "unstaged" });
  const worker = await previewWorker(f, current);
  const finding = f.store.publish(worker, anchor(f.store.workerSnapshot(worker).files[0], "changed before approval", "new"));
  await fs.writeFile(f.source, "independent external edit\ncommon line\n");
  await assert.rejects(app.attachComment(f.scope, { id: current.id, findingId: finding.id, fingerprint: finding.fingerprint }), /code_review_source_changed/);
  assert.deepEqual(await f.reviews.list(f.cwd, { path: "math.txt" }), []);
  assert.deepEqual((await app.details(f.scope, current.id)).findings, [finding]);
  assert.match(await fs.readFile(f.source, "utf8"), /independent external edit/);
});

const extension = (name) => fileURLToPath(new URL("../resources/pi-extensions/" + name, import.meta.url));
const model = { provider: "review-fixture", modelId: "offline-reviewer", thinkingLevel: "off" };

async function modelFixture(f) {
  const agentDir = path.join(f.root, "native-agent");
  await fs.mkdir(agentDir);
  const modelsPath = path.join(agentDir, "models.json");
  await fs.writeFile(modelsPath, JSON.stringify({ providers: { [model.provider]: {
    api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "fixture-no-network",
    models: [{ id: model.modelId, name: "Offline Reviewer configuration", input: ["text"], reasoning: false, contextWindow: 16_384, maxTokens: 1024 }],
  } } }));
  const runtime = await ModelRuntime.create({ modelsPath, authPath: path.join(agentDir, "auth.json"), allowModelNetwork: false });
  return { agentDir, runtime };
}

const appRecord = (f) => ({ config: { cwd: f.cwd, surface: "codex", routeTier: "full" } });

test("only explicit scoped Start queues a Reviewer Mission with real checkout and packaged-only tools", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const { agentDir, runtime } = await modelFixture(f);
  const workspaceDirectory = path.join(f.stateDirectory, "workspace");
  const workspace = createWorkspaceBridge(workspaceDirectory);
  const databasePath = path.join(f.stateDirectory, "mission.sqlite");
  const worker = {
    resolveNodeRuntime: () => process.execPath,
    resolvePiCli: () => path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    resolveScopeExtension: () => extension("mission-scope.ts"), resolveWorkspaceExtension: () => extension("workbench-tools.ts"),
    workspaceStateDirectory: () => workspaceDirectory, offline: true,
    childEnvironment: () => ({ ...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: path.join(agentDir, "sessions") }),
  };
  let missions;
  const bridge = createCodeReviewMissionBridge({ missionDatabasePath: databasePath, store: f.store,
    getMissions: () => missions, resolveReviewExtension: () => extension("code-review-tools.ts") });
  let binding;
  worker.workerExtras = (task) => binding = bridge.workerExtras(task);
  missions = createMissionService({ databasePath, workspace, worker, autoDispatch: false,
    readSelectedState: () => assert.fail("Explicit Reviewer model must stay selected"),
    resolveConfiguredModel: (_record, selected) => runtime.getModel(selected.provider, selected.modelId) });
  const app = new CodeReviewService({ store: f.store, comments: f.reviews, stateDirectory: f.stateDirectory, missions: bridge });
  const record = appRecord(f);
  const handlers = new Map();
  const closeIpc = registerCodeReviewIpc({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), removeHandler: (channel) => handlers.delete(channel) },
    recordForEvent: ({ sender }) => sender === 1 ? record : undefined, scopeForRecord: () => f.scope, getService: () => app,
  });
  try {
    assert.deepEqual(await handlers.get("code-review:command")({ sender: 1 }, { text: "/code-review --unstaged" }), { mode: "unstaged", instruction: "" });
    assert.deepEqual(await app.list(f.scope), []);
    await assert.rejects(handlers.get("code-review:create")({ sender: 2 }, { mode: "all" }), /code_review_scope_unavailable/);
    const draft = await handlers.get("code-review:create")({ sender: 1 }, { mode: "unstaged" });
    assert.deepEqual(await missions.list(record), []);
    const started = await handlers.get("code-review:start")({ sender: 1 }, { id: draft.id, fingerprint: draft.fingerprint, model });
    assert.equal(started.state, "active");
    assert(bridge.ownsMission(started.missionId));
    const [plan] = await missions.list(record);
    const [reviewer] = plan.tasks;
    assert.equal(reviewer.role, "reviewer");
    assert.equal(reviewer.task.state, "queued");
    assert.notEqual(reviewer.task.cwd, f.cwd);
    assert.deepEqual(reviewer.model, model);
    const database = new DatabaseSync(databasePath, { readOnly: true });
    let payload;
    try { payload = JSON.parse(database.prepare("SELECT payload_json FROM tasks WHERE id=?").get(reviewer.task.id).payload_json); }
    finally { database.close(); }
    const task = { ...reviewer.task, payload };
    const validateCheckout = async (id, cwd) => {
      const checked = await workspace.status({ workspaceId: id });
      assert(checked.exists && checked.registered && checked.branchMatches);
      assert.equal(checked.cwd, cwd);
    };
    const bad = createMissionTransportFactory({ ...worker, validateCheckout, workerExtras: () => ({
      extension: extension("code-review-tools.ts"), environment: { PATH: "foreign configuration" },
    }) });
    await assert.rejects(bad(task, { signal: new AbortController().signal }), /Invalid trusted Code Review extension binding/);
    const open = createMissionTransportFactory({ ...worker, validateCheckout });
    const child = await open(task, { signal: new AbortController().signal });
    try {
      const state = await child.command({ type: "get_state" });
      assert.equal(state.model.id, model.modelId);
      assert.equal(state.messageCount, 0);
      const { commands } = await child.command({ type: "get_commands" });
      assert.equal(commands.find(({ name }) => name === "beichen-code-review-scope")?.sourceInfo.path, extension("code-review-tools.ts"));
      let authorized = 0;
      binding.launch(state.sessionId, () => { authorized++; });
      const observer = new CodeReviewStore(f.database);
      try { observer.requestCancellation(f.scope, draft.id); }
      finally { observer.close(); }
      assert.throws(() => binding.launch(state.sessionId, () => { authorized++; }), /code_review_worker_scope_unavailable/);
      assert.equal(authorized, 1);
      assert.equal((await child.command({ type: "get_state" })).messageCount, 0);
      const cancelled = await handlers.get("code-review:cancel")({ sender: 1 }, { id: started.id });
      assert.equal(cancelled.state, "cancelled");
    } finally { await child.stop(); }
    assert.deepEqual((await app.details(f.scope, draft.id, record)).findings, []);
    assert.match(await fs.readFile(f.source, "utf8"), /live change/);
  } finally { await closeIpc(); await missions.close(); bridge.close(); }
});

test("cancelling while the last real Worktree is being prepared retains no native job", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  const { runtime } = await modelFixture(f);
  const workspace = createWorkspaceBridge(path.join(f.stateDirectory, "workspace"));
  const databasePath = path.join(f.stateDirectory, "mission.sqlite");
  const ready = Promise.withResolvers();
  const hold = Promise.withResolvers();
  const record = appRecord(f);
  const missions = createMissionService({ databasePath, worker: {}, autoDispatch: false,
    workspace: { ...workspace, async create(input) {
      const checkout = await workspace.create(input);
      ready.resolve(checkout);
      await hold.promise;
      return checkout;
    } },
    resolveConfiguredModel: (_record, selected) => runtime.getModel(selected.provider, selected.modelId),
  });
  const bridge = createCodeReviewMissionBridge({ missionDatabasePath: databasePath, store: f.store, getMissions: () => missions });
  const app = new CodeReviewService({ store: f.store, stateDirectory: f.stateDirectory, missions: bridge });
  let start;
  try {
    const draft = await app.create(f.scope, { mode: "unstaged" });
    start = app.start(f.scope, { id: draft.id, fingerprint: draft.fingerprint, model }, { record });
    const checkout = await Promise.race([ready.promise, start.then(() => assert.fail("Start returned before the Worktree gate"))]);
    assert.equal(await fs.realpath(checkout.cwd), checkout.cwd);
    assert.equal((await app.cancel(f.scope, draft.id, record)).state, "cancelled");
    hold.resolve();
    assert.equal((await start).state, "cancelled");
    assert.equal((await missions.list(record))[0].tasks[0].task, null);
    assert.deepEqual(await workspace.list(), []);
    assert.match(await fs.readFile(f.source, "utf8"), /live change/);
  } finally {
    hold.resolve();
    await start?.catch(() => undefined);
    await missions.close();
    bridge.close();
  }
});

test("an exited process's unpublished launch is recovered from SQLite without a synthesized native receipt", async (t) => {
  const f = await fixture(t);
  const draft = await f.service().create(f.scope, { mode: "staged" });
  const code = [
    "const [modulePath,database,cwd,sessionId,id,fingerprint] = process.argv.slice(1)",
    "const {CodeReviewStore} = require(modulePath)",
    "const store = new CodeReviewStore(database)",
    "store.begin({cwd,sessionId},id,fingerprint)",
    "store.close()",
  ].join(";\n");
  await execute(process.execPath, ["-e", code, fileURLToPath(new URL("../electron/code-review/store.cjs", import.meta.url)),
    f.database, f.cwd, f.scope.sessionId, draft.id, draft.fingerprint], { cwd: f.root, windowsHide: true });
  assert.equal((await f.reopen().details(f.scope, draft.id)).review.state, "starting");
  const databasePath = path.join(f.stateDirectory, "mission.sqlite");
  const missions = createMissionService({ databasePath, worker: {}, autoDispatch: false });
  const bridge = createCodeReviewMissionBridge({ missionDatabasePath: databasePath, store: f.store, getMissions: () => missions });
  try {
    const app = new CodeReviewService({ store: f.store, stateDirectory: f.stateDirectory, missions: bridge });
    const recovered = await app.details(f.scope, draft.id, appRecord(f));
    assert.equal(recovered.review.state, "failed");
    assert.equal(recovered.review.issue, "code_review_start_interrupted");
    assert.equal(recovered.review.fingerprint, draft.fingerprint);
    assert.deepEqual(await missions.list(appRecord(f)), []);
  } finally { await missions.close(); bridge.close(); }
});

test("the installed readonly Pi review tools page actual captured hunks and publish only anchored findings", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  const { agentDir, runtime } = await modelFixture(f);
  await fs.writeFile(f.source, Array.from({ length: 90 }, (_, index) => "Changed line " + (index + 1)).join("\n") + "\n");
  const draft = await f.service().create(f.scope, { mode: "unstaged" });
  const started = await f.service().prepareStart(f.scope, { id: draft.id, fingerprint: draft.fingerprint });
  const worktree = await createWorktreeService({ stateDir: f.stateDirectory }).create({ cwd: f.cwd, title: "Review tools test" });
  const taskId = "native-tool-fixture";
  const token = f.store.bindWorker({ reviewId: started.id, taskId, missionId: started.missionId, cwd: worktree.cwd });
  const env = { BEICHEN_MISSION_ROLE: "reviewer", BEICHEN_CODE_REVIEW_DB: f.database, BEICHEN_CODE_REVIEW_ID: started.id,
    BEICHEN_CODE_REVIEW_TASK_ID: taskId, BEICHEN_CODE_REVIEW_TOKEN: token };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  let session;
  try {
    const settingsManager = SettingsManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({ cwd: worktree.cwd, agentDir, settingsManager, noExtensions: true, noSkills: true,
      noContextFiles: true, additionalExtensionPaths: [extension("code-review-tools.ts")] });
    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);
    ({ session } = await createAgentSession({ cwd: worktree.cwd, agentDir, settingsManager, resourceLoader, modelRuntime: runtime,
      sessionManager: SessionManager.inMemory(worktree.cwd), tools: ["read_review_diff", "record_review_finding"] }));
    await session.bindExtensions({ mode: "rpc" });
    assert.deepEqual(session.getActiveToolNames(), ["read_review_diff", "record_review_finding"]);
    assert.equal(process.env.BEICHEN_CODE_REVIEW_TOKEN, undefined);
    assert.equal((await session.extensionRunner.emitToolCall({ type: "tool_call", toolCallId: "test-write", toolName: "write", input: {} })).block, true);
    const [reader, writer] = session.agent.state.tools;
    const read = async (input) => JSON.parse((await reader.execute("read", input)).content[0].text);
    const overview = await read({});
    assert.equal(overview.fingerprint, draft.fingerprint);
    const [file] = overview.items;
    const hunks = await read({ fileId: file.id });
    const [hunk] = hunks.items;
    const pagination = { fileId: file.id, hunkId: hunk.id };
    const first = await read(pagination);
    const next = await read({ ...pagination, offset: first.nextOffset });
    assert(first.items.length > 0 && first.nextOffset === first.items.length);
    const line = next.items.find(({ kind }) => kind === "add");
    const input = { ...pagination, revision: file.revision, quote: line.text, side: "new", line: line.newLine,
      severity: "low", title: "Review test line", body: "The fixture records its exact verified location." };
    await assert.rejects(writer.execute("unverified", { ...input, quote: "mismatched quote" }), /code_review_anchor_invalid/);
    const result = await writer.execute("verified", input);
    assert.equal(result.details.quote, line.text);
    assert.deepEqual((await f.service().details(f.scope, draft.id)).findings, [result.details]);
    assert.equal(await fs.readFile(path.join(worktree.cwd, "math.txt"), "utf8"), "original value\ncommon line\n");
    assert.equal((await f.reviews.list(f.cwd, { path: "math.txt" })).length, 0);
    assert.deepEqual(session.messages, []);
  } finally {
    await session?.dispose();
    delete globalThis[Symbol.for("beichen.code-review.worker-binding")];
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test("the desktop binding follows the actual Pi session and rejects A -> B -> A, restarts and directory changes", async (t) => {
  const f = await fixture(t);
  const backend = { id: "backend" };
  const life = { session: null, transition: null, scopeGeneration: 0 };
  let session = "session-a";
  const record = { closed: false, window: { isDestroyed: () => false }, backend,
    config: { cwd: f.cwd, surface: "codex", routeTier: "full" } };
  const workbench = {
    assertOpen(target) { if (target.closed) throw new Error("closed"); },
    life: () => life,
    async readState() {
      const previous = life.session;
      life.session = { id: session };
      if (previous && previous.id !== session) life.scopeGeneration++;
      return { sessionId: session };
    },
  };
  let shuttingDown = false;
  const bind = createCodeReviewRecordBinding({ getWorkbench: () => workbench, ensureBackend: (target) => target.backend,
    isEnabled: (config) => config.surface === "codex" && config.routeTier === "full", isShuttingDown: () => shuttingDown });
  const scope = await bind(record);
  assert.equal(scope.sessionId, "session-a");
  assert.equal(scope.cwd, await fs.realpath(f.cwd));
  scope.assertCurrent();
  // A -> B -> A inside one await: the session ID matches again but the scope generation moved.
  session = "session-b";
  await workbench.readState();
  session = "session-a";
  await workbench.readState();
  assert.throws(() => scope.assertCurrent(), /code_review_scope_unavailable/);
  const again = await bind(record);
  again.assertCurrent();
  record.backend = { id: "restarted" };
  assert.throws(() => again.assertCurrent(), /code_review_scope_unavailable/);
  record.backend = backend;
  const third = await bind(record);
  record.config = { ...record.config, cwd: path.join(f.cwd, "..") };
  assert.throws(() => third.assertCurrent(), /code_review_scope_unavailable/);
  record.config = { ...record.config, cwd: f.cwd, routeTier: "light" };
  await assert.rejects(bind(record), /code_review_scope_unavailable/);
  record.config = { ...record.config, routeTier: "full" };
  // A pending session switch settles before the scope is read.
  const switching = Promise.withResolvers();
  life.transition = switching.promise;
  const waiting = bind(record);
  session = "session-c";
  await workbench.readState();
  life.transition = null;
  switching.resolve();
  assert.equal((await waiting).sessionId, "session-c");
  shuttingDown = true;
  await assert.rejects(bind(record), /code_review_scope_unavailable/);
});

test("the app runtime never opens review storage for ordinary Missions and scopes change notices to the workspace", async (t) => {
  const f = await fixture(t);
  const handlers = new Map();
  const sent = [];
  const windowFor = (cwd, enabled = true) => ({ closed: false, config: { cwd, surface: "codex", routeTier: enabled ? "full" : "light" },
    window: { isDestroyed: () => false, webContents: { send: (channel) => sent.push([cwd, channel]) } } });
  const owner = windowFor(f.cwd);
  const windows = [owner, windowFor(f.root), windowFor(f.cwd, false)];
  const databasePath = path.join(f.stateDirectory, "runtime", "code-review.sqlite");
  const runtime = createCodeReviewRuntime({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler), removeHandler: (channel) => handlers.delete(channel) },
    recordForEvent: () => owner, scopeForRecord: async () => ({ ...f.scope, cwd: await fs.realpath(f.cwd) }),
    databasePath, commentsDatabasePath: path.join(f.stateDirectory, "runtime", "comments.sqlite"),
    stateDirectory: path.join(f.stateDirectory, "runtime"), missionDatabasePath: path.join(f.stateDirectory, "runtime", "missions.sqlite"),
    getMissions: () => undefined, resolveReviewExtension: () => extension("code-review-tools.ts"), listWindows: () => windows,
    isEnabled: (config) => config.surface === "codex" && config.routeTier === "full",
  });
  try {
    const ordinary = { id: "ordinary-task", missionId: crypto.randomUUID(), payload: { role: "executor" }, resource: { worktreeId: "x" } };
    assert.equal(runtime.workerExtras(ordinary), undefined);
    assert.equal(runtime.ownsMission(ordinary.missionId), false);
    assert.equal(runtime.ownsMission("not-a-uuid"), false);
    await assert.rejects(fs.stat(databasePath), /ENOENT/);
    assert.deepEqual([...handlers.keys()].toSorted(), ["code-review:attach-comment", "code-review:cancel", "code-review:command",
      "code-review:create", "code-review:details", "code-review:list", "code-review:start"]);
    const draft = await handlers.get("code-review:create")({ sender: 1 }, { mode: "unstaged" });
    assert.equal(draft.state, "draft");
    assert.deepEqual(sent, [[f.cwd, runtime.channel]]);
    assert.equal(runtime.ownsMission(draft.id), false, "a draft has no Mission until an explicit Start");
    assert.deepEqual((await handlers.get("code-review:list")({ sender: 1 })).map(({ id }) => id), [draft.id]);
    assert.equal(sent.length, 1, "reads do not notify");
  } finally { await runtime.dispose(); }
  assert.equal(handlers.size, 0);
  assert.equal(runtime.workerExtras({ missionId: crypto.randomUUID() }), undefined);
});
