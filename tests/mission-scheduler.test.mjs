import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { MissionScheduler } from "../electron/orchestration/mission-scheduler.cjs";
import { createProcessTaskAdapter } from "../electron/orchestration/process-adapter.cjs";
import { createPiTaskAdapter } from "../electron/orchestration/pi-adapter.cjs";

const MiB = 1024 * 1024;
const base = fileURLToPath(new URL("..", import.meta.url));

async function until(read, description, timeout = 8_000) {
  const end = Date.now() + timeout;
  do {
    const actual = await read();
    if (actual) return actual;
    await delay(20);
  } while (Date.now() < end);
  assert.fail(`Timed out waiting for ${description}`);
}

async function exists(file) {
  try { await fs.stat(file); return true; } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return false;
  }
}

function isGone(pid) {
  try { process.kill(pid, 0); return false; } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return true;
  }
}

async function fixture(t) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-mission-test-"));
  const databasePath = path.join(root, "app-data", "mission.sqlite");
  const schedulers = [];
  t.after(async () => {
    await Promise.allSettled(schedulers.map((scheduler) => scheduler.close()));
    assert.equal(path.dirname(await fs.realpath(root)), temporary);
    await fs.rm(root, { recursive: true, force: true });
  });
  const cwd = {};
  for (const name of ["first", "first/nested", "second", "third", "fourth"]) {
    const directory = path.join(root, name);
    await fs.mkdir(directory, { recursive: true });
    cwd[name] = directory;
  }
  const errors = [];
  function scheduler(options = {}) {
    const service = new MissionScheduler({ databasePath, adapters: { process: createProcessTaskAdapter({ executables: [process.execPath] }) },
      memoryBudgetBytes: 32 * MiB, reserveBytes: 8 * MiB, freeMemory: () => 128 * MiB, pollMs: 25, leaseMs: 3_000,
      onError: (error) => errors.push(error), ...options });
    schedulers.push(service);
    return service;
  }
  return { root, databasePath, cwd, scheduler, errors };
}

const holdingProgram = [
  "const fs = require('node:fs');",
  "fs.writeFileSync('started', String(process.pid));",
  "const wait = setInterval(() => { if (!fs.existsSync('release')) return; clearInterval(wait); fs.writeFileSync('completed', 'done'); process.stdout.write('completed'); }, 10);",
].join("\n");

function processTask(key, cwd, { program = "require('node:fs').writeFileSync('completed', 'done'); process.stdout.write('completed');", resource = {}, dependsOn = [], timeoutMs } = {}) {
  return { key, title: key, cwd, kind: "process", payload: { executable: process.execPath, args: ["-e", program] },
    dependsOn, timeoutMs, resource: { memoryBytes: MiB, ...resource } };
}

function rows(service, mission) { return new Map(service.list(mission.missionId).map((task) => [task.key, task])); }

test("one durable dispatcher decision serializes canonical overlapping worktrees and respects real DAG completion", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const first = f.scheduler();
  const second = f.scheduler();
  const mission = await first.enqueue({ title: "Dependency fixture", tasks: [
    processTask("initial", f.cwd.first, { program: holdingProgram, resource: { worktreeId: "checkout-a" } }),
    processTask("nested", f.cwd["first/nested"]),
    processTask("same-tag", f.cwd.second, { resource: { worktreeId: "checkout-a" } }),
    processTask("independent", f.cwd.third),
    processTask("dependent", f.cwd.fourth, { dependsOn: ["initial"] }),
  ] });
  first.start();
  second.start();
  await until(() => exists(path.join(f.cwd.first, "started")), "first worker to write its PID");
  await until(() => rows(second, mission).get("independent").state === "completed", "independent checkout completion");
  assert.deepEqual(["nested", "same-tag", "dependent"].map((key) => rows(second, mission).get(key).state), ["queued", "queued", "queued"]);
  await fs.writeFile(path.join(f.cwd.first, "release"), "continue");
  await until(() => [...rows(first, mission).values()].every(({ state }) => state === "completed"), "all dependency-qualified workers to complete");
  assert.ok([...rows(first, mission).values()].every(({ result }) => result.exitCode === 0 && result.stdoutBytes > 0));
  const events = second.events();
  const parentId = rows(first, mission).get("initial").id;
  const dependentId = rows(first, mission).get("dependent").id;
  const completed = events.find((item) => item.taskId === parentId && item.kind === "completed");
  const started = events.find((item) => item.taskId === dependentId && item.kind === "started");
  assert.ok(completed.sequence < started.sequence);
  assert.equal(events.filter((item) => item.taskId === parentId && item.kind === "started").length, 1);
  assert.doesNotMatch(JSON.stringify(events), /writeFileSync/);
  assert.deepEqual(f.errors, []);
});

