"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const { AutomationStore, TERMINAL, PAUSE_FENCE } = require("./store.cjs");
const { automationId, automationRevision } = require("./schema.cjs");
const { createObservationMonitor, fingerprintFile } = require("./observations.cjs");
const { canonicalProjectRoot, gitCommit, gitRepositoryFor } = require("./git.cjs");
const { startAutomationWebhook } = require("./webhook.cjs");
const { buildEscalationPrompt } = require("./triage.cjs");

const LEASE_MS = 30_000;

function safeIssue(error, fallback) {
  return typeof error?.message === "string" && /^[a-z][a-z_]{1,63}$/.test(error.message) ? error.message : fallback;
}

class AutomationService {
  constructor({
    databasePath, runner, clock = Date.now, notify = () => {}, onError = () => {},
    pollMs = 2_000, parallel = 2, webhookPort = 0, integration,
  }) {
    if (!Number.isInteger(pollMs) || pollMs < 50 || pollMs > 60_000 || !Number.isInteger(parallel) || parallel < 1 || parallel > 10 ||
        !Number.isInteger(webhookPort) || webhookPort < 0 || webhookPort > 65_535) throw new Error("invalid_automation_options");
    this.clock = clock;
    this.notify = notify;
    this.onError = onError;
    this.runner = runner;
    // r3-missions: { service: createWorkflowIntegration(...), projectWrite(record, label, operation) }.
    this.integration = integration;
    this.pollMs = pollMs;
    this.parallel = parallel;
    this.webhookPort = webhookPort;
    this.owner = crypto.randomUUID();
    this.store = new AutomationStore(databasePath);
    this.runner.bindAuthority?.(this.store);
    this.controllers = new Map();
    this.shutdown = new AbortController();
    this.monitor = createObservationMonitor({ store: this.store, onEvent: () => this.changed(), onWake: () => this.wake(), onDiagnostics: () => this.changed() });
  }

  changed() {
    try { this.notify(); } catch { this.onError("automation_notification_failed"); }
  }

  wake() {
    if (!this.timer || this.shutdown.signal.aborted || this.waking) return;
    this.waking = setTimeout(() => {
      this.waking = undefined;
      void this.pulse().catch(() => this.onError("automation_cycle_failed"));
    }, 30);
    this.waking.unref();
  }

  start() {
    if (this.shutdown.signal.aborted) throw new Error("automation_service_closed");
    if (this.timer) return;
    this.runner.startDispatcher?.();
    this.timer = setInterval(() => { void this.pulse().catch(() => this.onError("automation_cycle_failed")); }, this.pollMs);
    this.timer.unref();
    this.wake();
  }

  synchronizeWebhook() {
    return this.webhookTransition ??= this.reconcileWebhook().then(() => {
      if (!this.webhookIssue) return;
      this.webhookIssue = undefined;
      this.changed();
    }).catch(() => {
      const changed = !this.webhookIssue;
      this.webhookIssue = "webhook_listen_failed";
      if (changed) this.changed();
      this.onError(this.webhookIssue);
    }).finally(() => { this.webhookTransition = undefined; });
  }

  async reconcileWebhook() {
    const required = this.store.jobs({ enabledOnly: true }).some((job) => job.triggers.webhook && job.hasWebhookSecret);
    if (required && !this.webhook && !this.shutdown.signal.aborted) {
      this.webhook = await startAutomationWebhook({ store: this.store, port: this.webhookPort, clock: this.clock,
        onReceipt: () => { this.changed(); this.wake(); } });
      this.changed();
    } else if (!required && this.webhook) {
      await this.webhook.close();
      this.webhook = undefined;
      this.changed();
    }
  }

