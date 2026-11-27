"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const ACTIVE_TASK_STATES = new Set(["queued", "running", "awaiting_input"]);
const SESSION_COLORS = new Set(["clay", "olive", "ochre", "slate"]);

function isActiveTask(state) {
  return ACTIVE_TASK_STATES.has(state);
}

function canSignalProcess(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function metadata(row) {
  return row ? {
    title: row.title ?? undefined,
    parentSessionId: row.parent_id ?? undefined,
    forkEntryId: row.fork_entry_id ?? undefined,
    workspaceId: row.workspace_id ?? undefined,
    color: row.color ?? undefined,
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
  } : { pinned: false, archived: false };
}

function normalizeSessionTitle(value) {
  const title = typeof value === "string" && value.length <= 512 ? value.replace(/\s+/g, " ").trim() : "";
  if (!title || title.length > 120) throw new Error("会话标题应为 1–120 个字符");
  return title;
}

function normalizeMetadataPatch(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("会话设置无效");
  const patch = {};
  for (const [key, value] of Object.entries(input)) {
    switch (key) {
      case "title":
        patch.title = normalizeSessionTitle(value);
        break;
      case "color":
        if (value !== null && !SESSION_COLORS.has(value)) {
          throw new Error("会话颜色无效");
        }
        patch.color = value;
        break;
      case "archived":
      case "pinned":
        if (typeof value !== "boolean") throw new Error("会话状态无效");
        patch[key] = value;
        break;
      default:
        throw new Error("无法更改此会话字段");
    }
  }
  return patch;
}

class WorkbenchStore {
  constructor(databasePath) {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.db = new DatabaseSync(databasePath);
    this.ownerId = randomUUID();
    this.db.exec("PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL;");
    const { user_version: version } = this.db.prepare("PRAGMA user_version").get();
    if (version > 1) {
      this.db.close();
      throw new Error("工作台数据库版本高于当前应用支持的版本");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS session_metadata (
        id TEXT PRIMARY KEY,
        title TEXT,
        parent_id TEXT,
        fork_entry_id TEXT,
        workspace_id TEXT,
        color TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        cwd TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        state TEXT NOT NULL,
        session_id TEXT NOT NULL,
        active_tool TEXT,
        owner_id TEXT NOT NULL,
        owner_pid INTEGER NOT NULL
      );
      PRAGMA user_version = 1;
    `);
    this.selectSession = this.db.prepare("SELECT * FROM session_metadata WHERE id = ?");
    this.selectSessions = this.db.prepare("SELECT * FROM session_metadata");
    this.saveFork = this.db.prepare("INSERT INTO session_metadata (id, parent_id, fork_entry_id, workspace_id, archived) VALUES (?, ?, ?, ?, ?)");
    this.saveManagedSession = this.db.prepare("INSERT INTO session_metadata (id, workspace_id, title) VALUES (?, ?, ?)");
    this.bindSessionWorkspace = this.db.prepare(`
      INSERT INTO session_metadata (id, workspace_id) VALUES (?, ?)
      ON CONFLICT (id) DO UPDATE SET workspace_id = excluded.workspace_id
      WHERE session_metadata.workspace_id IS NULL OR session_metadata.workspace_id = excluded.workspace_id
    `);
    this.saveTask = this.db.prepare(`
      INSERT INTO tasks (id, title, cwd, updated_at, state, session_id, active_tool, owner_id, owner_pid)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        title = excluded.title,
        cwd = excluded.cwd,
        updated_at = excluded.updated_at,
        state = excluded.state,
        session_id = excluded.session_id,
        active_tool = excluded.active_tool,
        owner_id = excluded.owner_id,
        owner_pid = excluded.owner_pid
    `);
    this.selectTasks = this.db.prepare("SELECT * FROM tasks ORDER BY updated_at DESC");
    this.recoverTask = this.db.prepare("UPDATE tasks SET state = 'failed', active_tool = NULL WHERE id = ? AND owner_id = ?");
  }

  session(id) {
    return metadata(this.selectSession.get(id));
  }

  sessions() {
    return new Map(this.selectSessions.all().map((row) => [row.id, metadata(row)]));
  }

  updateSession(id, input) {
    const patch = normalizeMetadataPatch(input);
    const columns = Object.keys(patch);
    if (columns.length > 0) {
      // Column names are allowlisted by normalizeMetadataPatch. Update only the
      // supplied fields so concurrent editors cannot overwrite each other's changes.
      this.db.prepare(`
        INSERT INTO session_metadata (id, ${columns.join(", ")})
        VALUES (?, ${columns.map(() => "?").join(", ")})
        ON CONFLICT (id) DO UPDATE SET ${columns.map((column) => `${column} = excluded.${column}`).join(", ")}
      `).run(id, ...columns.map((column) => typeof patch[column] === "boolean" ? Number(patch[column]) : patch[column]));
    }
    return this.session(id);
  }

  addFork(id, { parentSessionId, forkEntryId, workspaceId, archived = false }) {
    this.saveFork.run(id, parentSessionId, forkEntryId, workspaceId ?? null, Number(archived));
    return this.session(id);
  }

  addManagedSession(id, { workspaceId, title }) {
    this.saveManagedSession.run(id, workspaceId, normalizeSessionTitle(title));
  }

  bindManagedSession(id, workspaceId) {
    if (!this.bindSessionWorkspace.run(id, workspaceId).changes) {
      throw new Error("会话已绑定其他受控工作树");
    }
    return this.session(id);
  }

  putTask(task) {
    this.saveTask.run(task.id, task.title, task.cwd, task.updatedAt, task.state, task.sessionId, task.activeTool ?? null, this.ownerId, process.pid);
  }

  tasks() {
    return this.selectTasks.all().map((row) => {
      let state = row.state;
      if (isActiveTask(state) && row.owner_id !== this.ownerId && (row.owner_pid === process.pid || !canSignalProcess(row.owner_pid))) {
        this.recoverTask.run(row.id, row.owner_id);
        state = "failed";
      }
      return {
        id: row.id,
        title: row.title,
        cwd: row.cwd,
        updatedAt: row.updated_at,
        state,
        sessionId: row.session_id,
        ...(isActiveTask(state) && row.active_tool ? { activeTool: row.active_tool } : {}),
      };
    });
  }

  close() {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }
}

module.exports = { WorkbenchStore, isActiveTask, normalizeSessionTitle };