test("real cancellation terminates the worker, blocks dependents and releases the path for independent work", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const service = f.scheduler({ concurrency: 1 });
  const mission = await service.enqueue({ title: "Cancel fixture", tasks: [
    processTask("hold", f.cwd.first, { program: holdingProgram }),
    processTask("dependent", f.cwd.second, { dependsOn: ["hold"] }),
    processTask("reclaim", f.cwd.first),
  ] });
  service.start();
  const marker = path.join(f.cwd.first, "started");
  await until(() => exists(marker), "worker PID on disk");
  const workerPid = Number(await fs.readFile(marker, "utf8"));
  assert.ok(Number.isSafeInteger(workerPid) && workerPid > 0);
  const worker = await until(() => rows(service, mission).get("hold").state === "running" && rows(service, mission).get("hold"), "observed worker start");
  assert.equal(service.cancel(worker.id).state, "cancelling");
  await until(() => rows(service, mission).get("reclaim").state === "completed", "reclaimed workspace");
  assert.equal(rows(service, mission).get("hold").state, "cancelled");
  assert.equal(rows(service, mission).get("dependent").state, "blocked");
  await until(() => isGone(workerPid), "terminated process");
  assert.equal(await exists(path.join(f.cwd.second, "completed")), false);
  assert.deepEqual(service.events({ taskId: worker.id }).map(({ kind }) => kind), ["queued", "claimed", "started", "cancel_requested", "cancelled"]);
  assert.deepEqual(f.errors, []);
});

test("host memory reserve and local model slots delay tasks until both capacity conditions hold", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  let freeMemory = 0;
  const service = f.scheduler({ freeMemory: () => freeMemory });
  const mission = await service.enqueue({ title: "Admission fixture", tasks: [
    processTask("local-a", f.cwd.first, { program: holdingProgram, resource: { localModel: true, affinity: "device-a" } }),
    processTask("local-b", f.cwd.second, { resource: { localModel: true, affinity: "device-b" } }),
  ] });
  service.start();
  await delay(125);
  assert.deepEqual([...rows(service, mission).values()].map(({ state }) => state), ["queued", "queued"]);
  freeMemory = 128 * MiB;
  await until(() => exists(path.join(f.cwd.first, "started")), "CWD admitted after free memory increased");
  assert.equal(rows(service, mission).get("local-b").state, "queued");
  await fs.writeFile(path.join(f.cwd.first, "release"), "continue");
  await until(() => rows(service, mission).get("local-b").state === "completed", "locally limited follow-on work");
  assert.deepEqual(f.errors, []);
});

test("concurrent jobs are charged together against host free-memory reserve", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const service = f.scheduler({ freeMemory: () => 9 * MiB });
  const plan = await service.enqueue({ title: "Combined reservation", tasks: [
    processTask("budget-a", f.cwd.first, { program: holdingProgram }), processTask("budget-b", f.cwd.second),
  ] });
  service.start();
  await until(() => exists(path.join(f.cwd.first, "started")), "first budget claim");
  assert.equal(rows(service, plan).get("budget-b").state, "queued");
  await fs.writeFile(path.join(f.cwd.first, "release"), "continue");
  await until(() => rows(service, plan).get("budget-b").state === "completed", "remaining job after memory release");
  assert.deepEqual(f.errors, []);
});

