"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { pathsEqual } = require("../runtime-utils.cjs");
const { issue } = require("./compiler.cjs");

const TERMINAL = new Set(["completed", "failed", "blocked", "cancelled", "interrupted"]);

function resumeLayout(workflow, mission, preceding) {
  if (!mission || mission.id !== workflow.activeAttemptId || !mission.tasks.length ||
      mission.tasks.some(({ task }) => !task || !TERMINAL.has(task.state) || task.resourcesHeld)) {
    throw issue("resume_native_receipt_unavailable");
  }
  const completed = new Set([...(preceding?.completedKeys ?? []), ...mission.tasks.filter(({ task }) => task.state === "completed").map(({ key }) => key)]);
  // r3-missions: fan-out steps keep their completed prerequisites' recorded
  // checkouts, so a resumed step still starts from all of its prerequisites.
  const stepCommits = { ...(preceding?.stepCommits ?? {}) };
  for (const { key, task } of mission.tasks) if (task.state === "completed" && task.result?.checkout?.commit) stepCommits[key] = task.result.checkout.commit;
  const tasks = workflow.tasks.filter((task) => !completed.has(task.key)).map((task) => {
    const done = task.dependsOn.filter((key) => completed.has(key));
    if (task.component && done.some((key) => !stepCommits[key])) throw issue("resume_checkout_unavailable");
    return { ...task, dependsOn: task.dependsOn.filter((key) => !completed.has(key)),
      ...(task.component ? { seeds: done.map((key) => ({ key, commit: stepCommits[key] })) } : {}) };
  });
  if (!tasks.length) throw issue("resume_no_remaining_steps");
  const prior = new Map(mission.tasks.map((step) => [step.key, step]));
  const checkouts = new Map();
  for (const task of tasks) {
    const step = prior.get(task.key);
    const binding = step?.task;
    const actual = binding?.resource?.worktreeId;
    if (!actual || step.workspaceKey !== task.workspaceKey || !path.isAbsolute(binding.cwd)) throw issue("resume_checkout_unavailable");
    const previous = checkouts.get(task.workspaceKey);
    if (previous && (previous.workspaceId !== actual || !pathsEqual(previous.cwd, binding.cwd))) throw issue("resume_checkout_scope_mismatch");
    checkouts.set(task.workspaceKey, { workspaceKey: task.workspaceKey, workspaceId: actual, cwd: binding.cwd });
  }
  return { fromAttemptId: mission.id, completedKeys: [...completed].sort(), tasks, checkouts: [...checkouts.values()],
    ...(Object.keys(stepCommits).length ? { stepCommits } : {}) };
}

function readLayouts(databasePath, attemptId) {
  const file = fs.lstatSync(databasePath, { throwIfNoEntry: false });
  if (!file) return [];
  if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1) throw issue("storage_unavailable");
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    if (db.prepare("PRAGMA user_version").get().user_version < 3) return [];
    db.exec("PRAGMA busy_timeout=3000");
    const query = db.prepare("SELECT a.id,a.layout,w.cwd FROM workflow_attempts a JOIN workflow_intents w ON a.workflow_id=w.id" +
      " WHERE a.layout IS NOT NULL AND (a.state='starting' OR ? IS NOT NULL) AND w.attempt_id=a.id AND (? IS NULL OR a.id=?)");
    return query.all(attemptId ?? null, attemptId ?? null, attemptId ?? null).map((row) => ({ id: row.id, cwd: row.cwd, layout: JSON.parse(row.layout) }));
  } finally {
    db.close();
  }
}

function createWorkflowWorkspaceBridge({ workspace, databasePath, isCheckoutBusy = () => false }) {
  if (!path.isAbsolute(databasePath)) throw issue("storage_unavailable");
  return Object.freeze({
    ...workspace,
    async list(...args) {
      const actual = await workspace.list(...args);
      const aliases = [];
      const byId = new Map(actual.map((entry) => [entry.workspaceId, entry]));
      for (const { id, layout, cwd } of readLayouts(databasePath)) {
        for (const binding of layout.checkouts) {
          const entry = byId.get(binding.workspaceId);
          if (!entry || await isCheckoutBusy({ cwd: binding.cwd, workspaceId: binding.workspaceId, missionId: id, checkoutRoot: entry.cwd })) continue;
          try {
            const status = await workspace.status({ workspaceId: binding.workspaceId });
            const relative = path.relative(status.repository, cwd);
            if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep) ||
                !pathsEqual(path.join(status.cwd, relative), binding.cwd) || !status.exists || !status.registered ||
                !status.branchMatches || status.locked || entry.entryId !== binding.workspaceKey) continue;
            aliases.push({ ...entry, sessionId: id, entryId: binding.workspaceKey });
          } catch {
            // The exact managed checkout is unavailable. Creation is fenced
            // below so the Mission cannot silently fall back to a clean tree.
          }
        }
      }
      return [...actual, ...aliases];
    },
    async create(input) {
      const resume = readLayouts(databasePath, input.sessionId)[0];
      if (resume) throw issue("resume_checkout_unavailable");
      return workspace.create(input);
    },
  });
}

module.exports = { createWorkflowWorkspaceBridge, resumeLayout };