  pulse() {
    if (this.activeCycle) return this.activeCycle;
    if (this.shutdown.signal.aborted) return Promise.resolve();
    const signal = this.shutdown.signal;
    this.activeCycle = Promise.resolve().then(async () => {
      await this.synchronizeWebhook();
      signal.throwIfAborted();
      const now = this.clock();
      if (this.store.collectDue(now).length) this.changed();
      await this.monitor.poll(signal, now);
      signal.throwIfAborted();
      const operations = [];
      for (let i = 0; i < this.parallel; i++) {
        const entry = this.store.leaseNext(this.owner, this.clock(), LEASE_MS);
        if (!entry) break;
        operations.push(this.process(entry));
      }
      await Promise.all(operations);
    }).finally(() => { this.activeCycle = undefined; });
    return this.activeCycle;
  }

  async process({ receipt, definition }) {
    const controller = new AbortController();
    this.controllers.set(receipt.id, controller);
    const signal = AbortSignal.any([controller.signal, this.shutdown.signal]);
    const alive = () => this.store.renew(receipt.id, this.owner, this.clock(), LEASE_MS);
    const leaseTimer = setInterval(() => {
      if (!alive()) controller.abort(new Error("automation_lease_lost"));
    }, LEASE_MS / 3);
    leaseTimer.unref();
    const job = { ...definition, id: receipt.jobId, projectRoot: receipt.projectRoot };
    let observation;
    try {
      observation = await this.runner.inspect(receipt, job);
      let current = this.store.receipt(receipt.id);
      if (current.state === "cancelling" && !observation) {
        this.finish(receipt, { state: "cancelled", issue: current.issue ?? "user_cancelled" });
        return;
      }
      if (!observation && current.state === "dispatching") {
        signal.throwIfAborted();
        observation = await this.runner.start(receipt, job, {
          signal, canPublish: () => this.store.canPublish(receipt.id, this.owner, this.clock()) && !signal.aborted,
          holdPublication: () => this.store.holdPublication(receipt.id, this.owner, this.clock()),
        });
        this.changed();
      }
      if (!observation) throw new Error("automation_runner_missing");
      if (JSON.stringify(current.binding) !== JSON.stringify(observation.binding)) {
        if (!this.store.bind(receipt.id, this.owner, observation.binding, this.clock())) return;
        this.changed();
      }
      current = this.store.receipt(receipt.id);
      if (current.state === "cancelling" && !TERMINAL.has(observation.phase)) {
        observation = PAUSE_FENCE.has(current.issue)
          ? await this.runner.cancelUnstarted(current, job)
          : await this.runner.cancel(current, job);
        if (!observation) this.finish(receipt, { state: "cancelled", issue: current.issue ?? "user_cancelled" });
      }
      if (!observation) return;
      if (observation.phase === "running" && Number.isSafeInteger(observation.startedAt) &&
          (current.state === "dispatching" || (current.state === "cancelling" && PAUSE_FENCE.has(current.issue)))) {
        this.store.markRunning(receipt.id, this.owner, observation.startedAt, this.clock());
        this.changed();
      }
      if (TERMINAL.has(observation.phase)) {
        await this.finishObserved(current, job, observation);
      }
    } catch (error) {
      if (this.shutdown.signal.aborted) return;
      const current = this.store.receipt(receipt.id);
      if (current.state === "cancelling") {
        // Publication may already have reached the native scheduler. The next
        // receipt parses that authoritative state before acknowledging cancel.
        this.wake();
        return;
      }
      if (current.binding || observation?.binding) {
        this.onError(safeIssue(error, "automation_readback_failed"));
      } else if (current.state === "dispatching") {
        // Recheck the deterministic dispatch identity before declaring a failed
        // preparation. A native queue may exist if final readback failed.
        let previous;
        try { previous = await this.runner.inspect(current, job); } catch {
          this.onError("automation_reconciliation_failed");
          return;
        }
        if (previous) {
          this.store.bind(receipt.id, this.owner, previous.binding, this.clock());
          this.wake();
          return;
        }
        this.finish(receipt, { state: "failed", issue: safeIssue(error, "automation_dispatch_failed"),
          report: { phase: "failed", reason: safeIssue(error, "automation_dispatch_failed") } });
      }
    } finally {
      clearInterval(leaseTimer);
      this.controllers.delete(receipt.id);
      this.store.release(receipt.id, this.owner);
    }
  }

