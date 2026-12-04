"use strict";

const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { MissionStore } = require("./mission-store.cjs");
const { normalizeReport, normalizeLedger, bindChecks } = require("./task-result.cjs");
const { pathsEqual, isPathInside } = require("../runtime-utils.cjs");

const HOLDING = new Set(["starting", "running", "awaiting_input", "cancelling"]);

// The same checkout and path exclusivity claim() applies, on public tasks.
function sharesCheckout(left, right) {
  return Boolean((left.resource.worktreeId && left.resource.worktreeId === right.resource.worktreeId)
    || (left.resource.affinity && left.resource.affinity === right.resource.affinity)
    || pathsEqual(left.cwd, right.cwd) || isPathInside(left.cwd, right.cwd) || isPathInside(right.cwd, left.cwd));
}

const MiB = 1024 * 1024;
const IDENTIFIER = /^[a-z\d][a-z\d._-]{0,127}$/i;
const AFFINITY = /^[a-z\d][a-z\d:._-]{0,127}$/i;
const ROLES = new Set(["planner", "executor", "reviewer"]);
const LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const TOKEN_LIMIT = 1e12;

function reportedModel(value) {
  if (!value || typeof value.provider !== "string" || !IDENTIFIER.test(value.provider) || typeof value.modelId !== "string"
    || !value.modelId || value.modelId.length > 240 || /[\x00-\x1f]/.test(value.modelId) || !LEVELS.has(value.thinkingLevel)) return undefined;
  return { provider: value.provider, modelId: value.modelId, thinkingLevel: value.thinkingLevel };
}

function reportedUsage(value) {
  const count = (item) => Number.isSafeInteger(item) && item >= 0 && item < TOKEN_LIMIT ? item : 0;
  return { input: count(value?.input), output: count(value?.output) };
}

function integer(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`Invalid ${name}`);
  return value;
}

function identifier(value, name, expression = IDENTIFIER) {
  if (typeof value !== "string" || !expression.test(value)) throw new Error(`Invalid ${name}`);
  return value;
}

function title(value, name) {
  if (typeof value !== "string" || !value.trim() || value.length > 160) throw new Error(`Invalid ${name}`);
  return value.trim();
}

function validateGraph(tasks) {
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  if (byKey.size !== tasks.length) throw new Error("Duplicate task key in workflow");
  const visited = new Set();
  const visiting = new Set();
  function visit(key) {
    if (visiting.has(key)) throw new Error("Workflow dependencies contain a cycle");
    if (visited.has(key)) return;
    const task = byKey.get(key);
    if (!task) throw new Error(`Unknown workflow dependency: ${key}`);
    visiting.add(key);
    for (const dependency of task.dependsOn) visit(dependency);
    visited.add(key);
    visiting.delete(key);
  }
  for (const { key } of tasks) visit(key);
}

const CHANGE_STATUSES = new Set(["added", "modified", "deleted", "reverted"]);
const ID_LIKE = /^[a-z\d][a-z\d._-]{0,127}$/i;
// r3-missions: the rules and hooks digests a worker reported at launch (electron/workflows/worker-policy.cjs).
const policyDigests = (value) => /^[a-f\d]{64}$/.test(value?.rules ?? "") && /^[a-f\d]{64}$/.test(value?.hooks ?? "")
  ? { rules: value.rules, hooks: value.hooks } : undefined;
const MAX_CHANGES = 500;

