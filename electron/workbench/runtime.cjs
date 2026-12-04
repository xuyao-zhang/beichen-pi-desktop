"use strict";

const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { isPathInside, pathsEqual } = require("../runtime-utils.cjs");
const { RAW_SHELL_BLOCK } = require("./permissions.cjs");
const { isActiveTask, normalizeSessionTitle } = require("./store.cjs");
const { sessionNodes, validSessionId } = require("./sessions.cjs");
const { summaryBoundary, verifySummaryEntry } = require("./summary.cjs");
const { workspaceToolsEnabled } = require("./workspace-bridge.cjs");
const { snapshotSelection } = require("../workspace/worktree-snapshot.cjs");

const WAITING_UI = new Set(["select", "confirm", "input", "editor"]);
const RUN_COMMANDS = new Set(["prompt", "steer", "follow_up", "compact", "bash"]);
const REPLACEMENT_COMMANDS = new Set(["new_session", "switch_session", "fork", "clone"]);
const RPC_CONTROL_TIMEOUT = 15_000;
const REWIND_MODES = new Set(["code", "conversation", "both"]);

class RewindCancelled extends Error {}

function overlapping(left, right) {
  return pathsEqual(left, right) || isPathInside(left, right) || isPathInside(right, left);
}

function canonicalCwd(cwd) {
  if (typeof cwd !== "string" || !cwd) return cwd;
  try { return fs.realpathSync.native(cwd); }
  catch { return cwd; }
}

function isBusy(state) {
  return Boolean(state?.isStreaming || state?.isCompacting || state?.pendingMessageCount > 0);
}

function taskTitle(input) {
  const text = typeof input === "string" ? input.slice(0, 480).replace(/\s+/g, " ").trim().slice(0, 120) : "";
  return text || "当前会话";
}

class WorkbenchRuntime {
  constructor({ store, catalog, ensureBackend, getWindows, invalidateTasks, openForkWindow, workspace, checkpoints, runBranchSummary,
    rawShellBlocked = false, isShuttingDown = () => false, onSessionChanging = () => {}, onSessionChanged = () => {},
    withNativeMutation = (_record, operation) => operation(), beforeMutatingRun = () => {}, prepareWorkspaceReferences,
    onStopRequested = () => {}, onStopAborted = () => {}, preparePdfEvidence, prepareTranscriptQuotes, prepareProjectReferences }) {
    this.store = store;
    this.catalog = catalog;
    this.ensureBackend = ensureBackend;
    this.getWindows = getWindows;
    this.invalidateTasks = invalidateTasks;
    this.openForkWindow = openForkWindow;
    this.workspace = workspace;
    this.checkpoints = checkpoints;
    this.runBranchSummary = runBranchSummary;
    this.rawShellBlocked = rawShellBlocked;
    this.isShuttingDown = isShuttingDown;
    this.onSessionChanged = onSessionChanged;
    this.onSessionChanging = onSessionChanging;
    this.withNativeMutation = withNativeMutation;
    this.beforeMutatingRun = beforeMutatingRun;
    this.prepareWorkspaceReferences = prepareWorkspaceReferences;
    this.onStopRequested = onStopRequested;
    this.onStopAborted = onStopAborted;
    this.preparePdfEvidence = preparePdfEvidence;
    this.prepareTranscriptQuotes = prepareTranscriptQuotes;
    this.prepareProjectReferences = prepareProjectReferences;
    this.lifecycle = new WeakMap();
    this.claims = new Map();
    this.closingOwners = new Set();
    this.removingWorktrees = new Set();
    this.workspaceMutations = new Set();
  }

  life(record) {
    let current = this.lifecycle.get(record);
    if (!current) {
      current = { session: null, run: null, transition: null, stop: null, submitting: 0, generation: 0, scopeGeneration: 0,
        submissionTail: null, writing: new Set() };
      this.lifecycle.set(record, current);
    }
    return current;
  }

  assertOpen(record) {
    if (this.isShuttingDown()) throw new Error("应用正在退出");
    if (record.closed || record.window?.isDestroyed?.()) throw new Error("窗口已关闭");
  }

  assertStartAllowed(record, life) {
    this.assertOpen(record);
    if (this.hasWorkspaceMutation(record.config.cwd)) {
      throw new Error("工作区正在保存或恢复文件，请稍候");
    }
    if (life.transition || record.backendRestartPromise) throw new Error("会话正在切换，请稍候");
    if (life.stop) throw new Error("正在停止当前运行，请稍候");
  }

  async readState(record, backend = this.ensureBackend(record)) {
    this.assertOpen(record);
    const life = this.life(record);
    const scopeGeneration = life.scopeGeneration;
    const state = await backend.command({ type: "get_state" }, RPC_CONTROL_TIMEOUT);
    if (backend === record.backend && life.scopeGeneration === scopeGeneration && validSessionId(state?.sessionId)) {
      const previous = life.session;
      life.session = { id: state.sessionId, path: state.sessionFile };
      if (previous && previous.id !== state.sessionId) {
        life.scopeGeneration++;
        this.onSessionChanged(record, previous);
      }
    }
    return state;
  }

