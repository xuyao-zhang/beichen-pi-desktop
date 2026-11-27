"use strict";

const fs = require("node:fs");
const fsPromises = require("node:fs/promises");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { BrowserArtifactStore } = require("../browser/browser-artifacts.cjs");
const { pathKey } = require("../workspace/workspace-paths.cjs");
const { ArtifactStore, authorizeScope } = require("./store.cjs");

async function resolveArtifactScope(databasePath, root, sessionId, workerTaskId) {
  const scope = await authorizeScope({ root, sessionId, taskId: workerTaskId || undefined });
  const missionPath = path.join(path.dirname(databasePath), "missions.sqlite");
  const missionFile = fs.lstatSync(missionPath, { throwIfNoEntry: false });
  if (missionFile && (!missionFile.isFile() || missionFile.isSymbolicLink())) throw new Error("Invalid Mission state location");
  let task;
  if (missionFile) {
    const database = new DatabaseSync(missionPath, { readOnly: true });
    try {
      database.exec("PRAGMA busy_timeout = 3000");
      const rows = database.prepare("SELECT id, cwd FROM tasks WHERE session_id = ? LIMIT 2").all(scope.sessionId);
      if (rows.length > 1) throw new Error("Multiple Mission tasks claim this artifact session");
      [task] = rows;
    } finally { database.close(); }
  }
  if (workerTaskId && task?.id !== workerTaskId) throw new Error("The native Mission task does not own this artifact session");
  if (task && pathKey(await fsPromises.realpath(task.cwd)) !== scope.key) throw new Error("The artifact session's Mission checkout changed");
  return { root: scope.root, sessionId: scope.sessionId, ...(task ? { taskId: task.id } : {}) };
}

function openNativeArtifactStore(databasePath, workspaceStateDirectory) {
  return new ArtifactStore({
    databasePath,
    async resolveRecording(scope, id) {
      try {
        const store = new BrowserArtifactStore(workspaceStateDirectory, scope.root);
        const recording = await store.read(id);
        if (recording.kind !== "recording" || !recording.authority || !Array.isArray(recording.steps)) return undefined;
        return { id: recording.id, available: true, root: scope.root,
          sessionId: recording.authority.sessionId, taskId: recording.authority.taskId };
      } catch {
        return undefined;
      }
    },
  });
}

module.exports = { openNativeArtifactStore, resolveArtifactScope };
