"use strict";

const { randomUUID } = require("node:crypto");
const { pathsEqual, isPathInside } = require("../runtime-utils.cjs");
const { createWorkspaceLifecycleEvents } = require("../workspace/archive-gc.cjs");
const { validSessionId } = require("./sessions.cjs");
const { workspaceToolsEnabled } = require("./workspace-bridge.cjs");

function object(input, fields) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !fields.includes(key))) {
    throw new Error("工作树归档参数无效");
  }
  return input;
}

function registerWorktreeArchiveIpc({ ipcMain, recordForEvent, getWorkbench, withNativeWorktreeLeases,
  missionUses, readBackgroundLease, terminalUses, notify, warn = () => {} }) {
  if (typeof readBackgroundLease !== "function") throw new Error("Worktree collection requires an authoritative background lease reader");
  let events;
  let wakeTimer;
  let sweep;
  let rerun = false;
  let stopping = false;
  const archives = () => getWorkbench().workspace.lifecycle;

  function heldFor(workspaceId, cwd) {
    const workbench = getWorkbench();
    if (workbench.hasWindowInWorkspace(cwd)) return "foreground";
    if (terminalUses(workspaceId)) return "terminal";
    let background;
    try { background = readBackgroundLease(workspaceId); }
    catch { return "authority"; }
    if (background === undefined) return "authority";
    if (background) return "mission";
    return undefined;
  }

  function currentEvents() {
    if (events) return events;
    events = createWorkspaceLifecycleEvents({
      workspace: archives(),
      resolveSessionWorkspace(sessionId) {
        return validSessionId(sessionId) && getWorkbench().store.session(sessionId)?.workspaceId;
      },
      async withCollectionFence({ workspaceId, cwd, repository }, collect) {
        const workbench = getWorkbench();
        const held = heldFor(workspaceId, cwd);
        if (held) return { held };
        if (stopping || workbench.isShuttingDown() || workbench.removingWorktrees.has(workspaceId) || workbench.hasWorkspaceMutation(cwd) ||
          workbench.hasWorkspaceMutation(repository)) return { held: "authority" };
        workbench.removingWorktrees.add(workspaceId);
        let nativeHeld = false;
        let collectionInvoked = false;
        try {
          return await workbench.withWorkspaceDirectories([cwd, repository], () => withNativeWorktreeLeases([workspaceId], async () => {
            nativeHeld = true;
            const changed = heldFor(workspaceId, cwd);
            if (changed || stopping) return { held: changed ?? "authority" };
            // Preserve a clean, merged checkout's session before releasing its last directory.
            const state = await archives().status({ workspaceId }).catch(() => undefined);
            if (state?.exists && state.clean && state.merged && !state.locked) {
              const previous = await archives().listWorktreeArchives({ workspaceId });
              for (const [sessionId, metadata] of workbench.store.sessions()) {
                if (metadata.workspaceId !== workspaceId || previous.some((row) => row.sessionId === sessionId && row.head === state.head &&
                  !row.snapshot.stagedPaths.length && !row.snapshot.unstagedPaths.length && !row.snapshot.untrackedPaths.length)) continue;
                const source = await workbench.catalog.find(sessionId);
                await archives().archiveWorktree({ workspaceId, sessionId, sessionCwd: source.cwd });
              }
            }
            collectionInvoked = true;
            return collect();
          }));
        } catch (error) {
          if (collectionInvoked) throw error;
          // A native terminal or tool may be shutting down outside the current Electron process.
          if (!nativeHeld && /lease|already|busy|locked|native/i.test(String(error.message))) return { held: "native" };
          warn(error);
          return { held: "authority" };
        } finally {
          workbench.removingWorktrees.delete(workspaceId);
        }
      },
      notify,
    });
    return events;
  }

  function wake(timeout = 0) {
    if (stopping) return;
    if (sweep) { rerun = true; return; }
    if (wakeTimer) {
      if (timeout) return;
      clearTimeout(wakeTimer);
    }
    wakeTimer = setTimeout(() => {
      wakeTimer = undefined;
      sweep = currentEvents().start().then((receipts) => receipts.some(({ state, reason }) =>
        state === "held" && (reason === "native" || reason === "authority")), (error) => { warn(error); return false; });
      void sweep.then((retry) => {
        sweep = undefined;
        if (rerun) { rerun = false; wake(); }
        else if (retry) wake(2_000);
      });
    }, timeout);
    wakeTimer.unref();
  }

  async function scopeFor(record) {
    const workbench = getWorkbench();
    workbench.assertOpen(record);
    if (!workspaceToolsEnabled(record.config)) throw new Error("工作树归档需要完整 Agent 工作台");
    const cwd = record.config.cwd;
    return {
      workbench, cwd,
      check() {
        workbench.assertOpen(record);
        if (!workspaceToolsEnabled(record.config) || !pathsEqual(cwd, record.config.cwd)) throw new Error("当前 Git 项目已切换");
      },
    };
  }

  async function resolveSource(scope, sessionId) {
    if (!validSessionId(sessionId)) throw new Error("会话归档身份无效");
    const worktree = scope.workbench.store.session(sessionId)?.workspaceId;
    if (!worktree) throw new Error("此会话未绑定受管工作树");
    const owned = (await archives().list({ cwd: scope.cwd })).find((item) => item.workspaceId === worktree);
    const source = await scope.workbench.catalog.find(sessionId);
    scope.check();
    if (!owned || (!pathsEqual(owned.cwd, source.cwd) && !isPathInside(owned.cwd, source.cwd))) {
      throw new Error("会话的工作树不属于当前 Git 项目");
    }
    return { owned, source };
  }

  async function archive(record, { sessionId, snapshot }, patch = {}, requireCurrent = false) {
    const scope = await scopeFor(record);
    const { workbench } = scope;
    const result = await workbench.replace(record, async () => {
      const { owned, source } = await resolveSource(scope, sessionId);
      const state = await workbench.idleState(record);
      if (requireCurrent && state?.sessionId !== sessionId) throw new Error("当前 Pi 会话已切换");
      if (workbench.ownerFor(source, record)) throw new Error("此会话仍在其他窗口打开");
      return workbench.withWorkspaceMutation(record, () => withNativeWorktreeLeases([owned.workspaceId], async () => {
        scope.check();
        if (missionUses(owned.workspaceId) || terminalUses(owned.workspaceId) || workbench.removingWorktrees.has(owned.workspaceId)) {
          throw new Error("请先等待工作树中的计划任务、终端或清理结束");
        }
        const saved = await archives().archiveWorktree({ workspaceId: owned.workspaceId, sessionId, sessionCwd: source.cwd, snapshot });
        scope.check();
        const session = await workbench.updateSession(sessionId, { ...patch, archived: true });
        return { saved, session };
      }), [owned.cwd]);
    });
    const collection = await currentEvents().archivePublished({ workspaceId: result.saved.workspaceId });
    wake();
    return { archive: result.saved, session: result.session, collection };
  }

  const routes = {
    list: async (record) => {
      const scope = await scopeFor(record);
      const [saved, collection] = await Promise.all([archives().listWorktreeArchives({ cwd: scope.cwd }), archives().listWorktreeCollections({ cwd: scope.cwd })]);
      scope.check();
      return { archives: saved, collection };
    },
    plan: async (record, input) => {
      const { sessionId } = object(input, ["sessionId"]);
      const scope = await scopeFor(record);
      if ((await scope.workbench.readState(record))?.sessionId !== sessionId) throw new Error("当前 Pi 会话已切换");
      const { owned } = await resolveSource(scope, sessionId);
      const plan = await archives().inspectSnapshot({ cwd: owned.cwd });
      scope.check();
      if (scope.workbench.life(record).session?.id !== sessionId) throw new Error("当前 Pi 会话已切换");
      return plan;
    },
    save: (record, input) => archive(record, object(input, ["sessionId", "snapshot"]), {}, true),
    restore: async (record, input) => {
      const { archiveId } = object(input, ["archiveId"]);
      const scope = await scopeFor(record);
      const { workbench } = scope;
      return workbench.replace(record, () => workbench.withWorkspaceMutation(record, async () => {
        const sourceArchive = (await archives().listWorktreeArchives({ cwd: scope.cwd })).find((item) => item.archiveId === archiveId);
        if (!sourceArchive) throw new Error("归档不属于当前 Git 项目");
        await workbench.idleState(record);
        const source = sourceArchive.sessionId ? await workbench.catalog.find(sourceArchive.sessionId) : undefined;
        const savedBranch = source ? await workbench.catalog.readFork(source, undefined, { latest: true }) : undefined;
        scope.check();
        const createId = randomUUID();
        const restored = await workbench.workspace.restoreArchive({ archiveId, projectCwd: scope.cwd, sessionId: createId });
        const worktree = { ...restored.worktree, cwd: restored.selectedCwd };
        const session = await workbench.publishSession(worktree, () => {
          scope.check();
          return source ? workbench.catalog.writeFork(source, savedBranch.lastEntryId, savedBranch, worktree, { id: createId }) :
            workbench.catalog.writeManagedSession(worktree, { id: createId, title: restored.worktree.title });
        });
        return { archive: restored.archive, worktree, session };
      }));
    },
  };

  for (const [name, operation] of Object.entries(routes)) ipcMain.handle(`workbench:archive-${name}`, (event, input) => operation(recordForEvent(event), input));

  return {
    archive,
    wake,
    async foregroundClosed(sessionId) {
      if (!stopping && validSessionId(sessionId) && getWorkbench().store.session(sessionId)?.workspaceId) {
        await currentEvents().sessionClosed({ sessionId });
        wake();
      }
    },
    async dispose() {
      stopping = true;
      clearTimeout(wakeTimer);
      for (const name of Object.keys(routes)) ipcMain.removeHandler(`workbench:archive-${name}`);
      await events?.dispose();
      await sweep;
    },
  };
}

module.exports = { registerWorktreeArchiveIpc };
