import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { MissionScheduler } = require("../electron/orchestration/mission-scheduler.cjs");
const { MissionStore } = require("../electron/orchestration/mission-store.cjs");
const { registerMissionIpc } = require("../electron/orchestration/mission-ipc.cjs");

const MiB = 1024 * 1024;

async function until(fn, timeout = 8_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await delay(20);
  }
  assert.fail("Timed out waiting for mission state");
}

function createFakeAdapter(executions, { holdKeys = new Set(), failKeys = new Set() } = {}) {
  const gates = new Map();
  return {
    gates,
    adapter: {
      validate(payload) {
        return payload ?? {};
      },
      async prepare(task) {
        return {
          pid: process.pid,
          async run({ signal, launch, report }) {
            launch(() => true);
            report({ kind: "started", sessionId: `sess-${task.key}`, workerPid: process.pid });
            executions.push(task.key);
            if (holdKeys.has(task.key)) {
              const gate = Promise.withResolvers();
              gates.set(task.key, gate);
              const onAbort = () => gate.resolve("aborted");
              signal.addEventListener("abort", onAbort, { once: true });
              const reason = await gate.promise;
              signal.removeEventListener("abort", onAbort);
              if (reason === "aborted" || signal.aborted) {
                return { state: "cancelled", reason: "shutdown" };
              }
            }
            if (failKeys.has(task.key)) {
              return { state: "failed", reason: "worker-failed" };
            }
            return { state: "completed", exitCode: 0 };
          },
          async stop() {
            const gate = gates.get(task.key);
            if (gate) gate.resolve("aborted");
          },
        };
      },
    },
  };
}

