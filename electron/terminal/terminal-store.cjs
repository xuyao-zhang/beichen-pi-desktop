"use strict";

const { DatabaseSync } = require("node:sqlite");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathKey } = require("../workspace/workspace-paths.cjs");

const LIVE = new Set(["starting", "running", "closing"]);

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === "EPERM"; }
}

function view(entry) {
  return {
    terminalId: entry.id, sessionId: entry.session_id, workspaceId: entry.workspace_id,
    sessionCwd: entry.session_cwd, cwd: entry.cwd, title: entry.title, columns: entry.columns, rows: entry.rows,
    state: entry.state, updatedAt: entry.updated_at,
    ...(entry.exit_code === null ? {} : { exitCode: entry.exit_code }),
    ...(entry.child_pid === null ? {} : { childPid: entry.child_pid }),
  };
}

class TerminalStore {
  constructor(stateDir) {
    const directory = path.resolve(stateDir, "terminal-state");
    fs.mkdirSync(directory, { recursive: true });
    const info = fs.lstatSync(directory);
    const file = path.join(directory, "tabs.sqlite");
    const existing = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!info.isDirectory() || info.isSymbolicLink() || pathKey(fs.realpathSync(directory)) !== pathKey(directory) ||
      (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1))) {
      throw new Error("Invalid application terminal metadata location");
    }
    this.owner = randomUUID();
    this.database = new DatabaseSync(file);
    this.database.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;");
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS terminal_tabs (" +
      "id TEXT PRIMARY KEY, session_id TEXT NOT NULL, workspace_id TEXT NOT NULL, session_cwd TEXT NOT NULL, " +
      "cwd TEXT NOT NULL, title TEXT NOT NULL, columns INTEGER NOT NULL, rows INTEGER NOT NULL, state TEXT NOT NULL, " +
      "owner TEXT NOT NULL, owner_pid INTEGER NOT NULL, child_pid INTEGER, exit_code INTEGER, updated_at INTEGER NOT NULL" +
      ")"
    );
    this.getRow = this.database.prepare("SELECT * FROM terminal_tabs WHERE id=?");
    this.listRows = this.database.prepare("SELECT * FROM terminal_tabs WHERE session_id=? AND workspace_id=? ORDER BY updated_at DESC, id");
    this.interrupt = this.database.prepare("UPDATE terminal_tabs SET state='interrupted', child_pid=NULL, updated_at=? WHERE id=? AND owner=?");
    this.save = this.database.prepare(
      "INSERT INTO terminal_tabs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) " +
      "ON CONFLICT(id) DO UPDATE SET cwd=excluded.cwd,title=excluded.title,columns=excluded.columns,rows=excluded.rows," +
      "state=excluded.state,owner=excluded.owner,owner_pid=excluded.owner_pid,child_pid=excluded.child_pid," +
      "exit_code=excluded.exit_code,updated_at=excluded.updated_at WHERE terminal_tabs.session_id=excluded.session_id " +
      "AND terminal_tabs.workspace_id=excluded.workspace_id AND terminal_tabs.session_cwd=excluded.session_cwd"
    );
  }

  observe(row) {
    if (!row) return undefined;
    if (LIVE.has(row.state) && row.owner !== this.owner && (row.owner_pid === process.pid || !alive(row.owner_pid))) {
      this.interrupt.run(Date.now(), row.id, row.owner);
      row = this.getRow.get(row.id);
    }
    return view(row);
  }

  get(id) { return this.observe(this.getRow.get(id)); }

  list(scope) {
    return this.listRows.all(scope.sessionId, scope.workspaceId).map((row) => this.observe(row));
  }

  put(tab) {
    const changed = this.save.run(tab.terminalId, tab.sessionId, tab.workspaceId, tab.sessionCwd, tab.cwd,
      tab.title, tab.columns, tab.rows, tab.state, this.owner, process.pid, tab.childPid ?? null, tab.exitCode ?? null, Date.now()).changes;
    if (!changed) throw new Error("The terminal tab is owned by a different session");
    return this.get(tab.terminalId);
  }

  close() { this.database.close(); }
}

module.exports = { TerminalStore, LIVE };
