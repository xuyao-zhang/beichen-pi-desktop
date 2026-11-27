"use strict";

const { randomUUID } = require("node:crypto");
const { hash } = require("./rule-files.cjs");
const { withRulesDatabase } = require("./rules-database.cjs");

const HOOK_EVENTS = Object.freeze(["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"]);
const AUDIT_CAP = 512;
const PROJECT_CAP = 32;
const HOOK_CAP = 24;
const MAX_SCRIPT_CHARS = 2_500;
const TOOL = /^[a-z][a-z0-9_.-]{0,63}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;

function open(stateDir, write, operation) {
  return withRulesDatabase(stateDir, "lifecycle-hooks.sqlite", write, (db) => {
    if (write) db.exec(`
      CREATE TABLE IF NOT EXISTS hooks (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, label TEXT NOT NULL, event TEXT NOT NULL, tool TEXT,
        script TEXT NOT NULL, content INTEGER NOT NULL, revision TEXT NOT NULL, approved TEXT,
        position INTEGER NOT NULL, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
      );
      CREATE INDEX IF NOT EXISTS project_event ON hooks (project, event, enabled, position);
      CREATE TABLE IF NOT EXISTS hook_audit (
        id TEXT PRIMARY KEY, project TEXT NOT NULL, hook_id TEXT NOT NULL, event TEXT NOT NULL, revision TEXT NOT NULL,
        session_id TEXT NOT NULL, workspace_id TEXT, started INTEGER NOT NULL, finished INTEGER, state TEXT NOT NULL,
        result_code TEXT, exit_code INTEGER
      );
      CREATE INDEX IF NOT EXISTS project_audit ON hook_audit (project, started DESC);
    `);
    return operation(db);
  });
}

function revisionOf({ label, event, tool, script, content, position }) {
  return hash(JSON.stringify([label, event, tool, script, content, position]));
}

function configOf(row) {
  const value = {
    id: row.id, label: row.label, event: row.event, tool: row.tool, script: row.script, content: Boolean(row.content),
    revision: row.revision, enabled: Boolean(row.enabled), approved: row.approved === row.revision, position: row.position,
  };
  if (revisionOf(value) !== value.revision || !UUID.test(value.id) || !HOOK_EVENTS.includes(value.event) ||
    (value.enabled && !value.approved)) throw new Error("Saved hook definition failed revision verification");
  return value;
}

function hookId(id) {
  if (typeof id !== "string" || !UUID.test(id)) throw new Error("Invalid Workbench hook ID");
  return id;
}

function validRevision(value) {
  return typeof value === "string" && SHA.test(value);
}

function readDraft(input) {
  const { event, script, content = false, tool = null, position = 100 } = input;
  const label = typeof input.label === "string" ? input.label.trim() : "";
  const toolEvent = event === "PreToolUse" || event === "PostToolUse";
  if (!HOOK_EVENTS.includes(event) || (!toolEvent && tool !== null) || (tool !== null && (typeof tool !== "string" || !TOOL.test(tool))) ||
    typeof script !== "string" || !script.trim() || script.length > MAX_SCRIPT_CHARS || script.includes("\0") || !script.isWellFormed() ||
    !label || label.length > 80 || /[\u0000-\u001f\u007f]/.test(label) || typeof content !== "boolean" ||
    (event !== "UserPromptSubmit" && event !== "PostToolUse" && content) ||
    !Number.isSafeInteger(position) || position < 0 || position > 1000) {
    throw new Error("Invalid Workbench hook definition");
  }
  return { label, event, tool, script, content, position };
}