  sessionChanging(record) {
    this.life(record).scopeGeneration++;
    this.onSessionChanging(record);
  }

  async idleState(record, backend) {
    const life = this.life(record);
    if (life.submitting || life.stop || isActiveTask(life.run?.task.state)) throw new Error("请等待当前运行结束后再切换会话");
    const state = await this.readState(record, backend);
    if (isBusy(state)) throw new Error("请等待当前运行结束后再切换会话");
    return state;
  }

  replace(record, operation) {
    this.assertOpen(record);
    const life = this.life(record);
    if (life.transition || record.backendRestartPromise) throw new Error("会话正在切换，请稍候");
    if (life.stop) throw new Error("正在停止当前运行，请稍候");
    const transition = Promise.resolve().then(operation);
    life.transition = transition;
    return transition.finally(() => {
      if (life.transition === transition) life.transition = null;
    });
  }

  ownerFor(session, except = undefined) {
    const claimed = this.claims.get(session.id);
    if (claimed && claimed !== except) return claimed;
    for (const record of [...this.getWindows(), ...this.closingOwners]) {
      if (record === except || (record.closed && !this.closingOwners.has(record))) continue;
      const owned = this.life(record).session;
      if (owned?.id === session.id || pathsEqual(owned?.path ?? record.config.sessionPath, session.path)) return record;
    }
    return undefined;
  }

  async select(record, session, backend = this.ensureBackend(record)) {
    if (this.removingWorktrees.has(session.workspaceId)) throw new Error("此会话的工作树正在清理");
    const life = this.life(record);
    if (life.session?.id === session.id && pathsEqual(life.session.path, session.path)) {
      return { cancelled: false, cwd: session.cwd, sessionId: session.id };
    }
    await this.idleState(record, backend);
    this.assertOpen(record);
    if (this.removingWorktrees.has(session.workspaceId)) throw new Error("此会话的工作树正在清理");
    const owner = this.ownerFor(session, record);
    if (owner) throw new Error("此会话已在另一个窗口打开");
    this.claims.set(session.id, record);
    try {
      this.sessionChanging(record);
      const data = await backend.command({ type: "switch_session", sessionPath: session.path }, RPC_CONTROL_TIMEOUT);
      if (data?.cancelled) return { cancelled: true };
      const state = await this.readState(record, backend);
      if (state?.sessionId !== session.id || !pathsEqual(state.sessionFile, session.path)) {
        throw new Error("Pi 返回了不同的会话");
      }
      record.config.sessionPath = session.path;
      if (session.cwd) record.config.cwd = session.cwd;
      if (state.model?.provider) record.config.provider = state.model.provider;
      if (state.model?.id) record.config.modelId = state.model.id;
      if (state.thinkingLevel) record.config.thinkingLevel = state.thinkingLevel;
      this.invalidateTasks();
      return { cancelled: false, cwd: record.config.cwd, sessionId: session.id };
    } finally {
      if (this.claims.get(session.id) === record) this.claims.delete(session.id);
    }
  }

  switchPath(record, sessionPath) {
    return this.replace(record, async () => {
      const candidate = await this.catalog.details(sessionPath);
      const session = await this.catalog.find(candidate.id);
      if (!pathsEqual(candidate.path, session.path)) throw new Error("会话文件已变更");
      return this.select(record, session);
    });
  }

  switchSession(record, id) {
    return this.replace(record, async () => this.select(record, await this.catalog.find(id)));
  }

  async nodes(record) {
    const life = this.life(record);
    if (life.transition) await life.transition;
    this.assertOpen(record);
    const backend = this.ensureBackend(record);
    const state = await this.readState(record, backend);
    const timeline = await backend.command({ type: "get_entries" }, RPC_CONTROL_TIMEOUT);
    if (!validSessionId(state?.sessionId) || life.transition || backend !== record.backend || life.session?.id !== state.sessionId) {
      throw new Error("会话已切换，请重新加载会话节点");
    }
    return sessionNodes(state, timeline);
  }

  async updateSession(id, patch) {
    const session = await this.catalog.find(id);
    this.store.updateSession(session.id, patch);
    this.invalidateTasks();
    return this.catalog.details(session.path);
  }

  async persistFork(source, input, assertAvailable, { archived = false } = {}) {
    const saved = await this.catalog.readFork(source, input.entryId);
    assertAvailable();
    let worktree;
    if (input.useWorktree) {
      if (!this.workspace) throw new Error("此版本未配置工作树分支服务");
      worktree = await this.workspace.create({ cwd: source.cwd, title: source.title, sessionId: source.id, entryId: input.entryId,
        ...(input.snapshot ? { snapshot: input.snapshot } : {}) });
    }
    return this.publishSession(worktree, () => {
      assertAvailable();
      return this.catalog.writeFork(source, input.entryId, saved, worktree, { archived });
    });
  }

