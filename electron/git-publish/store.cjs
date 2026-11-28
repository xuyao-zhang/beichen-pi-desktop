"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { issue } = require("./git.cjs");

const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const KINDS = new Set(["commit", "push", "pull-request", "checks", "message", "ci-repair"]);
const LIFE = 10 * 60_000;

function fingerprint(kind, input) { return createHash("sha256").update(JSON.stringify([kind, input])).digest("hex"); }

function processIsActive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

function record(row) {
  const proposal = JSON.parse(row.proposal);
  if (fingerprint(row.kind, proposal) !== row.fingerprint) throw issue("proposal_integrity");
  return {
    id: row.id, kind: row.kind, status: row.status, fingerprint: row.fingerprint, createdAt: row.created_at,
    expiresAt: row.expires_at, proposal, candidate: row.candidate, owner: row.owner_pid, issue: row.issue,
    receipt: row.receipt ? JSON.parse(row.receipt) : null,
  };
}

class GitPublicationStore {
  constructor(file) {
    if (!path.isAbsolute(file ?? "")) throw issue("storage_unavailable");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    for (const item of [file, file + "-wal", file + "-shm"]) {
      const stat = fs.lstatSync(item, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) throw issue("storage_unavailable");
    }
    this.db = new DatabaseSync(file);
    try {
      this.db.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;");
      if (this.db.prepare("PRAGMA user_version").get().user_version > 1) throw issue("storage_version");
      this.db.exec(`CREATE TABLE IF NOT EXISTS git_publications (
        id TEXT PRIMARY KEY, cwd TEXT NOT NULL, session_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
        fingerprint TEXT NOT NULL, proposal TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        candidate TEXT, owner_pid INTEGER, receipt TEXT, issue TEXT);
        CREATE INDEX IF NOT EXISTS git_publication_scope ON git_publications(cwd,session_id,created_at);
        PRAGMA user_version=1;`);
    } catch (error) { this.db.close(); throw error; }
  }

  close() { this.db.close(); }

  transaction(run) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = run(); this.db.exec("COMMIT"); return result; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  create(scope, kind, proposal) {
    if (!KINDS.has(kind)) throw issue("operation_invalid");
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare("DELETE FROM git_publications WHERE status='preview' AND expires_at<?").run(now);
    this.db.prepare("INSERT INTO git_publications VALUES(?,?,?,?,'preview',?,?,?,?,NULL,NULL,NULL,NULL)").run(
      id, pathKey(scope.cwd), scope.sessionId, kind, fingerprint(kind, proposal), JSON.stringify(proposal), now, now + LIFE);
    return this.get(scope, id, kind);
  }

  get(scope, id, kind) {
    if (typeof id !== "string" || !ID.test(id)) throw issue("identifier_invalid");
    const row = this.db.prepare("SELECT * FROM git_publications WHERE id=? AND cwd=? AND session_id=?")
      .get(id, pathKey(scope.cwd), scope.sessionId);
    if (!row || (kind && row.kind !== kind)) throw issue("not_found");
    return record(row);
  }

  history(scope) {
    return this.db.prepare(`SELECT * FROM git_publications WHERE cwd=? AND session_id=? AND kind<>'ci-repair'
      AND (status<>'preview' OR expires_at>=?) ORDER BY created_at DESC,id LIMIT 48`)
      .all(pathKey(scope.cwd), scope.sessionId, Date.now()).map((row) => {
        const { id, kind, status, createdAt, proposal } = record(row);
        const subject = proposal.title ?? proposal.message?.split("\n", 1)[0];
        const ref = proposal.destinationRef ?? proposal.headRef ?? proposal.ref;
        return { id, kind, status, createdAt, ...(subject ? { subject } : {}), ...(ref ? { ref } : {}) };
      });
  }

  ciHistory(scope, checksId) {
    this.get(scope, checksId, "checks");
    return this.db.prepare(`SELECT * FROM git_publications WHERE cwd=? AND session_id=? AND kind='ci-repair'
      AND json_extract(proposal,'$.checksId')=? AND (status<>'preview' OR expires_at>=?) ORDER BY created_at DESC,id LIMIT 24`)
      .all(pathKey(scope.cwd), scope.sessionId, checksId, Date.now()).map((row) => {
        const { id, status, createdAt, proposal } = record(row);
        return { id, status, createdAt, commit: proposal.commit, checkIds: proposal.checkIds };
      });
  }

  // Leaving a Code session retires every preview it has not approved yet.
  expirePreviews({ cwd, sessionId }) {
    if (typeof sessionId !== "string" || !sessionId) return 0;
    const now = Date.now();
    const directory = typeof cwd === "string" && cwd ? [pathKey(cwd)] : [];
    return Number(this.db.prepare("UPDATE git_publications SET expires_at=? WHERE status='preview' AND session_id=? AND expires_at>=?" +
      (directory.length ? " AND cwd=?" : "")).run(now - 1, sessionId, now, ...directory).changes);
  }

  claim(scope, id, kind, expectedFingerprint) {
    return this.transaction(() => {
      const previous = this.get(scope, id, kind);
      if (previous.fingerprint !== expectedFingerprint) throw issue("approval_invalid");
      if (previous.status !== "preview") return { entry: previous, claimed: false };
      if (previous.expiresAt < Date.now()) throw issue("approval_expired");
      this.db.prepare("UPDATE git_publications SET status='applying',owner_pid=? WHERE id=?").run(process.pid, id);
      return { entry: this.get(scope, id, kind), claimed: true };
    });
  }

  cancelMessagePreview(scope, id) {
    return this.transaction(() => {
      const prior = this.get(scope, id, "message");
      if (prior.status !== "preview") return prior;
      this.db.prepare("UPDATE git_publications SET status='cancelled',issue='git_publish_reviewer_cancelled' WHERE id=?").run(id);
      return this.get(scope, id, "message");
    });
  }

  stageCandidate(id, value) {
    const updated = this.db.prepare("UPDATE git_publications SET candidate=? WHERE id=? AND status='applying' AND owner_pid=?")
      .run(value, id, process.pid);
    if (updated.changes !== 1) throw issue("receipt_unavailable");
  }

  finish(scope, id, status, details) {
    const result = this.db.prepare("UPDATE git_publications SET status=?,receipt=?,issue=?,owner_pid=NULL WHERE id=? AND status='applying' AND owner_pid=?")
      .run(status, details.receipt ? JSON.stringify(details.receipt) : null, details.issue ?? null, id, process.pid);
    if (result.changes !== 1) throw issue("receipt_unavailable");
    return this.get(scope, id);
  }

  reconcile(scope, id, receipt) {
    return this.transaction(() => {
      const prior = this.get(scope, id);
      if (["applying", "uncertain"].includes(prior.status) && !processIsActive(prior.owner)) {
        const status = receipt ? "applied" : prior.candidate ? "uncertain" : "failed";
        this.db.prepare("UPDATE git_publications SET status=?,receipt=?,issue=?,owner_pid=NULL WHERE id=?")
          .run(status, receipt ? JSON.stringify(receipt) : null, receipt ? null : prior.issue ?? "git_publish_interrupted", id);
      }
      return this.get(scope, id);
    });
  }
}

module.exports = { GitPublicationStore, fingerprint, processIsActive };
