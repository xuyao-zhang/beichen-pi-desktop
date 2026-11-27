"use strict";

const { realDirectory, pathKey } = require("../workspace/workspace-paths.cjs");
const { compileWorkflow, artifactPointer, identifier, issue } = require("./compiler.cjs");
const { WorkflowStore, workflowRow } = require("./store.cjs");

const IN_PROGRESS = new Set(["queued", "starting", "running", "awaiting_input", "cancelling"]);

function nativeState(body, plan) {
  if (!plan) return { state: body.state === "cancelling" ? "cancelled" : body.state };
  const tasks = plan.tasks.map(({ task }) => task).filter(Boolean);
  if (plan.state === "cancelled" && !tasks.length) return { state: "cancelled" };
  if (!tasks.length) return { state: body.state };
  if (tasks.some(({ state }) => IN_PROGRESS.has(state))) {
    if (body.state === "cancelling" || plan.state === "cancelled") return { state: "cancelling" };
    return { state: tasks.some(({ state }) => state === "awaiting_input") ? "awaiting_input" : "active" };
  }
  if (tasks.length !== plan.tasks.length) return { state: "failed", diagnostic: "workflow_incomplete_native_graph" };
  if (tasks.every(({ state }) => state === "completed")) return { state: "succeeded" };
  if ((plan.state === "cancelled" || body.state === "cancelling") && tasks.some(({ state }) => state === "cancelled")) return { state: "cancelled" };
  return { state: "failed", diagnostic: "workflow_task_failed" };
}

function recordAllowed(record) {
  return Boolean(record && !record.closed && !record.window?.isDestroyed?.() &&
    record.config?.surface === "codex" && record.config.routeTier === "full");
}

async function authorizedRoot(record) {
  if (!recordAllowed(record)) throw issue("scope_unavailable");
  const expected = record.config.cwd;
  const canonical = await realDirectory(expected);
  if (!recordAllowed(record) || pathKey(record.config.cwd) !== pathKey(expected)) throw issue("scope_unavailable");
  return canonical;
}

class WorkflowService {
  constructor({ databasePath, missionAdapter, artifactStore, scopeForRecord, notify = () => {} }) {
    this.store = new WorkflowStore(databasePath);
    this.missions = missionAdapter;
    this.artifacts = artifactStore;
    this.scopeForRecord = scopeForRecord;
    this.notify = notify;
    this.starting = new Map();
  }

  changed(root) {
    try { this.notify(root); } catch { /* A renderer failure cannot change durable state. */ }
  }

  async readPlan(scope, pointer) {
    let actual;
    try { actual = await this.artifacts.read(scope, pointer.id); }
    catch { throw issue("plan_artifact_unavailable"); }
    if (actual.kind !== "plan" || actual.id !== pointer.id || actual.revision !== pointer.revision || actual.contentHash !== pointer.contentHash) {
      throw issue("stale_plan_artifact");
    }
    return actual;
  }

  async create(record, input) {
    const root = await authorizedRoot(record);
    const scope = await this.scopeForRecord(record);
    if (pathKey(scope?.root) !== pathKey(root)) throw issue("scope_unavailable");
    const plan = input?.source === "plan" ? await this.readPlan(scope, artifactPointer(input.artifact)) : undefined;
    const compiled = await compileWorkflow({ root, input, artifact: plan });
    if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
    const draft = this.store.create(scope, compiled);
    this.changed(root);
    return draft;
  }

  async verifySource(row) {
    const body = workflowRow(row);
    if (body.origin.kind === "plan") await this.readPlan(this.store.sourceScope(row), body.origin.artifact);
  }

  async approve(record, id, input) {
    const root = await authorizedRoot(record);
    const row = this.store.scoped(id, root);
    this.store.verifyRevision(row, input?.revision, input?.contentHash);
    await this.verifySource(row);
    if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
    const approved = this.store.approve(id, root, input);
    this.changed(root);
    return approved;
  }

