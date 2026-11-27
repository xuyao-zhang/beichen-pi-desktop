import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { AutomationStore } from "../electron/automations/store.cjs";
import { AutomationService } from "../electron/automations/runtime.cjs";
import { createObservationMonitor } from "../electron/automations/observations.cjs";
import { startAutomationWebhook } from "../electron/automations/webhook.cjs";
import { createManagedAutomationRunner } from "../electron/automations/managed-runner.cjs";
import { registerAutomationIpc } from "../electron/automations/ipc.cjs";
import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";
import { MissionScheduler } from "../electron/orchestration/mission-scheduler.cjs";
import { createProcessTaskAdapter } from "../electron/orchestration/process-adapter.cjs";

const exercise = promisify(execFile);
const model = { provider: "offline-fixture", modelId: "verification-only", thinkingLevel: "off" };
const MiB = 1024 * 1024;

function definition(triggers = {}, instructions = "Run the configured verification") {
  return { title: "Project verification", role: "executor", instructions, selection: model, triggers };
}

async function git(cwd, ...args) {
  const result = await exercise("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } });
  return result.stdout.trimEnd();
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-automation-run-"));
  const project = path.join(root, "project");
  const extra = path.join(root, "extra");
  const dbPath = path.join(root, "app", "automation.sqlite");
  const missions = path.join(root, "app", "missions.sqlite");
  const closers = [];
  await Promise.all([fs.mkdir(project), fs.mkdir(extra)]);
  await git(project, "init", "-b", "main");
  await fs.writeFile(path.join(project, "tracked.txt"), "base\n");
  await git(project, "add", "--", "tracked.txt");
  await git(project, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "baseline");
  t.after(async () => {
    for (const close of closers.reverse()) await close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, project, extra, dbPath, missions, closers, workspace: createWorkspaceBridge(path.join(root, "app", "workspace")) };
}

async function until(read, timeout = 6500) {
  const deadline = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail("Expected automation state was not observed");
}

function processRunner(fixture, scheduler, script, workspace = fixture.workspace) {
  return createManagedAutomationRunner({
    scheduler, workspace, kind: "fixture",
    resolveConfiguredModel: (job) => ({
      id: job.selection.modelId, provider: job.selection.provider, reasoning: false, baseUrl: "https://fixture.invalid",
    }),
    taskPayload: (job) => ({ executable: process.execPath, args: [script, job.instructions] }),
  });
}

async function runtimeFixture(t, wrapWorkspace = (workspace) => workspace, wrapAdapter = (adapter) => adapter) {
  const f = await fixture(t);
  const script = path.join(f.root, "verification.cjs");
  await fs.writeFile(script, [
    'const fs = require("node:fs");',
    'if (process.argv[2] === "wait") { fs.writeFileSync("status.txt", "started child\\n"); setInterval(() => {}, 200); }',
    'else { fs.writeFileSync("tracked.txt", "updated by real local verification\\n");',
    '  fs.writeFileSync("evidence.txt", "scoped child ran\\n"); process.stdout.write("passed fixture"); }',
  ].join("\n"));
  const scheduler = new MissionScheduler({ databasePath: f.missions, adapters: {
    fixture: wrapAdapter(createProcessTaskAdapter({ executables: [process.execPath] })),
  }, pollMs: 20, reserveBytes: 0, memoryBudgetBytes: 2048 * MiB, freeMemory: () => 2048 * MiB });
  const runner = processRunner(f, scheduler, script, wrapWorkspace(f.workspace));
  const service = new AutomationService({ databasePath: f.dbPath, runner, pollMs: 80 });
  f.closers.push(() => scheduler.close(), () => service.close());
  scheduler.start();
  return { ...f, service, scheduler, runner, script };
}

test("native file notifications and Git ref observations persist only real changes across reopen", { timeout: 12_000 }, async (t) => {
  const f = await fixture(t);
  let store = new AutomationStore(f.dbPath);
  const wakes = [];
  let monitor = createObservationMonitor({ store, onWake: () => wakes.push(Date.now()) });
  f.closers.push(() => { monitor.close(); store.close(); });
  const job = store.create(f.project, definition({ gitRef: "refs/heads/main", paths: ["tracked.txt", "later.txt"] }));
  const enabled = store.setEnabled(job.id, f.project, job.revision, true);
  await monitor.poll();
  assert.deepEqual(store.receipts({ jobId: job.id }), []);

  await fs.writeFile(path.join(f.project, "tracked.txt"), "first new file content\n");
  await until(() => wakes.length > 0);
  await monitor.poll();
  const file = store.receipts({ jobId: job.id }).find((receipt) => receipt.trigger.kind === "file");
  assert.equal(file.trigger.target, "tracked.txt");
  const head = await git(f.project, "rev-parse", "HEAD");
  await git(f.project, "add", "--", "tracked.txt");
  await git(f.project, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "advance");
  const newHead = await git(f.project, "rev-parse", "HEAD");
  await monitor.poll();
  const ref = store.receipts({ jobId: job.id }).find((receipt) => receipt.trigger.kind === "git");
  assert.deepEqual(ref.trigger, { kind: "git", target: "refs/heads/main", before: head, after: newHead });
  monitor.close();
  store.close();
  store = new AutomationStore(f.dbPath);
  monitor = createObservationMonitor({ store });
  await monitor.poll();
  assert.equal(store.receipts({ jobId: job.id }).length, 2);
  await fs.writeFile(path.join(f.project, "later.txt"), "observed once");
  await monitor.poll();
  await monitor.poll();
  assert.equal(store.receipts({ jobId: job.id }).length, 3);
  assert.equal(store.receipts({ jobId: job.id })[0].trigger.before, "missing");

  const linked = path.join(f.project, "linked");
  await fs.symlink(f.extra, linked, process.platform === "win32" ? "junction" : "dir");
  const draft = store.update(job.id, f.project, enabled.revision, definition({ paths: ["linked/private.txt"] }));
  store.setEnabled(draft.id, f.project, draft.revision, true);
  await fs.writeFile(path.join(f.extra, "private.txt"), "outside");
  await monitor.poll();
  assert.deepEqual(monitor.diagnostics(job.id), ["linked_or_invalid_watch_path"]);
  assert.equal(store.receipts({ jobId: job.id }).length, 3);
});

async function chunkedPost(url, token) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: "POST", headers: {
      Authorization: "Bearer " + token, "Idempotency-Key": "overflow-chunked",
    } }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    });
    request.on("error", reject);
    request.write(Buffer.alloc(33_000));
    request.end(Buffer.alloc(33_000));
  });
}

