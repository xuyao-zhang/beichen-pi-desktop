"use strict";

// App wiring for the independent Code Review Reviewer. main.cjs only supplies
// the window registry, the Mission service and the app-owned storage paths;
// authority is resolved here from the window's actual Pi session, its
// realpath-normalized directory and the session scope generation, and is
// re-checked after every await by the IPC layer and the service.

const fs = require("node:fs");
const path = require("node:path");
const { pathsEqual } = require("../runtime-utils.cjs");
const { realDirectory } = require("../workspace/workspace-paths.cjs");
const { WorkspaceReviewComments } = require("../workspace/review-service.cjs");
const { CodeReviewStore } = require("./store.cjs");
const { CodeReviewService } = require("./service.cjs");
const { createCodeReviewMissionBridge } = require("./mission.cjs");
const { registerCodeReviewIpc } = require("./ipc.cjs");
const { issue } = require("./protocol.cjs");

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const CHANGED = "code-review:changed";

/**
 * Binds a desktop window to the Pi session it is actually showing. The scope
 * is invalid as soon as the backend, the configured directory or the session
 * scope generation changes, so A -> B -> A switches in the same process never
 * revive a capture, start or cancel that began under the first A.
 */
function createCodeReviewRecordBinding({ getWorkbench, ensureBackend, isEnabled, isShuttingDown }) {
  return async function bind(record) {
    const workbench = getWorkbench();
    const unavailable = () => issue("scope_unavailable");
    if (isShuttingDown() || !record || !isEnabled(record.config)) throw unavailable();
    workbench.assertOpen(record);
    const life = workbench.life(record);
    // A session switch or a Diff/editor write may be settling; bind to the
    // session that is current once it finishes.
    const transition = record.backendRestartPromise || life.transition;
    if (transition) await transition.catch(() => undefined);
    if (isShuttingDown() || !isEnabled(record.config) || record.backendRestartPromise) throw unavailable();
    workbench.assertOpen(record);
    const backend = ensureBackend(record);
    const configured = record.config.cwd;
    const state = await workbench.readState(record, backend);
    const generation = life.scopeGeneration;
    const sessionId = state?.sessionId;
    const assertCurrent = () => {
      if (isShuttingDown() || record.closed || record.window?.isDestroyed?.() || backend !== record.backend ||
          !isEnabled(record.config) || record.config.cwd !== configured || record.backendRestartPromise ||
          life.scopeGeneration !== generation || typeof sessionId !== "string" || life.session?.id !== sessionId) throw unavailable();
    };
    assertCurrent();
    const cwd = await realDirectory(configured).catch(() => { throw unavailable(); });
    assertCurrent();
    return { cwd, sessionId, assertCurrent };
  };
}

function createCodeReviewRuntime({ ipcMain, recordForEvent, scopeForRecord, databasePath, commentsDatabasePath, stateDirectory,
  missionDatabasePath, getMissions, resolveReviewExtension, listWindows = () => [], isEnabled = () => true }) {
  for (const value of [databasePath, commentsDatabasePath, stateDirectory, missionDatabasePath]) {
    if (typeof value !== "string" || !path.isAbsolute(value)) throw issue("storage_unavailable");
  }
  let store;
  let comments;
  let bridge;
  let service;
  let closed = false;

  function ensure() {
    if (closed) throw issue("native_unavailable");
    if (!service) {
      fs.mkdirSync(stateDirectory, { recursive: true });
      store ??= new CodeReviewStore(databasePath);
      comments ??= new WorkspaceReviewComments(commentsDatabasePath);
      bridge ??= createCodeReviewMissionBridge({ missionDatabasePath, store, getMissions, resolveReviewExtension });
      service = new CodeReviewService({ store, comments, stateDirectory, missions: bridge });
    }
    return service;
  }

  // A Mission can only belong to a review when the review database exists.
  // Ordinary Missions and Automations never open or create it.
  function reviewStore() {
    if (closed) return undefined;
    if (!store && !fs.existsSync(databasePath)) return undefined;
    ensure();
    return store;
  }

  function notify(cwd) {
    for (const record of listWindows()) {
      if (!record.closed && !record.window?.isDestroyed?.() && isEnabled(record.config) &&
          typeof record.config.cwd === "string" && pathsEqual(record.config.cwd, cwd)) {
        record.window.webContents.send(CHANGED);
      }
    }
  }

  const closeIpc = registerCodeReviewIpc({ ipcMain, recordForEvent, scopeForRecord, getService: ensure, notify });

  return {
    channel: CHANGED,
    ownsMission(id) {
      if (typeof id !== "string" || !UUID.test(id)) return false;
      return Boolean(reviewStore()?.mission(id));
    },
    workerExtras(task) {
      if (typeof task?.missionId !== "string" || !UUID.test(task.missionId) || !reviewStore()?.mission(task.missionId)) return undefined;
      return bridge.workerExtras(task);
    },
    async dispose() {
      if (closed) return;
      closed = true;
      await closeIpc();
      bridge?.close();
      comments?.close();
      store?.close();
      bridge = comments = store = service = undefined;
    },
  };
}

module.exports = { createCodeReviewRecordBinding, createCodeReviewRuntime };
