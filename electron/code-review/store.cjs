"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { digest, finding, issue, HASH, KEY } = require("./protocol.cjs");

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAX_FINDINGS = 100;

function sha(text) { return crypto.createHash("sha256").update(text).digest(); }

function activeProcess(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code !== "ESRCH"; }
}

function publicReview(row) {
  return { id: row.id, cwd: row.cwd, sessionId: row.session_id, fingerprint: row.fingerprint, createdAt: row.created_at,
    state: row.state, ...(row.mission_id ? { missionId: row.mission_id } : {}), ...(row.issue ? { issue: row.issue } : {}),
    ...JSON.parse(row.summary) };
}

function publicFinding(row) {
  return { id: row.id, reviewId: row.review_id, taskId: row.task_id, fingerprint: row.fingerprint, createdAt: row.created_at,
    ...(row.comment_id ? { commentId: row.comment_id } : {}), ...JSON.parse(row.finding) };
}

class CodeReviewStore {
  constructor(databasePath) {
    if (!path.isAbsolute(databasePath)) throw issue("storage_unavailable");
    fs.mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 });
    for (const filename of [databasePath, databasePath + "-wal", databasePath + "-shm"]) {
      const state = fs.lstatSync(filename, { throwIfNoEntry: false });
      if (state && (!state.isFile() || state.isSymbolicLink() || state.nlink !== 1)) throw issue("storage_unavailable");
    }
    this.db = new DatabaseSync(databasePath);
    this.databasePath = databasePath;
    try {
      this.db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;");
      if (this.db.prepare("PRAGMA user_version").get().user_version > 2) throw issue("storage_version");
      this.db.exec(`CREATE TABLE IF NOT EXISTS code_reviews (
        id TEXT PRIMARY KEY, scope_key TEXT NOT NULL, cwd TEXT NOT NULL, session_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL, summary TEXT NOT NULL, snapshot TEXT NOT NULL, created_at INTEGER NOT NULL,
        state TEXT NOT NULL, mission_id TEXT UNIQUE, issue TEXT);
        CREATE INDEX IF NOT EXISTS code_review_scope ON code_reviews(scope_key, session_id, created_at);
        CREATE TABLE IF NOT EXISTS code_review_worker (
          review_id TEXT PRIMARY KEY REFERENCES code_reviews(id), task_id TEXT UNIQUE NOT NULL, cwd TEXT NOT NULL,
          session_id TEXT, token_hash BLOB NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS code_review_findings (
          id TEXT PRIMARY KEY, review_id TEXT REFERENCES code_reviews(id), task_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
          finding TEXT NOT NULL, created_at INTEGER NOT NULL, comment_id TEXT, claim TEXT, owner_pid INTEGER,
          UNIQUE(review_id, fingerprint));
        CREATE TABLE IF NOT EXISTS code_review_launch (
          review_id TEXT PRIMARY KEY REFERENCES code_reviews(id), owner_pid INTEGER NOT NULL);
        PRAGMA user_version=2;`);
    } catch (error) { this.db.close(); throw error; }
  }

  close() { this.db.close(); }

  transaction(action) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const value = action(); this.db.exec("COMMIT"); return value; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  row(id) {
    if (typeof id !== "string" || !UUID.test(id)) throw issue("identifier_invalid");
    return this.db.prepare("SELECT * FROM code_reviews WHERE id=?").get(id);
  }

  scoped(scope, id) {
    const row = this.row(id);
    if (!row || pathKey(row.cwd) !== pathKey(scope.cwd) || row.session_id !== scope.sessionId) throw issue("not_found");
    return row;
  }

  snapshot(row) {
    const { fingerprint, ...definition } = JSON.parse(row.snapshot);
    if (fingerprint !== row.fingerprint || digest(definition) !== fingerprint) throw issue("snapshot_integrity");
    return { ...definition, fingerprint };
  }

  create(scope, snapshot) {
    const id = crypto.randomUUID();
    const now = Date.now();
    const { branch, selection, files, skipped, bytes, fingerprint } = snapshot;
    const summary = { branch, selection, bytes, files: files.map(({ hunks, ...file }) => ({ ...file, hunkCount: hunks.length })), skipped };
    this.db.prepare("INSERT INTO code_reviews VALUES (?,?,?,?,?,?,?,?,'draft',NULL,NULL)")
      .run(id, pathKey(scope.cwd), scope.cwd, scope.sessionId, fingerprint, JSON.stringify(summary), JSON.stringify(snapshot), now);
    return publicReview(this.row(id));
  }

  list(scope) {
    return this.db.prepare("SELECT id,cwd,session_id,fingerprint,created_at,state,mission_id,issue,summary FROM code_reviews" +
      " WHERE scope_key=? AND session_id=? ORDER BY created_at DESC,id LIMIT 100").all(pathKey(scope.cwd), scope.sessionId).map(publicReview);
  }

  mission(id) {
    if (typeof id !== "string" || !UUID.test(id)) return undefined;
    const row = this.db.prepare("SELECT id,cwd,session_id,fingerprint,created_at,state,mission_id,issue,summary FROM code_reviews WHERE mission_id=?").get(id);
    return row ? publicReview(row) : undefined;
  }

  details(scope, id) {
    const row = this.scoped(scope, id);
    const findings = this.db.prepare("SELECT * FROM code_review_findings WHERE review_id=? ORDER BY created_at,id").all(id).map(publicFinding);
    return { review: publicReview(row), findings };
  }

  begin(scope, id, fingerprint) {
    return this.transaction(() => {
      const row = this.scoped(scope, id);
      if (row.fingerprint !== fingerprint || row.state !== "draft") throw issue("start_unavailable");
      this.db.prepare("UPDATE code_reviews SET state='starting',mission_id=? WHERE id=?").run(crypto.randomUUID(), id);
      this.db.prepare("INSERT INTO code_review_launch VALUES(?,?)").run(id, process.pid);
      return publicReview(this.row(id));
    });
  }

  releaseLaunch(id) {
    this.db.prepare("DELETE FROM code_review_launch WHERE review_id=? AND owner_pid=?").run(id, process.pid);
  }

  recoverStart(scope, id) {
    return this.transaction(() => {
      const row = this.scoped(scope, id);
      const owner = this.db.prepare("SELECT owner_pid FROM code_review_launch WHERE review_id=?").get(id);
      if (row.state !== "starting" || activeProcess(owner?.owner_pid)) return publicReview(row);
      this.db.prepare("UPDATE code_reviews SET state='failed',issue='code_review_start_interrupted' WHERE id=?").run(id);
      this.db.prepare("DELETE FROM code_review_launch WHERE review_id=?").run(id);
      return publicReview(this.row(id));
    });
  }

  requestCancellation(scope, id) {
    return this.transaction(() => {
      const row = this.scoped(scope, id);
      if (!row.mission_id || !["starting", "active", "cancelling"].includes(row.state)) throw issue("cancel_unavailable");
      this.db.prepare("UPDATE code_reviews SET state='cancelling' WHERE id=?").run(id);
      this.db.prepare("UPDATE code_review_worker SET revoked=1 WHERE review_id=?").run(id);
      return publicReview(this.row(id));
    });
  }

  settle(id, missionId, state, error) {
    if (!["active", "cancelling", "completed", "failed", "cancelled"].includes(state)) throw issue("state_invalid");
    return this.transaction(() => {
      const row = this.row(id);
      if (!row || row.mission_id !== missionId) throw issue("not_found");
      if (["starting", "active", "cancelling"].includes(row.state) && !(row.state === "cancelling" && state === "active")) {
        this.db.prepare("UPDATE code_reviews SET state=?,issue=? WHERE id=?").run(state, error ?? null, id);
        this.db.prepare("DELETE FROM code_review_launch WHERE review_id=?").run(id);
        if (state !== "active") this.db.prepare("UPDATE code_review_worker SET revoked=1 WHERE review_id=?").run(id);
      }
      return publicReview(this.row(id));
    });
  }

  bindWorker({ reviewId, missionId, taskId, cwd }) {
    if (!KEY.test(taskId ?? "") || !path.isAbsolute(cwd ?? "")) throw issue("worker_scope_unavailable");
    return this.transaction(() => {
      const row = this.row(reviewId);
      if (!row || row.mission_id !== missionId || !["starting", "active"].includes(row.state)) throw issue("worker_scope_unavailable");
      const prior = this.db.prepare("SELECT 1 FROM code_review_worker WHERE review_id=?").get(reviewId);
      if (prior) throw issue("worker_already_bound");
      const token = crypto.randomBytes(32).toString("base64url");
      this.db.prepare("INSERT INTO code_review_worker (review_id,task_id,cwd,token_hash) VALUES(?,?,?,?)").run(reviewId, taskId, cwd, sha(token));
      return token;
    });
  }

  workerRow({ reviewId, taskId, cwd, sessionId, token }, activate = false) {
    if (typeof taskId !== "string" || !KEY.test(taskId) || typeof sessionId !== "string" || !KEY.test(sessionId) ||
        typeof token !== "string" || !TOKEN.test(token) || !path.isAbsolute(cwd ?? "")) throw issue("worker_scope_unavailable");
    const row = this.row(reviewId);
    const worker = this.db.prepare("SELECT * FROM code_review_worker WHERE review_id=?").get(reviewId);
    if (!row || !["starting", "active"].includes(row.state) || !worker || worker.revoked || worker.task_id !== taskId ||
        pathKey(worker.cwd) !== pathKey(path.resolve(cwd)) || (worker.session_id !== sessionId && (!activate || worker.session_id !== null)) ||
        !crypto.timingSafeEqual(Buffer.from(worker.token_hash), sha(token))) throw issue("worker_scope_unavailable");
    if (activate && worker.session_id === null) this.db.prepare("UPDATE code_review_worker SET session_id=? WHERE review_id=?").run(sessionId, reviewId);
    return row;
  }

  activate(authority) { this.transaction(() => this.workerRow(authority, true)); }

  launchWorker(authority, send) {
    return this.transaction(() => {
      this.workerRow(authority);
      // Pi's synchronous RPC write is inside the fence. The caller awaits the acknowledgement after COMMIT.
      return send();
    });
  }

  workerSnapshot(authority) { return this.snapshot(this.workerRow(authority)); }

  publish(authority, candidate) {
    return this.transaction(() => {
      const row = this.workerRow(authority);
      if (!candidate || typeof candidate.fileId !== "string" || !HASH.test(candidate.fileId)) throw issue("anchor_invalid");
      const file = this.snapshot(row).files.find(({ id }) => id === candidate.fileId);
      const value = finding(candidate, file);
      const fingerprint = digest([row.fingerprint, value]);
      const prior = this.db.prepare("SELECT * FROM code_review_findings WHERE review_id=? AND fingerprint=?").get(row.id, fingerprint);
      if (prior) return publicFinding(prior);
      if (this.db.prepare("SELECT COUNT(*) AS count FROM code_review_findings WHERE review_id=?").get(row.id).count >= MAX_FINDINGS) {
        throw issue("finding_limit");
      }
      const id = crypto.randomUUID();
      this.db.prepare("INSERT INTO code_review_findings VALUES(?,?,?,?,?,?,NULL,NULL,NULL)")
        .run(id, row.id, authority.taskId, fingerprint, JSON.stringify(value), Date.now());
      return publicFinding(this.db.prepare("SELECT * FROM code_review_findings WHERE id=?").get(id));
    });
  }

  claimComment(scope, reviewId, findingId, fingerprint) {
    return this.transaction(() => {
      this.scoped(scope, reviewId);
      if (typeof findingId !== "string" || !UUID.test(findingId)) throw issue("identifier_invalid");
      const row = this.db.prepare("SELECT * FROM code_review_findings WHERE id=? AND review_id=?").get(findingId, reviewId);
      if (!row || row.fingerprint !== fingerprint) throw issue("finding_stale");
      const finding = publicFinding(row);
      if (row.comment_id) return { finding };
      if (row.claim && activeProcess(row.owner_pid)) throw issue("follow_up_busy");
      const claim = crypto.randomUUID();
      this.db.prepare("UPDATE code_review_findings SET claim=?,owner_pid=? WHERE id=?").run(claim, process.pid, findingId);
      return { finding, claim };
    });
  }

  releaseComment(id, claim, commentId = null) {
    const result = this.db.prepare("UPDATE code_review_findings SET claim=NULL,owner_pid=NULL,comment_id=? WHERE id=? AND claim=?")
      .run(commentId, id, claim);
    if (result.changes !== 1) throw issue("follow_up_busy");
  }
}

module.exports = { CodeReviewStore };