test("authenticated loopback webhook bounds upload and rejects replay conflicts without retaining content", async (t) => {
  const f = await fixture(t);
  const store = new AutomationStore(f.dbPath);
  const ready = [];
  const server = await startAutomationWebhook({ store, onReceipt: (receipt) => ready.push(receipt) });
  f.closers.push(() => store.close(), () => server.close());
  const created = store.create(f.project, definition({ webhook: true }));
  const { job, token } = store.rotateWebhook(created.id, f.project, created.revision);
  store.setEnabled(job.id, f.project, job.revision, true);
  const url = server.origin + "/v1/automations/" + job.id;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+/);
  const header = { Authorization: "Bearer " + token, "Idempotency-Key": "actual-event-1" };
  const input = '{"content":"fixture-private-body"}';
  const post = (headers, body = input) => fetch(url, { method: "POST", headers, body });
  assert.equal((await post({})).status, 401);
  assert.equal((await post({ ...header, Origin: "https://untrusted.invalid" })).status, 403);
  assert.equal((await post(header, "x".repeat(66_000))).status, 413);
  assert.equal(await chunkedPost(url, token), 413);
  const accepted = await post(header);
  assert.equal(accepted.status, 202);
  const first = await accepted.json();
  assert.equal(first.receiptId, ready[0].id);
  const replay = await post(header);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).receiptId, first.receiptId);
  assert.equal((await post(header, "different content")).status, 409);
  assert.equal(ready.length, 1);
  assert.equal(store.receipts().length, 1);
  assert.equal(JSON.stringify(store.receipt(first.receiptId)).includes("fixture-private-body"), false);
  assert.equal((await fs.readFile(f.dbPath + "-wal")).includes(Buffer.from(token)), false);
});

