"use strict";

const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isPathInside, pathsEqual } = require("../runtime-utils.cjs");
const { MissionScheduler, validateGraph } = require("./mission-scheduler.cjs");
const { createPiTaskAdapter } = require("./pi-adapter.cjs");
const { createMissionTransportFactory, validSelection } = require("./mission-transport.cjs");
const { normalizeMissionWriteScope } = require("../workspace/mission-write-scope.cjs");
const { worktreeBasePin } = require("../workspace/worktree-service.cjs");
const { upstreamBlock } = require("./task-result.cjs");
const { checkoutState, checkoutDelta } = require("./checkout-delta.cjs");
const { seedStepCheckout, recordStepResult, stepSources } = require("./step-checkout.cjs");
const { readMissionTaskDiff } = require("./task-diff.cjs");
const { getActiveAgentStore } = require("../agents/store.cjs");
const { AGENT_ID_RE, BUILTIN_AGENTS, missionRoleForAgent, normalizeAllowedTools, normalizePermissionCeiling } = require("../agents/schema.cjs");

const ID = /^[a-z\d][a-z\d._-]{0,127}$/i;
const ACTIVE = new Set(["queued", "starting", "running", "awaiting_input", "cancelling"]);
const ROLE = new Set(["planner", "executor", "reviewer"]);
const MiB = 1024 * 1024;
// Pi worker process reservation. A local inference server's capacity is
// governed by the explicit local-endpoint slot limit, not per-worker memory.
const WORKER_MEMORY = { local: 512 * MiB, remote: 256 * MiB };
const DEFAULT_LIMITS = { concurrency: 2, localModelConcurrency: 1 };

function schedulerLimits(value) {
  const concurrency = Number.isSafeInteger(value?.concurrency) && value.concurrency >= 1 && value.concurrency <= 10
    ? value.concurrency : DEFAULT_LIMITS.concurrency;
  const local = Number.isSafeInteger(value?.localModelConcurrency) && value.localModelConcurrency >= 1
    ? value.localModelConcurrency : DEFAULT_LIMITS.localModelConcurrency;
  return { concurrency, localModelConcurrency: Math.min(local, concurrency) };
}

function readLimits(file) {
  if (!file) return DEFAULT_LIMITS;
  try {
    const info = fsSync.lstatSync(file, { throwIfNoEntry: false });
    if (!info || !info.isFile() || info.isSymbolicLink() || info.size > 4096) return DEFAULT_LIMITS;
    return schedulerLimits(JSON.parse(fsSync.readFileSync(file, "utf8")));
  } catch { return DEFAULT_LIMITS; }
}

function writeLimits(file, limits) {
  fsSync.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // Flushed before the rename, so a crash never leaves a torn limits file.
  require("../config/atomic-json.cjs").writeJsonAtomic(file, limits, { backup: false });
}

function text(value, max, field) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`Invalid Mission ${field}`);
  return value.trim();
}

function id(value, field) {
  if (typeof value !== "string" || !ID.test(value)) throw new Error(`Invalid Mission ${field}`);
  return value;
}

// Exact command prefixes an Executor may run in its sandbox without asking.
function commandAllowlist(value, role) {
  if (value === undefined) return undefined;
  if (role !== "executor" || !Array.isArray(value) || value.length > 20) throw new Error("Invalid Mission command list");
  const entries = [...new Set(value.map((item) => typeof item === "string" ? item.trim() : ""))];
  if (entries.some((item) => !item || item.length > 200 || /[\r\n\0]/.test(item))) throw new Error("Invalid Mission command list");
  return entries.length ? entries : undefined;
}

function lookupAgentProfile(agentId, cwd, customResolver) {
  const clean = typeof agentId === "string" ? agentId.trim().toLowerCase() : "";
  if (!AGENT_ID_RE.test(clean)) return null;
  if (typeof customResolver === "function") {
    return customResolver(clean, cwd) ?? null;
  }
  const activeStore = getActiveAgentStore();
  if (activeStore) {
    return activeStore.get(clean, cwd) ?? null;
  }
  return BUILTIN_AGENTS.find((item) => item.id === clean) ?? null;
}