test("MissionStore & MissionScheduler recover interrupted DAG steps across restart and resume only unfinished steps", { timeout: 20_000 }, async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-mission-resume-"));
  const cwd = path.join(tmpRoot, "project");
  const dbPath = path.join(tmpRoot, "missions.sqlite");
  await fs.mkdir(cwd, { recursive: true });
  const closers = [];
  t.after(async () => {
    for (const close of closers.reverse()) await close();
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });

  // 1. Seed a 3-step DAG where step-1 finished, step-2 crashed mid-run (dead owner_pid), step-3 still queued.
  const store1 = new MissionStore(dbPath);
  const now = Date.now() - 60_000;
  const missionId = "mission-crash-1";
  store1.addPlan({
    id: missionId,
    title: "Refactor checkout flow",
    cwd,
    tasks: [
      { key: "step-1", title: "Analyze", role: "planner", text: "Analyze", workspaceKey: "main", dependsOn: [] },
      { key: "step-2", title: "Implement", role: "executor", text: "Implement", workspaceKey: "main", dependsOn: ["step-1"] },
      { key: "step-3", title: "Verify", role: "reviewer", text: "Verify", workspaceKey: "main", dependsOn: ["step-2"] },
    ],
    createdAt: now,
  });
  store1.claimPlan(missionId);
  const enqueued = store1.enqueue(
    { id: missionId, title: "Refactor checkout flow" },
    [
      { id: "t1", key: "step-1", title: "Analyze", cwd, kind: "fake", payloadJson: "{}", memoryBytes: 64 * MiB, localModel: false, timeoutMs: 0, dependsOn: [] },
      { id: "t2", key: "step-2", title: "Implement", cwd, kind: "fake", payloadJson: "{}", memoryBytes: 64 * MiB, localModel: false, timeoutMs: 0, dependsOn: ["step-1"] },
      { id: "t3", key: "step-3", title: "Verify", cwd, kind: "fake", payloadJson: "{}", memoryBytes: 64 * MiB, localModel: false, timeoutMs: 0, dependsOn: ["step-2"] },
    ],
    now,
  );
  assert.equal(enqueued.tasks.length, 3);

  // Mark step-1 completed, step-2 stuck running with a dead owner PID & expired heartbeat (simulating hard crash).
  store1.db.prepare("UPDATE tasks SET state='completed',started_at=?,finished_at=?,updated_at=? WHERE id='t1'").run(now + 100, now + 500, now + 500);
  store1.db.prepare("UPDATE tasks SET state='running',started_at=?,updated_at=?,owner_id='dead-owner',owner_pid=999999,worker_pid=NULL,heartbeat=? WHERE id='t2'")
    .run(now + 600, now + 700, now + 700);
  store1.close();

  // 2. Restart: open a fresh MissionScheduler on the same SQLite DB.
  const executions = [];
  const { adapter } = createFakeAdapter(executions);
  const scheduler = new MissionScheduler({
    databasePath: dbPath,
    adapters: { fake: adapter },
    pollMs: 25,
    leaseMs: 1_000,
    reserveBytes: 0,
    memoryBudgetBytes: 2048 * MiB,
    freeMemory: () => 2048 * MiB,
  });
  closers.push(() => scheduler.close());
  scheduler.start();

  // Startup recovery immediately marks step-2 interrupted and step-3 blocked (never stuck running).
  const afterRecovery = new Map(scheduler.list(missionId).map((task) => [task.key, task]));
  assert.equal(afterRecovery.get("step-1").state, "completed");
  assert.equal(afterRecovery.get("step-2").state, "interrupted");
  assert.equal(afterRecovery.get("step-3").state, "blocked");

  const cp = scheduler.store.checkpoint(missionId);
  assert.equal(cp.status, "interrupted");
  assert.deepEqual(cp.completedKeys, ["step-1"]);
  assert.deepEqual(cp.interruptedKeys, ["step-2"]);
  assert.deepEqual(cp.pendingKeys, ["step-3"]);

  // resumable() surfaces the interrupted mission cleanly.
  const resumableBefore = scheduler.resumable();
  assert.equal(resumableBefore.length, 1);
  assert.equal(resumableBefore[0].missionId, missionId);
  assert.equal(resumableBefore[0].title, "Refactor checkout flow");
  assert.equal(resumableBefore[0].totalTasks, 3);
  assert.equal(resumableBefore[0].completedTasks, 1);
  assert.equal(resumableBefore[0].pendingTasks, 2);
  assert.equal(resumableBefore[0].status, "interrupted");

  // 3. Resume: only step-2 and step-3 execute; step-1 is NOT re-run.
  const resumed = scheduler.resume(missionId);
  assert.deepEqual(resumed, { ok: true, resumedTasks: 2 });

  await until(() => scheduler.list(missionId).every((task) => task.state === "completed"));
  assert.deepEqual(executions, ["step-2", "step-3"], "completed step-1 must not be re-executed");
  assert.equal(scheduler.resumable().length, 0);
  assert.equal(scheduler.store.checkpoint(missionId).status, "completed");
});