  async finishObserved(receipt, job, observation) {
    const signal = this.shutdown.signal;
    const { phase, report, startedAt, finishedAt, binding } = observation;
    let diff;
    let diagnostic;
    if (!report.resourcesHeld) {
      try { diff = await this.runner.capture(receipt, job, binding, signal); } catch (error) {
        if (this.shutdown.signal.aborted) return;
        diagnostic = safeIssue(error, "automation_diff_unavailable");
      }
    }
    this.finish(receipt, { state: phase, startedAt, finishedAt, issue: phase === "cancelled" ? receipt.issue ?? report.reason : report.reason,
      report: { ...report, phase, ...(diagnostic ? { diffIssue: diagnostic } : {}) }, diff });
  }

  finish(receipt, outcome) {
    if (this.store.finish(receipt.id, this.owner, outcome, this.clock())) this.changed();
  }

  list(projectRoot) {
    return {
      jobs: this.store.jobs({ projectRoot }).map((job) => ({ ...job, watchIssues: this.monitor.diagnostics(job.id) })),
      receipts: this.store.receipts({ projectRoot }),
      triage: this.store.inbox(projectRoot),
      webhookOrigin: this.webhook?.origin,
      webhookIssue: this.webhookIssue,
    };
  }

  create(projectRoot, definition) {
    const job = this.store.create(projectRoot, definition, this.clock());
    this.changed();
    return job;
  }

  update(projectRoot, { id, revision, definition }) {
    const job = this.store.update(id, projectRoot, revision, definition, this.clock());
    this.changed();
    this.wake();
    return job;
  }

  async setEnabled(projectRoot, { id, revision, enabled }) {
    automationRevision(revision);
    const record = this.store.validateJob(id, projectRoot, revision);
    const job = this.store.job(id);
    if (typeof enabled !== "boolean") throw new Error("invalid_activation");
    if (enabled && !record.enabled) {
      await this.runner.validate(job, this.shutdown.signal);
      const snapshots = [];
      if (job.triggers.gitRef) {
        const repository = await gitRepositoryFor(projectRoot, this.shutdown.signal);
        const target = job.triggers.gitRef;
        snapshots.push({ kind: "git", target, fingerprint: await gitCommit(repository, target, this.shutdown.signal) });
      }
      for (const target of job.triggers.paths ?? []) {
        snapshots.push({ kind: "file", target, fingerprint: await fingerprintFile(projectRoot, target, this.shutdown.signal) });
      }
      this.shutdown.signal.throwIfAborted();
      const active = this.store.setEnabled(id, projectRoot, revision, true, this.clock(), snapshots);
      this.changed();
      this.wake();
      return active;
    }
    const active = this.store.setEnabled(id, projectRoot, revision, enabled, this.clock());
    this.changed();
    this.wake();
    return active;
  }

  run(projectRoot, { id, revision, requestId }) {
    const result = this.store.manual(id, projectRoot, revision, requestId, this.clock());
    this.changed();
    this.wake();
    return result;
  }

  cancel(projectRoot, { receiptId }) {
    const receipt = this.store.requestCancel(receiptId, projectRoot, this.clock());
    if (receipt.state === "cancelling") this.controllers.get(receiptId)?.abort(new Error("user_cancelled"));
    this.changed();
    this.wake();
    return receipt;
  }

  async rotateWebhook(projectRoot, { id, revision }) {
    const result = this.store.rotateWebhook(id, projectRoot, revision, this.clock());
    await this.synchronizeWebhook();
    this.changed();
    return { ...result, url: this.webhook ? this.webhook.origin + "/v1/automations/" + id : undefined };
  }