test("the scheduler rejects cyclic workflows before storing any jobs", async (t) => {
  const f = await fixture(t);
  const service = f.scheduler();
  await assert.rejects(service.enqueue({ title: "Cycle", tasks: [
    processTask("a", f.cwd.first, { dependsOn: ["b"] }), processTask("b", f.cwd.second, { dependsOn: ["a"] }),
  ] }), /cycle/i);
  assert.deepEqual(service.list(), []);
  assert.deepEqual(service.events(), []);
  assert.throws(() => f.scheduler({ concurrency: 11 }), /concurrency/);
  assert.throws(() => createPiTaskAdapter({ open() {} }).validate({ text: "/reload" }), /slash command/);
});

test("a nonzero exit is persisted as failure and never releases a dependent", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  const service = f.scheduler();
  const mission = await service.enqueue({ title: "Exit-code fixture", tasks: [
    processTask("fail", f.cwd.first, { program: "process.stderr.write('failure fixture'); process.exitCode = 7;" }),
    processTask("dependent", f.cwd.second, { dependsOn: ["fail"] }),
  ] });
  service.start();
  await until(() => rows(service, mission).get("dependent").state === "blocked", "dependency failure");
  const failure = rows(service, mission).get("fail");
  assert.equal(failure.state, "failed");
  assert.equal(failure.result.exitCode, 7);
  assert.equal(failure.result.stderrBytes, Buffer.byteLength("failure fixture"));
  assert.equal(await exists(path.join(f.cwd.second, "completed")), false);
  assert.deepEqual(f.errors, []);
});

test("the Pi worker adapter prepares and shuts down an actual offline RPC child without sending a model prompt", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  const agentDir = path.join(f.root, "pi-offline");
  await fs.mkdir(agentDir);
  const cliPath = path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js");
  const commands = [];
  const child = spawn(process.execPath, [cliPath, "--mode", "rpc", "--offline", "--no-session", "--no-tools", "--no-extensions", "--no-skills",
    "--no-context-files", "--no-prompt-templates"], {
    cwd: f.cwd.first, windowsHide: true, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" }, stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
    await exited;
  });
  const returned = Promise.withResolvers();
  child.stdout.setEncoding("utf8");
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const event = JSON.parse(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      if (event.type === "response" && event.id === "offline-worker-state") {
        if (event.success) returned.resolve(event.data);
        else returned.reject(new Error(event.error));
      }
    }
  });
  child.stderr.resume();
  void exited.then(() => returned.reject(new Error("Pi offline worker closed")));
  const adapter = createPiTaskAdapter({ open: async () => ({
    pid: child.pid,
    command(payload) {
      assert.equal(payload.type, "get_state");
      commands.push(payload.type);
      child.stdin.write(`${JSON.stringify({ ...payload, id: "offline-worker-state" })}\n`);
      return returned.promise;
    },
    onEvent() { throw new Error("Boot-only fixture must not start the run"); },
    async stop() { child.stdin.end(); await exited; },
  }) });
  const controller = new AbortController();
  const handle = await adapter.prepare({ payload: { text: "Unsent fixture" }, cwd: f.cwd.first }, { signal: controller.signal });
  assert.equal(handle.pid, child.pid);
  await handle.stop();
  assert.deepEqual(commands, ["get_state"]);
});