test("real bounded managed process produces a persistent review diff while preserving source files", { timeout: 15_000 }, async (t) => {
  const f = await runtimeFixture(t);
  const { service, scheduler, project } = f;
  const originals = "user's independent edit\n";
  await fs.writeFile(path.join(project, "tracked.txt"), originals);
  const initialGit = await git(project, "status", "--porcelain=v2");
  const job = service.create(project, definition());
  await assert.rejects(async () => service.run(project, { id: job.id, revision: job.revision, requestId: "first" }), /automation_paused/);
  const enabled = await service.setEnabled(project, { id: job.id, revision: job.revision, enabled: true });
  const input = { id: job.id, revision: enabled.revision, requestId: "first" };
  const queued = service.run(project, input);
  assert.equal(service.run(project, input).receipt.id, queued.receipt.id);
  service.start();
  const item = await until(() => service.list(project).triage[0]);
  assert.equal(item.receipt.state, "succeeded");
  assert.equal(item.report.nativeState, "completed");
  assert.equal(item.report.result.exitCode, 0);
  assert.equal(item.diff.changes, 2);
  assert.match(item.diff.preview, /\+updated by real local verification/);
  assert.match(item.diff.preview, /\+scoped child ran/);
  assert.equal(item.diff.truncated, false);
  assert.equal(scheduler.list(queued.receipt.id).length, 1);
  assert.equal(item.receipt.binding.missionId, queued.receipt.id);
  assert.equal(await fs.readFile(path.join(project, "tracked.txt"), "utf8"), originals);
  assert.equal(await git(project, "status", "--porcelain=v2"), initialGit);
  assert.deepEqual(service.list(f.extra).receipts, []);

  const worktreeFile = path.join(item.receipt.binding.cwd, "tracked.txt");
  const review = { receiptId: item.receipt.id, revision: item.revision, decision: "approved" };
  await fs.writeFile(worktreeFile, "changed after report\n");
  await assert.rejects(service.review(project, review), /automation_diff_changed/);
  await fs.writeFile(worktreeFile, "updated by real local verification\n");
  assert.equal((await service.review(project, review)).state, "approved");
  assert.equal(await fs.readFile(path.join(project, "tracked.txt"), "utf8"), originals);
  await service.close();
  const reopened = new AutomationStore(f.dbPath);
  try {
    assert.equal(reopened.inbox(project)[0].state, "approved");
    assert.equal(reopened.inbox(project)[0].diff.revision, item.diff.revision);
  } finally {
    reopened.close();
  }
});

test("cancelling before queue publication compensates a real new checkout with no child dispatch", { timeout: 15_000 }, async (t) => {
  const delayed = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  const f = await runtimeFixture(t, (workspace) => ({
    ...workspace,
    async create(input) {
      const checkout = await workspace.create(input);
      delayed.resolve(checkout);
      await proceed.promise;
      return checkout;
    },
  }));
  const draft = f.service.create(f.project, definition());
  const active = await f.service.setEnabled(f.project, { id: draft.id, revision: draft.revision, enabled: true });
  const { receipt } = f.service.run(f.project, { id: draft.id, revision: active.revision, requestId: "cancel" });
  const cycle = f.service.pulse();
  try {
    await Promise.race([delayed.promise, cycle.then(() => assert.fail("The managed create gate was not observed"))]);
    assert.equal(f.service.cancel(f.project, { receiptId: receipt.id }).state, "cancelling");
  } finally {
    proceed.resolve();
  }
  await cycle;
  await f.service.pulse();
  assert.equal(f.service.list(f.project).receipts[0].state, "cancelled");
  assert.deepEqual(f.scheduler.list(receipt.id), []);
  assert.deepEqual(await f.workspace.list(), []);
});

test("an active isolated child actually stops and persists its cancellation", { timeout: 15_000 }, async (t) => {
  const f = await runtimeFixture(t);
  const draft = f.service.create(f.project, definition({}, "wait"));
  const active = await f.service.setEnabled(f.project, { id: draft.id, revision: draft.revision, enabled: true });
  const { receipt } = f.service.run(f.project, { id: draft.id, revision: active.revision, requestId: "child-stop" });
  f.service.start();
  const running = await until(() => f.service.list(f.project).receipts.find((item) => item.state === "running"));
  assert.equal(await fs.readFile(path.join(running.binding.cwd, "status.txt"), "utf8"), "started child\n");
  assert.equal(f.service.cancel(f.project, { receiptId: receipt.id }).state, "cancelling");
  const stopped = await until(() => f.service.list(f.project).triage.find((item) => item.receipt.state === "cancelled"));
  assert.equal(stopped.report.nativeState, "cancelled");
  assert.equal(f.scheduler.list(receipt.id)[0].state, "cancelled");
  assert.equal(await fs.stat(path.join(running.binding.cwd, "status.txt")).then((stat) => stat.isFile()), true);
});