// Structured evidence a worker run produced: the validated finish_task report,
// the host-observed tool ledger, checks bound to that ledger, and the checkout
// changes the host measured. Only host-observed values become evidence.
function structuredResult(result) {
  const output = {};
  const ledger = normalizeLedger(result.ledger);
  if (ledger.length) output.ledger = ledger;
  if (result.report !== undefined) {
    try {
      output.report = normalizeReport(result.report);
      output.checks = bindChecks(output.report.checks, ledger);
    } catch { output.reportRejected = true; }
  }
  if (Array.isArray(result.changes?.changes)) {
    output.changes = result.changes.changes.slice(0, MAX_CHANGES).filter((item) => typeof item?.path === "string" && item.path.length <= 1024 &&
      CHANGE_STATUSES.has(item.status) && (item.sha256 === null || (typeof item.sha256 === "string" && item.sha256.length <= 128)))
      .map(({ path: file, status, sha256 }) => ({ path: file, status, sha256 }));
    if (result.changes.truncated || result.changes.changes.length > MAX_CHANGES) output.changesTruncated = true;
  }
  // r3-missions: a fan-out step's recorded checkout (seed -> result commit) and a join that stopped on conflicts.
  const oid = (value) => typeof value === "string" && /^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(value);
  if (oid(result.checkout?.seed) && oid(result.checkout?.commit)) {
    output.checkout = { seed: result.checkout.seed, commit: result.checkout.commit,
      ...(Number.isSafeInteger(result.checkout.joined) && result.checkout.joined > 1 ? { joined: result.checkout.joined } : {}) };
  }
  if (Array.isArray(result.join?.conflicts)) {
    output.join = { conflicts: result.join.conflicts.slice(0, 50).filter((item) => typeof item?.path === "string" && item.path.length <= 1024 &&
      Array.isArray(item.from)).map(({ path: file, from }) => ({ path: file, from: from.filter((key) => typeof key === "string" && ID_LIKE.test(key)).slice(0, 50) })) };
  }
  return output;
}

function resultCounts(structured) {
  if (!structured.report && !structured.ledger && !structured.changes) return undefined;
  const checks = structured.checks ?? [];
  return { reported: Boolean(structured.report), toolCalls: structured.ledger?.length ?? 0, changedFiles: structured.changes?.length ?? 0,
    checks: { bound: checks.filter((check) => check.evidence === "bound").length, claimed: checks.filter((check) => check.evidence !== "bound").length } };
}

function executionResult(result, payload) {
  if (!result || !["completed", "failed", "cancelled"].includes(result.state)) throw new Error("Worker returned no terminal state");
  if (result.state === "completed" && ((Number.isSafeInteger(result.exitCode) && result.exitCode !== 0) || result.signal)) {
    throw new Error("Worker completion contradicts its actual process exit");
  }
  const summary = {};
  for (const key of ["exitCode", "stdoutBytes", "stderrBytes"]) {
    if (Number.isSafeInteger(result[key])) summary[key] = result[key];
  }
  if (typeof result.signal === "string" && /^SIG[A-Z0-9]+$/.test(result.signal)) summary.signal = result.signal;
  let reason = typeof result.reason === "string" && AFFINITY.test(result.reason) ? result.reason : undefined;
  const structured = structuredResult(result);
  let state = result.state;
  // A task configured to require a result fails without a valid finish_task.
  if (state === "completed" && payload?.resultPolicy === "required" && !structured.report) {
    state = "failed";
    reason = "no-result";
  }
  const stored = { ...summary, ...structured };
  const counts = resultCounts(structured);
  return { state, reason, result: Object.keys(stored).length ? stored : undefined,
    event: Object.keys(summary).length || counts ? { ...summary, ...(counts ? { counts } : {}) } : undefined };
}

class MissionScheduler {
  constructor({ databasePath, adapters = {}, concurrency = 2, localModelConcurrency = 1, memoryBudgetBytes = Math.floor(os.totalmem() / 2),
    reserveBytes = 512 * MiB, freeMemory = os.freemem, pollMs = 200, leaseMs = 15_000, onChange = () => {}, onError = () => {},
    canDispatch = () => true }) {
    this.concurrency = integer(concurrency, 1, 10, "concurrency limit");
    this.localModelConcurrency = integer(localModelConcurrency, 1, this.concurrency, "local-model concurrency limit");
    this.reserveBytes = integer(reserveBytes, 0, Number.MAX_SAFE_INTEGER, "memory reserve");
    this.memoryBudgetBytes = integer(memoryBudgetBytes, 1, Number.MAX_SAFE_INTEGER, "memory budget");
    this.pollMs = integer(pollMs, 10, 5_000, "poll interval");
    this.leaseMs = integer(leaseMs, this.pollMs * 4, 120_000, "lease interval");
    this.freeMemory = freeMemory;
    this.onChange = onChange;
    this.onError = onError;
    this.canDispatch = canDispatch;
    this.adapters = new Map(Object.entries(adapters));
    this.owner = { id: randomUUID(), pid: process.pid };
    this.store = new MissionStore(databasePath);
    this.active = new Map();
    this.lastEvent = 0;
  }