function estimateTaskCostUsd(model, inputTokens, outputTokens, localModel = false) {
  if (localModel || (!inputTokens && !outputTokens)) return 0;
  const id = String(model?.modelId || "").toLowerCase();
  // Approximate per-1M token USD rates (input, output).
  let inRate = 1.5;
  let outRate = 6.0;
  if (/opus/.test(id)) { inRate = 15.0; outRate = 75.0; }
  else if (/sonnet|claude-3-7|claude-4/.test(id)) { inRate = 3.0; outRate = 15.0; }
  else if (/haiku/.test(id)) { inRate = 0.8; outRate = 4.0; }
  else if (/gpt-4o-mini|flash|nano|lite/.test(id)) { inRate = 0.15; outRate = 0.6; }
  else if (/gpt-4o|gpt-4\.1|gpt-5|gemini.*pro/.test(id)) { inRate = 2.5; outRate = 10.0; }
  else if (/o1|o3|r1/.test(id)) { inRate = 5.0; outRate = 20.0; }
  else if (/deepseek|qwen/.test(id)) { inRate = 0.3; outRate = 1.2; }
  else if (/fixture|mock|test/.test(id)) { inRate = 0; outRate = 0; }
  const usd = (inputTokens * inRate + outputTokens * outRate) / 1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

function taskDraft(task, { cwd = "", resolveAgent } = {}) {
  let baseRole = task?.role;
  let agentId = typeof task?.agentId === "string" && task.agentId.trim() ? task.agentId.trim().toLowerCase() : undefined;
  if (typeof baseRole === "string" && baseRole.startsWith("agent:")) {
    agentId = baseRole.slice("agent:".length).trim().toLowerCase();
    baseRole = undefined;
  }
  let agentProfile = null;
  if (agentId) {
    if (!AGENT_ID_RE.test(agentId)) throw new Error("Invalid Mission agent ID");
    agentProfile = lookupAgentProfile(agentId, cwd, resolveAgent);
    if (!agentProfile) throw new Error(`Unknown Mission agent profile: ${agentId}`);
    const derivedRole = missionRoleForAgent(agentProfile);
    if (!baseRole) {
      baseRole = derivedRole;
    } else if (baseRole === "executor" && derivedRole !== "executor") {
      // Never elevate a read-only agent persona into an executor.
      baseRole = derivedRole;
    }
  }
  if (!ROLE.has(baseRole)) throw new Error("Invalid Mission task role");
  const taskKey = id(task.key, "task key");
  const instruction = text(task.text, 32_000, "task text");
  if (instruction.startsWith("/")) throw new Error("Mission tasks accept instructions, not slash commands");
  const dependency = task.dependsOn ?? [];
  if (!Array.isArray(dependency) || dependency.length > 50) throw new Error("Invalid Mission task dependencies");
  const effectiveModel = task.model !== undefined
    ? task.model
    : (agentProfile?.model?.provider && agentProfile?.model?.modelId
      ? { provider: agentProfile.model.provider, modelId: agentProfile.model.modelId, thinkingLevel: agentProfile.model.thinkingLevel ?? "off" }
      : undefined);
  if (effectiveModel !== undefined && !validSelection(effectiveModel)) throw new Error("Invalid Mission model override");
  if (task.resultPolicy !== undefined && task.resultPolicy !== "required" && task.resultPolicy !== "optional") throw new Error("Invalid Mission result policy");
  const commands = commandAllowlist(task.commandAllowlist, baseRole);
  const step = stepCheckout(task.stepCheckout);
  return {
    ...(task.resultPolicy ? { resultPolicy: task.resultPolicy } : {}),
    ...(step ? { stepCheckout: step } : {}),
    ...(commands ? { commandAllowlist: commands } : {}),
    ...(agentProfile ? {
      agentId: agentProfile.id,
      agentName: agentProfile.name,
      ...(agentProfile.nameZh ? { agentNameZh: agentProfile.nameZh } : {}),
      agentSystemPrompt: agentProfile.systemPrompt,
      ...(Array.isArray(agentProfile.allowedTools) ? { agentAllowedTools: agentProfile.allowedTools } : {}),
      ...(agentProfile.permissionCeiling ? { agentPermissionCeiling: agentProfile.permissionCeiling } : {}),
    } : {}),
    key: taskKey, title: text(task.title, 120, "task title"), role: baseRole, text: instruction,
    workspaceKey: id(task.workspaceKey ?? "main", "checkout key"), dependsOn: [...new Set(dependency.map((key) => id(key, "dependency key")))],
    ...(effectiveModel ? { model: { provider: effectiveModel.provider, modelId: effectiveModel.modelId, thinkingLevel: effectiveModel.thinkingLevel } } : {}),
  };
}

// r3-missions: a fan-out step runs in its own checkout seeded with its
// prerequisites' results (electron/orchestration/step-checkout.cjs). seeds:
// results of prerequisites recorded in an earlier attempt (resume).
function stepCheckout(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => key !== "seeds")) {
    throw new Error("Invalid Mission step checkout");
  }
  try { return { seeds: stepSources(value.seeds) }; }
  catch { throw new Error("Invalid Mission step checkout"); }
}