test("management IPC derives its actual project from an authorized full-Code sender", async (t) => {
  const f = await runtimeFixture(t);
  const handlers = new Map();
  const config = (cwd) => ({ config: { surface: "codex", routeTier: "full", cwd } });
  const ipc = registerAutomationIpc({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), removeHandler: (name) => handlers.delete(name) },
    recordForEvent: (event) => event.sender === 1 ? config(f.project) : event.sender === 2 ? config(f.extra) : undefined,
    createService: () => f.service,
  });
  f.closers.push(() => ipc.dispose());
  const invoke = (sender, channel, input) => handlers.get("automation:" + channel)({ sender }, input);
  const job = await invoke(1, "create", { ...definition(), projectRoot: f.extra });
  assert.equal(job.projectRoot, f.project);
  assert.deepEqual((await invoke(2, "list")).jobs, []);
  await assert.rejects(invoke(2, "enable", { id: job.id, revision: job.revision, enabled: true }), /automation_not_found/);
  await assert.rejects(invoke(3, "list"), /automation_scope_unavailable/);
});


test("after reopening both stores an already published run yields one actual Inbox report", { timeout: 15_000 }, async (t) => {
  const f = await runtimeFixture(t);
  const draft = f.service.create(f.project, definition());
  const active = await f.service.setEnabled(f.project, { id: draft.id, revision: draft.revision, enabled: true });
  const { receipt } = f.service.run(f.project, { id: draft.id, revision: active.revision, requestId: "reopen" });
  await f.service.pulse();
  await until(() => f.scheduler.list(receipt.id).find((task) => task.state === "completed"));
  assert.equal(f.service.list(f.project).triage.length, 0);
  await f.service.close();
  await f.scheduler.close();

  const scheduler = new MissionScheduler({ databasePath: f.missions, adapters: {
    fixture: createProcessTaskAdapter({ executables: [process.execPath] }),
  }, pollMs: 20 });
  const reopened = new AutomationService({ databasePath: f.dbPath, runner: processRunner(f, scheduler, f.script) });
  f.closers.push(() => scheduler.close(), () => reopened.close());
  await reopened.pulse();
  await reopened.pulse();
  assert.equal(scheduler.list(receipt.id).length, 1);
  assert.equal(reopened.list(f.project).triage.length, 1);
  assert.equal(reopened.list(f.project).triage[0].receipt.id, receipt.id);
  assert.equal(reopened.list(f.project).triage[0].diff.changes, 2);
  assert.equal((await f.workspace.list()).length, 1);
});

test("background enable checks committed executable Git attributes without invoking the filter", async (t) => {
  const f = await runtimeFixture(t);
  const attributes = path.join(f.project, ".gitattributes");
  await fs.writeFile(attributes, "tracked.txt filter=automation-fixture\n");
  await git(f.project, "add", "--", ".gitattributes");
  await git(f.project, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "configure attributes");
  await git(f.project, "config", "filter.automation-fixture.process", "an-unavailable-background-program");
  const draft = f.service.create(f.project, definition());
  await assert.rejects(f.service.setEnabled(f.project, { id: draft.id, revision: draft.revision, enabled: true }), /unsafe_background_git_filter/);
  assert.equal(f.service.list(f.project).jobs[0].enabled, false);
  assert.deepEqual(f.scheduler.list(), []);
  assert.deepEqual(await f.workspace.list(), []);
});