  async publishSession(worktree, persist) {
    let created;
    try {
      created = await persist();
    } catch (error) {
      if (worktree?.workspaceId) {
        try {
          await this.workspace.abandon({ workspaceId: worktree.workspaceId });
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], `无法保存会话。保留工作树 ${worktree.workspaceId} 供检查。`);
        }
      }
      throw error;
    } finally {
      if (worktree?.workspaceId) this.workspace.release(worktree.workspaceId);
    }
    const session = await this.catalog.details(created.path);
    this.invalidateTasks();
    return session;
  }

  async forkById(input) {
    return this.persistFork(await this.catalog.find(input.sessionId), input, () => {
      if (this.isShuttingDown()) throw new Error("应用正在退出");
    });
  }

  fork(record, input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("分支参数无效");
    if (typeof input.entryId !== "string") throw new Error("会话节点 ID 无效");
    if (input.useWorktree !== undefined && typeof input.useWorktree !== "boolean") throw new Error("工作树选项无效");
    const includeSnapshot = Boolean(snapshotSelection(input.snapshot));
    if (includeSnapshot && !input.useWorktree) throw new Error("工作区快照需要工作树分支");
    return this.replace(record, async () => {
      const backend = this.ensureBackend(record);
      const state = await this.readState(record, backend);
      const catalogSession = input.sessionId === undefined || input.sessionId === state?.sessionId
        ? await this.catalog.details(state?.sessionFile)
        : await this.catalog.find(input.sessionId);
      const source = !catalogSession.cwd && catalogSession.id === state?.sessionId
        ? { ...catalogSession, cwd: record.config.cwd }
        : catalogSession;
      if (includeSnapshot) {
        await this.idleState(record, backend);
        if (!pathsEqual(canonicalCwd(source.cwd), canonicalCwd(record.config.cwd))) throw new Error("快照来源与当前会话目录不一致");
      }
      const session = await this.persistFork(source, input, () => this.assertOpen(record));
      if (record.closed) return { cancelled: true, session };
      const life = this.life(record);
      if (life.submitting || isActiveTask(life.run?.task.state) || isBusy(await this.readState(record, backend))) {
        this.openForkWindow(record, session);
        return { cancelled: false, session };
      }
      const selected = await this.select(record, session, backend);
      return { cancelled: selected.cancelled, session };
    });
  }

  createManagedSession(record, input = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => key !== "title" && key !== "snapshot")) {
      throw new Error("工作树会话参数无效");
    }
    const title = normalizeSessionTitle(input.title === undefined ? "Worktree" : input.title);
    const includeSnapshot = Boolean(snapshotSelection(input.snapshot));
    if (!workspaceToolsEnabled(record.config) || !this.workspace) throw new Error("工作树会话仅用于完整 Agent 工作台");
    return this.replace(record, async () => {
      this.assertOpen(record);
      const backend = this.ensureBackend(record);
      if (includeSnapshot) await this.idleState(record, backend);
      const id = randomUUID();
      let worktree;
      try {
        worktree = await this.workspace.create({ cwd: record.config.cwd, title, sessionId: id,
          ...(includeSnapshot ? { snapshot: input.snapshot } : {}) });
      } catch (error) {
        throw new Error(`无法从当前 Git 项目创建工作树：${error.message}`, { cause: error });
      }
      const session = await this.publishSession(worktree, () => {
        this.assertOpen(record);
        return this.catalog.writeManagedSession(worktree, { id, title });
      });
      if (record.closed) return { cancelled: true, session };
      const life = this.life(record);
      if (life.submitting || isActiveTask(life.run?.task.state) || isBusy(await this.readState(record, backend))) {
        this.openForkWindow(record, session, { inheritSessionSelection: false });
        return { cancelled: false, openedInNewWindow: true, session };
      }
      const selected = await this.select(record, session, backend);
      return { cancelled: selected.cancelled, session };
    });
  }

  listTasks() {
    return this.store.tasks().map((task) => ({ ...task, title: this.store.session(task.sessionId).title || task.title }));
  }

  hasWorkspaceMutation(cwd) {
    if (!this.workspaceMutations.size) return false;
    const canonical = canonicalCwd(cwd);
    return [...this.workspaceMutations].some((other) => overlapping(canonical, other));
  }

  hasWindowInWorkspace(cwd) {
    const canonical = canonicalCwd(cwd);
    return [...this.getWindows(), ...this.closingOwners].some((open) => overlapping(canonical, canonicalCwd(open.config?.cwd)));
  }

  withWorkspaceMutation(record, operation, extraDirectories = []) {
    return this.withWorkspaceDirectories([record.config.cwd, ...extraDirectories], operation, record);
  }

  async withWorkspaceDirectories(values, operation, record) {
    const directories = [...new Set(values.map(canonicalCwd))];
    if (directories.some((cwd) => this.hasWorkspaceMutation(cwd))) throw new Error("工作区正在修改");
    for (const open of [...this.getWindows(), ...this.closingOwners]) {
      if (open === record || !directories.some((cwd) => overlapping(cwd, canonicalCwd(open.config?.cwd)))) continue;
      const life = this.life(open);
      if (open.closed || open.backendRestartPromise || life.submitting || life.transition || life.stop || isActiveTask(life.run?.task.state)) {
        throw new Error("另一个窗口仍在使用该工作区，请等待其运行结束");
      }
    }
    for (const cwd of directories) this.workspaceMutations.add(cwd);
    try {
      return await operation();
    } finally {
      for (const cwd of directories) this.workspaceMutations.delete(cwd);
    }
  }

  checkpointScope(record, state) {
    if (record.config.surface !== "codex" || record.config.routeTier !== "full" || !validSessionId(state?.sessionId) || !this.checkpoints) {
      throw new Error("检查点需要完整的 Agent 会话");
    }
    return { cwd: record.config.cwd, sessionId: state.sessionId };
  }

  // A Rewind point before an app-initiated project change (Workflow integration).
  async checkpointProject(record, state, label) {
    const scope = this.checkpointScope(record, state);
    const timeline = await record.backend.command({ type: "get_entries" }, RPC_CONTROL_TIMEOUT);
    this.assertOpen(record);
    const hasMessages = timeline?.entries?.some(({ type }) => ["message", "custom_message", "compaction", "branch_summary"].includes(type));
    await this.checkpoints.capture({ ...scope, entryId: hasMessages ? timeline.leafId : null, reason: "editor", label });
  }

  // ---- "This turn" review scope (electron/workspace/turn-review.cjs) ----
  async turnReviewScope(record) {
    const life = this.life(record);
    if (life.transition) await life.transition;
    return this.checkpointScope(record, await this.readState(record));
  }

  async listCheckpoints(record) {
    const life = this.life(record);
    if (life.transition) await life.transition;
    const scope = this.checkpointScope(record, await this.readState(record));
    return this.checkpoints.list(scope);
  }

  async previewCheckpoint(record, id) {
    const life = this.life(record);
    if (life.transition) await life.transition;
    const scope = this.checkpointScope(record, await this.readState(record));
    return this.checkpoints.preview({ ...scope, id });
  }

  async checkpointEditorSave(record, input, state, reason = "editor") {
    const scope = this.checkpointScope(record, state);
    const timeline = await record.backend.command({ type: "get_entries" }, RPC_CONTROL_TIMEOUT);
    this.assertOpen(record);
    const hasMessages = timeline?.entries?.some(({ type }) => ["message", "custom_message", "compaction", "branch_summary"].includes(type));
    await this.checkpoints.capture({ ...scope, entryId: hasMessages ? timeline.leafId : null, reason, label: input.path, paths: [input.path] });
  }

  async checkpointSummaryAvailable(record) {
    if (!this.runBranchSummary || record.config.surface !== "codex" || record.config.routeTier !== "full" || this.life(record).transition) return false;
    const model = (await this.readState(record)).model;
    return Boolean(model?.provider && model?.id);
  }

  cancelCheckpointSummary(record) {
    const active = this.life(record).summary;
    if (!active?.cancellable || active.controller.signal.aborted) return false;
    active.controller.abort();
    return true;
  }

  summarizeCheckpoint(record, checkpointId) {
    if (!this.runBranchSummary) throw new Error("此工作台无法生成分支摘要");
    const life = this.life(record);
    const active = { controller: new AbortController(), cancellable: true };
    const { signal } = active.controller;
    const cancelled = { checkpointId, cancelled: true };
    const operation = this.replace(record, async () => {
      try {
        const backend = this.ensureBackend(record);
        const state = await this.idleState(record, backend);
        const scope = this.checkpointScope(record, state);
        if (!state.model?.provider || !state.model?.id) throw new Error("请选择可用于摘要的模型");
        const checkpoint = await this.checkpoints.get({ ...scope, id: checkpointId });
        const timeline = await backend.command({ type: "get_entries" }, RPC_CONTROL_TIMEOUT);
        const boundary = summaryBoundary(timeline, checkpoint.entryId);
        const source = await this.catalog.details(state.sessionFile);
        const candidate = await this.persistFork(source, { entryId: boundary.leafId }, () => {
          this.assertOpen(record);
          signal.throwIfAborted();
        }, { archived: true });
        const receipt = await this.runBranchSummary({ candidate, boundary, model: state.model, thinkingLevel: state.thinkingLevel, signal });
        if (receipt?.cancelled || signal.aborted) return cancelled;
        if (typeof receipt?.summaryEntryId !== "string" || typeof receipt.fromId !== "string") throw new Error("Pi 未保存原生分支摘要");
        const saved = await this.catalog.readFork(candidate, receipt.summaryEntryId);
        if (saved.lastEntryId !== receipt.summaryEntryId) throw new Error("Pi 摘要不是恢复分支的当前节点");
        verifySummaryEntry(saved.branch.at(-1), boundary, receipt);
        this.assertOpen(record);
        if (signal.aborted) return cancelled;
        active.cancellable = false;
        const selected = await this.select(record, candidate, backend);
        if (selected.cancelled) return cancelled;
        this.store.updateSession(candidate.id, { archived: false });
        this.invalidateTasks();
        return { checkpointId, cancelled: false, summaryEntryId: receipt.summaryEntryId, session: { ...candidate, archived: false } };
      } catch (error) {
        if (active.cancellable && signal.aborted) return cancelled;
        throw error;
      }
    });
    life.summary = active;
    return operation.finally(() => {
      if (life.summary === active) life.summary = null;
    });
  }

  restoreCheckpoint(record, input) {
    if (!input || !REWIND_MODES.has(input.mode)) throw new Error("检查点恢复模式无效");
    return this.replace(record, async () => {
      const backend = this.ensureBackend(record);
      const state = await this.idleState(record, backend);
      const scope = this.checkpointScope(record, state);
      const { id, mode, revision } = input;
      const checkpoint = await this.checkpoints.get({ ...scope, id });
      const code = mode !== "conversation";
      const conversation = mode !== "code";
      const source = conversation ? await this.catalog.details(state.sessionFile) : undefined;
      let candidate;
      let undo;
      const restoreConversation = async () => {
        this.assertOpen(record);
        candidate = await this.persistFork(source, { entryId: checkpoint.entryId }, () => this.assertOpen(record), { archived: true });
        const selected = await this.select(record, candidate, backend);
        if (selected.cancelled) throw new RewindCancelled("Pi 取消了会话恢复");
        this.store.updateSession(candidate.id, { archived: false });
        candidate = { ...candidate, archived: false };
      };
      try {
        if (code) {
          const timeline = await backend.command({ type: "get_entries" }, RPC_CONTROL_TIMEOUT);
          undo = await this.withWorkspaceMutation(record, () => this.withNativeMutation(record, () =>
            this.checkpoints.restore({ ...scope, id, revision, undoEntryId: timeline?.leafId,
              afterApply: conversation ? restoreConversation : undefined })));
        } else {
          await restoreConversation();
        }
      } catch (error) {
        if (error instanceof RewindCancelled) return { checkpointId: id, codeRestored: false, conversationRestored: false, cancelled: true };
        if (candidate && !record.closed && !this.isShuttingDown()) {
          try {
            if (!candidate.archived) this.store.updateSession(candidate.id, { archived: true });
            const actual = await this.readState(record, backend);
            if (actual?.sessionId === candidate.id && (await this.select(record, source, backend)).cancelled) {
              throw new Error("Pi 未切回源会话");
            }
          } catch (recoveryError) {
            throw new AggregateError([error, recoveryError], `恢复未完成，源会话仍已保留：${error.message}`);
          }
        }
        throw error;
      }
      if (candidate) this.invalidateTasks();
      return { checkpointId: id, codeRestored: code, conversationRestored: conversation, cancelled: false,
        ...(candidate ? { session: candidate } : {}), ...(undo?.undoCheckpointId ? { undoCheckpointId: undo.undoCheckpointId } : {}) };
    });
  }

  worktreeOwners() {
    return new Map([...this.store.sessions()].filter(([, meta]) => meta.workspaceId).map(([sessionId, meta]) => [meta.workspaceId, sessionId]));
  }

  async listWorktrees(scope) {
    const records = await this.workspace.list(scope);
    const owners = this.worktreeOwners();
    return records.map((record) => ({ ...record, ownerSessionId: owners.get(record.workspaceId) }));
  }

  async worktreeStatus(workspaceId) {
    const record = await this.workspace.status({ workspaceId });
    return { ...record, ownerSessionId: this.worktreeOwners().get(workspaceId) };
  }

  async removeWorktree(workspaceId, isLeased = () => false) {
    if (this.removingWorktrees.has(workspaceId)) throw new Error("此工作树正在清理");
    this.removingWorktrees.add(workspaceId);
    try {
      const worktree = await this.worktreeStatus(workspaceId);
      const windows = [...this.getWindows(), ...this.closingOwners];
      if ((worktree.ownerSessionId && this.ownerFor({ id: worktree.ownerSessionId })) || windows.some((record) =>
        pathsEqual(worktree.cwd, record.config.cwd) || isPathInside(worktree.cwd, record.config.cwd))) {
        throw new Error("请先关闭正在使用此工作树的会话窗口");
      }
      if (isLeased()) throw new Error("此工作树仍由计划任务使用");
      const result = await this.workspace.remove({ workspaceId });
      this.invalidateTasks();
      return result;
    } finally {
      this.removingWorktrees.delete(workspaceId);
    }
  }

  async openTask(record, id) {
    if (!validSessionId(id)) throw new Error("任务 ID 无效");
    const task = this.listTasks().find((item) => item.id === id);
    if (!task) throw new Error("任务不存在");
    const owner = this.ownerFor({ id: task.sessionId });
    if (owner) {
      if (owner.closed || owner.window.isDestroyed()) throw new Error("此会话正在关闭，请稍候");
      if (owner.window.isMinimized()) owner.window.restore();
      owner.window.focus();
      return;
    }
    const life = this.life(record);
    if (life.submitting || isActiveTask(life.run?.task.state)) {
      this.openForkWindow(record, await this.catalog.find(task.sessionId));
    } else {
      await this.switchSession(record, task.sessionId);
    }
  }

  async command(record, payload) {
    if (!payload || typeof payload.type !== "string") throw new Error("Pi 命令无效");
    if (this.rawShellBlocked && payload.type === "bash") throw new Error(RAW_SHELL_BLOCK);
    if (payload.type === "switch_session") return this.switchPath(record, payload.sessionPath);
    if (payload.type === "abort") return this.stop(record);
    if (REPLACEMENT_COMMANDS.has(payload.type)) {
      return this.replace(record, async () => {
        const backend = this.ensureBackend(record);
        await this.idleState(record, backend);
        if (payload.type === "new_session" && payload.parentSession !== undefined) {
          const parent = await this.catalog.details(payload.parentSession);
          payload = { ...payload, parentSession: parent.path };
        }
        this.assertOpen(record);
        this.sessionChanging(record);
        const result = await backend.command(payload);
        if (!result?.cancelled) {
          const state = await this.readState(record, backend);
          record.config.sessionPath = payload.type === "new_session" ? undefined : state?.sessionFile;
          this.invalidateTasks();
        }
        return result;
      });
    }
    if (payload.type === "prompt") return this.submitPrompt(record, payload);
    const life = this.life(record);
    if (RUN_COMMANDS.has(payload.type)) this.assertStartAllowed(record, life);
    else if (life.transition) await life.transition.catch(() => undefined);
    if (record.backendRestartPromise) await record.backendRestartPromise;
    const backend = this.ensureBackend(record);
    if (payload.type === "get_state") return this.readState(record, backend);
    if (!RUN_COMMANDS.has(payload.type)) return backend.command(payload);
    const generation = life.generation;
    life.submitting++;
    try {
      if (!life.run && (payload.type === "steer" || payload.type === "follow_up") && workspaceToolsEnabled(record.config) &&
        record.config.permissionMode !== "plan") await this.beforeMutatingRun(record);
      return await backend.command(payload, undefined, () => this.assertRunWrite(record, life, backend, generation));
    } finally {
      life.submitting--;
    }
  }

  async raw(record, payload) {
    if (!payload || typeof payload.type !== "string") throw new Error("Pi 命令无效");
    if (RUN_COMMANDS.has(payload.type) || REPLACEMENT_COMMANDS.has(payload.type) || payload.type === "abort") {
      throw new Error("此 Pi 命令需要可靠响应通道");
    }
    await this.ensureBackend(record).raw(payload);
    if (payload.type === "extension_ui_response") {
      const run = this.life(record).run;
      if (run?.waiting.delete(payload.id) && !run.waiting.size) this.setRunState(run, "running");
    }
    return true;
  }

  submitPrompt(record, payload) {
    const life = this.life(record);
    this.assertStartAllowed(record, life);
    const generation = life.generation;
    life.submitting++;
    const previous = life.submissionTail || Promise.resolve();
    const submission = previous.catch(() => undefined)
      .then(() => this.dispatchPrompt(record, payload, life, generation))
      .finally(() => {
        life.submitting--;
        if (life.submissionTail === submission) life.submissionTail = null;
      });
    life.submissionTail = submission;
    return submission;
  }

  assertRunWrite(record, life, backend, generation) {
    this.assertOpen(record);
    if (generation !== life.generation || life.stop || record.backend !== backend) throw new Error("消息发送已取消");
  }

  async dispatchPrompt(record, payload, life, generation) {
    this.assertOpen(record);
    if (generation !== life.generation || life.stop) throw new Error("消息发送已取消");
    const backend = this.ensureBackend(record);
    let seeded;
    let written;
    try {
      // r3-missions: expectedSessionId is host-only (artifact feedback); it never reaches Pi.
      const { workspaceReferences, pdfEvidence, transcriptQuotes, projectReferences, expectedSessionId, ...prompt } = payload;
      let state;
      if (!life.run) {
        if (workspaceToolsEnabled(record.config) && record.config.permissionMode !== "plan") await this.beforeMutatingRun(record);
        state = await this.readState(record, backend);
      }
      if (workspaceReferences !== undefined) {
        const cwd = record.config.cwd;
        state ??= await this.readState(record, backend);
        const sessionId = state?.sessionId;
        const assertReferenceScope = () => {
          if (!this.prepareWorkspaceReferences || !workspaceToolsEnabled(record.config) || !validSessionId(sessionId) ||
            workspaceReferences?.sessionId !== sessionId || life.session?.id !== sessionId || record.backend !== backend ||
            !pathsEqual(cwd, record.config.cwd)) throw new Error("index_scope_unavailable");
        };
        assertReferenceScope();
        prompt.message = await this.prepareWorkspaceReferences(record, prompt.message, workspaceReferences.targets);
        assertReferenceScope();
      }
      if (pdfEvidence !== undefined) {
        const cwd = record.config.cwd;
        const scopeGeneration = life.scopeGeneration;
        state = await this.readState(record, backend);
        if (!this.preparePdfEvidence || !workspaceToolsEnabled(record.config) || !validSessionId(state?.sessionId) ||
            pdfEvidence?.sessionId !== state.sessionId || life.session?.id !== state.sessionId || record.backend !== backend ||
            !pathsEqual(cwd, record.config.cwd) || life.scopeGeneration !== scopeGeneration) throw new Error("document_scope_unavailable");
        const scope = { cwd, sessionId: state.sessionId, generation: scopeGeneration, owner: record.window.webContents.id };
        prompt.message = this.preparePdfEvidence(scope, prompt.message, pdfEvidence.pages, Array.isArray(prompt.images) ? prompt.images.length : 0);
      }
      if (transcriptQuotes !== undefined) {
        // Receipts are re-verified against the active saved branch inside the Stop and generation fence.
        const cwd = record.config.cwd;
        const scopeGeneration = life.scopeGeneration;
        state = await this.readState(record, backend);
        const sessionId = state?.sessionId;
        const assertQuoteScope = () => {
          this.assertOpen(record);
          if (generation !== life.generation || life.stop) throw new Error("消息发送已取消");
          if (!this.prepareTranscriptQuotes || !workspaceToolsEnabled(record.config) || !validSessionId(sessionId) ||
            transcriptQuotes?.sessionId !== sessionId || life.session?.id !== sessionId || record.backend !== backend ||
            !pathsEqual(cwd, record.config.cwd) || life.scopeGeneration !== scopeGeneration) throw new Error("composer_assist_quote_stale");
        };
        assertQuoteScope();
        prompt.message = await this.prepareTranscriptQuotes(record, prompt.message, transcriptQuotes.quotes, assertQuoteScope);
        assertQuoteScope();
      }
      if (projectReferences !== undefined) {
        // Reference-folder excerpts are re-read and verified against their
        // host receipts under the current native session before the write.
        const cwd = record.config.cwd;
        const scopeGeneration = life.scopeGeneration;
        state = await this.readState(record, backend);
        const sessionId = state?.sessionId;
        const assertProjectScope = () => {
          this.assertOpen(record);
          if (!this.prepareProjectReferences || !workspaceToolsEnabled(record.config) || !validSessionId(sessionId) ||
            projectReferences?.sessionId !== sessionId || life.session?.id !== sessionId || record.backend !== backend ||
            !pathsEqual(cwd, record.config.cwd) || life.scopeGeneration !== scopeGeneration || !Array.isArray(projectReferences.references) ||
            generation !== life.generation || life.stop) throw new Error("project_set_scope_unavailable");
        };
        assertProjectScope();
        prompt.message = await this.prepareProjectReferences(record, prompt.message, projectReferences.references);
        assertProjectScope();
      }
      this.assertOpen(record);
      if (generation !== life.generation || life.stop) throw new Error("消息发送已取消");
      // r3-missions: a host-composed prompt goes only to the session it was composed for.
      if (expectedSessionId !== undefined) {
        state ??= await this.readState(record, backend);
        this.assertOpen(record);
        if (generation !== life.generation || life.stop) throw new Error("消息发送已取消");
        if (!validSessionId(expectedSessionId) || state?.sessionId !== expectedSessionId || life.session?.id !== expectedSessionId ||
          record.backend !== backend) throw new Error("artifact_session_changed");
      }
      if (!life.run && validSessionId(state?.sessionId)) {
        const previous = this.store.session(state.sessionId);
        seeded = {
          task: { id: state.sessionId, sessionId: state.sessionId, title: previous.title || taskTitle(payload.message), cwd: record.config.cwd },
          tools: new Map(), waiting: new Set(), started: false, cancelled: false, stopReason: undefined,
        };
        life.run = seeded;
        this.setRunState(seeded, "queued");
      }
      const streamingBehavior = prompt.streamingBehavior ?? "steer";
      written = backend.command({ ...prompt, streamingBehavior }, undefined, () => this.assertRunWrite(record, life, backend, generation));
      life.writing.add(written);
      const result = await written;
      if (seeded && life.run === seeded && !seeded.started && generation === life.generation) {
        const state = await this.readState(record, backend);
        if (life.run === seeded && !seeded.started && !isBusy(state)) this.finishRun(life, "idle");
      }
      return result;
    } catch (error) {
      if (seeded && life.run === seeded && !seeded.started) this.finishRun(life, seeded.cancelled ? "cancelled" : "failed");
      throw error;
    } finally {
      if (written) life.writing.delete(written);
    }
  }

  stop(record) {
    this.assertOpen(record);
    const life = this.life(record);
    if (life.stop) return life.stop;
    if (life.transition || record.backendRestartPromise) throw new Error("会话正在切换，请稍候");
    life.generation++;
    if (life.run) life.run.cancelled = true;
    const backend = this.ensureBackend(record);
    const pending = [...life.writing];
    const stop = (async () => {
      let drafts;
      let timer;
      let released = false;
      const session = life.session;
      // Host-side waits (questions, MCP and Web calls, hooks, approval dialogs) resolve the pending tool call.
      // Releasing them before Pi has applied its abort signal lets the Agent loop start another provider request.
      const release = () => {
        if (released) return;
        released = true;
        this.onStopAborted(record, session);
      };
      try {
        // Fence new authorizations without settling anything yet.
        this.onStopRequested(record, session);
        drafts = await backend.command({ type: "clear_queue" }, RPC_CONTROL_TIMEOUT);
        this.assertOpen(record);
        // A terminal command can be running independently of the Agent loop.
        const aborting = Promise.all([
          backend.command({ type: "abort" }, RPC_CONTROL_TIMEOUT),
          backend.command({ type: "abort_bash" }, RPC_CONTROL_TIMEOUT),
        ]);
        aborting.catch(() => {});
        // Pi handles input lines in order and sets the run's abort signal synchronously while reading "abort",
        // so the reply to a later probe proves the abort is in effect even while "abort" waits for idle.
        await backend.command({ type: "get_state" }, RPC_CONTROL_TIMEOUT);
        this.assertOpen(record);
        release();
        for (const id of life.run?.waiting ?? []) {
          await backend.raw({ type: "extension_ui_response", id, cancelled: true });
        }
        await aborting;
        if (pending.length) {
          // A prompt may still be in Pi's asynchronous preflight when the
          // first abort reaches it. Do not let it start after Stop resolves.
          await Promise.race([
            Promise.allSettled(pending),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Pi 未能及时取消消息检查")), 5_000); }),
          ]);
          this.assertOpen(record);
          await backend.command({ type: "abort" }, RPC_CONTROL_TIMEOUT);
        }
      } catch (error) {
        await backend.stop();
        throw error;
      } finally {
        clearTimeout(timer);
        try { release(); } catch { /* Each host binding also settles when its Pi process exits. */ }
        if (life.run) this.finishRun(life, "cancelled");
      }
      return { steering: Array.isArray(drafts?.steering) ? drafts.steering : [], followUp: Array.isArray(drafts?.followUp) ? drafts.followUp : [] };
    })();
    const result = stop.finally(() => {
      if (life.stop === result) life.stop = null;
    });
    life.stop = result;
    return result;
  }

  setRunState(run, state) {
    const activeTool = isActiveTask(state) ? [...run.tools.values()].at(-1) : undefined;
    if (run.task.state === state && run.task.activeTool === activeTool) return;
    run.task = { ...run.task, state, activeTool, updatedAt: Date.now() };
    this.store.putTask(run.task);
    this.invalidateTasks();
  }

  finishRun(life, state) {
    if (!life.run) return;
    const run = life.run;
    life.run = null;
    this.setRunState(run, state);
  }

  observe(record, backend, channel, event) {
    if (record.backend !== backend) return;
    const life = this.life(record);
    const run = life.run;
    if (!run) return;
    if (channel === "backend:status" && (event.state === "error" || event.state === "stopped")) {
      this.finishRun(life, run.cancelled ? "cancelled" : "failed");
    }
    if (channel !== "pi:event") return;
    switch (event.type) {
      case "agent_start":
        run.started = true;
        run.stopReason = undefined;
        this.setRunState(run, "running");
        break;
      case "message_end":
        if (event.message?.role === "assistant") run.stopReason = event.message.stopReason;
        break;
      case "tool_execution_start":
        if (typeof event.toolCallId === "string" && typeof event.toolName === "string") run.tools.set(event.toolCallId, event.toolName);
        this.setRunState(run, run.task.state);
        break;
      case "tool_execution_end":
        run.tools.delete(event.toolCallId);
        this.setRunState(run, run.task.state);
        break;
      case "extension_ui_request":
        if (WAITING_UI.has(event.method) && typeof event.id === "string") {
          run.waiting.add(event.id);
          this.setRunState(run, "awaiting_input");
        }
        break;
      case "auto_retry_end":
        if (event.success === false) {
          this.finishRun(life, run.cancelled ? "cancelled" : "failed");
        }
        break;
      case "agent_settled":
        this.finishRun(life, run.cancelled || run.stopReason === "aborted" ? "cancelled"
          : run.stopReason === "error" || run.stopReason === "length" ? "failed" : run.started ? "completed" : "idle");
        break;
    }
  }

  closeWindow(record, settlement) {
    this.cancelCheckpointSummary(record);
    if (settlement) {
      this.closingOwners.add(record);
      const release = () => this.closingOwners.delete(record);
      settlement.then(release, release);
    }
    this.finishRun(this.life(record), "cancelled");
  }
}

module.exports = { WorkbenchRuntime };