function createHookStore(stateDir) {
  const read = (operation) => open(stateDir, false, operation);
  const write = (operation) => open(stateDir, true, operation);

  function list(project) {
    return read((db) => db.prepare("SELECT * FROM hooks WHERE project = ? ORDER BY position, label, id LIMIT ?")
      .all(project, HOOK_CAP).map(configOf)) ?? [];
  }

  function get(project, id) {
    const row = read((db) => db.prepare("SELECT * FROM hooks WHERE project = ? AND id = ?").get(project, hookId(id)));
    return row && configOf(row);
  }

  function saveDraft(project, input = {}) {
    const value = readDraft(input);
    const revision = revisionOf(value);
    const id = input.id === undefined ? randomUUID() : hookId(input.id);
    return write((db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const existing = db.prepare("SELECT * FROM hooks WHERE project = ? AND id = ?").get(project, id);
        if (input.id !== undefined && (!existing || !validRevision(input.expectedRevision) || configOf(existing).revision !== input.expectedRevision)) {
          throw new Error("Review the current hook revision before saving");
        }
        if (!existing) {
          const limits = db.prepare("SELECT count(*) FILTER (WHERE project = ?) AS hooks, count(DISTINCT project) AS projects FROM hooks").get(project);
          if (limits.hooks >= HOOK_CAP || (!limits.hooks && limits.projects >= PROJECT_CAP)) throw new Error("The hook store is full");
        }
        const row = existing?.revision === revision ? existing : db.prepare(`INSERT INTO hooks VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0)
          ON CONFLICT(id) DO UPDATE SET label=excluded.label, event=excluded.event, tool=excluded.tool, script=excluded.script,
          content=excluded.content, revision=excluded.revision, position=excluded.position, approved=NULL, enabled=0
          RETURNING *`).get(id, project, value.label, value.event, value.tool, value.script, Number(value.content), revision, value.position);
        db.exec("COMMIT");
        return configOf(row);
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  function enable(project, { id, expectedRevision, enabled } = {}) {
    if (!validRevision(expectedRevision) || typeof enabled !== "boolean") throw new Error("Confirm the exact displayed hook revision");
    return write((db) => {
      const row = db.prepare(`UPDATE hooks SET enabled=?, approved=? WHERE project=? AND id=? AND revision=? RETURNING *`)
        .get(Number(enabled), enabled ? expectedRevision : null, project, hookId(id), expectedRevision);
      if (!row) throw new Error("The hook revision changed before confirmation");
      return configOf(row);
    });
  }

  function hasEnabled(event) {
    return Boolean(read((db) => db.prepare("SELECT 1 FROM hooks WHERE event=? AND enabled=1 LIMIT 1").get(event)));
  }

  function begin(project, hook, scope) {
    const id = randomUUID();
    write((db) => {
      db.prepare("INSERT INTO hook_audit VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'started', NULL, NULL)")
        .run(id, project, hook.id, hook.event, hook.revision, scope.sessionId, scope.workspaceId ?? null, Date.now());
      db.prepare(`DELETE FROM hook_audit WHERE project=? AND id IN (SELECT id FROM hook_audit WHERE project=?
        ORDER BY started DESC, rowid DESC LIMIT -1 OFFSET ? )`).run(project, project, AUDIT_CAP);
    });
    return id;
  }

  function finish(id, state, code, exitCode = null) {
    write((db) => db.prepare("UPDATE hook_audit SET finished=?, state=?, result_code=?, exit_code=? WHERE id=?")
      .run(Date.now(), state, code, exitCode, id));
  }

  function audit(project) {
    return read((db) => db.prepare("SELECT * FROM hook_audit WHERE project=? ORDER BY started DESC, rowid DESC LIMIT ?").all(project, AUDIT_CAP)
      .map((row) => ({
        id: row.id, hookId: row.hook_id, event: row.event, revision: row.revision, sessionId: row.session_id,
        workspaceId: row.workspace_id, started: row.started, finished: row.finished, code: row.result_code, exitCode: row.exit_code,
        state: row.state === "started" && Date.now() - row.started > 30_000 ? "interrupted" : row.state,
      }))) ?? [];
  }

  return { list, get, saveDraft, enable, hasEnabled, begin, finish, audit };
}

module.exports = { createHookStore, HOOK_EVENTS, TOOL };