test("pausing during the last real Git creation fences old admission even if the job is re-enabled", { timeout: 15_000 }, async (t) => {
  const delayed = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await runtimeFixture(t, (workspace) => ({
    ...workspace,
    async create(input) {
      const checkout = await workspace.create(input);
      delayed.resolve(checkout);
      await release.promise;
      return checkout;
    },
  }));
  const draft = f.service.create(f.project, definition());
  const active = await f.service.setEnabled(f.project, { id: draft.id, revision: draft.revision, enabled: true });
  const { receipt } = f.service.run(f.project, { id: draft.id, revision: active.revision, requestId: "pause-during-git" });
  const cycle = f.service.pulse();
  try {
    await Promise.race([delayed.promise, cycle.then(() => assert.fail("The Git create gate was not observed"))]);
    const paused = await f.service.setEnabled(f.project, { id: draft.id, revision: active.revision, enabled: false });
    assert.equal(f.service.store.receipt(receipt.id).issue, "job_paused");
    await f.service.setEnabled(f.project, { id: draft.id, revision: paused.revision, enabled: true });
  } finally {
    release.resolve();
  }
  await cycle;
  await f.service.pulse();
  assert.equal(f.service.store.receipt(receipt.id).state, "cancelled");
  assert.equal(f.service.store.receipt(receipt.id).issue, "job_paused");
  assert.deepEqual(f.scheduler.list(receipt.id), []);
  assert.deepEqual(await f.workspace.list(), []);
});

function delayedPreparation() {
  const prepared = Promise.withResolvers();
  const release = Promise.withResolvers();
  return {
    prepared, release,
    wrap(adapter) {
      return {
        ...adapter,
        async prepare(...args) {
          const child = await adapter.prepare(...args);
          prepared.resolve(child.pid);
          await release.promise;
          return child;
        },
      };
    },
  };
}

test("a second SQLite handle can pause a claimed native task before its supervisor launches work", { timeout: 15_000 }, async (t) => {
  const gate = delayedPreparation();
  const f = await runtimeFixture(t, undefined, gate.wrap);
  const external = new AutomationStore(f.dbPath);
  f.closers.push(() => external.close());
  const draft = f.service.create(f.project, definition());
  const active = await f.service.setEnabled(f.project, { id: draft.id, revision: draft.revision, enabled: true });
  const { receipt } = f.service.run(f.project, { id: draft.id, revision: active.revision, requestId: "second-handle" });
  try {
    await f.service.pulse();
    const pid = await gate.prepared.promise;
    assert.ok(pid > 0);
    assert.equal(f.scheduler.list(receipt.id)[0].state, "starting");
    external.setEnabled(active.id, f.project, active.revision, false);
  } finally {
    gate.release.resolve();
  }
  const stopped = await until(() => f.scheduler.list(receipt.id).find((task) => task.state === "cancelled"));
  assert.equal(stopped.startedAt, undefined);
  assert.ok(!f.scheduler.events({ taskId: stopped.id }).some(({ kind }) => kind === "started"));
  await assert.rejects(fs.stat(path.join(stopped.cwd, "evidence.txt")), { code: "ENOENT" });
  await f.service.pulse();
  assert.equal(external.receipt(receipt.id).state, "cancelled");
  assert.equal(external.receipt(receipt.id).issue, "job_paused");
});

test("pausing preserves a truly started child even before the automation receipt observed it", { timeout: 15_000 }, async (t) => {
  const gate = delayedPreparation();
  const f = await runtimeFixture(t, undefined, gate.wrap);
  const draft = f.service.create(f.project, definition({}, "wait"));
  const active = await f.service.setEnabled(f.project, { id: draft.id, revision: draft.revision, enabled: true });
  const { receipt } = f.service.run(f.project, { id: draft.id, revision: active.revision, requestId: "already-started" });
  try {
    await f.service.pulse();
    await gate.prepared.promise;
  } finally {
    gate.release.resolve();
  }
  const started = await until(() => f.scheduler.list(receipt.id).find((task) => task.state === "running"));
  assert.equal(f.service.store.receipt(receipt.id).state, "dispatching");
  await f.service.setEnabled(f.project, { id: draft.id, revision: active.revision, enabled: false });
  await f.service.pulse();
  assert.equal(f.service.store.receipt(receipt.id).state, "running");
  assert.equal(f.scheduler.list(receipt.id)[0].state, "running");
  const childStatus = await until(async () => {
    try {
      return await fs.readFile(path.join(started.cwd, "status.txt"), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return undefined;
      throw error;
    }
  });
  assert.equal(childStatus, "started child\n");
  f.service.cancel(f.project, { receiptId: receipt.id });
  await f.service.pulse();
  await until(() => f.scheduler.list(receipt.id).find((task) => task.state === "cancelled"));
  await f.service.pulse();
  assert.equal(f.service.store.receipt(receipt.id).state, "cancelled");
  assert.equal(f.service.store.receipt(receipt.id).issue, "user_cancelled");
});