  async observe(record, body, plan) {
    if (!body.activeAttemptId || !["starting", "active", "awaiting_input", "cancelling"].includes(body.state)) return body;
    const resolved = plan ?? await this.missions.find(record, body.activeAttemptId);
    const { state, diagnostic } = nativeState(body, resolved);
    const next = this.store.settle(body.id, body.activeAttemptId, state, diagnostic);
    if (next.revision !== body.revision) this.changed(body.cwd);
    return next;
  }

  async list(record) {
    const root = await authorizedRoot(record);
    const list = this.store.list(root);
    for (const body of list) {
      if (body.activeAttemptId && ["starting", "active", "awaiting_input", "cancelling"].includes(body.state)) {
        await this.observe(record, body);
      }
    }
    return this.store.list(root);
  }

  async details(record, id) {
    const root = await authorizedRoot(record);
    const body = workflowRow(this.store.scoped(id, root));
    const mission = body.activeAttemptId ? await this.missions.find(record, body.activeAttemptId) : undefined;
    const observed = await this.observe(record, body, mission);
    return { workflow: observed, attempts: this.store.attempts(id), events: this.store.events(id), mission };
  }

  async start(record, id, input, action = "start") {
    const root = await authorizedRoot(record);
    if (this.starting.has(id)) throw issue("start_in_progress");
    const row = this.store.scoped(id, root);
    this.store.verifyRevision(row, input?.revision, input?.contentHash);
    await this.verifySource(row);
    if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
    if (this.starting.has(id)) throw issue("start_in_progress");
    const body = this.store.begin(id, root, input, action);
    const operation = this.dispatch(record, body);
    this.starting.set(id, operation);
    try {
      return await operation;
    } finally {
      this.starting.delete(id);
    }
  }

  async dispatch(record, body) {
    const attempt = body.activeAttemptId;
    this.changed(body.cwd);
    try {
      this.store.ensureStarting(body, () => this.missions.ensureDraft(body));
      const active = await this.missions.start(record, attempt);
      return this.observe(record, workflowRow(this.store.row(body.id)), active);
    } catch {
      const current = workflowRow(this.store.row(body.id));
      const native = await this.missions.find(record, attempt).catch(() => undefined);
      if (current.state === "cancelling") {
        if (native?.state !== "cancelled" && native) await this.missions.cancel(record, attempt);
        return this.observe(record, current);
      }
      if (native?.state === "active") return this.observe(record, current, native);
      const diagnostic = "workflow_dispatch_failed";
      const failed = this.store.settle(body.id, attempt, "failed", diagnostic);
      this.changed(body.cwd);
      return failed;
    }
  }

  async cancel(record, id) {
    const root = await authorizedRoot(record);
    const body = this.store.cancel(id, root);
    this.changed(root);
    if (body.state !== "cancelling") return body;
    const native = await this.missions.cancel(record, body.activeAttemptId);
    return this.observe(record, body, native);
  }

  async approvals(record, id) {
    const root = await authorizedRoot(record);
    const body = workflowRow(this.store.scoped(id, root));
    return body.activeAttemptId ? this.missions.approvals(record, body.activeAttemptId) : [];
  }

  async reply(record, id, input) {
    const root = await authorizedRoot(record);
    const body = workflowRow(this.store.scoped(id, root));
    const mission = body.activeAttemptId ? await this.missions.find(record, body.activeAttemptId) : undefined;
    if (!mission?.tasks.some(({ task }) => task?.id === identifier(input?.taskId))) throw issue("approval_scope_unavailable");
    const result = await this.missions.reply(record, input);
    if (result.submitted) {
      this.store.event(id, body.activeAttemptId, "native_approval_submitted", Date.now(),
        { taskId: input.taskId, requestId: identifier(input.requestId) });
      this.changed(root);
    }
    return result;
  }

  close() {
    return this.closing ??= (async () => {
      await Promise.allSettled(this.starting.values());
      this.missions.close();
      this.store.close();
    })();
  }
}

module.exports = { WorkflowService, authorizedRoot, nativeState };