  limits() {
    return { concurrency: this.concurrency, localModelConcurrency: this.localModelConcurrency };
  }

  // Changes take effect at the next dispatch decision. Running workers keep
  // their claims; a lower limit only delays further admissions.
  configure({ concurrency = this.concurrency, localModelConcurrency = this.localModelConcurrency } = {}) {
    if (this.closing) throw new Error("Mission scheduler is closing");
    const nextConcurrency = integer(concurrency, 1, 10, "concurrency limit");
    const nextLocal = integer(localModelConcurrency, 1, nextConcurrency, "local-model concurrency limit");
    this.concurrency = nextConcurrency;
    this.localModelConcurrency = nextLocal;
    this.tick();
    return this.limits();
  }

  async enqueue({ id = undefined, title: workflowTitle, tasks }, { beforePublish, afterPublish } = {}) {
    if (this.closing) throw new Error("Mission scheduler is closing");
    const mission = { id: id === undefined ? randomUUID() : identifier(id, "mission ID"), title: title(workflowTitle, "workflow title") };
    if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > 256) throw new Error("A workflow needs 1–256 tasks");
    const normalized = [];
    const directories = new Map();
    for (const task of tasks) {
      if (!task || typeof task !== "object" || typeof task.cwd !== "string" || !path.isAbsolute(task.cwd)) throw new Error("A task needs an absolute workspace");
      const key = identifier(task.key, "task key");
      const kind = identifier(task.kind, "worker kind");
      const adapter = this.adapters.get(kind);
      if (!adapter || typeof adapter.prepare !== "function") throw new Error(`No worker adapter for ${kind}`);
      let cwd = directories.get(task.cwd);
      if (!cwd) {
        cwd = await fs.realpath(task.cwd);
        if (!(await fs.stat(cwd)).isDirectory()) throw new Error("Task workspace is not a directory");
        directories.set(task.cwd, cwd);
      }
      const resource = task.resource ?? {};
      const localModel = resource.localModel === true;
      const memoryBytes = integer(resource.memoryBytes ?? (localModel ? 0 : 64 * MiB), 1, this.memoryBudgetBytes, "task memory estimate");
      const worktreeId = resource.worktreeId === undefined ? undefined : identifier(resource.worktreeId, "worktree ID").toLowerCase();
      // Local endpoints are limited by localModelConcurrency at every claim.
      // An implicit shared affinity would serialize them regardless of it.
      const affinity = resource.affinity === undefined ? undefined : identifier(resource.affinity, "affinity", AFFINITY).toLowerCase();
      const payload = await adapter.validate?.(task.payload, { cwd, resource: { localModel, memoryBytes, worktreeId, affinity } }) ?? task.payload;
      const payloadJson = JSON.stringify(payload ?? null);
      if (typeof payloadJson !== "string" || Buffer.byteLength(payloadJson, "utf8") > 256 * 1024) throw new Error("Task data is too large");
      if (task.dependsOn !== undefined && !Array.isArray(task.dependsOn)) throw new Error("Invalid task dependencies");
      const dependsOn = [...new Set((task.dependsOn ?? []).map((value) => identifier(value, "dependency key")))];
      const timeoutMs = integer(task.timeoutMs ?? 0, 0, 86_400_000, "execution timeout");
      normalized.push({ id: randomUUID(), key, title: title(task.title, "task title"), cwd, kind, payloadJson,
        worktreeId, affinity, localModel, memoryBytes, dependsOn, timeoutMs });
    }
    validateGraph(normalized);
    if (this.closing) throw new Error("Mission scheduler is closing");
    beforePublish?.();
    const result = this.store.enqueue(mission, normalized, Date.now());
    afterPublish?.();
    this.tick();
    return result;
  }

  start() {
    if (this.closing) throw new Error("Mission scheduler is closing");
    if (this.timer) return;
    this.store.recoverAll(Date.now(), this.leaseMs);
    this.timer = setInterval(() => this.tick(), this.pollMs);
    this.timer.unref();
    this.tick();
  }

  resumable() {
    if (this.closed) return [];
    return this.store.resumable(Date.now(), this.leaseMs);
  }

  resume(missionId) {
    if (this.closing || this.closed) throw new Error("Mission scheduler is closing");
    const result = this.store.resumeMission(identifier(missionId, "mission ID"), Date.now(), this.leaseMs);
    if (result.ok) this.tick();
    return { ok: result.ok, resumedTasks: result.resumedTasks };
  }

  notify() {
    const events = this.store.events({ after: this.lastEvent, limit: 1000 });
    if (events.length) {
      this.lastEvent = events.at(-1).sequence;
      try { this.onChange(); } catch (error) { this.onError(error); }
    }
  }

  tick() {
    if (this.closing) return;
    try {
      const now = Date.now();
      if (this.timer) {
        this.store.heartbeat(this.owner.id, now);
        for (const [id, job] of this.active) {
          const control = this.store.control(id, this.owner.id);
          if (control === "cancelling" || control === "lost") this.requestStop(job);
        }
        const freeBytes = integer(this.freeMemory(), 0, Number.MAX_SAFE_INTEGER, "available memory");
        while (this.active.size < this.concurrency && this.canDispatch()) {
          const task = this.store.claim({ owner: this.owner, now, leaseMs: this.leaseMs, concurrency: this.concurrency,
            localModelConcurrency: this.localModelConcurrency, freeBytes, reserveBytes: this.reserveBytes, budgetBytes: this.memoryBudgetBytes, adapters: this.adapters });
          if (!task) break;
          this.launch(task);
        }
      }
      this.notify();
    } catch (error) {
      this.onError(error);
    }
  }

  launch(task) {
    const job = { controller: new AbortController(), handle: null, stopping: null, promise: null };
    this.active.set(task.id, job);
    job.promise = this.runTask(job, task).catch((error) => this.onError(error)).finally(() => {
      this.active.delete(task.id);
      this.tick();
    });
  }

  requestStop(job) {
    job.controller.abort();
    if (job.handle && !job.stopping) job.stopping = Promise.resolve().then(() => job.handle.stop());
    // runTask awaits the same stop promise and owns its final task state.
    job.stopping?.catch(() => undefined);
  }

  async runTask(job, task) {
    let outcome = { state: "failed", reason: "worker-start-failed" };
    let started = false;
    let timer;
    try {
      if (task.timeoutMs) {
        timer = setTimeout(() => {
          try {
            this.store.cancel(task.id, Date.now(), "timeout");
            this.requestStop(job);
          } catch (error) { this.onError(error); }
        }, task.timeoutMs);
        timer.unref();
      }
      const { signal } = job.controller;
      job.handle = await this.adapters.get(task.kind).prepare(task, { signal });
      if (!job.handle || !Number.isSafeInteger(job.handle.pid) || job.handle.pid <= 0
        || typeof job.handle.run !== "function" || typeof job.handle.stop !== "function") throw new Error("Invalid worker lifecycle");
      if (!this.store.attach(task.id, this.owner.id, job.handle.pid) || signal.aborted) {
        outcome = { state: "cancelled", reason: "not-started" };
        return;
      }
      const launch = (send) => this.store.transaction(() => {
        signal.throwIfAborted();
        if (!this.canDispatch() || this.store.control(task.id, this.owner.id) !== "starting") {
          throw new Error("Mission launch was cancelled before Pi submission");
        }
        // Only the synchronous RPC write is inside this transaction. Pi's
        // acknowledgement and eventual response are handled after COMMIT.
        return send();
      });
      outcome = executionResult(await job.handle.run({ signal, launch, report: (update) => {
        if (!update || !["started", "tool", "turn", "awaiting_input", "resumed"].includes(update.kind)) return;
        const sessionId = typeof update.sessionId === "string" && IDENTIFIER.test(update.sessionId) ? update.sessionId : undefined;
        const activeTool = typeof update.activeTool === "string" && IDENTIFIER.test(update.activeTool) ? update.activeTool : undefined;
        const workerPid = Number.isSafeInteger(update.workerPid) && update.workerPid > 0 ? update.workerPid : undefined;
        const request = update.kind === "awaiting_input" ? approvalRequest(update.request) : undefined;
        if (update.kind === "awaiting_input" && !request) return;
        const telemetry = update.kind === "started"
          ? { role: ROLES.has(update.role) ? update.role : undefined, model: reportedModel(update.model), policy: policyDigests(update.policy) }
          : update.kind === "turn" ? { usage: reportedUsage(update.usage) }
            : update.kind === "tool" ? { toolStarted: update.toolStarted === true } : {};
        if (this.store.observe(task.id, this.owner.id, { kind: update.kind, sessionId, activeTool, workerPid, request, ...telemetry }, Date.now())) {
          if (update.kind === "started") started = true;
          this.notify();
        }
      } }), task.payload);
      if (!started && outcome.state === "completed") outcome = { state: "failed", reason: "no-observed-start" };
    } catch (error) {
      if (!job.controller.signal.aborted) this.onError(error);
      outcome = { state: "failed", reason: started ? "worker-failed" : "worker-start-failed" };
    } finally {
      clearTimeout(timer);
      this.requestStop(job);
      // Leave a live worker's durable claim in place when it cannot prove
      // termination. Recovery will fence its workspace after the lease expires.
      try {
        if (job.stopping) await job.stopping;
      } catch (error) {
        this.store.fence(task.id, this.owner.id, Date.now());
        throw error;
      }
      this.store.finish(task.id, this.owner.id, outcome, Date.now());
    }
  }

  cancel(taskId) {
    if (this.closed) throw new Error("Mission scheduler is closed");
    const task = this.store.cancel(identifier(taskId, "task ID"), Date.now());
    if (task.state === "cancelling" && this.active.has(taskId)) this.requestStop(this.active.get(taskId));
    this.tick();
    return task;
  }

  cancelPlan(missionId) {
    if (this.closed) throw new Error("Mission scheduler is closed");
    for (const id of this.store.cancelPlan(identifier(missionId, "mission ID"), Date.now())) {
      const job = this.active.get(id);
      if (job) this.requestStop(job);
    }
    this.tick();
  }

  list(missionId) { return this.store.list(missionId); }

  // Why each queued task of a mission is still waiting, from the same
  // conditions claim() applies in the same order. Read-only.
  waitReasons(missionId) {
    const all = this.store.list();
    const byId = new Map(all.map((task) => [task.id, task]));
    const holding = all.filter((task) => HOLDING.has(task.state) || (task.state === "interrupted" && task.resourcesHeld));
    const used = holding.reduce((sum, task) => sum + task.resource.memoryBytes, 0);
    const models = holding.filter((task) => task.resource.localModel).length;
    let free = 0;
    try { free = this.freeMemory(); } catch { free = 0; }
    const budget = Math.min(this.memoryBudgetBytes, free - this.reserveBytes);
    const reasons = new Map();
    for (const task of all) {
      if (task.missionId !== missionId || task.state !== "queued") continue;
      const pending = task.dependsOn.map((id) => byId.get(id)).filter((item) => item && item.state !== "completed");
      const blocker = holding.find((held) => sharesCheckout(task, held));
      const reason = pending.length ? { kind: "dependency", tasks: pending.map((item) => item.title) }
        : !this.adapters.has(task.kind) ? { kind: "unavailable" }
          : holding.length >= this.concurrency ? { kind: "slots", busy: holding.length, limit: this.concurrency }
            : task.resource.localModel && models >= this.localModelConcurrency ? { kind: "local-slots", busy: models, limit: this.localModelConcurrency }
              : used + task.resource.memoryBytes > budget ? { kind: "memory" }
                : blocker ? { kind: "checkout", task: blocker.title } : { kind: "next" };
      reasons.set(task.id, reason);
    }
    return reasons;
  }

  approvals(missionId) { return this.store.approvals(identifier(missionId, "mission ID")); }

  pendingApprovals(missionIds) { return this.store.pendingApprovals(missionIds.map((id) => identifier(id, "mission ID"))); }

  missionEvents(missionId, query = {}) {
    return this.store.missionEvents(identifier(missionId, "mission ID"), {
      after: integer(query.after ?? 0, 0, Number.MAX_SAFE_INTEGER, "event cursor"),
      limit: integer(query.limit ?? 400, 1, 1000, "event limit"),
    });
  }

  // Answers belong to the dispatcher that holds the live worker channel.
  connected(taskId) { return typeof this.active.get(taskId)?.handle?.reply === "function"; }

  // r3-missions: the live output tail and owner messages of a connected, running worker.
  liveWorker(taskId) {
    identifier(taskId, "task ID");
    const handle = this.active.get(taskId)?.handle;
    return typeof handle?.tail === "function" ? handle : undefined;
  }

  async replyApproval(taskId, requestId, value) {
    identifier(taskId, "task ID");
    identifier(requestId, "approval ID");
    const job = this.active.get(taskId);
    if (typeof job?.handle?.reply !== "function") throw new Error("The Mission worker is not connected to this app instance");
    const response = this.store.beginApproval(taskId, requestId, this.owner.id, Date.now(), (request) => approvalResponse(request, value));
    let sent = false;
    try {
      await job.handle.reply(response);
      sent = true;
    } finally {
      this.store.settleApproval(taskId, requestId, this.owner.id, Date.now(), sent);
      this.notify();
    }
    return { submitted: true };
  }

  events(query = {}) {
    return this.store.events({ taskId: query.taskId, after: integer(query.after ?? 0, 0, Number.MAX_SAFE_INTEGER, "event cursor"),
      limit: integer(query.limit ?? 200, 1, 1000, "event limit") });
  }

  close() {
    if (!this.closing) {
      this.closing = Promise.resolve().then(async () => {
        clearInterval(this.timer);
        for (const [id, job] of this.active) {
          this.store.cancel(id, Date.now(), "shutdown");
          this.requestStop(job);
        }
        await Promise.allSettled([...this.active.values()].map((job) => job.promise));
        this.store.close();
        this.closed = true;
      });
    }
    return this.closing;
  }
}