  async review(projectRoot, { receiptId, revision, decision }) {
    const receipt = this.store.requireReceipt(automationId(receiptId), projectRoot);
    const item = this.store.triage(receiptId);
    if (!item || item.revision !== revision || item.state !== "pending") throw new Error("stale_automation_review");
    if (decision === "approved") {
      if (receipt.state !== "succeeded" || item.report.resourcesHeld || item.report.diffIssue || item.diff?.truncated) {
        throw new Error("automation_review_unavailable");
      }
      if (item.diff) {
        const job = this.store.job(receipt.jobId);
        const latest = await this.runner.capture(receipt, job, receipt.binding, this.shutdown.signal);
        if (latest.revision !== item.diff.revision || latest.truncated) throw new Error("automation_diff_changed");
      }
    }
    const updated = this.store.review(receiptId, projectRoot, revision, decision, this.clock());
    this.changed();
    return updated;
  }

  // r3-missions: Merge into project. The approved, unchanged diff of the
  // automation's own worktree becomes one change on its base commit (Git
  // snapshot, a fresh integration checkout), then is applied to the project
  // all or nothing after a Rewind checkpoint; the index is never touched.
  async merge(projectRoot, { receiptId, revision }, record) {
    if (!this.integration) throw new Error("automation_merge_unavailable");
    const receipt = this.store.requireReceipt(automationId(receiptId), projectRoot);
    const item = this.store.triage(receiptId);
    if (!item || item.revision !== revision || item.state !== "approved") throw new Error("stale_automation_review");
    if (!item.diff || item.diff.truncated || !receipt.binding?.baseCommit) throw new Error("automation_merge_unavailable");
    const job = this.store.job(receipt.jobId);
    const latest = await this.runner.capture(receipt, job, receipt.binding, this.shutdown.signal);
    if (latest.revision !== item.diff.revision || latest.truncated) throw new Error("automation_diff_changed");
    const id = crypto.randomUUID();
    const prepared = await this.integration.service.prepare({ id, project: projectRoot, base: receipt.binding.baseCommit,
      checkouts: [{ root: receipt.binding.cwd, label: receipt.jobTitle }], title: "Automation · " + receipt.jobTitle });
    try {
      if (prepared.state !== "ready") throw new Error(prepared.state === "empty" ? "automation_merge_empty" : "automation_merge_unavailable");
      const outcome = await this.integration.projectWrite(record, "Automation · " + receipt.jobTitle,
        () => this.integration.service.apply({ id, project: projectRoot, base: prepared.base, head: prepared.head, patchSha256: prepared.patchSha256 }));
      const files = prepared.files.map(({ path: file, added, removed }) => ({ path: file, added, removed }));
      const updated = this.store.recordMerge(receiptId, projectRoot, revision, outcome.applied
        ? { applied: true, files, head: prepared.head, appliedAt: this.clock() }
        : { applied: false, blocked: outcome.conflicts, files }, this.clock());
      this.changed();
      return updated;
    } finally {
      await this.integration.service.discard({ id, project: projectRoot }).catch(() => undefined);
    }
  }

  replan(projectRoot, { reportId, feedback } = {}) {
    const result = this.store.replan(reportId, projectRoot, feedback, this.clock());
    this.changed();
    this.wake();
    return { ok: true, runId: result.runId };
  }

  escalate(projectRoot, { reportId } = {}) {
    const receipt = this.store.requireReceipt(automationId(reportId), projectRoot);
    const item = this.store.triage(reportId);
    if (!item) throw new Error("automation_receipt_not_found");
    const prompt = buildEscalationPrompt({ receipt, item, projectRoot });
    let cwd = projectRoot;
    if (receipt.binding?.cwd) {
      try {
        if (fs.statSync(receipt.binding.cwd).isDirectory()) cwd = receipt.binding.cwd;
      } catch {
        cwd = projectRoot;
      }
    }
    this.store.recordEscalation(reportId, projectRoot, this.clock());
    this.changed();
    return { ok: true, prompt, cwd };
  }

  close() {
    return this.closing ??= (async () => {
      this.shutdown.abort();
      clearInterval(this.timer);
      clearTimeout(this.waking);
      this.monitor.close();
      await this.activeCycle?.catch(() => undefined);
      await this.webhookTransition;
      await this.webhook?.close();
      await this.runner.close?.();
      this.store.close();
    })();
  }
}

module.exports = { AutomationService, canonicalProjectRoot };
