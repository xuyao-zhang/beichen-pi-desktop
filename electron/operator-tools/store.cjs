"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { withRulesDatabase } = require("../workbench-rules/rules-database.cjs");
const { problem, scopeKey } = require("./contract.cjs");

const EMPTY = Object.freeze({ revision: 0, items: [], updatedAt: null });
const OFF = Object.freeze({ enabled: false });
const hash = (value) => createHash("sha256").update(value).digest("hex");

function questionView(row) {
  return row && {
    id: row.id, requestId: row.request, status: row.status, questions: JSON.parse(row.questions),
    responses: row.responses ? JSON.parse(row.responses) : undefined, source: row.source, cause: row.cause ?? undefined,
    createdAt: row.created, expiresAt: row.expires, finishedAt: row.finished ?? undefined,
  };
}

function todoView(row) {
  return row ? { revision: row.revision, items: JSON.parse(row.items), updatedAt: row.updated } : EMPTY;
}

function transaction(db, work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function createOperatorStore(stateDir) {
  function using(write, operation) {
    return withRulesDatabase(stateDir, "operator.sqlite", write, (db) => {
      if (write) db.exec(`CREATE TABLE IF NOT EXISTS operator_todos (
          scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, items TEXT NOT NULL, updated INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS operator_todo_receipts (
          scope TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL, revision INTEGER NOT NULL, updated INTEGER NOT NULL,
          PRIMARY KEY (scope, request)
        );
        CREATE TABLE IF NOT EXISTS operator_questions (
          id TEXT PRIMARY KEY, scope TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL, source TEXT NOT NULL,
          questions TEXT NOT NULL, status TEXT NOT NULL, owner TEXT NOT NULL, pid INTEGER NOT NULL, created INTEGER NOT NULL,
          expires INTEGER NOT NULL, responses TEXT, cause TEXT, finished INTEGER, UNIQUE(scope, request)
        );
        CREATE INDEX IF NOT EXISTS operator_question_scope ON operator_questions (scope, created DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS operator_only_one_pending ON operator_questions(scope) WHERE status='pending';
        CREATE TABLE IF NOT EXISTS operator_grill (scope TEXT PRIMARY KEY, state TEXT NOT NULL);`);
      return operation(db);
    });
  }

  function recover(now, locallyAlive) {
    using(true, (db) => transaction(db, () => {
      const pending = db.prepare("SELECT id, owner, pid, expires FROM operator_questions WHERE status='pending'").all();
      const finish = db.prepare("UPDATE operator_questions SET status=?,cause=?,finished=? WHERE id=? AND owner=? AND status='pending'");
      for (const { id, owner, pid, expires } of pending) {
        if (expires <= now) finish.run("timed_out", "timeout", now, id, owner);
        else if (!locallyAlive(pid)) finish.run("interrupted", "restart", now, id, owner);
      }
    }));
  }

  // isLive(id) reports whether a pending row still has an in-memory waiter in this process. A row without one
  // (a failed settlement write, or a previous process whose PID was reused) can never be answered, so it is
  // closed here instead of blocking every later question in the scope.
  function begin(scope, input, source, owner, now, isLive = () => true) {
    const key = scopeKey(scope);
    const fingerprint = hash(JSON.stringify([source, input]));
    return using(true, (db) => transaction(db, () => {
      const orphaned = db.prepare("UPDATE operator_questions SET status='interrupted',cause='restart',finished=? WHERE id=? AND status='pending'");
      for (const { id } of db.prepare("SELECT id FROM operator_questions WHERE scope=? AND status='pending'").all(key)) {
        if (!isLive(id)) orphaned.run(now, id);
      }
      const saved = db.prepare("SELECT * FROM operator_questions WHERE scope=? AND request=?").get(key, input.requestId);
      if (saved) {
        if (saved.fingerprint !== fingerprint) throw problem("operator_request_changed");
        if (saved.status === "pending") throw problem("operator_question_pending");
        return { existing: questionView(saved) };
      }
      if (db.prepare("SELECT 1 FROM operator_questions WHERE scope=? AND status='pending'").get(key)) throw problem("operator_question_pending");
      const id = randomUUID();
      const row = db.prepare(`INSERT INTO operator_questions (id,scope,request,fingerprint,source,questions,status,owner,pid,created,expires)
        VALUES (?,?,?,?,?,?,'pending',?,?,?,?) RETURNING *`).get(id, key, input.requestId, fingerprint, source,
        JSON.stringify(input.questions), owner, process.pid, now, now + input.timeoutSeconds * 1_000);
      return { pending: questionView(row) };
    }));
  }

  function finish(scope, id, owner, patch) {
    return using(true, (db) => questionView(db.prepare(`UPDATE operator_questions SET status=?,responses=?,cause=?,finished=?
      WHERE scope=? AND id=? AND owner=? AND status='pending' RETURNING *`).get(patch.status,
      patch.responses ? JSON.stringify(patch.responses) : null, patch.cause ?? null, patch.finishedAt, scopeKey(scope), id, owner)));
  }

  function updateTodos(scope, input, now) {
    const key = scopeKey(scope);
    const fingerprint = hash(JSON.stringify([input.expectedRevision ?? null, input.items]));
    return using(true, (db) => transaction(db, () => {
      const replay = db.prepare("SELECT * FROM operator_todo_receipts WHERE scope=? AND request=?").get(key, input.requestId);
      if (replay) {
        if (replay.fingerprint !== fingerprint) throw problem("operator_request_changed");
        return { revision: replay.revision, items: input.items, updatedAt: replay.updated };
      }
      const prior = db.prepare("SELECT revision FROM operator_todos WHERE scope=?").get(key)?.revision ?? 0;
      if (input.expectedRevision !== undefined && input.expectedRevision !== prior) throw problem("operator_todos_revision_changed");
      const revision = prior + 1;
      db.prepare(`INSERT INTO operator_todos VALUES (?,?,?,?) ON CONFLICT(scope) DO UPDATE
        SET revision=excluded.revision, items=excluded.items, updated=excluded.updated`).run(key, revision, JSON.stringify(input.items), now);
      db.prepare("INSERT INTO operator_todo_receipts VALUES (?,?,?,?,?)").run(key, input.requestId, fingerprint, revision, now);
      return { revision, items: input.items, updatedAt: now };
    }));
  }

  function grillState(scope, state) {
    const key = scopeKey(scope);
    if (state !== undefined) return using(true, (db) => {
      db.prepare("INSERT INTO operator_grill VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET state=excluded.state").run(key, JSON.stringify(state));
      return state;
    });
    return using(false, (db) => {
      const row = db.prepare("SELECT state FROM operator_grill WHERE scope=?").get(key);
      return row ? JSON.parse(row.state) : OFF;
    }) ?? OFF;
  }

  function view(scope, isLive = () => true) {
    const key = scopeKey(scope);
    return using(false, (db) => {
      const latest = db.prepare("SELECT * FROM operator_questions WHERE scope=? AND status<>'pending' ORDER BY created DESC,rowid DESC LIMIT 16")
        .all(key).map(questionView);
      const row = db.prepare("SELECT * FROM operator_questions WHERE scope=? AND status='pending'").get(key);
      const pending = row && isLive(row.id) ? questionView(row) : undefined;
      const checklist = todoView(db.prepare("SELECT * FROM operator_todos WHERE scope=?").get(key));
      const rawMode = db.prepare("SELECT state FROM operator_grill WHERE scope=?").get(key);
      return { checklist, pending, latest, interview: rawMode ? JSON.parse(rawMode.state) : OFF };
    }) ?? { checklist: EMPTY, pending: undefined, latest: [], interview: OFF };
  }

  return { recover, begin, finish, updateTodos, grillState, view };
}

module.exports = { createOperatorStore };
