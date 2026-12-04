"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { pathsEqual } = require("../runtime-utils.cjs");
const { automationId, automationRevision, definition, rootPath, OBSERVATION } = require("./schema.cjs");
const { checkTimestamp, nextOccurrence, latestOccurrence } = require("./schedule.cjs");

const MAX_JOBS = 256;
const MAX_WAITING = 24;
const MAX_LIST = 200;
const WEBHOOK_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const WATCH_VALUE = /^(?:missing|[a-f0-9]{40}|[a-f0-9]{64})$/;
const TERMINAL = new Set(["succeeded", "failed", "cancelled", "interrupted"]);
const PAUSE_FENCE = new Set(["job_paused", "job_changed"]);

function timingHash(token) {
  return crypto.createHash("sha256").update(token).digest();
}

function jobRow(row) {
  if (!row) return undefined;
  return {
    id: row.id, projectRoot: row.project_root, ...JSON.parse(row.definition), enabled: Boolean(row.enabled),
    revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at,
    nextDueAt: row.next_due ?? undefined, hasWebhookSecret: Boolean(row.webhook_digest),
  };
}

function receiptRow(row) {
  if (!row) return undefined;
  return {
    id: row.id, jobId: row.job_id, projectRoot: row.project_root, jobTitle: row.job_title,
    trigger: JSON.parse(row.trigger), state: row.state,
    receivedAt: row.received_at, updatedAt: row.updated_at, startedAt: row.started_at ?? undefined, finishedAt: row.finished_at ?? undefined,
    issue: row.issue ?? undefined, binding: row.binding ? JSON.parse(row.binding) : undefined,
  };
}

