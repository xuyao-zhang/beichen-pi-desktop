"use strict";

// Durable execution audit for native sandboxed commands.
//
// The executing host writes a `running` row before it launches a process and
// completes it from the verified native result. A launch that cannot be
// recorded does not start. Rows only contain bounded metadata: the command is
// stored as a SHA-256 digest and a short single-line preview.

const { createHash, randomBytes } = require("node:crypto");
const path = require("node:path");
const { withRulesDatabase } = require("../workbench-rules/rules-database.cjs");

const DATABASE = "execution-audit.sqlite";
const SESSION = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
const WORKTREE = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const AUDIT_ID = /^[a-f\d]{32}$/;
const OUTCOMES = new Set(["completed", "failed", "cancelled", "refused"]);
const NETWORK = new Set(["blocked", "internet-client"]);
const MODES = new Set(["manual", "accept-edits", "plan", "auto", "bypass"]);
const MAX_ROWS_PER_SESSION = 400;
const PREVIEW = 160;

function auditIssue(code) {
  return Object.assign(new Error("execution_audit_" + code), { code: "execution_audit_" + code });
}

function preview(command) {
  const line = String(command).replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]+/gu, " ").replace(/\s+/g, " ").trim();
  return line.length > PREVIEW ? line.slice(0, PREVIEW - 1) + "…" : line;
}

function boundedText(value, limit = 120) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, limit) : undefined;
}

function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

function createExecutionAudit(stateDir, { clock = Date.now } = {}) {
  if (typeof stateDir !== "string" || !path.isAbsolute(stateDir)) throw auditIssue("storage_invalid");

  function db(write, operation) {
    return withRulesDatabase(stateDir, DATABASE, write, (database) => {
      database.exec("PRAGMA busy_timeout = 2000");
      if (write) {
        database.exec(`CREATE TABLE IF NOT EXISTS execution_runs (
          id TEXT PRIMARY KEY, session_id TEXT NOT NULL, workspace_id TEXT NOT NULL, started_at INTEGER NOT NULL,
          owner_pid INTEGER NOT NULL, state TEXT NOT NULL, entry TEXT NOT NULL
        ); CREATE INDEX IF NOT EXISTS execution_runs_scope ON execution_runs(session_id, workspace_id, started_at);`);
      }
      return operation(database);
    });
  }

  function begin({ sessionId, workspaceId, command, permissionMode, network, environment = "local", backend = "windows-appcontainer", sandbox }) {
    if (typeof sessionId !== "string" || !SESSION.test(sessionId) || typeof workspaceId !== "string" || !WORKTREE.test(workspaceId) ||
      typeof command !== "string" || !MODES.has(permissionMode) || !NETWORK.has(network?.requested) || !NETWORK.has(network?.granted) ||
      !NETWORK.has(network?.effective)) throw auditIssue("entry_invalid");
    const id = randomBytes(16).toString("hex");
    const at = clock();
    const entry = {
      id, at, sessionId, workspaceId, environment, backend, permissionMode,
      command: { sha256: createHash("sha256").update(command, "utf8").digest("hex"), preview: preview(command) },
      network: { requested: network.requested, granted: network.granted, effective: network.effective,
        ...(network.grantId ? { grantId: network.grantId } : {}) },
      // The environment policy this run used: inherit mode, counts, and the allowed toolchain folders.
      ...(sandbox ? { sandbox: { inherit: boundedText(sandbox.inherit, 8), variables: Number(sandbox.variables?.length) || 0,
        stripped: Number(sandbox.stripped) || 0, toolchains: (sandbox.toolchains ?? []).slice(0, 24).map((item) => boundedText(item.directory, 400)) } } : {}),
      outcome: "running",
    };
    db(true, (database) => {
      database.prepare("INSERT INTO execution_runs VALUES(?,?,?,?,?,?,?)")
        .run(id, sessionId, workspaceId, at, process.pid, "running", JSON.stringify(entry));
      database.prepare("DELETE FROM execution_runs WHERE session_id=? AND id NOT IN " +
        "(SELECT id FROM execution_runs WHERE session_id=? ORDER BY started_at DESC LIMIT ?)").run(sessionId, sessionId, MAX_ROWS_PER_SESSION);
    });
    return id;
  }

  function finish(id, result) {
    if (typeof id !== "string" || !AUDIT_ID.test(id) || !OUTCOMES.has(result?.outcome)) throw auditIssue("entry_invalid");
    return db(true, (database) => {
      const row = database.prepare("SELECT entry FROM execution_runs WHERE id=? AND state='running'").get(id);
      if (!row) return false;
      const entry = JSON.parse(row.entry);
      const finished = { ...entry, outcome: result.outcome, finishedAt: clock(),
        durationMs: Math.max(0, clock() - entry.at),
        ...(Number.isInteger(result.exitCode) ? { exitCode: result.exitCode } : {}),
        ...(result.token ? { token: {
          appContainer: result.token.appContainer === true, jobAssigned: result.token.jobAssigned === true,
          network: NETWORK.has(result.token.network) ? result.token.network : undefined,
          capabilityCount: Number.isSafeInteger(result.token.capabilityCount) ? result.token.capabilityCount : undefined,
          networkCapabilitySid: typeof result.token.networkCapabilitySid === "string" ? boundedText(result.token.networkCapabilitySid, 40) : null,
        } } : {}),
        ...(Number.isSafeInteger(result.stdoutBytes) ? { stdoutBytes: result.stdoutBytes } : {}),
        ...(Number.isSafeInteger(result.stderrBytes) ? { stderrBytes: result.stderrBytes } : {}),
        ...(result.truncated === true ? { truncated: true } : {}),
        ...(result.reason ? { reason: boundedText(result.reason) } : {}) };
      database.prepare("UPDATE execution_runs SET state=?, entry=? WHERE id=?").run(result.outcome, JSON.stringify(finished), id);
      return true;
    });
  }

  function list({ sessionId, workspaceId }, limit = 30) {
    if (typeof sessionId !== "string" || !SESSION.test(sessionId) || (workspaceId !== undefined && !WORKTREE.test(workspaceId ?? ""))) {
      throw auditIssue("scope_invalid");
    }
    const bounded = Math.max(1, Math.min(100, Math.trunc(limit) || 30));
    try {
      return db(false, (database) => {
        if (!database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='execution_runs'").get()) return [];
        const rows = workspaceId === undefined ?
          database.prepare("SELECT * FROM execution_runs WHERE session_id=? ORDER BY started_at DESC, rowid DESC LIMIT ?").all(sessionId, bounded) :
          database.prepare("SELECT * FROM execution_runs WHERE session_id=? AND workspace_id=? ORDER BY started_at DESC, rowid DESC LIMIT ?")
            .all(sessionId, workspaceId, bounded);
        return rows.map((row) => {
          const entry = JSON.parse(row.entry);
          // A row left by a process that no longer exists was interrupted.
          return row.state === "running" && row.owner_pid !== process.pid && !pidAlive(row.owner_pid) ? { ...entry, outcome: "interrupted" } : entry;
        });
      }) ?? [];
    } catch { return []; }
  }

  return Object.freeze({ begin, finish, list });
}

module.exports = { createExecutionAudit, commandPreview: preview };