test("reopening after a killed scheduler fences abandoned work and runs remaining queued tasks", { timeout: 25_000 }, async (t) => {
  const f = await fixture(t);
  const common = path.join(base, "electron", "orchestration");
  const fixtureProgram = [
    "const { MissionScheduler } = require(process.argv[1]);",
    "const { createProcessTaskAdapter } = require(process.argv[2]);",
    "const configuration = JSON.parse(process.argv[3]);",
    "const keeper = setInterval(() => {}, 1000);",
    "const local = new MissionScheduler({ databasePath: configuration.databasePath, concurrency: 1, reserveBytes: 0, memoryBudgetBytes: 33554432,",
    "  freeMemory: () => 134217728, pollMs: 25, leaseMs: 3000, adapters: { process: createProcessTaskAdapter({ executables: [process.execPath] }) } });",
    "local.enqueue({ title: 'Restart fixture', tasks: configuration.tasks }).then(() => local.start(), () => { clearInterval(keeper); process.exitCode = 1; });",
  ].join("\n");
  const worker = spawn(process.execPath, ["-e", fixtureProgram, path.join(common, "mission-scheduler.cjs"), path.join(common, "process-adapter.cjs"),
    JSON.stringify({ databasePath: f.databasePath, tasks: [processTask("abandoned", f.cwd.first, { program: holdingProgram }),
      processTask("blocked", f.cwd.second, { dependsOn: ["abandoned"] }), processTask("queued", f.cwd.first)] })], { windowsHide: true, stdio: "ignore" });
  const exited = once(worker, "exit");
  const pidFile = path.join(f.cwd.first, "started");
  let pid;
  try {
    await until(() => exists(pidFile), "disposable work child from the original scheduler");
    pid = Number(await fs.readFile(pidFile, "utf8"));
    assert.ok(Number.isSafeInteger(pid) && pid > 0);
    assert.equal(worker.kill("SIGKILL"), true);
  } finally {
    if (!worker.killed && worker.exitCode === null) worker.kill("SIGKILL");
    await exited;
  }
  const reopened = f.scheduler({ concurrency: 1 });
  reopened.start();
  await until(() => reopened.list().some((task) => task.key === "queued" && task.state === "completed"), "restart processing remaining work");
  assert.equal(reopened.list().find((task) => task.key === "abandoned").state, "interrupted");
  assert.equal(reopened.list().find((task) => task.key === "blocked").state, "blocked");
  await until(() => isGone(pid), "worker watchdog cleanup after parent death");
  assert.deepEqual(f.errors, []);
});

test("a queued task says what it waits for, in the order the dispatcher checks it", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  let free = 4 * MiB;
  // Not started: claims are made explicitly below, exactly as the dispatcher would.
  const service = f.scheduler({ concurrency: 2, localModelConcurrency: 1, memoryBudgetBytes: 4 * MiB, reserveBytes: 0, freeMemory: () => free });
  const mission = await service.enqueue({ title: "Waits", tasks: [
    processTask("hold", f.cwd.first),
    processTask("same", f.cwd["first/nested"]),
    processTask("after", f.cwd.second, { dependsOn: ["hold"] }),
    processTask("local-a", f.cwd.third, { resource: { localModel: true } }),
    processTask("local-b", f.cwd.fourth, { resource: { localModel: true } }),
  ] });
  const claim = () => service.store.claim({ owner: service.owner, now: Date.now(), leaseMs: 3_000, concurrency: service.concurrency,
    localModelConcurrency: service.localModelConcurrency, freeBytes: free, reserveBytes: 0, budgetBytes: 4 * MiB, adapters: service.adapters });
  const waits = () => {
    const byId = service.waitReasons(mission.missionId);
    return Object.fromEntries(service.list(mission.missionId).filter((task) => byId.has(task.id)).map((task) => [task.key, byId.get(task.id)]));
  };
  assert.deepEqual(waits(), { hold: { kind: "next" }, same: { kind: "next" }, after: { kind: "dependency", tasks: ["hold"] },
    "local-a": { kind: "next" }, "local-b": { kind: "next" } });
  assert.equal(claim().key, "hold");
  assert.deepEqual(waits(), { same: { kind: "checkout", task: "hold" }, after: { kind: "dependency", tasks: ["hold"] },
    "local-a": { kind: "next" }, "local-b": { kind: "next" } });
  // The next claim skips the checkout and the dependency, as reported.
  assert.equal(claim().key, "local-a");
  assert.deepEqual(waits()["local-b"], { kind: "slots", busy: 2, limit: 2 });
  service.configure({ concurrency: 3, localModelConcurrency: 1 });
  assert.deepEqual(waits()["local-b"], { kind: "local-slots", busy: 1, limit: 1 });
  service.configure({ concurrency: 3, localModelConcurrency: 2 });
  assert.deepEqual(waits()["local-b"], { kind: "next" });
  free = 2.5 * MiB;
  assert.deepEqual(waits()["local-b"], { kind: "memory" });
  assert.equal(claim(), undefined, "the dispatcher agrees: nothing fits in memory");
  // Finished and running tasks carry no wait.
  assert.equal(waits().hold, undefined);
});
