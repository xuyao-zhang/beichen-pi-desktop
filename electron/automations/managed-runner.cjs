"use strict";

const path = require("node:path");
const { pathsEqual, isPathInside } = require("../runtime-utils.cjs");
const { MissionScheduler } = require("../orchestration/mission-scheduler.cjs");
const { createPiTaskAdapter } = require("../orchestration/pi-adapter.cjs");
const { createMissionTransportFactory, validSelection } = require("../orchestration/mission-transport.cjs");
const { canonicalProjectRoot, gitRepositoryFor, gitCommit, assertBackgroundGitSafe, OID } = require("./git.cjs");
const { captureWorkspaceDiff } = require("./triage.cjs");

const MiB = 1024 * 1024;
const WORKSPACE_KEY = "automation";
const TASK_KEY = "run";
const AUTOMATION_KIND = "automation-pi";

function localModel(endpoint) {
  try {
    const host = new URL(endpoint).hostname.toLowerCase().replace(/\.$/, "");
    return host === "localhost" || host === "[::1]" || /^\[f[cd]/.test(host) ||
      /^(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d/.test(host);
  } catch {
    return false;
  }
}

function observed(task, status) {
  const phase = {
    queued: "waiting", starting: "waiting", running: "running", awaiting_input: "running",
    cancelling: "waiting", completed: "succeeded", failed: "failed", blocked: "failed",
    cancelled: "cancelled", interrupted: "interrupted",
  }[task.state];
  if (!phase) throw new Error("unknown_automation_runner_state");
  const binding = {
    missionId: task.missionId, taskId: task.id, workspaceId: status.workspaceId, cwd: task.cwd,
    branch: status.branch, baseCommit: status.baseCommit, sessionId: task.sessionId, nativeState: task.state,
  };
  return { phase, binding, startedAt: task.startedAt, finishedAt: task.finishedAt,
    report: {
      nativeState: task.state, activeTool: task.activeTool, reason: task.reason, resourcesHeld: task.resourcesHeld === true,
      result: task.result,
    } };
}


function fenceAdapter(scheduler, kind) {
  const adapter = scheduler.adapters.get(kind);
  if (!adapter) throw new Error("automation_runner_unavailable");
  let authority;
  scheduler.adapters.set(kind, {
    ...adapter,
    async prepare(task, context) {
      if (!authority?.canLaunch(task.missionId)) {
        scheduler.cancel(task.id);
        throw new Error("automation_dispatch_no_longer_authorized");
      }
      const handle = await adapter.prepare(task, context);
      return {
        ...handle,
        run(args) {
          // The native adapter writes the prompt before its first await.
          // Keep the check and that synchronous admission under one SQLite fence.
          return authority.launchIfAuthorized(task.missionId, () => handle.run(args));
        },
      };
    },
  });
  return (store) => { authority = store; };
}

function createManagedAutomationRunner({ scheduler, workspace, resolveConfiguredModel, kind = AUTOMATION_KIND,
  taskPayload = (job) => ({ text: job.instructions, selection: job.selection, role: job.role,
    ...(job.role === "executor" && job.commands?.length ? { commandAllowlist: job.commands } : {}) }), isWorkspaceBusy = () => false }) {
  const bindAuthority = fenceAdapter(scheduler, kind);

  async function decide(job, signal) {
    const root = await canonicalProjectRoot(job.projectRoot);
    const repository = await gitRepositoryFor(root, signal);
    const head = await gitCommit(repository, "HEAD", signal);
    if (!OID.test(head)) throw new Error("automation_repository_unavailable");
    await assertBackgroundGitSafe(repository, signal, head);
    const model = await resolveConfiguredModel(job, signal);
    signal?.throwIfAborted();
    if (model?.id !== job.selection.modelId || model?.provider !== job.selection.provider ||
        (job.selection.thinkingLevel !== "off" && model.reasoning === false) ||
        model.thinkingLevelMap?.[job.selection.thinkingLevel] === null) {
      throw new Error("configured_model_unavailable");
    }
    return { local: localModel(model.baseUrl), root, head };
  }

  function nativeTask(receipt) {
    const tasks = scheduler.list(receipt.id);
    if (!tasks.length) return undefined;
    if (tasks.length !== 1 || tasks[0].key !== TASK_KEY || !tasks[0].resource.worktreeId) throw new Error("automation_mission_mismatch");
    return tasks[0];
  }

  async function scopeStatus(receipt, job, status, cwd) {
    if (!status.exists || !status.registered || !status.branchMatches || status.sessionId !== receipt.id ||
        status.entryId !== WORKSPACE_KEY || !OID.test(status.baseCommit) ||
        (!pathsEqual(status.repository, job.projectRoot) && !isPathInside(status.repository, job.projectRoot))) {
      throw new Error("automation_worktree_unavailable");
    }
    const relative = path.relative(status.repository, job.projectRoot);
    if (!pathsEqual(path.join(status.cwd, relative), cwd)) throw new Error("automation_worktree_scope_mismatch");
    await canonicalProjectRoot(cwd);
    return status;
  }

  async function inspect(receipt, job) {
    const task = nativeTask(receipt);
    if (!task) return undefined;
    const workspaceId = task.resource.worktreeId;
    if (receipt.binding) {
      if (receipt.binding.taskId !== task.id || receipt.binding.workspaceId !== workspaceId ||
          !pathsEqual(receipt.binding.cwd, task.cwd)) throw new Error("automation_mission_mismatch");
      return observed(task, receipt.binding);
    }
    await assertBackgroundGitSafe(await gitRepositoryFor(task.cwd));
    const status = await scopeStatus(receipt, job, await workspace.status({ workspaceId }), task.cwd);
    return observed(task, status);
  }

  return {
    bindAuthority,
    async validate(job, signal) { await decide(job, signal); },
    inspect,
    async start(receipt, job, { signal, canPublish, holdPublication }) {
      const existing = await inspect(receipt, job);
      if (existing) return existing;
      const { local, root, head } = await decide(job, signal);
      if (!canPublish()) throw new Error("automation_dispatch_no_longer_authorized");
      const candidates = (await workspace.list()).filter((entry) => entry.sessionId === receipt.id && entry.entryId === WORKSPACE_KEY);
      if (candidates.length > 1) throw new Error("automation_worktree_collision");
      let candidate = candidates[0];
      let created;
      let published = false;
      let releasePublication;
      const assertCurrent = () => {
        signal.throwIfAborted();
        if (!canPublish()) throw new Error("automation_dispatch_no_longer_authorized");
        if (isWorkspaceBusy(root)) throw new Error("automation_project_busy");
      };
      try {
        assertCurrent();
        if (!candidate) {
          created = await workspace.create({ cwd: root, title: job.title, sessionId: receipt.id, entryId: WORKSPACE_KEY });
          candidate = created;
          if (created.baseCommit !== head) throw new Error("automation_source_head_changed");
        }
        assertCurrent();
        const cwd = candidate === created ? created.cwd : path.join(candidate.cwd, path.relative(candidate.repository, root));
        if (candidate !== created) {
          await assertBackgroundGitSafe(candidate.cwd, signal);
          await scopeStatus(receipt, job, await workspace.status({ workspaceId: candidate.workspaceId }), cwd);
        }
        if (receipt.trigger.kind === "git" && receipt.trigger.after !== "missing" && receipt.trigger.after !== candidate.baseCommit) {
          throw new Error("observed_git_commit_unavailable");
        }
        assertCurrent();
        await scheduler.enqueue({ id: receipt.id, title: job.title, tasks: [{
          key: TASK_KEY, title: job.title, cwd, kind, payload: taskPayload(job), timeoutMs: 45 * 60_000,
          resource: { worktreeId: candidate.workspaceId, localModel: local, memoryBytes: (local ? 4096 : 256) * MiB },
        }] }, {
          beforePublish: () => {
            assertCurrent();
            releasePublication = holdPublication();
          },
          afterPublish: () => {
            published = true;
            releasePublication(true);
            releasePublication = undefined;
            if (created) workspace.release(created.workspaceId);
          },
        });
        return inspect(receipt, job);
      } catch (error) {
        releasePublication?.(false);
        if (!published && !nativeTask(receipt) && candidate) {
          try {
            await assertBackgroundGitSafe(await gitRepositoryFor(candidate.cwd));
            await workspace.abandon({ workspaceId: candidate.workspaceId });
          } catch {
            throw new Error("unused_automation_worktree_retained", { cause: error });
          } finally {
            if (created) workspace.release(created.workspaceId);
          }
        }
        throw error;
      }
    },
    async cancel(receipt, job) {
      const task = nativeTask(receipt);
      if (task) scheduler.cancel(task.id);
      return task ? inspect(receipt, job) : undefined;
    },
    async cancelUnstarted(receipt, job) {
      const task = nativeTask(receipt);
      if (!task) return undefined;
      scheduler.store.transaction(() => {
        const row = scheduler.store.taskRow(task.id);
        if (row && row.started_at === null && (row.state === "queued" || row.state === "starting")) {
          scheduler.store.cancelTask(row, Date.now(), "automation-authorization-revoked");
        }
      });
      scheduler.tick();
      return inspect(receipt, job);
    },
    async capture(receipt, job, binding, signal) {
      const task = nativeTask(receipt);
      if (!task || task.id !== binding.taskId || task.resource.worktreeId !== binding.workspaceId || !pathsEqual(task.cwd, binding.cwd) ||
        (task.state === "interrupted" && task.resourcesHeld) || ["queued", "starting", "running", "cancelling", "awaiting_input"].includes(task.state)) {
        throw new Error("automation_review_unavailable");
      }
      await assertBackgroundGitSafe(await gitRepositoryFor(binding.cwd, signal), signal);
      const status = await scopeStatus(receipt, job, await workspace.status({ workspaceId: binding.workspaceId }), binding.cwd);
      if (status.baseCommit !== binding.baseCommit) throw new Error("automation_worktree_scope_mismatch");
      return captureWorkspaceDiff(binding, signal);
    },
  };
}

function createNativeAutomationRunner({ schedulerOptions, worker, workspace, resolveConfiguredModel, isWorkspaceBusy }) {
  const transport = createMissionTransportFactory({
    // r3-missions: Executors get the AppContainer PowerShell in their own worktree (network blocked);
    // unattended, a command outside the job's reviewed list is refused rather than queued.
    ...worker, shell: true,
    async validateCheckout(workspaceId, cwd) {
      await assertBackgroundGitSafe(await gitRepositoryFor(cwd));
      const status = await workspace.status({ workspaceId });
      if (!status.exists || !status.registered || !status.branchMatches || status.entryId !== WORKSPACE_KEY ||
          (!pathsEqual(status.cwd, cwd) && !isPathInside(status.cwd, cwd))) throw new Error("automation_worktree_unavailable");
    },
  });
  const adapter = createPiTaskAdapter({ open: transport });
  const scheduler = new MissionScheduler({ ...schedulerOptions, adapters: { [AUTOMATION_KIND]: {
    validate(payload) {
      if (!["executor", "reviewer"].includes(payload?.role) || !validSelection(payload.selection)) throw new Error("invalid_automation_task");
      const commands = payload.commandAllowlist;
      if (commands !== undefined && (payload.role !== "executor" || !Array.isArray(commands) || commands.length > 20 ||
        commands.some((item) => typeof item !== "string" || !item.trim() || item.length > 200 || /[\r\n\0]/.test(item)))) throw new Error("invalid_automation_task");
      return { ...adapter.validate(payload), selection: payload.selection, role: payload.role, ...(commands ? { commandAllowlist: commands } : {}) };
    },
    prepare: adapter.prepare,
  } } });
  // The host may share the normal Mission database so both dispatchers see
  // the same worktree, memory, and local-model reservations.
  return Object.assign(createManagedAutomationRunner({ scheduler, workspace, resolveConfiguredModel, isWorkspaceBusy }), {
    startDispatcher: () => scheduler.start(),
    close: () => scheduler.close(),
  });
}

module.exports = { createManagedAutomationRunner, createNativeAutomationRunner };
