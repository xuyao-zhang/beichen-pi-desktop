"use strict";

const { realDirectory, pathKey } = require("../workspace/workspace-paths.cjs");
const { compileWorkflow, compilePlanner, artifactPointer, identifier, issue, hashValue } = require("./compiler.cjs");
const { WorkflowStore, workflowRow } = require("./store.cjs");
const { failureReceipts } = require("./failures.cjs");
const { resumeLayout } = require("./resume.cjs");
const { policyOf, nextReasoning } = require("./guardrails.cjs");
const { bindChecks } = require("../orchestration/task-result.cjs");
const { policyReceipts } = require("./worker-policy.cjs");
const crypto = require("node:crypto");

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
  constructor({ databasePath, missionAdapter, artifactStore, scopeForRecord, verifyCiEvidence, notify = () => {}, ownsArtifactStore = false, resolveModel,
    integration, readPolicy }) {
    this.resolveModel = resolveModel;
    // r3-missions: readPolicy(root) -> the project rules and hooks a worker would carry (worker-policy.cjs).
    this.readPolicy = readPolicy;
    // { service: createWorkflowIntegration(...), status(workspaceId), projectWrite(record, label, operation) }
    this.integration = integration;
    this.store = new WorkflowStore(databasePath);
    this.missions = missionAdapter;
    this.artifacts = artifactStore;
    this.scopeForRecord = scopeForRecord;
    this.verifyCiEvidence = verifyCiEvidence;
    this.ownsArtifactStore = ownsArtifactStore;
    this.notify = notify;
    this.starting = new Map();
  }

  async policy(root) {
    if (!this.readPolicy) return undefined;
    try { return await this.readPolicy(root); }
    catch { throw issue("policy_unavailable"); }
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
    const compiled = await compileWorkflow({ root, input, artifact: plan, policy: await this.policy(root) });
    if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
    const draft = this.store.create(scope, compiled);
    this.changed(root);
    return draft;
  }

  async createCiRepair(record, { origin, title, tasks }) {
    const root = await authorizedRoot(record);
    const scope = await this.scopeForRecord(record);
    if (!this.verifyCiEvidence || origin?.kind !== "ci-repair" || !scope?.root || pathKey(scope.root) !== pathKey(root)) throw issue("ci_scope_unavailable");
    await this.verifyCiEvidence(scope, origin);
    const compiled = await compileWorkflow({ root, input: { source: "authored", title, tasks }, policy: await this.policy(root) });
    const current = await this.scopeForRecord(record);
    if (pathKey(await authorizedRoot(record)) !== pathKey(root) || current?.sessionId !== scope.sessionId ||
        current.taskId !== scope.taskId || !current.root || pathKey(current.root) !== pathKey(root)) throw issue("ci_scope_unavailable");
    await this.verifyCiEvidence(scope, origin);
    const definition = { cwd: compiled.cwd, title: compiled.title, tasks: compiled.tasks, origin, ...(compiled.policy ? { policy: compiled.policy } : {}) };
    const workflow = this.store.create(scope, { ...definition, contentHash: hashValue(definition) }, Date.now(), origin.evidenceId);
    this.changed(root);
    return workflow;
  }

  async createPlanner(record, input) {
    const root = await authorizedRoot(record);
    const scope = await this.scopeForRecord(record);
    if (pathKey(scope?.root) !== pathKey(root)) throw issue("scope_unavailable");
    const compiled = await compilePlanner(root, input, await this.policy(root));
    if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
    const draft = this.store.create(scope, compiled);
    this.changed(root);
    return draft;
  }

  async taskArtifactScope(record, body, key, requireSuccess) {
    if (!body.activeAttemptId) throw issue("native_attempt_unavailable");
    const plan = await this.missions.find(record, body.activeAttemptId);
    const step = plan?.tasks.find((item) => item.key === key);
    const task = step?.task;
    if (!task?.sessionId || !task.resource?.worktreeId || task.resourcesHeld ||
      (requireSuccess ? task.state !== "completed" : IN_PROGRESS.has(task.state))) {
      throw issue("task_artifacts_unavailable");
    }
    return { step, task, scope: { root: await realDirectory(task.cwd), sessionId: task.sessionId, taskId: task.id } };
  }

  async plannerArtifacts(record, id) {
    const root = await authorizedRoot(record);
    const body = workflowRow(this.store.scoped(id, root));
    if (body.origin.kind !== "planner") throw issue("not_a_planner");
    const { scope } = await this.taskArtifactScope(record, body, "plan", true);
    const actual = await this.artifacts.list(scope);
    return actual.filter((artifact) => artifact.kind === "plan");
  }

  async adoptPlan(record, id, input) {
    const root = await authorizedRoot(record);
    const body = workflowRow(this.store.scoped(id, root));
    if (body.origin.kind !== "planner") throw issue("not_a_planner");
    const { task, scope } = await this.taskArtifactScope(record, body, "plan", true);
    const artifact = await this.readPlan(scope, artifactPointer(input?.artifact));
    const compiled = await compileWorkflow({ root, artifact, policy: await this.policy(root), input: {
      source: "plan", artifact: input.artifact, title: input.title, models: body.origin.models, overrides: input.overrides,
    } });
    if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
    const { contentHash, ...value } = compiled;
    value.origin = { ...value.origin, planner: { id, attemptId: body.activeAttemptId, taskId: task.id } };
    const draft = this.store.create(scope, { ...value, contentHash: hashValue(value) });
    this.changed(root);
    return draft;
  }

  // ---- r3-missions: Planner review — comments on the Planner's plan and Request revision ----
  // Authority: the window's project, the Workflow's active attempt and the
  // Planner task's own session, task ID and checkout (the artifacts' scope).
  async plannerScope(record, id) {
    const root = await authorizedRoot(record);
    const body = workflowRow(this.store.scoped(id, root));
    if (body.origin.kind !== "planner") throw issue("not_a_planner");
    if (!body.activeAttemptId) throw issue("native_attempt_unavailable");
    const plan = await this.missions.find(record, body.activeAttemptId);
    const task = plan?.tasks.find((item) => item.key === "plan")?.task;
    if (!task?.sessionId || !task.resource?.worktreeId || task.resourcesHeld) throw issue("task_artifacts_unavailable");
    return { root, body, task, scope: { root: await realDirectory(task.cwd), sessionId: task.sessionId, taskId: task.id } };
  }

  async plannerReview(record, id, input) {
    const { scope, body, task } = await this.plannerScope(record, id);
    const revising = this.store.revising(body.id) && IN_PROGRESS.has(task.state);
    if (input?.artifactId === undefined) {
      return { artifacts: (await this.artifacts.list(scope)).filter((artifact) => artifact.kind === "plan"), revising };
    }
    const artifactId = identifier(input?.artifactId, "artifact_invalid");
    let artifact;
    let latest;
    try {
      latest = await this.artifacts.read(scope, artifactId);
      artifact = input?.revision === undefined || input.revision === latest.revision ? latest : await this.artifacts.read(scope, artifactId, input.revision);
    } catch { throw issue("plan_artifact_unavailable"); }
    if (artifact.kind !== "plan") throw issue("artifact_kind_invalid");
    const [comments, feedback] = await Promise.all([this.artifacts.comments(scope, artifactId), this.artifacts.feedback(scope, artifactId)]);
    return { artifact, latestRevision: latest.revision, comments, feedback, revising };
  }

  async plannerComment(record, id, input) {
    const { scope, root } = await this.plannerScope(record, id);
    let comment;
    try { comment = await this.artifacts.addComment(scope, input); }
    catch { throw issue("artifact_comment_rejected"); }
    this.changed(root);
    return comment;
  }

  async plannerResolveComment(record, id, input) {
    const { scope, root } = await this.plannerScope(record, id);
    let comment;
    try { comment = await this.artifacts.resolveComment(scope, input); }
    catch { throw issue("artifact_comment_rejected"); }
    this.changed(root);
    return comment;
  }

  // Resumes the read-only Planner in its saved session with the selected
  // comments as one prompt; its revision of the same plan cites the request.
  async requestRevision(record, id, input) {
    const { root, body, task, scope } = await this.plannerScope(record, id);
    if (body.state !== "succeeded" || task.state !== "completed" || this.store.revising(body.id)) throw issue("revision_unavailable");
    if (!this.missions.reviseTask) throw issue("revision_unavailable");
    const pointer = artifactPointer(input?.artifact);
    let queued;
    let envelope;
    try {
      queued = await this.artifacts.queueFeedback(scope, { artifactId: pointer.id, revision: pointer.revision, contentHash: pointer.contentHash,
        commentIds: input?.commentIds });
      envelope = await this.artifacts.prepareDelivery(scope, queued.id);
    } catch { throw issue("revision_comments_invalid"); }
    try {
      if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
      await this.missions.reviseTask(record, task.id, { text: envelope.message,
        revision: { requestId: envelope.requestId, attempt: envelope.attempt, artifactId: pointer.id, baseRevision: pointer.revision } });
    } catch (error) {
      await this.artifacts.markUnconfirmed(scope, envelope).catch(() => undefined);
      throw /^workflow_[a-z_]+$/.test(error?.message ?? "") ? error : issue("revision_unavailable");
    }
    const revised = this.store.beginRevision(id, root, { requestId: envelope.requestId, artifactId: pointer.id,
      baseRevision: pointer.revision, comments: queued.commentIds.length });
    this.changed(root);
    return revised;
  }

  async verificationArtifacts(record, id, taskKey) {
    const root = await authorizedRoot(record);
    const body = workflowRow(this.store.scoped(id, root));
    const { scope } = await this.taskArtifactScope(record, body, identifier(taskKey), false);
    return (await this.artifacts.list(scope)).filter((artifact) => artifact.kind === "verification");
  }

  async linkVerification(record, id, input) {
    const root = await authorizedRoot(record);
    const body = workflowRow(this.store.scoped(id, root));
    const { task, scope } = await this.taskArtifactScope(record, body, identifier(input?.taskKey), false);
    const pointer = artifactPointer(input?.artifact);
    let artifact;
    try { artifact = await this.artifacts.read(scope, pointer.id, pointer.revision); }
    catch { throw issue("verification_artifact_unavailable"); }
    if (artifact.kind !== "verification" || artifact.contentHash !== pointer.contentHash) throw issue("verification_artifact_stale");
    // Evidence-bound: each cited tool call is looked up in the host's own
    // ledger of this attempt's tasks (the task's own calls first).
    const plan = await this.missions.find(record, body.activeAttemptId);
    const owners = [task, ...(plan?.tasks ?? []).map(({ task: item }) => item).filter((item) => item && item.id !== task.id)];
    const ledger = [];
    const seen = new Set();
    for (const owner of owners) for (const entry of owner.result?.ledger ?? []) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      ledger.push({ ...entry, taskKey: owner.key });
    }
    const checks = bindChecks(artifact.content.checks.map(({ id, label, state, toolCallId }) => ({ id, label, state, ...(toolCallId ? { toolCallId } : {}) })), ledger)
      .map((check) => ({ ...check, ...(check.evidence === "bound" ? { taskKey: ledger.find((entry) => entry.id === check.toolCallId)?.taskKey } : {}) }));
    const linked = this.store.linkVerification(body, task.id, artifact, Date.now(), checks);
    this.changed(root);
    return linked;
  }

  async verifySource(row, record) {
    const body = workflowRow(row);
    if (body.origin.kind === "plan") await this.readPlan(this.store.sourceScope(row), body.origin.artifact);
    if (body.origin.kind === "ci-repair") {
      const owner = this.store.sourceScope(row);
      const current = await this.scopeForRecord(record);
      if (!this.verifyCiEvidence || current?.sessionId !== owner.sessionId || current.taskId !== owner.taskId ||
          !current.root || pathKey(current.root) !== pathKey(owner.root)) {
        throw issue("ci_scope_unavailable");
      }
      await this.verifyCiEvidence(owner, body.origin);
    }
  }

  async approve(record, id, input) {
    const root = await authorizedRoot(record);
    const row = this.store.scoped(id, root);
    this.store.verifyRevision(row, input?.revision, input?.contentHash);
    await this.verifySource(row, record);
    if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
    const approved = this.store.approve(id, root, input);
    this.changed(root);
    return approved;
  }

  async observe(record, body, plan) {
    if (!body.activeAttemptId || !["starting", "active", "awaiting_input", "cancelling"].includes(body.state)) return body;
    const resolved = plan ?? await this.missions.find(record, body.activeAttemptId);
    const { state, diagnostic } = nativeState(body, resolved);
    const failures = state === "failed" ? failureReceipts(body, resolved) : [];
    const next = this.store.settle(body.id, body.activeAttemptId, state, diagnostic, Date.now(), failures);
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
    const resumeAvailable = this.missions.resume && observed.state === "failed" &&
      Boolean(await this.resumeFrom(record, observed, mission).catch(() => undefined));
    const events = this.store.events(id);
    const guardrail = observed.state === "paused_for_decision" ? await this.escalation(observed, events) : undefined;
    const integration = this.integration ? this.store.integration(id) : undefined;
    // r3-missions: each worker's launch digests against the reviewed rules and hooks.
    const receipts = observed.policy && mission && this.missions.events
      ? policyReceipts(observed.policy, await this.missions.events(record, mission.id).catch(() => [])) : [];
    return { workflow: observed, attempts: this.store.attempts(id), events, verification: this.store.verifications(id),
      failures: this.store.failures(id), mission, resumeAvailable, ...(guardrail ? { guardrail } : {}),
      ...(receipts.length ? { policyReceipts: receipts } : {}),
      ...(this.integration ? { integrationAvailable: observed.state === "succeeded", ...(integration ? { integration } : {}) } : {}) };
  }

  // The structured decision offered at a Guardrail pause: the reviewed policy,
  // the repeated steps and the next reasoning level each model supports.
  async escalation(workflow, events = this.store.events(workflow.id)) {
    const policy = policyOf(workflow);
    const paused = [...events].reverse().find((event) => event.kind === "paused_for_decision" && Array.isArray(event.detail?.repeated));
    const keys = [...new Set((paused?.detail.repeated ?? []).map(({ taskKey }) => taskKey))];
    const steps = [];
    for (const key of keys) {
      const step = workflow.tasks.find((item) => item.key === key);
      if (!step) continue;
      let to;
      if (policy.escalate && this.resolveModel) {
        const model = await this.resolveModel(step.model).catch(() => undefined);
        to = nextReasoning(step.model.thinkingLevel, policy, model);
      }
      const streak = paused.detail.repeated.find((item) => item.taskKey === key)?.streak;
      steps.push({ taskKey: key, title: step.title, from: step.model.thinkingLevel, ...(to ? { to } : {}), ...(streak ? { streak } : {}) });
    }
    return { policy, steps, canEscalate: steps.some((step) => step.to) };
  }

  async resumeFrom(record, workflow, current) {
    if (!workflow.activeAttemptId) throw issue("resume_unavailable");
    const saved = this.store.layout(workflow.activeAttemptId);
    const active = current ?? await this.missions.find(record, workflow.activeAttemptId);
    if (saved && !active?.tasks.some(({ task }) => task)) {
      const original = await this.missions.find(record, saved.fromAttemptId);
      return resumeLayout({ ...workflow, activeAttemptId: saved.fromAttemptId }, original, this.store.layout(saved.fromAttemptId));
    }
    return resumeLayout(workflow, active, saved);
  }

  async start(record, id, input, action = "start") {
    const root = await authorizedRoot(record);
    if (this.starting.has(id)) throw issue("start_in_progress");
    const row = this.store.scoped(id, root);
    const current = this.store.verifyRevision(row, input?.revision, input?.contentHash);
    if (current.origin.kind === "planner" && !this.missions.plannerArtifacts) throw issue("planner_artifacts_unavailable");
    await this.verifySource(row, record);
    if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
    if (this.starting.has(id)) throw issue("start_in_progress");
    let layout;
    if (action === "resume") {
      if (!this.missions.resume) throw issue("resume_unavailable");
      if (current.state === "paused_for_decision") throw issue("guardrail_confirmation_required");
      if (current.state !== "failed" || !current.activeAttemptId) throw issue("resume_unavailable");
      layout = await this.resumeFrom(record, current);
      await this.missions.verifyResume?.(layout);
      if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
      if (this.starting.has(id)) throw issue("start_in_progress");
    }
    const body = this.store.begin(id, root, input, action, layout);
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
      this.store.ensureStarting(body, () => this.missions.ensureDraft(body, this.store.layout(attempt)));
      const active = await this.missions.start(record, attempt);
      return this.observe(record, workflowRow(this.store.row(body.id)), active);
    } catch (error) {
      const current = workflowRow(this.store.row(body.id));
      const native = await this.missions.find(record, attempt).catch(() => undefined);
      if (current.state === "cancelling") {
        if (native?.state !== "cancelled" && native) await this.missions.cancel(record, attempt);
        return this.observe(record, current);
      }
      if (native?.state === "active") return this.observe(record, current, native);
      const diagnostic = /^workflow_[a-z_]+$/.test(error?.message ?? "") ? error.message : "workflow_dispatch_failed";
      const failed = this.store.settle(body.id, attempt, "failed", diagnostic);
      this.changed(body.cwd);
      return failed;
    }
  }

  // ---- Integrate stage: completed Executor checkouts -> one reviewed change ----
  async integrationSources(record, workflow) {
    const completed = new Map();
    for (const attempt of this.store.attempts(workflow.id)) {
      const mission = await this.missions.find(record, attempt.id);
      for (const step of mission?.tasks ?? []) {
        const stepped = workflow.tasks.some((item) => item.key === step.key && item.component);
        if ((stepped || step.role === "executor") && step.task?.state === "completed" && step.task.resource?.worktreeId) completed.set(step.key, step.task);
      }
    }
    const checkouts = new Map();
    workflow.tasks.forEach((step, index) => {
      const task = completed.get(step.key);
      if (!task) return;
      // r3-missions: a fan-out component returns as the join of its last
      // steps' recorded checkouts (each already holds its prerequisites' work).
      if (step.component) {
        const entry = checkouts.get("component:" + step.component) ?? { component: step.component, index, keys: [], workspaceIds: [], commits: [] };
        entry.keys.push(step.key);
        entry.workspaceIds.push(task.resource.worktreeId);
        if (!workflow.tasks.some((other) => other.component === step.component && other.dependsOn.includes(step.key))) {
          if (!task.result?.checkout?.commit) throw issue("integration_checkout_unavailable");
          entry.commits.push({ label: step.key, commit: task.result.checkout.commit });
        }
        checkouts.set("component:" + step.component, entry);
        return;
      }
      const entry = checkouts.get(task.resource.worktreeId) ?? { workspaceId: task.resource.worktreeId, index, keys: [] };
      entry.keys.push(step.key);
      checkouts.set(entry.workspaceId, entry);
    });
    return [...checkouts.values()].sort((left, right) => left.index - right.index);
  }

  async prepareIntegration(record, id) {
    if (!this.integration) throw issue("integration_unavailable");
    const root = await authorizedRoot(record);
    const body = workflowRow(this.store.scoped(id, root));
    if (body.state !== "succeeded") throw issue("integration_unavailable");
    const existing = this.store.integration(id);
    if (existing && (existing.state === "ready" || existing.state === "conflicts")) throw issue("integration_pending");
    if (existing?.state === "applied" && existing.attemptId === body.activeAttemptId) throw issue("integration_applied");
    const sources = await this.integrationSources(record, body);
    if (!sources.length) throw issue("integration_nothing");
    let base;
    const checkouts = [];
    for (const source of sources) {
      let root;
      for (const workspaceId of source.workspaceIds ?? [source.workspaceId]) {
        const status = await this.integration.status(workspaceId);
        if (!status?.exists || !status.registered || !status.branchMatches || status.locked) throw issue("integration_checkout_unavailable");
        if (base && status.baseCommit !== base) throw issue("integration_base_mismatch");
        base = status.baseCommit;
        root ??= status.cwd;
      }
      checkouts.push(source.commits ? { commits: source.commits, label: source.keys.join(", ") } : { root, label: source.keys.join(", ") });
    }
    if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
    const integrationId = crypto.randomUUID();
    const result = await this.integration.service.prepare({ id: integrationId, project: root, base, checkouts, title: body.title });
    const { directory, state, ...detail } = result;
    const saved = this.store.saveIntegration(id, body.activeAttemptId, integrationId, state, { ...detail, sources: checkouts.map(({ label }) => label) });
    this.changed(root);
    return saved;
  }

  async applyIntegration(record, id, input) {
    if (!this.integration) throw issue("integration_unavailable");
    const root = await authorizedRoot(record);
    const body = workflowRow(this.store.scoped(id, root));
    const current = this.store.integration(id);
    if (!current || current.id !== input?.integrationId || current.state !== "ready" || current.head !== input?.head) throw issue("integration_changed");
    const outcome = await this.integration.projectWrite(record, "Workflow integration · " + body.title,
      () => this.integration.service.apply({ id: current.id, project: root, base: current.base, head: current.head, patchSha256: current.patchSha256 }));
    const { id: integrationId, workflowId, attemptId, state, createdAt, updatedAt, ...detail } = current;
    let saved;
    if (outcome.applied) {
      saved = this.store.saveIntegration(id, attemptId, integrationId, "applied", { ...detail, blocked: undefined, appliedAt: Date.now() });
      await this.integration.service.discard({ id: integrationId, project: root }).catch(() => undefined);
    } else {
      saved = this.store.saveIntegration(id, attemptId, integrationId, "ready", { ...detail, blocked: outcome.conflicts });
    }
    this.changed(root);
    return saved;
  }

  async discardIntegration(record, id, input) {
    if (!this.integration) throw issue("integration_unavailable");
    const root = await authorizedRoot(record);
    workflowRow(this.store.scoped(id, root));
    const current = this.store.integration(id);
    if (!current || current.id !== input?.integrationId || (current.state !== "ready" && current.state !== "conflicts" && current.state !== "empty")) {
      throw issue("integration_changed");
    }
    await this.integration.service.discard({ id: current.id, project: root });
    const { id: integrationId, workflowId, attemptId, state, createdAt, updatedAt, ...detail } = current;
    const saved = this.store.saveIntegration(id, attemptId, integrationId, "discarded", detail);
    this.changed(root);
    return saved;
  }

  async capabilities(record) {
    await authorizedRoot(record);
    return { plannerArtifacts: this.missions.plannerArtifacts, resume: this.missions.resume };
  }

  async resolveGuardrail(record, id, input) {
    const root = await authorizedRoot(record);
    if (input?.decision === "escalate") {
      const current = this.store.verifyRevision(this.store.scoped(id, root), input.revision, input.contentHash);
      if (current.state !== "paused_for_decision") throw issue("guardrail_decision_invalid");
      const { steps } = await this.escalation(current);
      const changes = steps.filter((step) => step.to).map(({ taskKey, from, to }) => ({ taskKey, from, to }));
      if (!changes.length) throw issue("escalation_unavailable");
      if (pathKey(await authorizedRoot(record)) !== pathKey(root)) throw issue("scope_unavailable");
      const escalated = this.store.escalate(id, root, input, changes);
      this.changed(root);
      return escalated;
    }
    const body = this.store.resolveGuardrail(id, root, input);
    this.changed(root);
    return body;
  }

  async cancel(record, id) {
    const root = await authorizedRoot(record);
    // r3-missions: stopping a Planner revision stops only that run; the plan stays.
    if (this.store.revising(id) && this.missions.cancelTask) {
      const { task } = await this.plannerScope(record, id);
      const body = this.store.cancel(id, root);
      this.changed(root);
      await this.missions.cancelTask(record, task.id);
      return this.observe(record, body);
    }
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
    const taskId = identifier(input?.taskId);
    const requestId = identifier(input?.requestId);
    if (!mission?.tasks.some(({ task }) => task?.id === taskId)) throw issue("approval_scope_unavailable");
    const approvals = await this.missions.approvals(record, body.activeAttemptId);
    if (!approvals.some((request) => request.id === requestId && request.taskId === taskId && request.state === "pending") ||
        pathKey(await authorizedRoot(record)) !== pathKey(root) ||
        this.store.scoped(id, root).attempt_id !== body.activeAttemptId) throw issue("approval_scope_unavailable");
    this.store.event(id, body.activeAttemptId, "native_approval_requested", Date.now(), { taskId, requestId });
    const result = await this.missions.reply(record, input);
    if (result.submitted) {
      this.store.event(id, body.activeAttemptId, "native_approval_submitted", Date.now(), { taskId, requestId });
      this.changed(root);
    }
    return result;
  }

  close() {
    return this.closing ??= (async () => {
      await Promise.allSettled(this.starting.values());
      try {
        await this.missions.close();
      } finally {
        try { this.store.close(); } finally { if (this.ownsArtifactStore) this.artifacts.close(); }
      }
    })();
  }
}

module.exports = { WorkflowService, authorizedRoot, nativeState };