function isLocal(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase().replace(/\.$/, "");
    return host === "localhost" || host === "[::1]" || /^\[f[cd]/.test(host)
      || /^(?:127|10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d/.test(host);
  } catch { return false; }
}

function verifyWorktreePin(pin, status, live = false) {
  if (pin && (status.baseCommit !== pin.expectedBaseCommit || status.targetRef !== pin.expectedSourceRef ||
      (live && status.head !== pin.expectedBaseCommit))) throw new Error("workflow_ci_base_changed");
}

function createMissionService({ databasePath, workspace, readSelectedState, resolveConfiguredModel, notify = () => {}, worker,
  autoDispatch = true, schedulerOptions = {}, isShuttingDown = () => false, isWorkspaceBusy = () => false, workflowAccess,
  settingsPath, artifacts, resolveAgent }) {
  const preparingWorktrees = new Map();
  async function validateCheckout(workspaceId, cwd) {
    const status = await workspace.status({ workspaceId });
    const realCwd = await fs.realpath(cwd);
    if (!status.exists || !status.registered || !status.branchMatches || (!pathsEqual(status.cwd, realCwd) && !isPathInside(status.cwd, realCwd))) {
      throw new Error("The managed Mission checkout no longer matches its registry");
    }
    return status;
  }
  function assertWorkflowCheckout(scope) {
    if (workflowAccess && workflowAccess.ownsAttempt(scope.missionId) && workflowAccess.canUse(scope) !== true) {
      throw new Error("workflow_checkout_authority_unavailable");
    }
  }
  async function verifyWorkflowTask(task, signal) {
    const pin = worktreeBasePin(task.payload.workflowCheckoutPin);
    if (!workflowAccess?.ownsAttempt(task.missionId)) {
      if (pin) throw new Error("workflow_checkout_authority_unavailable");
      return;
    }
    if (task.payload.role === "executor" && !task.payload.workflowWriteScope) throw new Error("workflow_file_scope_unavailable");
    const checkout = await validateCheckout(task.resource.worktreeId, task.cwd);
    verifyWorktreePin(pin, checkout, true);
    const scope = { missionId: task.missionId, workspaceId: task.resource.worktreeId, cwd: task.cwd, checkoutRoot: checkout.cwd };
    assertWorkflowCheckout(scope);
    await workflowAccess.verify(scope);
    signal.throwIfAborted();
    assertWorkflowCheckout(scope);
  }
  // Mission workers answer owner decisions through this dispatcher's inbox.
  const transportFactory = createMissionTransportFactory({ ...worker, validateCheckout, decisions: true, results: true, shell: true });
  const pi = createPiTaskAdapter({
    async open(task, { signal }) {
      await verifyWorkflowTask(task, signal);
      return transportFactory(task, { signal });
    },
    beforePrompt: workflowAccess && ((task, { signal }) => verifyWorkflowTask(task, signal)),
  });
  // Structured results: a dependent task starts with its prerequisites'
  // recorded results, and the host measures the files each task changed.
  async function prepareWithResults(task, options) {
    const prerequisites = scheduler.store.upstream(task.id);
    // r3-missions: a fan-out step starts from its prerequisites' joined results.
    const step = task.payload.stepCheckout ? await seedStep(task, prerequisites) : undefined;
    const upstream = upstreamBlock(prerequisites);
    const handle = await pi.prepare(upstream ? { ...task, payload: { ...task.payload, text: upstream + task.payload.text } } : task, options);
    // r3-missions: a revision prompt carries an artifact feedback attempt; Pi's
    // message_start for exactly that text is the delivery receipt.
    const revision = task.payload.revision;
    const report = (input) => (update) => {
      if (update?.kind !== "prompted") return input.report(update);
      if (!revision || !artifacts?.confirm || update.sessionId !== task.payload.sessionId) return;
      void fs.realpath(task.cwd).then((root) => artifacts.confirm({ root, sessionId: update.sessionId, taskId: task.id },
        { requestId: revision.requestId, attempt: revision.attempt, receipt: { sessionId: update.sessionId, taskId: task.id, event: update.event } }))
        .then(() => notify(), () => undefined);
    };
    return {
      ...handle,
      async run(input) {
        // A join whose prerequisites changed the same lines never starts its worker.
        if (step?.conflicts) return { state: "failed", reason: "join-conflict", join: { conflicts: step.conflicts } };
        const before = await checkoutState(task.cwd).catch(() => undefined);
        const result = await handle.run({ ...input, report: report(input) });
        const after = before && await checkoutState(task.cwd).catch(() => undefined);
        const measured = after ? { ...result, changes: checkoutDelta(before, after) } : result;
        if (!step || result.state !== "completed") return measured;
        const recorded = await recordStepResult({ cwd: task.cwd, workspaceId: task.resource.worktreeId, label: task.key });
        return { ...measured, checkout: { seed: recorded.seed, commit: recorded.commit, ...(step.joined ? { joined: step.joined } : {}) } };
      },
    };
  }
  async function seedStep(task, prerequisites) {
    const recorded = prerequisites.map(({ key, state, result }) => {
      if (state !== "completed" || !result?.checkout?.commit) throw new Error("Mission step prerequisite has no recorded checkout");
      return { label: key, commit: result.checkout.commit };
    });
    const sources = [...task.payload.stepCheckout.seeds.map(({ key, commit }) => ({ label: key, commit })), ...recorded];
    return seedStepCheckout({ cwd: task.cwd, workspaceId: task.resource.worktreeId, sources });
  }
  const adapter = {
    validate(input) {
      if (!ROLE.has(input?.role) || !validSelection(input?.selection)) throw new Error("Invalid persisted Mission worker configuration");
      const scope = input.workflowWriteScope;
      const pin = worktreeBasePin(input.workflowCheckoutPin);
      if (scope !== undefined && input.role !== "executor") throw new Error("Only Workflow Executors have a write scope");
      if (input.resultPolicy !== undefined && input.resultPolicy !== "required" && input.resultPolicy !== "optional") throw new Error("Invalid Mission result policy");
      const agentId = typeof input.agentId === "string" && AGENT_ID_RE.test(input.agentId) ? input.agentId : undefined;
      const agentName = typeof input.agentName === "string" && input.agentName.trim() ? input.agentName.trim().slice(0, 80) : undefined;
      const agentSystemPrompt = typeof input.agentSystemPrompt === "string" && input.agentSystemPrompt.trim() && input.agentSystemPrompt.length <= 32_000
        ? input.agentSystemPrompt.trim() : undefined;
      const agentPermissionCeiling = input.agentPermissionCeiling !== undefined ? normalizePermissionCeiling(input.agentPermissionCeiling) : undefined;
      const agentAllowedTools = input.agentAllowedTools !== undefined ? normalizeAllowedTools(input.agentAllowedTools, agentPermissionCeiling || (input.role === "executor" ? "accept-edits" : "plan")) : undefined;
      return { ...pi.validate(input), role: input.role, selection: input.selection,
        ...(scope === undefined ? {} : { workflowWriteScope: normalizeMissionWriteScope(scope) }),
        ...(pin ? { workflowCheckoutPin: pin } : {}), ...(input.resultPolicy ? { resultPolicy: input.resultPolicy } : {}),
        ...(input.commandAllowlist !== undefined ? { commandAllowlist: commandAllowlist(input.commandAllowlist, input.role) } : {}),
        ...(input.stepCheckout !== undefined ? { stepCheckout: stepCheckout(input.stepCheckout) } : {}),
        ...(agentId ? { agentId } : {}),
        ...(agentName ? { agentName } : {}),
        ...(agentSystemPrompt ? { agentSystemPrompt } : {}),
        ...(agentAllowedTools !== undefined ? { agentAllowedTools } : {}),
        ...(agentPermissionCeiling ? { agentPermissionCeiling } : {}) };
    },
    prepare: prepareWithResults,
  };
  const scheduler = new MissionScheduler({
    ...readLimits(settingsPath), ...schedulerOptions, databasePath, adapters: { pi: adapter }, onChange: notify,
    canDispatch: () => !isShuttingDown(),
  });
  if (autoDispatch) scheduler.start();

  async function authorizedCwd(record) {
    if (isShuttingDown()) throw new Error("The workbench is shutting down");
    if (record.closed || record.window?.isDestroyed?.() || record.config?.surface !== "codex" || record.config.routeTier !== "full") {
      throw new Error("Missions require the full Code workbench");
    }
    return fs.realpath(record.config.cwd);
  }

  function assemble(plan) {
    const listed = scheduler.list(plan.id);
    // A queued task says what it waits for (slot, local endpoint, memory, checkout or dependency).
    const waits = listed.some((task) => task.state === "queued") ? scheduler.waitReasons(plan.id) : new Map();
    const observed = new Map(listed.map((task) => [task.key, waits.has(task.id) ? { ...task, wait: waits.get(task.id) } : task]));
    return { ...plan, tasks: plan.tasks.map((task) => ({ ...task, task: observed.get(task.key) ?? null })) };
  }

  function storedPlan(missionId) {
    return scheduler.store.plans().find((item) => item.id === missionId);
  }

  async function scopedPlan(record, missionId) {
    const cwd = await authorizedCwd(record);
    const plan = storedPlan(id(missionId, "ID"));
    if (!plan || !pathsEqual(plan.cwd, cwd)) throw new Error("Mission does not belong to this project");
    return plan;
  }

  async function selectModels(record, tasks) {
    const state = tasks.some((task) => !task.model) ? await readSelectedState(record) : undefined;
    const selections = new Map();
    for (const task of tasks) {
      const configured = task.model ? await resolveConfiguredModel(record, task.model) : state?.model;
      const selection = task.model ?? { provider: configured?.provider, modelId: configured?.id, thinkingLevel: state?.thinkingLevel };
      if (!validSelection(selection) || configured?.provider !== selection.provider || configured?.id !== selection.modelId) {
        throw new Error("Choose an available configured model before starting this Mission");
      }
      if ((selection.thinkingLevel !== "off" && configured.reasoning === false)
        || configured.thinkingLevelMap?.[selection.thinkingLevel] === null) throw new Error("The configured model does not support the chosen thinking level");
      const local = isLocal(configured.baseUrl);
      selections.set(task.key, { selection, localModel: local });
    }
    return selections;
  }

  // A worker publishes artifacts under its own task, session and checkout.
  // Reads use exactly that authority and stay read-only from the deck.
  async function taskArtifactScope(record, taskId) {
    if (!artifacts) throw new Error("Mission artifacts are unavailable");
    const task = scheduler.list().find((item) => item.id === id(taskId, "task ID"));
    if (!task) throw new Error("Mission task not found");
    const plan = await scopedPlan(record, task.missionId);
    if (!task.sessionId || !task.resource.worktreeId) throw new Error("This Mission task has not opened a Pi session");
    const root = await fs.realpath(task.cwd);
    return { plan, scope: { root, sessionId: task.sessionId, taskId: task.id } };
  }

  async function prepareWorktree(plan, workspaceKey, known, fresh) {
    const slots = plan.tasks.filter((item) => item.workspaceKey === workspaceKey).map(({ workflowCheckoutPin }) => worktreeBasePin(workflowCheckoutPin));
    const pin = slots.find(Boolean);
    if (pin && (!workflowAccess?.ownsAttempt(plan.id) || slots.some((entry) =>
      entry?.expectedBaseCommit !== pin.expectedBaseCommit || entry?.expectedSourceRef !== pin.expectedSourceRef))) {
      throw new Error("workflow_checkout_authority_unavailable");
    }
    const matches = known.filter((entry) => entry.sessionId === plan.id && entry.entryId === workspaceKey);
    if (matches.length > 1) throw new Error("Duplicate Mission checkout registry entries");
    if (!matches.length) {
      const created = await workspace.create({ cwd: plan.cwd, title: `${plan.title} ${workspaceKey}`, sessionId: plan.id,
        entryId: workspaceKey, ...pin });
      fresh.push(created);
      verifyWorktreePin(pin, created);
      if (!workflowAccess?.ownsAttempt(plan.id)) return created;
      const relative = path.relative(created.repository, plan.cwd);
      if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) throw new Error("workflow_checkout_authority_unavailable");
      const checkoutRoot = path.resolve(created.cwd, ...relative.split(path.sep).filter(Boolean).map(() => ".."));
      return { ...created, checkoutRoot };
    }
    const previous = matches[0];
    if (!pathsEqual(previous.repository, plan.cwd) && !isPathInside(previous.repository, plan.cwd)) throw new Error("Mission checkout no longer belongs to the original project");
    const cwd = await fs.realpath(path.join(previous.cwd, path.relative(previous.repository, plan.cwd)));
    verifyWorktreePin(pin, await validateCheckout(previous.workspaceId, cwd), true);
    return { ...previous, cwd, checkoutRoot: previous.cwd };
  }

  return {
    async list(record) {
      const cwd = await authorizedCwd(record);
      return scheduler.store.plans().filter((plan) => pathsEqual(plan.cwd, cwd)).map(assemble);
    },
    async create(record, input) {
      const cwd = await authorizedCwd(record);
      if (!Array.isArray(input?.tasks) || !input.tasks.length || input.tasks.length > 50) throw new Error("A Mission needs 1–50 explicit tasks");
      const tasks = input.tasks.map((item) => taskDraft(item, { cwd, resolveAgent }));
      validateGraph(tasks);
      const plan = { id: randomUUID(), cwd, title: text(input.title, 120, "title"), tasks, state: "draft", createdAt: Date.now() };
      scheduler.store.addPlan(plan);
      notify();
      return assemble(plan);
    },
    async start(record, missionId) {
      const plan = await scopedPlan(record, missionId);
      if (plan.state === "cancelled") throw new Error("Mission plan is cancelled");
      if (plan.state === "active" || scheduler.list(plan.id).length) {
        scheduler.store.claimPlan(plan.id);
        return assemble(storedPlan(plan.id));
      }
      if (isWorkspaceBusy(plan.cwd)) throw new Error("The Mission project is changing its Worktree");
      const selections = await selectModels(record, plan.tasks);
      if (!pathsEqual(await authorizedCwd(record), plan.cwd)) throw new Error("The Mission project has changed");
      if (!scheduler.store.claimPlan(plan.id)) return assemble(storedPlan(plan.id));
      notify();
      const fresh = [];
      const worktrees = new Map();
      let published = false;
      const assertPreparing = () => {
        if (isShuttingDown()) throw new Error("The workbench is shutting down");
        if (isWorkspaceBusy(plan.cwd)) throw new Error("The Mission project is changing its Worktree");
        scheduler.store.assertPreparing(plan.id);
        for (const { workspaceId, cwd, checkoutRoot } of worktrees.values()) {
          assertWorkflowCheckout({ missionId: plan.id, workspaceId, cwd, checkoutRoot });
        }
      };
      try {
        const known = await workspace.list();
        assertPreparing();
        for (const key of new Set(plan.tasks.map((task) => task.workspaceKey))) {
          const worktree = await prepareWorktree(plan, key, known, fresh);
          const owner = preparingWorktrees.get(worktree.workspaceId);
          if (owner && owner !== plan.id) throw new Error("The managed Mission checkout is already being prepared");
          worktrees.set(key, worktree);
          preparingWorktrees.set(worktree.workspaceId, plan.id);
          assertPreparing();
          if (workflowAccess?.ownsAttempt(plan.id)) {
            await workflowAccess.verify({ missionId: plan.id, workspaceId: worktree.workspaceId, cwd: worktree.cwd, checkoutRoot: worktree.checkoutRoot });
            assertPreparing();
          }
        }
        await scheduler.enqueue({ id: plan.id, title: plan.title, tasks: plan.tasks.map((task) => {
          const worker = worktrees.get(task.workspaceKey);
          const { selection, localModel } = selections.get(task.key);
          return { key: task.key, title: task.title, kind: "pi", cwd: worker.cwd, dependsOn: task.dependsOn,
            resource: { worktreeId: worker.workspaceId, localModel, memoryBytes: localModel ? WORKER_MEMORY.local : WORKER_MEMORY.remote },
            payload: { role: task.role, text: task.text, selection, workflowWriteScope: task.workflowWriteScope,
              workflowCheckoutPin: task.workflowCheckoutPin, ...(task.resultPolicy ? { resultPolicy: task.resultPolicy } : {}),
              ...(task.commandAllowlist ? { commandAllowlist: task.commandAllowlist } : {}),
              ...(task.stepCheckout ? { stepCheckout: task.stepCheckout } : {}),
              ...(task.agentId ? { agentId: task.agentId } : {}),
              ...(task.agentName ? { agentName: task.agentName } : {}),
              ...(task.agentSystemPrompt ? { agentSystemPrompt: task.agentSystemPrompt } : {}),
              ...(task.agentAllowedTools ? { agentAllowedTools: task.agentAllowedTools } : {}),
              ...(task.agentPermissionCeiling ? { agentPermissionCeiling: task.agentPermissionCeiling } : {}) } };
        }) }, {
          beforePublish: assertPreparing,
          afterPublish: () => {
            published = true;
            for (const item of fresh) workspace.release(item.workspaceId);
          },
        });
        return assemble(storedPlan(plan.id));
      } catch (error) {
        // Queue publication is a durable boundary. A later metadata write
        // failure must never remove a checkout that a queued job can use.
        if (published || scheduler.list(plan.id).length) throw error;
        const cleanup = await Promise.allSettled(fresh.map((item) => workspace.abandon({ workspaceId: item.workspaceId })));
        for (const item of fresh) workspace.release(item.workspaceId);
        scheduler.store.releasePreparation(plan.id);
        if (cleanup.some((result) => result.status === "rejected")) throw new Error("Mission start failed; an unused managed checkout has been retained for recovery", { cause: error });
        throw error;
      } finally {
        for (const { workspaceId } of worktrees.values()) {
          if (preparingWorktrees.get(workspaceId) === plan.id) preparingWorktrees.delete(workspaceId);
        }
        notify();
      }
    },
    async cancel(record, missionId) {
      const plan = await scopedPlan(record, missionId);
      scheduler.cancelPlan(plan.id);
      notify();
      return assemble(storedPlan(plan.id));
    },
    async cancelTask(record, taskId) {
      const task = scheduler.list().find((item) => item.id === id(taskId, "task ID"));
      if (!task) throw new Error("Mission task not found");
      await scopedPlan(record, task.missionId);
      return scheduler.cancel(task.id);
    },
    async approvals(record, missionId) {
      await scopedPlan(record, missionId);
      return scheduler.approvals(missionId);
    },
    async reply(record, input) {
      const task = scheduler.list().find((item) => item.id === id(input?.taskId, "task ID"));
      if (!task) throw new Error("Mission task not found");
      await scopedPlan(record, task.missionId);
      return scheduler.replyApproval(task.id, input.requestId, input);
    },
    // r3-missions: a running worker's live output tail, and a message to it.
    // r3-missions: every project's Missions as task states (host-side, for notifications).
    snapshot() {
      return scheduler.store.plans().map((plan) => {
        const observed = new Map(scheduler.list(plan.id).map((task) => [task.key, task]));
        return { id: plan.id, title: plan.title, cwd: plan.cwd, tasks: plan.tasks.map((task) => {
          const live = observed.get(task.key);
          return live ? { id: live.id, title: task.title, state: live.state } : { title: task.title };
        }) };
      });
    },
    async liveOutput(record, taskId) {
      const task = scheduler.list().find((item) => item.id === id(taskId, "task ID"));
      if (!task) throw new Error("Mission task not found");
      await scopedPlan(record, task.missionId);
      const worker = scheduler.liveWorker(task.id);
      return worker ? { taskId: task.id, state: task.state, ...worker.tail() } : { taskId: task.id, state: task.state, text: "", running: false, pending: 0, updatedAt: 0 };
    },
    async messageWorker(record, input) {
      const task = scheduler.list().find((item) => item.id === id(input?.taskId, "task ID"));
      if (!task) throw new Error("Mission task not found");
      await scopedPlan(record, task.missionId);
      if (task.state !== "running") throw new Error("The Mission worker is not running");
      const worker = scheduler.liveWorker(task.id);
      if (!worker) throw new Error("The Mission worker is not connected to this app instance");
      return worker.message(input.text);
    },
    async inbox(record) {
      const cwd = await authorizedCwd(record);
      const plans = new Map(scheduler.store.plans().filter((plan) => pathsEqual(plan.cwd, cwd)).map((plan) => [plan.id, plan]));
      const pending = scheduler.pendingApprovals([...plans.keys()]);
      if (!pathsEqual(await authorizedCwd(record), cwd)) throw new Error("The Mission project has changed");
      return pending.map((item) => ({ ...item, planTitle: plans.get(item.missionId)?.title ?? "", connected: scheduler.connected(item.taskId) }));
    },
    async events(record, input) {
      const plan = await scopedPlan(record, typeof input === "string" ? input : input?.missionId);
      return scheduler.missionEvents(plan.id, { after: input?.after, limit: input?.limit });
    },
    async schedulerSettings(record) {
      await authorizedCwd(record);
      return scheduler.limits();
    },
    async configureScheduler(record, input) {
      await authorizedCwd(record);
      const limits = { concurrency: input?.concurrency, localModelConcurrency: input?.localModelConcurrency };
      if (!Number.isSafeInteger(limits.concurrency) || limits.concurrency < 1 || limits.concurrency > 10 ||
          !Number.isSafeInteger(limits.localModelConcurrency) || limits.localModelConcurrency < 1 ||
          limits.localModelConcurrency > limits.concurrency) throw new Error("Choose 1–10 parallel workers and no more local slots than workers");
      const applied = scheduler.configure(limits);
      if (settingsPath) writeLimits(settingsPath, applied);
      notify();
      return applied;
    },
    async taskArtifacts(record, input) {
      const { scope, plan } = await taskArtifactScope(record, typeof input === "string" ? input : input?.taskId);
      const listed = await artifacts.list(scope);
      if (!pathsEqual(await authorizedCwd(record), plan.cwd)) throw new Error("The Mission project has changed");
      return listed;
    },
    async taskArtifact(record, input) {
      const { scope, plan } = await taskArtifactScope(record, input?.taskId);
      const artifact = await artifacts.read(scope, id(input?.id, "artifact ID"), input?.revision);
      if (!pathsEqual(await authorizedCwd(record), plan.cwd)) throw new Error("The Mission project has changed");
      return artifact;
    },
    async approvalMission(record, taskId) {
      const task = scheduler.list().find((item) => item.id === id(taskId, "task ID"));
      if (!task) throw new Error("Mission task not found");
      await scopedPlan(record, task.missionId);
      return task.missionId;
    },
    // r3-missions: resume a completed read-only task (a Planner) in its own
    // saved session with one prompt (artifact feedback), under the same task ID.
    async reviseTask(record, taskId, input) {
      const task = scheduler.list().find((item) => item.id === id(taskId, "task ID"));
      if (!task) throw new Error("Mission task not found");
      const plan = await scopedPlan(record, task.missionId);
      text(input?.text, 128 * 1024, "revision prompt");
      // The exact text: its hash is the delivery receipt.
      const message = input.text;
      if (message.trimStart().startsWith("/") || !input?.revision || typeof input.revision.requestId !== "string" || typeof input.revision.attempt !== "string") {
        throw new Error("Invalid Mission revision");
      }
      if (task.state !== "completed" || task.resourcesHeld || !task.sessionId || !task.resource.worktreeId) throw new Error("This Mission task cannot be revised now");
      await validateCheckout(task.resource.worktreeId, task.cwd);
      if (!pathsEqual(await authorizedCwd(record), plan.cwd)) throw new Error("The Mission project has changed");
      const revision = { requestId: id(input.revision.requestId, "feedback request"), attempt: id(input.revision.attempt, "feedback attempt"),
        ...(input.revision.artifactId ? { artifactId: id(input.revision.artifactId, "artifact ID") } : {}),
        ...(Number.isSafeInteger(input.revision.baseRevision) ? { baseRevision: input.revision.baseRevision } : {}) };
      const revised = scheduler.store.revise(task.id, { text: message, revision }, { requestId: revision.requestId,
        ...(revision.artifactId ? { artifactId: revision.artifactId, baseRevision: revision.baseRevision } : {}) }, Date.now());
      scheduler.tick();
      notify();
      return revised;
    },
    async taskSession(record, taskId) {
      const task = scheduler.list().find((item) => item.id === id(taskId, "task ID"));
      if (!task) return undefined;
      await scopedPlan(record, task.missionId);
      if (ACTIVE.has(task.state) || task.resourcesHeld) throw new Error("Wait for the Mission worker to finish before opening its session");
      if (!task.sessionId || !task.resource.worktreeId) throw new Error("This Mission task did not save a managed Pi session");
      return { sessionId: task.sessionId, cwd: task.cwd, workspaceId: task.resource.worktreeId };
    },
    async taskDiff(record, taskId) {
      const task = scheduler.list().find((item) => item.id === id(taskId, "task ID"));
      if (!task) throw new Error("Mission task not found");
      const plan = await scopedPlan(record, task.missionId);
      if (task.resource.worktreeId) {
        await validateCheckout(task.resource.worktreeId, task.cwd);
      }
      if (!pathsEqual(await authorizedCwd(record), plan.cwd)) throw new Error("The Mission project has changed");
      return readMissionTaskDiff({
        cwd: task.cwd,
        seedCommit: task.result?.checkout?.seed,
        resultCommit: task.result?.checkout?.commit,
      });
    },
    async telemetry(record, missionId) {
      const plan = await scopedPlan(record, missionId);
      const observed = scheduler.list(plan.id);
      const byKey = new Map(observed.map((item) => [item.key, item]));
      const events = observed.length ? scheduler.missionEvents(plan.id, { after: 0, limit: 1000 }) : [];
      const firstTurnByTask = new Map();
      for (const evt of events) {
        if (evt.kind === "turn" && !firstTurnByTask.has(evt.taskId)) {
          firstTurnByTask.set(evt.taskId, evt.at);
        }
      }
      const keyToId = new Map(plan.tasks.map((draft) => [draft.key, byKey.get(draft.key)?.id ?? draft.key]));
      const now = Date.now();
      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      let totalEstimatedCostUsd = 0;
      let earliestStart = Infinity;
      let latestEnd = 0;
      const tasks = plan.tasks.map((draft) => {
        const live = byKey.get(draft.key);
        const taskId = live?.id ?? draft.key;
        const inputTokens = live?.run?.tokens?.input ?? 0;
        const outputTokens = live?.run?.tokens?.output ?? 0;
        const model = live?.run?.model ?? draft.model;
        const estimatedCostUsd = estimateTaskCostUsd(model, inputTokens, outputTokens, live?.resource?.localModel === true);
        const startedAt = live?.startedAt;
        const finishedAt = live?.finishedAt;
        const firstTurn = live ? firstTurnByTask.get(live.id) : undefined;
        const latencyMs = startedAt
          ? (firstTurn && firstTurn >= startedAt
            ? firstTurn - startedAt
            : Math.max(0, (finishedAt ?? (ACTIVE.has(live?.state) ? now : startedAt)) - startedAt))
          : 0;
        if (startedAt && startedAt < earliestStart) earliestStart = startedAt;
        const taskEnd = finishedAt ?? (live && ACTIVE.has(live.state) ? now : startedAt ?? 0);
        if (taskEnd > latestEnd) latestEnd = taskEnd;
        totalInputTokens += inputTokens;
        totalOutputTokens += outputTokens;
        totalEstimatedCostUsd += estimatedCostUsd;
        return {
          taskId,
          title: draft.title,
          role: draft.agentId ? `agent:${draft.agentId}` : (live?.run?.role ?? draft.role),
          state: live?.state ?? "draft",
          dependsOn: (draft.dependsOn ?? []).map((depKey) => keyToId.get(depKey) ?? depKey),
          inputTokens,
          outputTokens,
          estimatedCostUsd,
          latencyMs,
          ...(startedAt ? { startedAt } : {}),
          ...(finishedAt ? { finishedAt } : {}),
        };
      });
      const elapsedMs = Number.isFinite(earliestStart) && latestEnd >= earliestStart ? latestEnd - earliestStart : 0;
      return {
        missionId: plan.id,
        totalInputTokens,
        totalOutputTokens,
        totalEstimatedCostUsd: Math.round(totalEstimatedCostUsd * 1_000_000) / 1_000_000,
        elapsedMs,
        tasks,
      };
    },
    async resumable(record) {
      const cwd = await authorizedCwd(record);
      const allowed = new Set(
        scheduler.store.plans()
          .filter((plan) => plan.state !== "cancelled" && pathsEqual(plan.cwd, cwd))
          .map((plan) => plan.id),
      );
      return scheduler.resumable().filter((item) => allowed.has(item.missionId));
    },
    async resume(record, missionId) {
      const plan = await scopedPlan(record, missionId);
      if (plan.state === "cancelled") throw new Error("Mission plan is cancelled");
      if (isWorkspaceBusy(plan.cwd)) throw new Error("The Mission project is changing its Worktree");
      const result = scheduler.resume(plan.id);
      if (result.ok) notify();
      return result;
    },
    listTasks() {
      return scheduler.list().map((task) => ({ ...task, missionState: task.state,
        state: task.state === "starting" ? "queued" : task.state === "cancelling" ? "running"
          : task.state === "blocked" || task.state === "interrupted" ? "failed" : task.state }));
    },
    usesWorktree(workspaceId, exceptMission) {
      const preparing = preparingWorktrees.get(workspaceId);
      return Boolean(preparing && preparing !== exceptMission) || scheduler.list().some((task) => task.missionId !== exceptMission &&
        task.resource.worktreeId === workspaceId && (ACTIVE.has(task.state) || task.resourcesHeld));
    },
    async close() {
      try { await scheduler.close(); } finally { artifacts?.close?.(); }
    },
  };
}