class AutomationStore {
  constructor(databasePath) {
    if (typeof databasePath !== "string" || !path.isAbsolute(databasePath)) throw new Error("invalid_automation_storage");
    fs.mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 });
    for (const filename of [databasePath, databasePath + "-wal", databasePath + "-shm"]) {
      const info = fs.lstatSync(filename, { throwIfNoEntry: false });
      if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)) throw new Error("invalid_automation_storage");
    }
    this.db = new DatabaseSync(databasePath);
    try {
      this.db.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
      if (this.db.prepare("PRAGMA user_version").get().user_version > 2) throw new Error("future_automation_storage");
      this.db.exec(
        "CREATE TABLE IF NOT EXISTS automation_jobs (" +
        "id TEXT PRIMARY KEY, project_root TEXT NOT NULL, definition TEXT NOT NULL, enabled INTEGER NOT NULL, revision INTEGER NOT NULL," +
        "created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, schedule_anchor INTEGER, next_due INTEGER, webhook_digest BLOB);" +
        "CREATE INDEX IF NOT EXISTS automation_due ON automation_jobs(enabled,next_due);" +
        "CREATE TABLE IF NOT EXISTS automation_observations (" +
        "job_id TEXT NOT NULL REFERENCES automation_jobs(id), kind TEXT NOT NULL, target TEXT NOT NULL, fingerprint TEXT NOT NULL," +
        "sequence INTEGER NOT NULL, PRIMARY KEY(job_id,kind,target));" +
        "CREATE TABLE IF NOT EXISTS automation_receipts (" +
        "id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES automation_jobs(id), project_root TEXT NOT NULL, job_title TEXT NOT NULL," +
        "event_key TEXT NOT NULL, trigger TEXT NOT NULL, definition TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN " +
        "('queued','dispatching','running','cancelling','succeeded','failed','cancelled','interrupted'))," +
        "received_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER, issue TEXT, binding TEXT," +
        "lease TEXT, lease_until INTEGER, UNIQUE(job_id,event_key));" +
        "CREATE INDEX IF NOT EXISTS automation_pending ON automation_receipts(state,received_at);" +
        "CREATE INDEX IF NOT EXISTS automation_job_receipts ON automation_receipts(job_id,received_at);" +
        "CREATE TABLE IF NOT EXISTS automation_triage (" +
        "receipt_id TEXT PRIMARY KEY REFERENCES automation_receipts(id), state TEXT NOT NULL CHECK (state IN ('pending','approved','dismissed','merged'))," +
        "revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, report TEXT NOT NULL, diff TEXT);",
      );
      this.transaction(() => {
        if (this.db.prepare("PRAGMA user_version").get().user_version === 2) return;
        this.db.exec("ALTER TABLE automation_jobs ADD COLUMN activation_revision INTEGER NOT NULL DEFAULT 1;" +
          " ALTER TABLE automation_receipts ADD COLUMN activation_revision INTEGER NOT NULL DEFAULT 0;");
        const now = Date.now();
        this.db.prepare("UPDATE automation_receipts SET state='cancelled',updated_at=?,finished_at=?,issue='job_changed' WHERE state='queued'")
          .run(now, now);
        this.db.prepare("UPDATE automation_receipts SET state='cancelling',updated_at=?,issue='job_changed' WHERE state='dispatching'").run(now);
        this.db.exec("PRAGMA user_version=2");
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() { this.db.close(); }

  transaction(operation) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  job(id) {
    return jobRow(this.rawJob(id));
  }

  rawJob(id) {
    return this.db.prepare("SELECT * FROM automation_jobs WHERE id=?").get(automationId(id));
  }

  jobs({ projectRoot, enabledOnly = false } = {}) {
    return this.db.prepare("SELECT * FROM automation_jobs WHERE (?=0 OR enabled=1) ORDER BY created_at DESC, id").all(Number(enabledOnly))
      .map(jobRow).filter((job) => !projectRoot || pathsEqual(job.projectRoot, projectRoot));
  }

  validateJob(id, projectRoot, revision) {
    const row = this.rawJob(id);
    if (!row || !pathsEqual(row.project_root, projectRoot)) throw new Error("automation_not_found");
    if (revision !== undefined && automationRevision(revision) !== row.revision) throw new Error("stale_automation");
    return row;
  }

  create(projectRoot, input, now = Date.now()) {
    checkTimestamp(now);
    const root = rootPath(projectRoot);
    const config = definition(input);
    return this.transaction(() => {
      if (this.db.prepare("SELECT COUNT(*) AS count FROM automation_jobs").get().count >= MAX_JOBS) throw new Error("automation_limit");
      const id = crypto.randomUUID();
      this.db.prepare("INSERT INTO automation_jobs(id,project_root,definition,enabled,revision,created_at,updated_at) VALUES(?,?,?,0,1,?,?)")
        .run(id, root, JSON.stringify(config), now, now);
      return this.job(id);
    });
  }

  resetObservations(id) {
    this.db.prepare("DELETE FROM automation_observations WHERE job_id=?").run(id);
  }

  fenceUnstarted(id, now, issue) {
    this.db.prepare("UPDATE automation_receipts SET state='cancelled',updated_at=?,finished_at=?,issue=? WHERE job_id=? AND state='queued'")
      .run(now, now, issue, id);
    this.db.prepare("UPDATE automation_receipts SET state='cancelling',updated_at=?,issue=? WHERE job_id=? AND state='dispatching'")
      .run(now, issue, id);
  }

  update(id, projectRoot, revision, input, now = Date.now()) {
    checkTimestamp(now);
    automationRevision(revision);
    const config = definition(input);
    return this.transaction(() => {
      const row = this.validateJob(id, projectRoot, revision);
      const previous = JSON.parse(row.definition);
      const next = JSON.stringify(config);
      if (next === row.definition) return jobRow(row);
      this.db.prepare("UPDATE automation_jobs SET definition=?,enabled=0,schedule_anchor=NULL,next_due=NULL,webhook_digest=?," +
        "revision=revision+1,activation_revision=activation_revision+1,updated_at=? WHERE id=?").run(next, config.triggers.webhook && previous.triggers.webhook ? row.webhook_digest : null, now, id);
      this.resetObservations(id);
      this.fenceUnstarted(id, now, "job_changed");
      return this.job(id);
    });
  }

  setEnabled(id, projectRoot, revision, enabled, now = Date.now(), snapshots = []) {
    checkTimestamp(now);
    automationRevision(revision);
    if (typeof enabled !== "boolean") throw new Error("invalid_activation");
    return this.transaction(() => {
      const row = this.validateJob(id, projectRoot, revision);
      if (Boolean(row.enabled) === enabled) return jobRow(row);
      const { triggers } = JSON.parse(row.definition);
      const anchor = enabled && triggers.schedule ? now : null;
      const next = anchor === null ? null : nextOccurrence(triggers.schedule, anchor, now);
      this.db.prepare("UPDATE automation_jobs SET enabled=?,schedule_anchor=?,next_due=?,revision=revision+1,activation_revision=activation_revision+1,updated_at=? WHERE id=?")
        .run(Number(enabled), anchor, next, now, id);
      this.resetObservations(id);
      if (!enabled) this.fenceUnstarted(id, now, "job_paused");
      for (const { kind, target, fingerprint } of snapshots) {
        this.db.prepare("INSERT INTO automation_observations VALUES(?,?,?,?,0)").run(id, kind, target, fingerprint);
      }
      return this.job(id);
    });
  }

  receipt(id) {
    return receiptRow(this.db.prepare("SELECT * FROM automation_receipts WHERE id=?").get(automationId(id)));
  }

  usesWorktree(workspaceId) {
    return Boolean(this.db.prepare(`SELECT 1 FROM automation_receipts WHERE binding IS NOT NULL
      AND state IN ('queued','dispatching','running','cancelling')
      AND json_extract(binding, '$.workspaceId')=? LIMIT 1`).get(automationId(workspaceId)));
  }

  receipts({ projectRoot, jobId, limit = 100 } = {}) {
    if (jobId !== undefined) automationId(jobId);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST) throw new Error("invalid_automation_limit");
    if (projectRoot !== undefined) rootPath(projectRoot);
    const collation = process.platform === "win32" ? " COLLATE NOCASE" : "";
    return this.db.prepare("SELECT * FROM automation_receipts WHERE (? IS NULL OR job_id=?)" +
      " AND (? IS NULL OR project_root=?" + collation + ") ORDER BY received_at DESC, rowid DESC LIMIT ?")
      .all(jobId ?? null, jobId ?? null, projectRoot ?? null, projectRoot ?? null, limit).map(receiptRow);
  }

  pendingCount(id) {
    return this.db.prepare("SELECT COUNT(*) AS count FROM automation_receipts WHERE job_id=? AND state NOT IN " +
      "('succeeded','failed','cancelled','interrupted')").get(id).count;
  }

  enqueue(row, key, trigger, now) {
    const duplicate = this.db.prepare("SELECT * FROM automation_receipts WHERE job_id=? AND event_key=?").get(row.id, key);
    if (duplicate) return { duplicate: true, receipt: receiptRow(duplicate) };
    if (this.pendingCount(row.id) >= MAX_WAITING) throw new Error("automation_queue_full");
    const id = crypto.randomUUID();
    this.db.prepare("INSERT INTO automation_receipts(id,job_id,project_root,job_title,event_key,trigger,definition,state,received_at,updated_at,activation_revision) " +
      "VALUES(?,?,?,?,?,?,?,'queued',?,?,?)").run(id, row.id, row.project_root, JSON.parse(row.definition).title, key,
      JSON.stringify(trigger), row.definition, now, now, row.activation_revision);
    return { duplicate: false, receipt: this.receipt(id) };
  }

  collectDue(now = Date.now()) {
    checkTimestamp(now);
    return this.transaction(() => {
      const rows = this.db.prepare("SELECT * FROM automation_jobs WHERE enabled=1 AND next_due IS NOT NULL AND next_due<=? ORDER BY next_due,id").all(now);
      const ready = [];
      for (const row of rows) {
        if (this.pendingCount(row.id) >= MAX_WAITING) continue;
        const { schedule } = JSON.parse(row.definition).triggers;
        const last = latestOccurrence(schedule, row.schedule_anchor, now) ?? row.next_due;
        // A wall-clock/tzdata change can move a previously scheduled civil time.
        const at = Math.max(row.next_due, last);
        const trigger = { kind: "schedule", scheduledAt: at,
          ...(row.next_due < at ? { coalescedFrom: row.next_due } : {}) };
        const result = this.enqueue(row, "schedule:" + at, trigger, now);
        this.db.prepare("UPDATE automation_jobs SET next_due=? WHERE id=?")
          .run(nextOccurrence(schedule, row.schedule_anchor, now), row.id);
        if (!result.duplicate) ready.push(result.receipt);
      }
      return ready;
    });
  }

  manual(id, projectRoot, revision, key, now = Date.now()) {
    checkTimestamp(now);
    automationRevision(revision);
    if (typeof key !== "string" || !OBSERVATION.test(key)) throw new Error("invalid_event_id");
    return this.transaction(() => {
      const row = this.validateJob(id, projectRoot, revision);
      if (!row.enabled) throw new Error("automation_paused");
      return this.enqueue(row, "manual:" + key, { kind: "manual" }, now);
    });
  }

  observe(id, revision, kind, target, fingerprint, now = Date.now()) {
    checkTimestamp(now);
    automationRevision(revision);
    if (!["git", "file"].includes(kind) || typeof fingerprint !== "string" || !WATCH_VALUE.test(fingerprint)) {
      throw new Error("invalid_observation");
    }
    return this.transaction(() => {
      const row = this.rawJob(id);
      if (!row?.enabled || row.revision !== revision) return undefined;
      const { gitRef, paths } = JSON.parse(row.definition).triggers;
      if (kind === "git" ? gitRef !== target : !paths?.includes(target)) throw new Error("invalid_observation_target");
      const previous = this.db.prepare("SELECT * FROM automation_observations WHERE job_id=? AND kind=? AND target=?").get(id, kind, target);
      if (!previous) {
        this.db.prepare("INSERT INTO automation_observations VALUES(?,?,?,?,0)").run(id, kind, target, fingerprint);
        return undefined;
      }
      if (previous.fingerprint === fingerprint || this.pendingCount(id) >= MAX_WAITING) return undefined;
      const eventId = ["observe", kind, timingHash(target).toString("hex"), row.revision, previous.sequence + 1].join(":");
      const data = { kind, target, before: previous.fingerprint, after: fingerprint };
      const result = this.enqueue(row, eventId, data, now);
      this.db.prepare("UPDATE automation_observations SET fingerprint=?,sequence=sequence+1 WHERE job_id=? AND kind=? AND target=?")
        .run(fingerprint, id, kind, target);
      return result.receipt;
    });
  }

  rotateWebhook(id, projectRoot, revision, now = Date.now()) {
    checkTimestamp(now);
    automationRevision(revision);
    return this.transaction(() => {
      const row = this.validateJob(id, projectRoot, revision);
      if (!JSON.parse(row.definition).triggers.webhook) throw new Error("webhook_not_configured");
      const token = crypto.randomBytes(32).toString("base64url");
      this.db.prepare("UPDATE automation_jobs SET webhook_digest=?,revision=revision+1,updated_at=? WHERE id=?")
        .run(timingHash(token), now, id);
      return { job: this.job(id), token };
    });
  }

  authenticateWebhook(id, token) {
    if (typeof token !== "string" || !WEBHOOK_TOKEN.test(token)) throw new Error("webhook_unauthorized");
    const row = this.rawJob(id);
    const active = row?.enabled && row.webhook_digest && JSON.parse(row.definition).triggers.webhook;
    const hash = active ? Buffer.from(row.webhook_digest) : Buffer.alloc(32);
    const matched = crypto.timingSafeEqual(hash, timingHash(token));
    if (!active || !matched) throw new Error("webhook_unauthorized");
    return row;
  }

  acceptWebhook({ id, token, eventId, digest, bytes }, now = Date.now()) {
    checkTimestamp(now);
    if (typeof eventId !== "string" || !OBSERVATION.test(eventId) || typeof digest !== "string" ||
        !/^[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > 65_536) {
      throw new Error("invalid_webhook_event");
    }
    return this.transaction(() => {
      const row = this.authenticateWebhook(id, token);
      const result = this.enqueue(row, "webhook:" + eventId, { kind: "webhook", eventId, digest, bytes }, now);
      if (result.receipt.trigger.digest !== digest) throw new Error("webhook_event_conflict");
      return result;
    });
  }
  requireReceipt(id, projectRoot) {
    const receipt = this.receipt(id);
    if (!receipt || !pathsEqual(receipt.projectRoot, projectRoot)) throw new Error("automation_receipt_not_found");
    return receipt;
  }

  leaseNext(owner, now, ttl) {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT r.* FROM automation_receipts r WHERE (r.lease_until IS NULL OR r.lease_until<=?) AND (" +
        "r.state IN ('dispatching','running','cancelling') OR (r.state='queued' AND EXISTS (" +
        "SELECT 1 FROM automation_jobs j WHERE j.id=r.job_id AND j.enabled=1 AND j.activation_revision=r.activation_revision) AND NOT EXISTS (" +
        "SELECT 1 FROM automation_receipts active WHERE active.job_id=r.job_id AND active.state IN ('dispatching','running','cancelling'))))" +
        " ORDER BY CASE WHEN r.state='cancelling' THEN 0 WHEN r.state='queued' THEN 2 ELSE 1 END,r.received_at,r.rowid LIMIT 1").get(now);
      if (!row) return undefined;
      const state = row.state === "queued" ? "dispatching" : row.state;
      this.db.prepare("UPDATE automation_receipts SET state=?,lease=?,lease_until=?,updated_at=? WHERE id=?")
        .run(state, owner, now + ttl, row.state === state ? row.updated_at : now, row.id);
      return { receipt: receiptRow({ ...row, state }), definition: JSON.parse(row.definition) };
    });
  }

  renew(id, owner, now, ttl) {
    return Boolean(this.db.prepare("UPDATE automation_receipts SET lease_until=? WHERE id=? AND lease=? AND lease_until>?")
      .run(now + ttl, id, owner, now).changes);
  }

  release(id, owner) {
    this.db.prepare("UPDATE automation_receipts SET lease=NULL,lease_until=NULL WHERE id=? AND lease=?").run(id, owner);
  }

  canPublish(id, owner, now) {
    return Boolean(this.db.prepare("SELECT 1 FROM automation_receipts r JOIN automation_jobs j ON j.id=r.job_id" +
      " WHERE r.id=? AND r.lease=? AND r.lease_until>? AND r.state='dispatching' AND j.enabled=1 AND r.activation_revision=j.activation_revision")
      .get(id, owner, now));
  }

  holdPublication(id, owner, now) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!this.canPublish(id, owner, now)) throw new Error("automation_dispatch_no_longer_authorized");
      return (published) => this.db.exec(published ? "COMMIT" : "ROLLBACK");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  canLaunch(id) {
    return Boolean(this.db.prepare("SELECT 1 FROM automation_receipts r JOIN automation_jobs j ON j.id=r.job_id" +
      " WHERE r.id=? AND r.state='dispatching' AND j.enabled=1 AND r.activation_revision=j.activation_revision").get(id));
  }

  launchIfAuthorized(id, launch) {
    return this.transaction(() => {
      if (!this.canLaunch(id)) return { state: "cancelled", reason: "automation-authorization-revoked" };
      return launch();
    });
  }

  bind(id, owner, binding, now) {
    return Boolean(this.db.prepare("UPDATE automation_receipts SET binding=?,updated_at=? WHERE id=? AND lease=? AND lease_until>?" +
      " AND state IN ('dispatching','running','cancelling')").run(JSON.stringify(binding), now, id, owner, now).changes);
  }

  markRunning(id, owner, startedAt, now) {
    this.db.prepare("UPDATE automation_receipts SET state='running',started_at=COALESCE(started_at,?),updated_at=?,issue=NULL" +
      " WHERE id=? AND lease=? AND lease_until>? AND (state='dispatching' OR (state='cancelling' AND issue IN ('job_paused','job_changed')))")
      .run(startedAt, now, id, owner, now);
  }

  requestCancel(id, projectRoot, now = Date.now()) {
    checkTimestamp(now);
    return this.transaction(() => {
      const receipt = this.requireReceipt(id, projectRoot);
      if (receipt.state === "queued") {
        this.db.prepare("UPDATE automation_receipts SET state='cancelled',updated_at=?,finished_at=?,issue='user_cancelled' WHERE id=?")
          .run(now, now, id);
      } else if (receipt.state === "dispatching" || receipt.state === "running" ||
          (receipt.state === "cancelling" && PAUSE_FENCE.has(receipt.issue))) {
        this.db.prepare("UPDATE automation_receipts SET state='cancelling',updated_at=?,issue='user_cancelled' WHERE id=?")
          .run(now, id);
      }
      return this.receipt(id);
    });
  }

  finish(id, owner, { state, issue, report, diff, startedAt, finishedAt }, now) {
    if (!TERMINAL.has(state)) throw new Error("invalid_automation_outcome");
    return this.transaction(() => {
      const changed = this.db.prepare("UPDATE automation_receipts SET state=?,issue=?,updated_at=?,started_at=COALESCE(started_at,?)," +
        " finished_at=?,lease=NULL,lease_until=NULL WHERE id=? AND lease=? AND lease_until>? AND state IN ('dispatching','running','cancelling')")
        .run(state, issue ?? null, now, startedAt ?? null, finishedAt ?? now, id, owner, now);
      if (!changed.changes) return false;
      if (report) this.db.prepare("INSERT INTO automation_triage VALUES (?,'pending',1,?,?,?)")
        .run(id, now, JSON.stringify(report), diff ? JSON.stringify(diff) : null);
      return true;
    });
  }

  triage(receiptId) {
    const row = this.db.prepare("SELECT * FROM automation_triage WHERE receipt_id=?").get(automationId(receiptId));
    if (!row) return undefined;
    return {
      receipt: this.receipt(receiptId), state: row.state, revision: row.revision, updatedAt: row.updated_at,
      report: JSON.parse(row.report), diff: row.diff ? JSON.parse(row.diff) : undefined,
    };
  }

  inbox(projectRoot, limit = 50) {
    rootPath(projectRoot);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST) throw new Error("invalid_automation_limit");
    const collation = process.platform === "win32" ? " COLLATE NOCASE" : "";
    return this.db.prepare("SELECT a.receipt_id FROM automation_triage a JOIN automation_receipts r ON a.receipt_id=r.id" +
      " WHERE r.project_root=?" + collation + " ORDER BY a.updated_at DESC, a.receipt_id LIMIT ?")
      .all(projectRoot, limit).map(({ receipt_id }) => this.triage(receipt_id));
  }

  review(receiptId, projectRoot, revision, decision, now = Date.now()) {
    checkTimestamp(now);
    automationRevision(revision);
    if (!["approved", "dismissed"].includes(decision)) throw new Error("invalid_automation_disposition");
    return this.transaction(() => {
      this.requireReceipt(receiptId, projectRoot);
      const changed = this.db.prepare("UPDATE automation_triage SET state=?,revision=revision+1,updated_at=?" +
        " WHERE receipt_id=? AND revision=? AND state='pending'").run(decision, now, receiptId, revision);
      if (!changed.changes) throw new Error("stale_automation_review");
      return this.triage(receiptId);
    });
  }

  // r3-missions: an approved item whose reviewed diff reached the project
  // (merged), or whose merge the project refused (blocked paths kept).
  recordMerge(receiptId, projectRoot, revision, outcome, now = Date.now()) {
    checkTimestamp(now);
    automationRevision(revision);
    return this.transaction(() => {
      this.requireReceipt(receiptId, projectRoot);
      const row = this.db.prepare("SELECT * FROM automation_triage WHERE receipt_id=? AND revision=? AND state='approved'").get(receiptId, revision);
      if (!row) throw new Error("stale_automation_review");
      const report = { ...JSON.parse(row.report), merge: outcome };
      this.db.prepare("UPDATE automation_triage SET state=?,revision=revision+1,updated_at=?,report=? WHERE receipt_id=?")
        .run(outcome.applied ? "merged" : "approved", now, JSON.stringify(report), receiptId);
      return this.triage(receiptId);
    });
  }

  // P1-8: Re-plan an Inbox report by queueing a refined follow-up run with feedback notes.
  replan(reportId, projectRoot, feedback, now = Date.now()) {
    checkTimestamp(now);
    automationId(reportId);
    if (typeof feedback !== "string" || !feedback.trim() || feedback.length > 16_000) {
      throw new Error("invalid_replan_feedback");
    }
    const cleanFeedback = feedback.trim();
    return this.transaction(() => {
      const receipt = this.requireReceipt(reportId, projectRoot);
      const triageRow = this.db.prepare("SELECT * FROM automation_triage WHERE receipt_id=?").get(reportId);
      if (!triageRow) throw new Error("automation_receipt_not_found");
      const jobRowRecord = this.rawJob(receipt.jobId);
      if (!jobRowRecord || !pathsEqual(jobRowRecord.project_root, projectRoot)) throw new Error("automation_not_found");
      if (!jobRowRecord.enabled) throw new Error("automation_paused");
      if (this.pendingCount(jobRowRecord.id) >= MAX_WAITING) throw new Error("automation_queue_full");
      const baseDef = JSON.parse(jobRowRecord.definition);
      const parsedDiff = triageRow.diff ? JSON.parse(triageRow.diff) : undefined;
      const prevSummary = parsedDiff?.changes
        ? `Previous run (${reportId}) changed ${parsedDiff.changes} file(s).`
        : `Previous run (${reportId}) finished with state: ${receipt.state}.`;
      const refinedInstructions = [
        baseDef.instructions,
        "",
        "--- Follow-up Re-plan Feedback ---",
        prevSummary,
        cleanFeedback,
      ].join("\n").slice(0, 32_000);
      const refinedDef = { ...baseDef, instructions: refinedInstructions };
      const runId = crypto.randomUUID();
      const eventKey = `replan:${reportId}:${runId}`;
      const trigger = { kind: "manual", replanOf: reportId, feedback: cleanFeedback.slice(0, 500) };
      this.db.prepare("INSERT INTO automation_receipts(id,job_id,project_root,job_title,event_key,trigger,definition,state,received_at,updated_at,activation_revision) " +
        "VALUES(?,?,?,?,?,?,?,'queued',?,?,?)")
        .run(runId, jobRowRecord.id, jobRowRecord.project_root, baseDef.title, eventKey, JSON.stringify(trigger),
          JSON.stringify(refinedDef), now, now, jobRowRecord.activation_revision);
      const report = JSON.parse(triageRow.report);
      const replans = Array.isArray(report.replans) ? [...report.replans] : [];
      replans.push({ runId, feedback: cleanFeedback.slice(0, 500), at: now });
      this.db.prepare("UPDATE automation_triage SET updated_at=?,report=? WHERE receipt_id=?")
        .run(now, JSON.stringify({ ...report, replans }), reportId);
      return { ok: true, runId, receipt: this.receipt(runId) };
    });
  }

  // P1-8: Record escalation provenance on a triage report.
  recordEscalation(reportId, projectRoot, now = Date.now()) {
    checkTimestamp(now);
    automationId(reportId);
    return this.transaction(() => {
      this.requireReceipt(reportId, projectRoot);
      const triageRow = this.db.prepare("SELECT * FROM automation_triage WHERE receipt_id=?").get(reportId);
      if (!triageRow) throw new Error("automation_receipt_not_found");
      const report = { ...JSON.parse(triageRow.report), escalatedAt: now };
      this.db.prepare("UPDATE automation_triage SET updated_at=?,report=? WHERE receipt_id=?")
        .run(now, JSON.stringify(report), reportId);
      return this.triage(reportId);
    });
  }

}

module.exports = { AutomationStore, receiptRow, TERMINAL, PAUSE_FENCE };
