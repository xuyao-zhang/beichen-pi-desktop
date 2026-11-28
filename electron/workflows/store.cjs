"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { pathsEqual } = require("../runtime-utils.cjs");
const { identifier, issue, hashValue } = require("./compiler.cjs");
const { policyOf } = require("./guardrails.cjs");

function workflowRow(row) {
  if (!row) return undefined;
  return { id: row.id, ...JSON.parse(row.definition), revision: row.revision, state: row.state,
    activeAttemptId: row.attempt_id ?? undefined, issue: row.issue ?? undefined,
    createdAt: row.created_at, updatedAt: row.updated_at };
}

function attemptRow(row) {
  return { id: row.id, workflowId: row.workflow_id, number: row.ordinal, state: row.state,
    issue: row.issue ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at,
    ...(row.layout ? { resumedFrom: JSON.parse(row.layout).fromAttemptId, carriedSteps: JSON.parse(row.layout).completedKeys } : {}) };
}

function hasWorkflowAttempt(file, id) {
  if (typeof id !== "string" || id.length > 128) return false;
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return false;
  for (const candidate of [entry, ...["-wal", "-shm"].map((suffix) => fs.lstatSync(file + suffix, { throwIfNoEntry: false }))]) {
    if (candidate && (!candidate.isFile() || candidate.isSymbolicLink() || candidate.nlink !== 1)) throw issue("storage_unavailable");
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return Boolean(db.prepare("SELECT 1 FROM workflow_attempts WHERE id=?").get(id));
  } finally {
    db.close();
  }
}

