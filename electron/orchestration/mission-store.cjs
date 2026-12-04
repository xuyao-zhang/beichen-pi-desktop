"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { BUSY_TIMEOUT_MS, beginImmediate } = require("../indexing/sqlite-busy.cjs");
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

const RUN_COLUMNS = `r.role AS run_role, r.provider AS run_provider, r.model_id AS run_model_id, r.thinking_level AS run_thinking_level,
  r.tool_calls AS run_tool_calls, r.turns AS run_turns, r.input_tokens AS run_input_tokens, r.output_tokens AS run_output_tokens,
  r.last_tool AS run_last_tool`;

// Telemetry recorded from the worker's own Pi events. The model assignment
// is the state Pi reported after loading the worker, not the request.
function runTelemetry(row) {
  if (row.run_tool_calls === undefined || row.run_tool_calls === null) return undefined;
  return {
    ...(row.run_role ? { role: row.run_role } : {}),
    ...(row.run_provider && row.run_model_id
      ? { model: { provider: row.run_provider, modelId: row.run_model_id, thinkingLevel: row.run_thinking_level } } : {}),
    toolCalls: row.run_tool_calls, turns: row.run_turns,
    tokens: { input: row.run_input_tokens, output: row.run_output_tokens },
    ...(row.run_last_tool ? { lastTool: row.run_last_tool } : {}),
  };
}