function approvalRequest(value) {
  if (typeof value?.id !== "string" || !IDENTIFIER.test(value.id) || !["confirm", "select", "input", "editor"].includes(value.method)) return undefined;
  const request = { id: value.id, method: value.method, title: String(value.title ?? "").slice(0, 512) };
  if (typeof value.message === "string") request.message = value.message.slice(0, 8_192);
  if (typeof value.prefill === "string") request.prefill = value.prefill.slice(0, 8_192);
  if (value.method === "select") {
    if (!Array.isArray(value.options) || value.options.length > 80 || value.options.some((item) => typeof item !== "string" || item.length > 512)) return undefined;
    request.options = value.options;
  }
  return request;
}

function approvalResponse(request, response) {
  if (response?.cancelled === true) return { id: request.id, cancelled: true };
  if (request.method === "confirm" && typeof response?.confirmed === "boolean") return { id: request.id, confirmed: response.confirmed };
  if (request.method === "select" && request.options.includes(response?.value)) return { id: request.id, value: response.value };
  if (["input", "editor"].includes(request.method) && typeof response?.value === "string" && response.value.length <= 8_192) {
    return { id: request.id, value: response.value };
  }
  throw new Error("The approval response does not match the Pi request");
}

module.exports = { MissionScheduler, validateGraph };