class WorkflowStore {
  constructor(file) {
    if (!path.isAbsolute(file)) throw issue("storage_unavailable");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    for (const target of [file, file + "-wal", file + "-shm"]) {
      const checked = fs.lstatSync(target, { throwIfNoEntry: false });
      if (checked && (!checked.isFile() || checked.isSymbolicLink() || checked.nlink !== 1)) throw issue("storage_unavailable");
    }
    this.db = new DatabaseSync(file);
    try {
      this.db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;");
      if (this.db.prepare("PRAGMA user_version").get().user_version > 3) throw issue("storage_version");
      this.db.exec(
        "CREATE TABLE IF NOT EXISTS workflow_intents(id TEXT PRIMARY KEY, cwd TEXT NOT NULL, session_id TEXT NOT NULL, task_id TEXT NOT NULL," +
        " definition TEXT NOT NULL,state TEXT NOT NULL,revision INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL," +
        " attempt_id TEXT,issue TEXT);" +
        "CREATE TABLE IF NOT EXISTS workflow_attempts(id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL REFERENCES workflow_intents(id)," +
        " ordinal INTEGER NOT NULL,state TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,issue TEXT,UNIQUE(workflow_id,ordinal));" +
        "CREATE TABLE IF NOT EXISTS workflow_events(seq INTEGER PRIMARY KEY AUTOINCREMENT,workflow_id TEXT NOT NULL REFERENCES workflow_intents(id)," +
        " attempt_id TEXT,kind TEXT NOT NULL,at INTEGER NOT NULL,detail TEXT);" +
        "CREATE INDEX IF NOT EXISTS workflow_history ON workflow_events(workflow_id,seq);" +
        "CREATE TABLE IF NOT EXISTS workflow_verification(id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL REFERENCES workflow_intents(id)," +
        " attempt_id TEXT NOT NULL REFERENCES workflow_attempts(id),task_id TEXT NOT NULL,artifact_id TEXT NOT NULL," +
        " artifact_revision INTEGER NOT NULL,content_hash TEXT NOT NULL,summary TEXT NOT NULL,at INTEGER NOT NULL," +
        " UNIQUE(attempt_id,task_id,artifact_id,artifact_revision));" +
        "CREATE TABLE IF NOT EXISTS workflow_failures(attempt_id TEXT NOT NULL REFERENCES workflow_attempts(id),task_key TEXT NOT NULL," +
        " task_id TEXT NOT NULL,signature TEXT NOT NULL,evidence TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(attempt_id,task_key));" +
        // Additive: the Integrate stage record (one reviewed combined change per attempt).
        "CREATE TABLE IF NOT EXISTS workflow_integrations(id TEXT PRIMARY KEY,workflow_id TEXT NOT NULL REFERENCES workflow_intents(id)," +
        " attempt_id TEXT NOT NULL,state TEXT NOT NULL,detail TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);",
      );
      this.transaction(() => {
        const version = this.db.prepare("PRAGMA user_version").get().user_version;
        if (version < 2) this.db.exec("ALTER TABLE workflow_intents ADD COLUMN source_root TEXT;");
        if (version < 3) this.db.exec("ALTER TABLE workflow_attempts ADD COLUMN layout TEXT; PRAGMA user_version=3;");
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

  event(id, attemptId, kind, now, detail) {
    this.db.prepare("INSERT INTO workflow_events(workflow_id,attempt_id,kind,at,detail) VALUES(?,?,?,?,?)")
      .run(id, attemptId ?? null, kind, now, detail === undefined ? null : JSON.stringify(detail));
  }

  row(id) {
    return this.db.prepare("SELECT * FROM workflow_intents WHERE id=?").get(identifier(id));
  }

  scoped(id, cwd) {
    const row = this.row(id);
    if (!row || !pathsEqual(row.cwd, cwd)) throw issue("not_found");
    return row;
  }

  sourceScope(row) {
    return { root: row.source_root ?? row.cwd, sessionId: row.session_id, ...(row.task_id ? { taskId: row.task_id } : {}) };
  }

  list(cwd) {
    const collate = process.platform === "win32" ? " COLLATE NOCASE" : "";
    return this.db.prepare("SELECT * FROM workflow_intents WHERE cwd=?" + collate + " ORDER BY updated_at DESC,rowid DESC LIMIT 200")
      .all(cwd).map(workflowRow);
  }

  create(scope, definition, now = Date.now(), stableId) {
    return this.transaction(() => {
      const id = stableId === undefined ? crypto.randomUUID() : identifier(stableId);
      if (stableId !== undefined) {
        const prior = this.row(id);
        if (prior) {
          const saved = this.sourceScope(prior);
          const body = workflowRow(prior);
          if (!pathsEqual(body.cwd, definition.cwd) || !pathsEqual(saved.root, scope.root) || saved.sessionId !== scope.sessionId ||
              saved.taskId !== scope.taskId || body.contentHash !== definition.contentHash) throw issue("ci_draft_conflict");
          return body;
        }
      }
      this.db.prepare("INSERT INTO workflow_intents(id,cwd,session_id,task_id,definition,state,revision,created_at,updated_at,source_root)" +
        " VALUES(?,?,?,?,?,'draft',1,?,?,?)").run(id, definition.cwd, identifier(scope.sessionId),
        scope.taskId ? identifier(scope.taskId) : "", JSON.stringify(definition), now, now, scope.root);
      this.event(id, undefined, "drafted", now, { contentHash: definition.contentHash, origin: definition.origin });
      return workflowRow(this.row(id));
    });
  }

  verifyRevision(row, revision, contentHash) {
    const body = workflowRow(row);
    if (!Number.isSafeInteger(revision) || revision !== row.revision || contentHash !== body.contentHash) throw issue("stale_intent");
    return body;
  }

  approve(id, cwd, input, now = Date.now()) {
    return this.transaction(() => {
      const row = this.scoped(id, cwd);
      const body = this.verifyRevision(row, input.revision, input.contentHash);
      if (row.state !== "draft") throw issue("review_unavailable");
      this.db.prepare("UPDATE workflow_intents SET state='approved',revision=revision+1,updated_at=? WHERE id=?").run(now, id);
      this.event(id, undefined, "review_approved", now, { revision: body.revision, contentHash: body.contentHash, origin: body.origin });
      return workflowRow(this.row(id));
    });
  }

  begin(id, cwd, input, action, layout, now = Date.now()) {
    return this.transaction(() => {
      const row = this.scoped(id, cwd);
      const body = this.verifyRevision(row, input.revision, input.contentHash);
      if (row.state === "starting" && row.attempt_id && action === "start") return body;
      const next = action === "start" ? "approved" : "failed";
      if (row.state === "paused_for_decision") throw issue("guardrail_confirmation_required");
      if (row.state !== next) throw issue("start_requires_review");
      const idAttempt = crypto.randomUUID();
      const ordinal = this.db.prepare("SELECT COALESCE(MAX(ordinal),0) AS number FROM workflow_attempts WHERE workflow_id=?").get(id).number + 1;
      if (ordinal > 20) throw issue("attempt_limit");
      this.db.prepare("INSERT INTO workflow_attempts(id,workflow_id,ordinal,state,created_at,updated_at,layout) VALUES(?,?,?,'starting',?,?,?)")
        .run(idAttempt, id, ordinal, now, now, layout ? JSON.stringify(layout) : null);
      this.db.prepare("UPDATE workflow_intents SET state='starting',attempt_id=?,issue=NULL,revision=revision+1,updated_at=? WHERE id=?")
        .run(idAttempt, now, id);
      this.event(id, idAttempt, action + "_requested", now, { contentHash: body.contentHash,
        ...(layout ? { fromAttemptId: layout.fromAttemptId, completedKeys: layout.completedKeys } : {}) });
      return workflowRow(this.row(id));
    });
  }

  ensureStarting(body, action) {
    return this.transaction(() => {
      const current = this.row(body.id);
      if (current?.attempt_id !== body.activeAttemptId || current.state !== "starting") throw issue("dispatch_rejected");
      // This callback only inserts a durable draft in the local Mission database.
      return action();
    });
  }

  settle(id, attemptId, state, diagnostic, now = Date.now(), failures = []) {
    return this.transaction(() => {
      const row = this.row(id);
      if (!row || row.attempt_id !== attemptId || !["starting", "active", "awaiting_input", "cancelling"].includes(row.state)) return workflowRow(row);
      if (row.state === "cancelling" && !["cancelling", "cancelled", "succeeded", "failed"].includes(state)) return workflowRow(row);
      if (row.state === state && (row.issue ?? undefined) === diagnostic) return workflowRow(row);
      const pauseAfter = policyOf(JSON.parse(row.definition)).pauseAfter;
      const repeated = state === "failed" ? this.recordFailures(id, attemptId, failures, now, pauseAfter) : [];
      const paused = repeated.length > 0 && row.state !== "cancelling";
      this.db.prepare("UPDATE workflow_attempts SET state=?,issue=?,updated_at=? WHERE id=?").run(state, diagnostic ?? null, now, attemptId);
      if (paused) {
        state = "paused_for_decision";
        diagnostic = "workflow_repeated_failure";
      }
      this.db.prepare("UPDATE workflow_intents SET state=?,issue=?,updated_at=?,revision=revision+1 WHERE id=?").run(state, diagnostic ?? null, now, id);
      this.event(id, attemptId, state, now, diagnostic ? { issue: diagnostic, ...(paused ? { repeated } : {}) } : undefined);
      return workflowRow(this.row(id));
    });
  }

  // A failure repeats when the same step produced the same native signature
  // in consecutive attempts. The reviewed policy sets how many in a row pause.
  recordFailures(id, attemptId, failures, now, pauseAfter = 2) {
    const current = this.db.prepare("SELECT ordinal FROM workflow_attempts WHERE id=? AND workflow_id=?").get(attemptId, id);
    const earlier = this.db.prepare("SELECT id FROM workflow_attempts WHERE workflow_id=? AND ordinal<? ORDER BY ordinal DESC")
      .all(id, current.ordinal);
    const signatureOf = this.db.prepare("SELECT signature FROM workflow_failures WHERE attempt_id=? AND task_key=?");
    const add = this.db.prepare("INSERT INTO workflow_failures VALUES(?,?,?,?,?,?) ON CONFLICT(attempt_id,task_key) DO NOTHING");
    for (const failure of failures) add.run(attemptId, failure.taskKey, failure.taskId, failure.signature, JSON.stringify(failure.evidence), now);
    const repeated = [];
    for (const { taskKey, signature } of failures) {
      let streak = 1;
      for (const attempt of earlier) {
        if (signatureOf.get(attempt.id, taskKey)?.signature !== signature) break;
        streak++;
      }
      if (streak >= Math.max(2, pauseAfter)) {
        repeated.push({ taskKey, signature, priorAttemptId: earlier[0].id, streak, threshold: pauseAfter });
      }
    }
    return repeated;
  }

  // Raises the reasoning level of the steps that repeated a failure. The
  // definition hash changes, so the next attempt has a distinct signature.
  escalate(id, cwd, input, changes, now = Date.now()) {
    return this.transaction(() => {
      const row = this.scoped(id, cwd);
      const body = this.verifyRevision(row, input?.revision, input?.contentHash);
      if (row.state !== "paused_for_decision" || !changes.length) throw issue("guardrail_decision_invalid");
      if (input.note !== undefined && (typeof input.note !== "string" || input.note.length > 1000 || input.note.includes("\0"))) {
        throw issue("guardrail_decision_invalid");
      }
      const { contentHash: _previous, ...definition } = JSON.parse(row.definition);
      const byKey = new Map(changes.map((change) => [change.taskKey, change]));
      definition.tasks = definition.tasks.map((task) => {
        const change = byKey.get(task.key);
        if (!change) return task;
        if (task.model.thinkingLevel !== change.from) throw issue("stale_intent");
        return { ...task, model: { ...task.model, thinkingLevel: change.to } };
      });
      const contentHash = hashValue(definition);
      this.db.prepare("UPDATE workflow_intents SET definition=?,state='failed',revision=revision+1,issue=NULL,updated_at=? WHERE id=?")
        .run(JSON.stringify({ ...definition, contentHash }), now, id);
      this.event(id, row.attempt_id, "guardrail_decision", now, { decision: "escalate", changes,
        previousContentHash: body.contentHash, contentHash, ...(input.note?.trim() ? { note: input.note.trim() } : {}) });
      return workflowRow(this.row(id));
    });
  }

  // r3-missions: a succeeded Planner resumes its own session for one revision
  // of its plan; the attempt is active again until that run settles.
  beginRevision(id, cwd, detail, now = Date.now()) {
    return this.transaction(() => {
      const row = this.scoped(id, cwd);
      const body = workflowRow(row);
      if (body.origin?.kind !== "planner" || row.state !== "succeeded" || !row.attempt_id) throw issue("revision_unavailable");
      this.db.prepare("UPDATE workflow_attempts SET state='active',issue=NULL,updated_at=? WHERE id=?").run(now, row.attempt_id);
      this.db.prepare("UPDATE workflow_intents SET state='active',issue=NULL,revision=revision+1,updated_at=? WHERE id=?").run(now, id);
      this.event(id, row.attempt_id, "revision_requested", now, detail);
      return workflowRow(this.row(id));
    });
  }

  /** True while the latest Planner revision request has not settled. */
  revising(id) {
    const last = this.db.prepare("SELECT kind FROM workflow_events WHERE workflow_id=? AND kind IN" +
      " ('revision_requested','succeeded','failed','cancelled','paused_for_decision') ORDER BY seq DESC LIMIT 1").get(id);
    return last?.kind === "revision_requested";
  }

  failures(id) {
    return this.db.prepare("SELECT f.* FROM workflow_failures f JOIN workflow_attempts a ON a.id=f.attempt_id WHERE a.workflow_id=? ORDER BY a.ordinal,f.task_key")
      .all(id).map((row) => ({ attemptId: row.attempt_id, taskKey: row.task_key, taskId: row.task_id,
        signature: row.signature, evidence: JSON.parse(row.evidence), at: row.at }));
  }

  resolveGuardrail(id, cwd, input, now = Date.now()) {
    return this.transaction(() => {
      const row = this.scoped(id, cwd);
      this.verifyRevision(row, input?.revision, input?.contentHash);
      if (row.state !== "paused_for_decision" || !["retry", "stop"].includes(input.decision)) throw issue("guardrail_decision_invalid");
      if (input.note !== undefined && (typeof input.note !== "string" || input.note.length > 1000 || input.note.includes("\0"))) {
        throw issue("guardrail_decision_invalid");
      }
      const state = input.decision === "retry" ? "failed" : "cancelled";
      this.db.prepare("UPDATE workflow_intents SET state=?,revision=revision+1,issue=NULL,updated_at=? WHERE id=?").run(state, now, id);
      this.event(id, row.attempt_id, "guardrail_decision", now, { decision: input.decision, ...(input.note?.trim() ? { note: input.note.trim() } : {}) });
      return workflowRow(this.row(id));
    });
  }

  cancel(id, cwd, now = Date.now()) {
    return this.transaction(() => {
      const row = this.scoped(id, cwd);
      if (["failed", "succeeded", "cancelled", "cancelling", "paused_for_decision"].includes(row.state)) return workflowRow(row);
      const state = row.attempt_id ? "cancelling" : "cancelled";
      this.db.prepare("UPDATE workflow_intents SET state=?,updated_at=?,revision=revision+1 WHERE id=?").run(state, now, id);
      if (row.attempt_id) this.db.prepare("UPDATE workflow_attempts SET state=?,updated_at=? WHERE id=?").run(state, now, row.attempt_id);
      this.event(id, row.attempt_id, "cancel_requested", now);
      return workflowRow(this.row(id));
    });
  }

  linkVerification(body, taskId, artifact, now = Date.now(), checks = undefined) {
    return this.transaction(() => {
      const current = this.row(body.id);
      if (!current || current.attempt_id !== body.activeAttemptId) throw issue("attempt_changed");
      const previous = this.db.prepare("SELECT id FROM workflow_verification WHERE attempt_id=? AND task_id=? AND artifact_id=? AND artifact_revision=?")
        .get(body.activeAttemptId, taskId, artifact.id, artifact.revision);
      if (previous) return this.verifications(body.id).find((entry) => entry.id === previous.id);
      const id = crypto.randomUUID();
      // A check counts as passed only when it is bound to host-recorded
      // evidence; an unproven pass is kept as a claim, a refuted one as such.
      const bound = checks ?? artifact.content.checks.map((check) => ({ ...check, evidence: "claimed" }));
      const summary = {
        title: artifact.title,
        passed: bound.filter(({ state, evidence }) => state === "passed" && evidence === "bound").length,
        failed: bound.filter(({ state }) => state === "failed").length,
        skipped: bound.filter(({ state }) => state === "skipped").length,
        claimed: bound.filter(({ state, evidence }) => state === "passed" && evidence === "claimed").length,
        contradicted: bound.filter(({ evidence }) => evidence === "contradicted").length,
        recordings: artifact.content.recordingIds.length,
        checks: bound.map(({ id, label, state, evidence, toolCallId, tool, exitCode, taskKey }) => ({ id, label, state, evidence,
          ...(toolCallId ? { toolCallId } : {}), ...(tool ? { tool } : {}), ...(exitCode !== undefined ? { exitCode } : {}), ...(taskKey ? { taskKey } : {}) })),
      };
      this.db.prepare("INSERT INTO workflow_verification VALUES(?,?,?,?,?,?,?,?,?)")
        .run(id, body.id, body.activeAttemptId, taskId, artifact.id, artifact.revision, artifact.contentHash, JSON.stringify(summary), now);
      this.event(body.id, body.activeAttemptId, "verification_linked", now, { id, artifactId: artifact.id, revision: artifact.revision });
      return this.verifications(body.id).find((entry) => entry.id === id);
    });
  }

  verifications(id) {
    return this.db.prepare("SELECT * FROM workflow_verification WHERE workflow_id=? ORDER BY at,id").all(id).map((row) => ({
      id: row.id, attemptId: row.attempt_id, taskId: row.task_id,
      artifact: { id: row.artifact_id, revision: row.artifact_revision, contentHash: row.content_hash },
      summary: JSON.parse(row.summary), at: row.at,
    }));
  }

  layout(attemptId) {
    const row = this.db.prepare("SELECT layout FROM workflow_attempts WHERE id=?").get(attemptId);
    return row?.layout ? JSON.parse(row.layout) : undefined;
  }

  integration(workflowId) {
    const row = this.db.prepare("SELECT * FROM workflow_integrations WHERE workflow_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(workflowId);
    return row ? { id: row.id, workflowId: row.workflow_id, attemptId: row.attempt_id, state: row.state, ...JSON.parse(row.detail),
      createdAt: row.created_at, updatedAt: row.updated_at } : undefined;
  }

  saveIntegration(workflowId, attemptId, id, state, detail, now = Date.now()) {
    return this.transaction(() => {
      const existing = this.db.prepare("SELECT created_at FROM workflow_integrations WHERE id=?").get(id);
      if (existing) this.db.prepare("UPDATE workflow_integrations SET state=?,detail=?,updated_at=? WHERE id=?").run(state, JSON.stringify(detail), now, id);
      else this.db.prepare("INSERT INTO workflow_integrations VALUES(?,?,?,?,?,?,?)").run(id, workflowId, attemptId, state, JSON.stringify(detail), now, now);
      this.event(workflowId, attemptId, "integration_" + state, now, { id, ...(detail.head ? { head: detail.head } : {}),
        ...(detail.files ? { files: detail.files.length } : {}), ...(detail.conflicts?.length ? { conflicts: detail.conflicts.length } : {}) });
      return this.integration(workflowId);
    });
  }

  attempts(id) {
    return this.db.prepare("SELECT * FROM workflow_attempts WHERE workflow_id=? ORDER BY ordinal").all(id).map(attemptRow);
  }

  events(id) {
    return this.db.prepare("SELECT * FROM workflow_events WHERE workflow_id=? ORDER BY seq").all(id).map((row) => ({
      seq: row.seq, kind: row.kind, at: row.at, attemptId: row.attempt_id ?? undefined, detail: row.detail ? JSON.parse(row.detail) : undefined,
    }));
  }
}

module.exports = { WorkflowStore, workflowRow, hasWorkflowAttempt };