test("Graceful shutdown interruption is resumable while normal failure is not, and IPC channels scope by project", { timeout: 20_000 }, async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-mission-ipc-resume-"));
  const cwdA = path.join(tmpRoot, "proj-a");
  const cwdB = path.join(tmpRoot, "proj-b");
  const dbPath = path.join(tmpRoot, "missions.sqlite");
  await fs.mkdir(cwdA, { recursive: true });
  await fs.mkdir(cwdB, { recursive: true });
  const closers = [];
  t.after(async () => {
    for (const close of closers.reverse()) await close();
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  });

  // First run: step-a1 completes, step-a2 is running when scheduler.close() shuts down gracefully.
  const run1Executions = [];
  const fake1 = createFakeAdapter(run1Executions, { holdKeys: new Set(["step-a2"]) });
  const scheduler1 = new MissionScheduler({
    databasePath: dbPath,
    adapters: { fake: fake1.adapter },
    pollMs: 20,
    leaseMs: 1_000,
    reserveBytes: 0,
    memoryBudgetBytes: 2048 * MiB,
    freeMemory: () => 2048 * MiB,
  });
  scheduler1.start();

  const missionA = "mission-shutdown-a";
  scheduler1.store.addPlan({
    id: missionA,
    title: "Graceful shutdown mission",
    cwd: cwdA,
    tasks: [
      { key: "step-a1", title: "Step A1", role: "planner", text: "A1", workspaceKey: "main", dependsOn: [] },
      { key: "step-a2", title: "Step A2", role: "executor", text: "A2", workspaceKey: "main", dependsOn: ["step-a1"] },
    ],
    createdAt: Date.now(),
  });
  scheduler1.store.claimPlan(missionA);
  await scheduler1.enqueue({
    id: missionA,
    title: "Graceful shutdown mission",
    tasks: [
      { key: "step-a1", title: "Step A1", kind: "fake", cwd: cwdA, payload: {}, dependsOn: [] },
      { key: "step-a2", title: "Step A2", kind: "fake", cwd: cwdA, payload: {}, dependsOn: ["step-a1"] },
    ],
  });

  await until(() => fake1.gates.has("step-a2"));
  await scheduler1.close();
  assert.deepEqual(run1Executions, ["step-a1", "step-a2"]);

  // Also add a permanently failed mission under cwdA to prove it is NOT resumable.
  const storeCheck = new MissionStore(dbPath);
  const failedId = "mission-failed-a";
  storeCheck.addPlan({
    id: failedId,
    title: "Failed mission",
    cwd: cwdA,
    tasks: [{ key: "bad", title: "Bad", role: "executor", text: "Bad", workspaceKey: "main", dependsOn: [] }],
    createdAt: Date.now(),
  });
  storeCheck.claimPlan(failedId);
  storeCheck.enqueue(
    { id: failedId, title: "Failed mission" },
    [{ id: "t-bad", key: "bad", title: "Bad", cwd: cwdA, kind: "fake", payloadJson: "{}", memoryBytes: 64 * MiB, localModel: false, timeoutMs: 0, dependsOn: [] }],
    Date.now(),
  );
  storeCheck.db.prepare("UPDATE tasks SET state='failed',reason='worker-failed',finished_at=? WHERE id='t-bad'").run(Date.now());
  storeCheck.close();

  // Reopen through registerMissionIpc with fake ipcMain.
  const handlers = new Map();
  const ipcMain = {
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); },
  };
  const run2Executions = [];
  const fake2 = createFakeAdapter(run2Executions);
  const scheduler2 = new MissionScheduler({
    databasePath: dbPath,
    adapters: { fake: fake2.adapter },
    pollMs: 20,
    leaseMs: 1_000,
    reserveBytes: 0,
    memoryBudgetBytes: 2048 * MiB,
    freeMemory: () => 2048 * MiB,
  });
  scheduler2.start();
  const missionIpc = registerMissionIpc({
    ipcMain,
    recordForEvent: (event) => event.record,
    createService: () => ({
      async resumable(record) {
        const real = await fs.realpath(record.config.cwd);
        const allowed = new Set(scheduler2.store.plans().filter((p) => p.cwd === real && p.state !== "cancelled").map((p) => p.id));
        return scheduler2.resumable().filter((item) => allowed.has(item.missionId));
      },
      async resume(_record, missionId) {
        return scheduler2.resume(missionId);
      },
      async close() { await scheduler2.close(); },
    }),
  });
  closers.push(() => missionIpc.dispose());

  assert.ok(handlers.has("workbench:mission-resumable"));
  assert.ok(handlers.has("workbench:mission-resume"));

  const recordA = { config: { cwd: cwdA, surface: "codex", routeTier: "full" } };
  const recordB = { config: { cwd: cwdB, surface: "codex", routeTier: "full" } };

  const listB = await handlers.get("workbench:mission-resumable")({ record: recordB });
  assert.equal(listB.length, 0, "other project must not see cwdA's resumable mission");

  const listA = await handlers.get("workbench:mission-resumable")({ record: recordA });
  assert.equal(listA.length, 1, "only the shutdown-interrupted mission is resumable, not the failed mission");
  assert.equal(listA[0].missionId, missionA);
  assert.equal(listA[0].completedTasks, 1);
  assert.equal(listA[0].pendingTasks, 1);

  const resumed = await handlers.get("workbench:mission-resume")({ record: recordA }, missionA);
  assert.deepEqual(resumed, { ok: true, resumedTasks: 1 });

  await until(() => scheduler2.list(missionA).every((task) => task.state === "completed"));
  assert.deepEqual(run2Executions, ["step-a2"]);
});