function registerMissionIpc({ ipcMain, recordForEvent, createService, isWorkflowAttempt }) {
  let service;
  const pending = new Set();
  const runtime = () => service ??= createService();
  const routes = {
    "workbench:mission-list": "list", "workbench:mission-create": "create", "workbench:mission-start": "start",
    "workbench:mission-cancel": "cancel", "workbench:mission-cancel-task": "cancelTask", "workbench:mission-approvals": "approvals",
    "workbench:mission-approval-reply": "reply", "workbench:mission-inbox": "inbox", "workbench:mission-events": "events",
    "workbench:mission-scheduler": "schedulerSettings", "workbench:mission-scheduler-configure": "configureScheduler",
    "workbench:mission-task-artifacts": "taskArtifacts", "workbench:mission-task-artifact": "taskArtifact",
    "workbench:mission-live-output": "liveOutput", "workbench:mission-message": "messageWorker",
    "workbench:mission-resumable": "resumable", "workbench:mission-resume": "resume",
    "workbench:mission-task-diff": "taskDiff", "workbench:mission-telemetry": "telemetry",
  };
  for (const [channel, method] of Object.entries(routes)) {
    ipcMain.handle(channel, async (event, input) => {
      const record = recordForEvent(event);
      if ((method === "start" || method === "resume") && isWorkflowAttempt?.(input)) throw new Error("请从工作流审核并启动此任务。");
      const operation = (async () => {
        const native = runtime();
        if (isWorkflowAttempt && ((method === "approvals" && isWorkflowAttempt(input)) ||
            (method === "reply" && isWorkflowAttempt(await native.approvalMission(record, input?.taskId))))) {
          throw new Error("请在工作流面板处理此任务的授权。");
        }
        return native[method](record, input);
      })();
      pending.add(operation);
      try {
        const result = await operation;
        if (method === "list" && isWorkflowAttempt) return result.filter(({ id }) => !isWorkflowAttempt(id));
        if (method === "resumable" && isWorkflowAttempt) return result.filter(({ missionId }) => !isWorkflowAttempt(missionId));
        // Workflow-owned requests stay listed so the inbox can route them
        // to the Workflow panel, which owns their answer channel.
        if (method === "inbox") return result.map((item) => ({ ...item, workflowAttempt: Boolean(isWorkflowAttempt?.(item.missionId)) }));
        return result;
      }
      finally { pending.delete(operation); }
    });
  }
  return {
    start: () => { runtime(); },
    service: runtime,
    listTasks: () => service?.listTasks() ?? [],
    snapshot: () => service?.snapshot() ?? [], // r3-missions: Mission notifications
    taskSession: (record, id) => service?.taskSession(record, id),
    usesWorktree: (workspaceId) => service?.usesWorktree(workspaceId) ?? false,
    readWorktreeLease: (workspaceId, exceptMission) => service?.usesWorktree(workspaceId, exceptMission),
    async dispose() {
      for (const channel of Object.keys(routes)) ipcMain.removeHandler(channel);
      await Promise.allSettled(pending);
      await service?.close();
    },
  };
}

module.exports = { createMissionService, registerMissionIpc };
