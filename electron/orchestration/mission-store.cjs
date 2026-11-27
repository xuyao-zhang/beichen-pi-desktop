"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathsEqual, isPathInside } = require("../runtime-utils.cjs");

const ACTIVE = new Set(["starting", "running", "awaiting_input", "cancelling"]);

function processExists(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function publicTask(row) {
  const resource = {
    memoryBytes: row.memory_bytes,
    localModel: Boolean(row.local_model),
    ...(row.worktree_id ? { worktreeId: row.worktree_id } : {}),
    ...(row.affinity ? { affinity: row.affinity } : {}),
  };
  return {
    id: row.id, missionId: row.mission_id, key: row.task_key, title: row.title, cwd: row.cwd, kind: row.kind,
    state: row.state, updatedAt: row.updated_at, reason: row.reason ?? undefined, resource,
    sessionId: row.session_id ?? undefined, activeTool: row.active_tool ?? undefined,
    startedAt: row.started_at ?? undefined, finishedAt: row.finished_at ?? undefined,
    ...(row.state === "interrupted" && row.worker_pid ? { resourcesHeld: true } : {}),
    ...(row.result_json ? { result: JSON.parse(row.result_json) } : {}),
  };
}

function conflicts(left, right) {
  return (left.worktree_id && left.worktree_id === right.worktree_id)
    || (left.affinity && left.affinity === right.affinity)
    || pathsEqual(left.cwd, right.cwd) || isPathInside(left.cwd, right.cwd) || isPathInside(right.cwd, left.cwd);
}

class MissionStore {
  constructor(filePath) {
    if (typeof filePath !== "string" || !path.isAbsolute(filePath)) throw new Error("Mission storage needs an absolute app-owned path");
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const info = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error("Invalid Mission database location");
    this.db = new DatabaseSync(filePath);
    try {
      this.db.exec("PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
      const version = this.db.prepare("PRAGMA user_version").get().user_version;
      if (version > 1) throw new Error("Mission database was created by a newer version");
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS missions (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS tasks (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, mission_id TEXT NOT NULL REFERENCES missions(id),
          task_key TEXT NOT NULL, title TEXT NOT NULL, cwd TEXT NOT NULL, kind TEXT NOT NULL, payload_json TEXT NOT NULL,
          worktree_id TEXT, affinity TEXT, memory_bytes INTEGER NOT NULL, local_model INTEGER NOT NULL, timeout_ms INTEGER NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('queued','starting','running','awaiting_input','cancelling','completed','failed','cancelled','blocked','interrupted')),
          updated_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER, reason TEXT, result_json TEXT,
          session_id TEXT, active_tool TEXT, owner_id TEXT, owner_pid INTEGER, worker_pid INTEGER, heartbeat INTEGER,
          UNIQUE (mission_id, task_key)
        );
        CREATE INDEX IF NOT EXISTS tasks_state ON tasks(state, seq);
        CREATE TABLE IF NOT EXISTS dependencies (
          task_id TEXT NOT NULL REFERENCES tasks(id), prerequisite_id TEXT NOT NULL REFERENCES tasks(id),
          PRIMARY KEY (task_id, prerequisite_id)
        );
        CREATE TABLE IF NOT EXISTS events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id), at INTEGER NOT NULL,
          kind TEXT NOT NULL, state TEXT NOT NULL, data_json TEXT
        );
        CREATE INDEX IF NOT EXISTS task_events ON events(task_id, seq);
        PRAGMA user_version = 1;
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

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

  event(taskId, at, kind, state, data = undefined) {
    this.db.prepare("INSERT INTO events (task_id,at,kind,state,data_json) VALUES (?,?,?,?,?)")
      .run(taskId, at, kind, state, data === undefined ? null : JSON.stringify(data));
  }

  enqueue(mission, tasks, now) {
    return this.transaction(() => {
      this.db.prepare("INSERT INTO missions VALUES (?,?,?)").run(mission.id, mission.title, now);
      const add = this.db.prepare(`INSERT INTO tasks (id,mission_id,task_key,title,cwd,kind,payload_json,worktree_id,affinity,memory_bytes,local_model,timeout_ms,state,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'queued',?)`);
      const link = this.db.prepare("INSERT INTO dependencies VALUES (?,?)");
      const ids = new Map(tasks.map(({ key, id }) => [key, id]));
      for (const task of tasks) {
        add.run(task.id, mission.id, task.key, task.title, task.cwd, task.kind, task.payloadJson, task.worktreeId ?? null,
          task.affinity ?? null, task.memoryBytes, Number(task.localModel), task.timeoutMs, now);
        this.event(task.id, now, "queued", "queued");
      }
      for (const task of tasks) for (const dependency of task.dependsOn) link.run(task.id, ids.get(dependency));
      return { missionId: mission.id, tasks: tasks.map(({ id, key }) => ({ id, key })) };
    });
  }

  recover(now, leaseMs, isAlive = processExists) {
    const active = this.db.prepare("SELECT * FROM tasks WHERE state IN ('starting','running','awaiting_input','cancelling') OR (state = 'interrupted' AND worker_pid IS NOT NULL)").all();
    for (const task of active) {
      const liveWorker = task.worker_pid && isAlive(task.worker_pid);
      if (task.state === "interrupted") {
        if (!liveWorker) {
          this.db.prepare("UPDATE tasks SET worker_pid = NULL WHERE id = ?").run(task.id);
          this.event(task.id, now, "resources_released", "interrupted");
        }
        continue;
      }
      if (task.heartbeat >= now - leaseMs && isAlive(task.owner_pid)) continue;
      this.db.prepare(`UPDATE tasks SET state='interrupted',reason='owner-lost',updated_at=?,finished_at=?,owner_id=NULL,owner_pid=NULL,
        worker_pid=?,active_tool=NULL WHERE id=?`).run(now, now, liveWorker ? task.worker_pid : null, task.id);
      this.event(task.id, now, "interrupted", "interrupted", { resourcesHeld: Boolean(liveWorker) });
    }
  }

  blockDependents(now) {
    const deps = this.db.prepare(`SELECT t.id AS task_id, MIN(p.id) AS prerequisite_id FROM tasks t
      INNER JOIN dependencies d ON d.task_id=t.id INNER JOIN tasks p ON p.id=d.prerequisite_id
      WHERE t.state='queued' AND p.state IN ('failed','cancelled','interrupted','blocked') GROUP BY t.id`);
    const update = this.db.prepare("UPDATE tasks SET state='blocked',reason='dependency',updated_at=?,finished_at=? WHERE id=? AND state='queued'");
    for (;;) {
      const edges = deps.all();
      if (!edges.length) break;
      for (const { task_id, prerequisite_id } of edges) {
        update.run(now, now, task_id);
        this.event(task_id, now, "blocked", "blocked", { prerequisiteId: prerequisite_id });
      }
    }
  }

  claim({ owner, now, leaseMs, concurrency, localModelConcurrency, freeBytes, reserveBytes, budgetBytes, adapters }) {
    return this.transaction(() => {
      this.recover(now, leaseMs);
      this.blockDependents(now);
      const holding = this.db.prepare("SELECT * FROM tasks WHERE state IN ('starting','running','awaiting_input','cancelling') OR (state='interrupted' AND worker_pid IS NOT NULL)").all();
      if (holding.length >= concurrency) return undefined;
      const used = holding.reduce((sum, task) => sum + task.memory_bytes, 0);
      const availableBudget = Math.min(budgetBytes, freeBytes - reserveBytes);
      const models = holding.filter((task) => task.local_model).length;
      const waiting = this.db.prepare(`SELECT t.* FROM tasks t WHERE t.state='queued' AND NOT EXISTS (
        SELECT 1 FROM dependencies d INNER JOIN tasks p ON p.id=d.prerequisite_id WHERE d.task_id=t.id AND p.state<>'completed'
      ) ORDER BY t.seq`).all();
      const next = waiting.find((task) => adapters.has(task.kind) && (!task.local_model || models < localModelConcurrency)
        && used + task.memory_bytes <= availableBudget
        && !holding.some((held) => conflicts(task, held)));
      if (!next) return undefined;
      this.db.prepare("UPDATE tasks SET state='starting',owner_id=?,owner_pid=?,updated_at=?,heartbeat=? WHERE id=?")
        .run(owner.id, owner.pid, now, now, next.id);
      this.event(next.id, now, "claimed", "starting");
      return { ...publicTask({ ...next, state: "starting", updated_at: now }), payload: JSON.parse(next.payload_json), timeoutMs: next.timeout_ms };
    });
  }

  taskRow(id) {
    return this.db.prepare("SELECT * FROM tasks WHERE id=?").get(id);
  }

  control(taskId, ownerId) {
    const row = this.taskRow(taskId);
    return row?.owner_id === ownerId && ACTIVE.has(row.state) ? row.state : "lost";
  }

  attach(taskId, ownerId, pid) {
    return Boolean(this.db.prepare("UPDATE tasks SET worker_pid=? WHERE id=? AND owner_id=? AND state='starting'")
      .run(pid, taskId, ownerId).changes);
  }

  heartbeat(ownerId, now) {
    this.db.prepare("UPDATE tasks SET heartbeat=? WHERE owner_id=?").run(now, ownerId);
  }

  observe(taskId, ownerId, update, now) {
    return this.transaction(() => {
      const row = this.taskRow(taskId);
      if (!row || row.owner_id !== ownerId || !ACTIVE.has(row.state) || row.state === "cancelling") return false;
      if (update.kind === "started" && row.state === "starting") {
        this.db.prepare("UPDATE tasks SET state='running',started_at=?,updated_at=?,session_id=?,worker_pid=COALESCE(?,worker_pid) WHERE id=?")
          .run(now, now, update.sessionId ?? null, update.workerPid ?? null, taskId);
        this.event(taskId, now, "started", "running");
        return true;
      }
      if (row.state === "starting") return false;
      const state = update.kind === "awaiting_input" ? "awaiting_input" : update.kind === "resumed" ? "running" : row.state;
      const activeTool = update.kind === "tool" ? update.activeTool ?? null : row.active_tool;
      if (state === row.state && activeTool === row.active_tool) return false;
      this.db.prepare("UPDATE tasks SET state=?,active_tool=?,updated_at=? WHERE id=?").run(state, activeTool, now, taskId);
      this.event(taskId, now, update.kind, state, activeTool ? { activeTool } : undefined);
      return true;
    });
  }

  cancel(id, now, reason = "requested") {
    return this.transaction(() => {
      const task = this.taskRow(id);
      if (!task) throw new Error("Mission task does not exist");
      if (task.state === "queued") {
        this.db.prepare("UPDATE tasks SET state='cancelled',reason=?,updated_at=?,finished_at=? WHERE id=?").run(reason, now, now, id);
        this.event(id, now, "cancelled", "cancelled");
      } else if (ACTIVE.has(task.state) && task.state !== "cancelling") {
        this.db.prepare("UPDATE tasks SET state='cancelling',reason=?,updated_at=? WHERE id=?").run(reason, now, id);
        this.event(id, now, "cancel_requested", "cancelling");
      }
      return publicTask(this.taskRow(id));
    });
  }

  finish(id, ownerId, outcome, now) {
    return this.transaction(() => {
      const task = this.taskRow(id);
      if (!task || task.owner_id !== ownerId || !ACTIVE.has(task.state)) return false;
      const state = task.state === "cancelling" ? "cancelled" : outcome.state;
      const reason = task.state === "cancelling" ? task.reason : outcome.reason ?? null;
      this.db.prepare(`UPDATE tasks SET state=?,reason=?,updated_at=?,finished_at=?,result_json=?,active_tool=NULL,
        owner_id=NULL,owner_pid=NULL,worker_pid=NULL,heartbeat=NULL WHERE id=?`)
        .run(state, reason, now, now, outcome.result ? JSON.stringify(outcome.result) : null, id);
      this.event(id, now, state, state, outcome.result);
      return true;
    });
  }

  fence(id, ownerId, now) {
    return this.transaction(() => {
      const task = this.taskRow(id);
      if (!task || task.owner_id !== ownerId || !ACTIVE.has(task.state)) return;
      this.db.prepare(`UPDATE tasks SET state='interrupted',reason='termination-unconfirmed',updated_at=?,finished_at=?,owner_id=NULL,owner_pid=NULL,
        active_tool=NULL,heartbeat=NULL WHERE id=?`).run(now, now, id);
      this.event(id, now, "interrupted", "interrupted", { resourcesHeld: Boolean(task.worker_pid) });
    });
  }

  list(missionId = undefined) {
    const rows = missionId === undefined
      ? this.db.prepare("SELECT * FROM tasks ORDER BY updated_at DESC,seq DESC").all()
      : this.db.prepare("SELECT * FROM tasks WHERE mission_id=? ORDER BY seq").all(missionId);
    const dependencyIds = new Map();
    for (const row of this.db.prepare("SELECT * FROM dependencies ORDER BY prerequisite_id").all()) {
      if (!dependencyIds.has(row.task_id)) dependencyIds.set(row.task_id, []);
      dependencyIds.get(row.task_id).push(row.prerequisite_id);
    }
    return rows.map((row) => ({ ...publicTask(row), dependsOn: dependencyIds.get(row.id) ?? [] }));
  }

  events({ taskId, after = 0, limit = 200 } = {}) {
    const where = taskId === undefined ? "WHERE seq>?" : "WHERE seq>? AND task_id=?";
    const args = taskId === undefined ? [after, limit] : [after, taskId, limit];
    return this.db.prepare(`SELECT * FROM events ${where} ORDER BY seq LIMIT ?`).all(...args).map((event) => ({
      sequence: event.seq, taskId: event.task_id, at: event.at, kind: event.kind, state: event.state,
      ...(event.data_json ? { data: JSON.parse(event.data_json) } : {}),
    }));
  }

  close() { this.db.close(); }
}

module.exports = { MissionStore };