function publicTask(row) {
  const run = runTelemetry(row);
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
    ...(row.mission_title ? { missionTitle: row.mission_title } : {}),
    startedAt: row.started_at ?? undefined, finishedAt: row.finished_at ?? undefined,
    ...(row.state === "interrupted" && row.worker_pid ? { resourcesHeld: true } : {}),
    ...(row.result_json ? { result: JSON.parse(row.result_json) } : {}),
    ...(run ? { run } : {}),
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
      this.db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;`);
      const version = this.db.prepare("PRAGMA user_version").get().user_version;
      if (version > 1) throw new Error("Mission database was created by a newer version");
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS missions (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS mission_plans (
          id TEXT PRIMARY KEY, title TEXT NOT NULL, cwd TEXT NOT NULL, tasks_json TEXT NOT NULL, state TEXT NOT NULL,
          created_at INTEGER NOT NULL, owner_pid INTEGER
        );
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
        CREATE TABLE IF NOT EXISTS approvals (
          task_id TEXT NOT NULL REFERENCES tasks(id), request_id TEXT NOT NULL, request_json TEXT NOT NULL,
          state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          PRIMARY KEY(task_id, request_id)
        );
        PRAGMA user_version = 1;
      `);
      // Additive run telemetry. Older builds ignore this table, so the shared
      // Mission database keeps its schema version for every dispatcher.
      this.db.exec(`CREATE TABLE IF NOT EXISTS task_runs (
        task_id TEXT PRIMARY KEY REFERENCES tasks(id), role TEXT, provider TEXT, model_id TEXT, thinking_level TEXT,
        tool_calls INTEGER NOT NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0, last_tool TEXT, updated_at INTEGER NOT NULL
      )`);
      // Additive durable mission checkpoints for restart auto-resume.
      this.db.exec(`CREATE TABLE IF NOT EXISTS mission_checkpoints (
        mission_id TEXT PRIMARY KEY REFERENCES missions(id),
        status TEXT NOT NULL,
        completed_keys_json TEXT NOT NULL,
        interrupted_keys_json TEXT NOT NULL,
        pending_keys_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  transaction(operation) {
    beginImmediate(this.db);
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
      const plan = this.db.prepare("SELECT state,owner_pid FROM mission_plans WHERE id=?").get(mission.id);
      if (plan?.state === "cancelled") throw new Error("Mission preparation was cancelled");
      const existing = this.db.prepare("SELECT id FROM missions WHERE id=?").get(mission.id);
      if (existing) {
        return { missionId: mission.id, tasks: this.db.prepare("SELECT id,task_key AS key FROM tasks WHERE mission_id=? ORDER BY seq").all(mission.id) };
      }
      if (plan && (plan.state !== "preparing" || plan.owner_pid !== process.pid)) {
        throw new Error("Mission preparation is no longer owned by this process");
      }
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
      if (plan) this.db.prepare("UPDATE mission_plans SET state='active',owner_pid=NULL WHERE id=?").run(mission.id);
      this.syncCheckpoint(mission.id, now);
      return { missionId: mission.id, tasks: tasks.map(({ id, key }) => ({ id, key })) };
    });
  }

  addPlan(plan) {
    this.db.prepare("INSERT INTO mission_plans VALUES (?,?,?,?,'draft',?,NULL)")
      .run(plan.id, plan.title, plan.cwd, JSON.stringify(plan.tasks), plan.createdAt);
  }

  plans() {
    return this.db.prepare("SELECT * FROM mission_plans ORDER BY created_at DESC").all().map((plan) => ({ id: plan.id,
      title: plan.title, cwd: plan.cwd, tasks: JSON.parse(plan.tasks_json), state: plan.state, createdAt: plan.created_at }));
  }

  claimPlan(id) {
    return this.transaction(() => {
      const plan = this.db.prepare("SELECT * FROM mission_plans WHERE id=?").get(id);
      if (!plan || plan.state === "cancelled") throw new Error("Mission plan is unavailable");
      if (plan.state === "active" || this.db.prepare("SELECT id FROM missions WHERE id=?").get(id)) {
        this.db.prepare("UPDATE mission_plans SET state='active',owner_pid=NULL WHERE id=?").run(id);
        return false;
      }
      if (plan.state === "preparing" && processExists(plan.owner_pid)) throw new Error("Mission plan is already being prepared");
      this.db.prepare("UPDATE mission_plans SET state='preparing',owner_pid=? WHERE id=?").run(process.pid, id);
      return true;
    });
  }

  assertPreparing(id) {
    const plan = this.db.prepare("SELECT state,owner_pid FROM mission_plans WHERE id=?").get(id);
    if (plan?.state === "cancelled") throw new Error("Mission preparation was cancelled");
    if (plan?.state !== "preparing" || plan.owner_pid !== process.pid) {
      throw new Error("Mission preparation is no longer owned by this process");
    }
  }

  releasePreparation(id) {
    this.db.prepare("UPDATE mission_plans SET state='draft',owner_pid=NULL WHERE id=? AND state='preparing' AND owner_pid=?")
      .run(id, process.pid);
  }

  cancelPlan(id, now) {
    return this.transaction(() => {
      const updated = this.db.prepare("UPDATE mission_plans SET state='cancelled',owner_pid=NULL WHERE id=?").run(id);
      if (!updated.changes) throw new Error("Mission plan is unavailable");
      const tasks = this.db.prepare("SELECT * FROM tasks WHERE mission_id=? AND state IN ('queued','starting','running','awaiting_input','cancelling')")
        .all(id);
      for (const task of tasks) this.cancelTask(task, now, "requested");
      if (this.db.prepare("SELECT id FROM missions WHERE id=?").get(id)) this.syncCheckpoint(id, now);
      return tasks.map((task) => task.id);
    });
  }

  recover(now, leaseMs, isAlive = processExists) {
    const active = this.db.prepare("SELECT * FROM tasks WHERE state IN ('starting','running','awaiting_input','cancelling') OR (state = 'interrupted' AND worker_pid IS NOT NULL)").all();
    const touchedMissions = new Set();
    let recovered = 0;
    for (const task of active) {
      const liveWorker = task.worker_pid && isAlive(task.worker_pid);
      if (task.state === "interrupted") {
        if (!liveWorker) {
          this.db.prepare("UPDATE tasks SET worker_pid = NULL WHERE id = ?").run(task.id);
          this.event(task.id, now, "resources_released", "interrupted");
          touchedMissions.add(task.mission_id);
          recovered++;
        }
        continue;
      }
      if (task.heartbeat >= now - leaseMs && isAlive(task.owner_pid)) continue;
      this.db.prepare(`UPDATE tasks SET state='interrupted',reason='owner-lost',updated_at=?,finished_at=?,owner_id=NULL,owner_pid=NULL,
        worker_pid=?,active_tool=NULL WHERE id=?`).run(now, now, liveWorker ? task.worker_pid : null, task.id);
      this.event(task.id, now, "interrupted", "interrupted", { resourcesHeld: Boolean(liveWorker) });
      this.closeApprovals(task.id, now, "interrupted");
      touchedMissions.add(task.mission_id);
      recovered++;
    }
    for (const missionId of touchedMissions) this.syncCheckpoint(missionId, now);
    return recovered;
  }

  blockDependents(now) {
    const deps = this.db.prepare(`SELECT t.id AS task_id, t.mission_id AS mission_id, MIN(p.id) AS prerequisite_id FROM tasks t
      INNER JOIN dependencies d ON d.task_id=t.id INNER JOIN tasks p ON p.id=d.prerequisite_id
      WHERE t.state='queued' AND p.state IN ('failed','cancelled','interrupted','blocked') GROUP BY t.id`);
    const update = this.db.prepare("UPDATE tasks SET state='blocked',reason='dependency',updated_at=?,finished_at=? WHERE id=? AND state='queued'");
    const touchedMissions = new Set();
    for (;;) {
      const edges = deps.all();
      if (!edges.length) break;
      for (const { task_id, mission_id, prerequisite_id } of edges) {
        update.run(now, now, task_id);
        this.event(task_id, now, "blocked", "blocked", { prerequisiteId: prerequisite_id });
        touchedMissions.add(mission_id);
      }
    }
    for (const missionId of touchedMissions) this.syncCheckpoint(missionId, now);
  }

  syncCheckpoint(missionId, now = Date.now()) {
    const tasks = this.db.prepare("SELECT task_key, state, reason, updated_at FROM tasks WHERE mission_id=? ORDER BY seq").all(missionId);
    if (!tasks.length) return undefined;
    const completed = [];
    const interrupted = [];
    const pending = [];
    let hasActive = false;
    let hasFailed = false;
    let updatedAt = now;
    for (const task of tasks) {
      if (task.updated_at > updatedAt) updatedAt = task.updated_at;
      if (task.state === "completed") completed.push(task.task_key);
      else if (task.state === "interrupted" || (task.state === "cancelled" && task.reason === "shutdown")) interrupted.push(task.task_key);
      else if (task.state === "queued" || (task.state === "blocked" && task.reason === "dependency")) pending.push(task.task_key);
      else if (ACTIVE.has(task.state)) { hasActive = true; pending.push(task.task_key); }
      else if (task.state === "failed" || task.state === "blocked") hasFailed = true;
    }
    const status = hasActive ? "running"
      : interrupted.length > 0 ? "interrupted"
        : completed.length === tasks.length ? "completed"
          : hasFailed ? "failed"
            : pending.length > 0 ? "queued" : "cancelled";
    this.db.prepare(`INSERT INTO mission_checkpoints (mission_id, status, completed_keys_json, interrupted_keys_json, pending_keys_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(mission_id) DO UPDATE SET status=excluded.status, completed_keys_json=excluded.completed_keys_json,
      interrupted_keys_json=excluded.interrupted_keys_json, pending_keys_json=excluded.pending_keys_json, updated_at=excluded.updated_at`)
      .run(missionId, status, JSON.stringify(completed), JSON.stringify(interrupted), JSON.stringify(pending), updatedAt);
    return { missionId, status, completedKeys: completed, interruptedKeys: interrupted, pendingKeys: pending, updatedAt };
  }

  checkpoint(missionId) {
    const row = this.db.prepare("SELECT * FROM mission_checkpoints WHERE mission_id=?").get(missionId);
    if (!row) return undefined;
    return {
      missionId: row.mission_id,
      status: row.status,
      completedKeys: JSON.parse(row.completed_keys_json),
      interruptedKeys: JSON.parse(row.interrupted_keys_json),
      pendingKeys: JSON.parse(row.pending_keys_json),
      updatedAt: row.updated_at,
    };
  }

  recoverAll(now = Date.now(), leaseMs = 15_000, isAlive = processExists) {
    return this.transaction(() => {
      const recovered = this.recover(now, leaseMs, isAlive);
      this.blockDependents(now);
      return recovered;
    });
  }

  resumablePlan(missionId) {
    const tasks = this.db.prepare("SELECT * FROM tasks WHERE mission_id=? ORDER BY seq").all(missionId);
    if (!tasks.length) return null;
    if (tasks.some((task) => ACTIVE.has(task.state) || (task.state === "interrupted" && task.worker_pid))) return null;
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const prereqsByTask = new Map(tasks.map((task) => [task.id, []]));
    const edges = this.db.prepare(`SELECT d.task_id, d.prerequisite_id FROM dependencies d
      INNER JOIN tasks t ON t.id=d.task_id WHERE t.mission_id=?`).all(missionId);
    for (const edge of edges) {
      if (prereqsByTask.has(edge.task_id)) prereqsByTask.get(edge.task_id).push(edge.prerequisite_id);
    }
    const resetIds = new Set();
    for (const task of tasks) {
      if ((task.state === "interrupted" && !task.worker_pid) || (task.state === "cancelled" && task.reason === "shutdown")) {
        resetIds.add(task.id);
      }
    }
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const task of tasks) {
        if (resetIds.has(task.id) || task.state !== "blocked" || task.reason !== "dependency") continue;
        const prereqs = (prereqsByTask.get(task.id) ?? []).map((id) => byId.get(id)).filter(Boolean);
        if (prereqs.length > 0 && prereqs.some((p) => resetIds.has(p.id)) && prereqs.every((p) => p.state === "completed" || resetIds.has(p.id))) {
          resetIds.add(task.id);
          expanded = true;
        }
      }
    }
    const resetTasks = tasks.filter((task) => resetIds.has(task.id));
    const queuedTasks = tasks.filter((task) => task.state === "queued");
    const completedTasks = tasks.filter((task) => task.state === "completed").length;
    const updatedAt = tasks.reduce((max, task) => Math.max(max, task.updated_at), 0);
    return { tasks, resetTasks, queuedTasks, completedTasks, totalTasks: tasks.length, updatedAt };
  }

  resumable(now = Date.now(), leaseMs = 15_000, isAlive = processExists) {
    return this.transaction(() => {
      this.recover(now, leaseMs, isAlive);
      this.blockDependents(now);
      const missions = this.db.prepare(`SELECT m.id, m.title, m.created_at FROM missions m
        LEFT JOIN mission_plans p ON p.id=m.id WHERE p.state IS NULL OR p.state <> 'cancelled' ORDER BY m.created_at DESC`).all();
      const results = [];
      for (const mission of missions) {
        const info = this.resumablePlan(mission.id);
        if (!info) continue;
        const checkpoint = this.checkpoint(mission.id);
        if (info.resetTasks.length === 0 && !(checkpoint?.status === "interrupted" && info.queuedTasks.length > 0)) continue;
        results.push({
          missionId: mission.id,
          title: mission.title,
          updatedAt: info.updatedAt || mission.created_at,
          totalTasks: info.totalTasks,
          completedTasks: info.completedTasks,
          pendingTasks: info.resetTasks.length + info.queuedTasks.length,
          status: "interrupted",
        });
      }
      return results.sort((left, right) => right.updatedAt - left.updatedAt);
    });
  }

  resumeMission(missionId, now = Date.now(), leaseMs = 15_000, isAlive = processExists) {
    return this.transaction(() => {
      this.recover(now, leaseMs, isAlive);
      this.blockDependents(now);
      const mission = this.db.prepare("SELECT id FROM missions WHERE id=?").get(missionId);
      if (!mission) throw new Error("Mission does not exist");
      const plan = this.db.prepare("SELECT state FROM mission_plans WHERE id=?").get(missionId);
      if (plan?.state === "cancelled") throw new Error("Mission plan is cancelled");
      const info = this.resumablePlan(missionId);
      if (!info || (info.resetTasks.length === 0 && info.queuedTasks.length === 0)) {
        return { ok: false, resumedTasks: 0, taskIds: [] };
      }
      const reset = this.db.prepare(`UPDATE tasks SET state='queued',reason=NULL,updated_at=?,finished_at=NULL,
        active_tool=NULL,owner_id=NULL,owner_pid=NULL,worker_pid=NULL,heartbeat=NULL WHERE id=?`);
      for (const task of info.resetTasks) {
        reset.run(now, task.id);
        this.event(task.id, now, "resumed", "queued", { previousState: task.state, ...(task.reason ? { previousReason: task.reason } : {}) });
      }
      if (plan) this.db.prepare("UPDATE mission_plans SET state='active',owner_pid=NULL WHERE id=?").run(missionId);
      this.syncCheckpoint(missionId, now);
      return {
        ok: true,
        resumedTasks: info.resetTasks.length + info.queuedTasks.length,
        taskIds: info.resetTasks.map((task) => task.id),
      };
    });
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
        SELECT 1 FROM mission_plans p WHERE p.id=t.mission_id AND p.state='cancelled'
      ) AND NOT EXISTS (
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
        const model = update.model;
        this.db.prepare(`INSERT INTO task_runs (task_id,role,provider,model_id,thinking_level,updated_at) VALUES (?,?,?,?,?,?)
          ON CONFLICT(task_id) DO UPDATE SET role=excluded.role,provider=excluded.provider,model_id=excluded.model_id,
          thinking_level=excluded.thinking_level,updated_at=excluded.updated_at`)
          .run(taskId, update.role ?? null, model?.provider ?? null, model?.modelId ?? null, model?.thinkingLevel ?? null, now);
        const assignment = { ...(update.role ? { role: update.role } : {}),
          ...(model ? { provider: model.provider, modelId: model.modelId, thinkingLevel: model.thinkingLevel } : {}),
          // r3-missions: the rules and hooks digests the worker launched with.
          ...(update.policy ? { rulesDigest: update.policy.rules, hooksDigest: update.policy.hooks } : {}) };
        this.event(taskId, now, "started", "running", Object.keys(assignment).length ? assignment : undefined);
        return true;
      }
      if (row.state === "starting") return false;
      if (update.kind === "turn") {
        const input = update.usage?.input ?? 0;
        const output = update.usage?.output ?? 0;
        this.db.prepare(`INSERT INTO task_runs (task_id,turns,input_tokens,output_tokens,updated_at) VALUES (?,1,?,?,?)
          ON CONFLICT(task_id) DO UPDATE SET turns=turns+1,input_tokens=input_tokens+excluded.input_tokens,
          output_tokens=output_tokens+excluded.output_tokens,updated_at=excluded.updated_at`).run(taskId, input, output, now);
        this.db.prepare("UPDATE tasks SET updated_at=? WHERE id=?").run(now, taskId);
        const { turns } = this.db.prepare("SELECT turns FROM task_runs WHERE task_id=?").get(taskId);
        this.event(taskId, now, "turn", row.state, { turn: turns, input, output });
        return true;
      }
      if (update.kind === "tool" && update.toolStarted && update.activeTool) {
        this.db.prepare(`INSERT INTO task_runs (task_id,tool_calls,last_tool,updated_at) VALUES (?,1,?,?)
          ON CONFLICT(task_id) DO UPDATE SET tool_calls=tool_calls+1,last_tool=excluded.last_tool,updated_at=excluded.updated_at`)
          .run(taskId, update.activeTool, now);
        const { tool_calls: toolCalls } = this.db.prepare("SELECT tool_calls FROM task_runs WHERE task_id=?").get(taskId);
        this.db.prepare("UPDATE tasks SET active_tool=?,updated_at=? WHERE id=?").run(update.activeTool, now, taskId);
        this.event(taskId, now, "tool", row.state, { activeTool: update.activeTool, toolCalls });
        return true;
      }
      if (update.kind === "awaiting_input" && update.request) {
        const inserted = this.db.prepare("INSERT OR IGNORE INTO approvals VALUES (?,?,?,'pending',?,?)")
          .run(taskId, update.request.id, JSON.stringify(update.request), now, now).changes;
        if (inserted) {
          this.db.prepare("UPDATE tasks SET state='awaiting_input',updated_at=? WHERE id=?").run(now, taskId);
          this.event(taskId, now, "awaiting_input", "awaiting_input", { requestId: update.request.id });
          return true;
        }
        return false;
      }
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
      this.cancelTask(task, now, reason);
      this.syncCheckpoint(task.mission_id, now);
      return publicTask(this.taskRow(id));
    });
  }

  cancelTask(task, now, reason) {
    if (task.state === "queued" && JSON.parse(task.payload_json)?.revision) {
      // A revision that never started leaves the earlier completed result in place.
      this.db.prepare("UPDATE tasks SET state='completed',reason='revision-cancelled',updated_at=?,finished_at=? WHERE id=?").run(now, now, task.id);
      this.event(task.id, now, "revision_cancelled", "completed", { requestId: JSON.parse(task.payload_json).revision.requestId });
    } else if (task.state === "queued") {
      this.db.prepare("UPDATE tasks SET state='cancelled',reason=?,updated_at=?,finished_at=? WHERE id=?").run(reason, now, now, task.id);
      this.event(task.id, now, "cancelled", "cancelled");
    } else if (ACTIVE.has(task.state) && task.state !== "cancelling") {
      this.db.prepare("UPDATE tasks SET state='cancelling',reason=?,updated_at=? WHERE id=?").run(reason, now, task.id);
      this.event(task.id, now, "cancel_requested", "cancelling");
    }
  }

  // A completed read-only task (a Planner) runs again in its own saved Pi
  // session with one new prompt, under the same task ID, so the artifacts it
  // owns can receive their next revision. Only this process's owner may do it.
  revise(id, payload, detail, now) {
    return this.transaction(() => {
      const task = this.taskRow(id);
      if (!task || task.state !== "completed" || !task.session_id || task.worker_pid) throw new Error("Mission task cannot be revised now");
      const plan = this.db.prepare("SELECT state FROM mission_plans WHERE id=?").get(task.mission_id);
      if (plan?.state === "cancelled") throw new Error("Mission plan is cancelled");
      const previous = JSON.parse(task.payload_json);
      if (previous?.role !== "planner" && previous?.role !== "reviewer") throw new Error("Only read-only Mission tasks can be revised");
      const next = { ...previous, text: payload.text, sessionId: task.session_id, revision: payload.revision };
      const payloadJson = JSON.stringify(next);
      if (Buffer.byteLength(payloadJson, "utf8") > 256 * 1024) throw new Error("Task data is too large");
      this.db.prepare(`UPDATE tasks SET state='queued',payload_json=?,reason=NULL,updated_at=?,finished_at=NULL,active_tool=NULL,
        owner_id=NULL,owner_pid=NULL,worker_pid=NULL,heartbeat=NULL WHERE id=? AND state='completed'`).run(payloadJson, now, id);
      this.event(id, now, "revision_requested", "queued", detail);
      return publicTask(this.taskRow(id));
    });
  }

  finish(id, ownerId, outcome, now) {
    return this.transaction(() => {
      const task = this.taskRow(id);
      if (!task || task.owner_id !== ownerId || !ACTIVE.has(task.state)) return false;
      let state = task.state === "cancelling" ? "cancelled" : outcome.state;
      let reason = task.state === "cancelling" ? task.reason : outcome.reason ?? null;
      // A revision that does not complete keeps the task's earlier completed
      // result (its reviewed artifacts stay usable); the event records why.
      const revision = JSON.parse(task.payload_json)?.revision;
      if (revision && state !== "completed") {
        this.db.prepare(`UPDATE tasks SET state='completed',reason=?,updated_at=?,finished_at=?,active_tool=NULL,
          owner_id=NULL,owner_pid=NULL,worker_pid=NULL,heartbeat=NULL WHERE id=?`).run("revision-" + state, now, now, id);
        this.event(id, now, "revision_" + state, "completed", { ...(reason ? { reason } : {}), requestId: revision.requestId });
        this.closeApprovals(id, now, "closed");
        return true;
      }
      if (revision) reason = null;
      this.db.prepare(`UPDATE tasks SET state=?,reason=?,updated_at=?,finished_at=?,result_json=?,active_tool=NULL,
        owner_id=NULL,owner_pid=NULL,worker_pid=NULL,heartbeat=NULL WHERE id=?`)
        .run(state, reason, now, now, outcome.result ? JSON.stringify(outcome.result) : null, id);
      // The event carries a compact summary; the full result stays on the task.
      this.event(id, now, state, state, outcome.event ?? outcome.result);
      this.closeApprovals(id, now, "closed");
      this.syncCheckpoint(task.mission_id, now);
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
      this.closeApprovals(id, now, "interrupted");
      this.syncCheckpoint(task.mission_id, now);
    });
  }

  list(missionId = undefined) {
    const select = `SELECT t.*, ${RUN_COLUMNS}, m.title AS mission_title FROM tasks t LEFT JOIN task_runs r ON r.task_id=t.id
      LEFT JOIN missions m ON m.id=t.mission_id`;
    const rows = missionId === undefined
      ? this.db.prepare(`${select} ORDER BY t.updated_at DESC,t.seq DESC`).all()
      : this.db.prepare(`${select} WHERE t.mission_id=? ORDER BY t.seq`).all(missionId);
    const dependencyIds = new Map();
    for (const row of this.db.prepare("SELECT * FROM dependencies ORDER BY prerequisite_id").all()) {
      if (!dependencyIds.has(row.task_id)) dependencyIds.set(row.task_id, []);
      dependencyIds.get(row.task_id).push(row.prerequisite_id);
    }
    return rows.map((row) => ({ ...publicTask(row), dependsOn: dependencyIds.get(row.id) ?? [] }));
  }

  /** The prerequisites of a task with their stored results, in queue order. */
  upstream(taskId) {
    return this.db.prepare(`SELECT p.task_key, p.title, p.state, p.result_json FROM dependencies d INNER JOIN tasks p ON p.id = d.prerequisite_id
      WHERE d.task_id = ? ORDER BY p.seq`).all(taskId).map((row) => ({ key: row.task_key, title: row.title, state: row.state,
      ...(row.result_json ? { result: JSON.parse(row.result_json) } : {}) }));
  }

  events({ taskId, after = 0, limit = 200 } = {}) {
    const where = taskId === undefined ? "WHERE seq>?" : "WHERE seq>? AND task_id=?";
    const args = taskId === undefined ? [after, limit] : [after, taskId, limit];
    return this.db.prepare(`SELECT * FROM events ${where} ORDER BY seq LIMIT ?`).all(...args).map((event) => ({
      sequence: event.seq, taskId: event.task_id, at: event.at, kind: event.kind, state: event.state,
      ...(event.data_json ? { data: JSON.parse(event.data_json) } : {}),
    }));
  }

  missionEvents(missionId, { after = 0, limit = 400 } = {}) {
    return this.db.prepare(`SELECT e.*, t.task_key FROM events e JOIN tasks t ON t.id=e.task_id
      WHERE t.mission_id=? AND e.seq>? ORDER BY e.seq LIMIT ?`).all(missionId, after, limit).map((event) => ({
      sequence: event.seq, taskId: event.task_id, taskKey: event.task_key, at: event.at, kind: event.kind, state: event.state,
      ...(event.data_json ? { data: JSON.parse(event.data_json) } : {}),
    }));
  }

  pendingApprovals(missionIds) {
    const query = this.db.prepare(`SELECT a.*, t.mission_id, t.task_key, t.title AS task_title FROM approvals a
      JOIN tasks t ON t.id=a.task_id WHERE t.mission_id=? AND a.state IN ('pending','sending')`);
    return missionIds.flatMap((missionId) => query.all(missionId)).sort((left, right) => left.created_at - right.created_at).map((row) => ({
      ...JSON.parse(row.request_json), taskId: row.task_id, missionId: row.mission_id, taskKey: row.task_key, taskTitle: row.task_title,
      state: row.state, createdAt: row.created_at, updatedAt: row.updated_at,
    }));
  }

  closeApprovals(taskId, now, state) {
    this.db.prepare("UPDATE approvals SET state=?,updated_at=? WHERE task_id=? AND state IN ('pending','sending')").run(state, now, taskId);
  }

  approvals(missionId) {
    return this.db.prepare(`SELECT a.* FROM approvals a JOIN tasks t ON t.id=a.task_id
      WHERE t.mission_id=? ORDER BY a.created_at DESC`).all(missionId).map((row) => ({
      ...JSON.parse(row.request_json), taskId: row.task_id, state: row.state, createdAt: row.created_at, updatedAt: row.updated_at,
    }));
  }

  beginApproval(taskId, requestId, ownerId, now, validate) {
    return this.transaction(() => {
      const task = this.taskRow(taskId);
      const row = this.db.prepare("SELECT * FROM approvals WHERE task_id=? AND request_id=?").get(taskId, requestId);
      if (task?.owner_id !== ownerId || task.state !== "awaiting_input" || row?.state !== "pending") throw new Error("Mission approval is not pending for this worker");
      const response = validate(JSON.parse(row.request_json));
      this.db.prepare("UPDATE approvals SET state='sending',updated_at=? WHERE task_id=? AND request_id=?").run(now, taskId, requestId);
      return response;
    });
  }

  settleApproval(taskId, requestId, ownerId, now, sent) {
    return this.transaction(() => {
      const task = this.taskRow(taskId);
      if (task?.owner_id !== ownerId || task.state !== "awaiting_input") return false;
      const result = this.db.prepare("UPDATE approvals SET state=?,updated_at=? WHERE task_id=? AND request_id=? AND state='sending'")
        .run(sent ? "submitted" : "pending", now, taskId, requestId);
      if (!result.changes) return false;
      const left = this.db.prepare("SELECT COUNT(*) AS count FROM approvals WHERE task_id=? AND state IN ('pending','sending')").get(taskId).count;
      const state = left ? "awaiting_input" : "running";
      this.db.prepare("UPDATE tasks SET state=?,updated_at=? WHERE id=?").run(state, now, taskId);
      this.event(taskId, now, sent ? "approval_submitted" : "approval_retry", state, { requestId });
      return true;
    });
  }

  close() { this.db.close(); }
}

module.exports = { MissionStore };
