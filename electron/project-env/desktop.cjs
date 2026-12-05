"use strict";

// Desktop binding for multi-folder projects, execution environments, the
// explicit network policy, outside-Worktree file approvals and the run
// context shown in the Code composer.
//
// Authority always derives from the active native Pi session of the Code
// window: the normalized directory, the session ID, the current backend and
// the scope generation are captured together and re-verified after every
// await. Renderer input never names a session, directory or Worktree.

const fs = require("node:fs/promises");
const path = require("node:path");
const { getActivePrivacyGate } = require("../local-compute/privacy-gate.cjs");
const { capture, isCurrent } = require("../workbench-control-authority.cjs");
const { createProjectSetService } = require("../project-set/service.cjs");
const { createProjectFolderPicker, registerProjectSetIpc } = require("../project-set/ipc.cjs");
const { registerEnvironmentIpc } = require("../environments/ipc.cjs");
const { createEscalationService } = require("../escalations/service.cjs");
const { registerEscalationIpc } = require("../escalations/ipc.cjs");
const { startOutsideFileEndpoint } = require("../escalations/broker.cjs");
const { createWorktreeService } = require("../workspace/worktree-service.cjs");
const { isInside, pathKey } = require("../workspace/workspace-paths.cjs");
const { createProjectTrust } = require("./project-trust.cjs");

const OUTSIDE_FILE_TOOL = "beichen_outside_file";
const NETWORK_CONSENT = "internet-client-for-this-session";
const RUN_PREFIX = "workbench-run:";

function issue(code) { return Object.assign(new Error(code), { code }); }
function within(root, target) { return pathKey(root) === pathKey(target) || isInside(root, target); }
function exactKeys(value, keys) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
}

function installProjectEnvironmentDesktop({
  ipcMain, dialog, safeStorage, recordForEvent, canAccess, scopeForRecord, scopeGeneration, sessionMetadata,
  permissionMode, getPowerShellHost, life, nativePolicyVerified, readRunState, paths, protectedRoots = [], extensionPath,
  chooseFolder = createProjectFolderPicker(dialog), restartForTrust, onTrustChanged,
}) {
  const required = [recordForEvent, canAccess, scopeForRecord, scopeGeneration, sessionMetadata, permissionMode, getPowerShellHost, life,
    nativePolicyVerified, readRunState];
  if (!ipcMain || required.some((value) => typeof value !== "function") ||
    !["appStateDir", "workspaceStateDir", "sessionDatabase", "sandboxHelper"].every((key) => path.isAbsolute(paths?.[key] ?? ""))) {
    throw issue("project_environment_authority_required");
  }
  const registry = createWorktreeService({ stateDir: paths.workspaceStateDir });
  // Explicit, revocable per-folder workspace trust (project-trust.cjs). Pi itself always runs with --no-approve.
  const projectTrust = createProjectTrust({ stateDir: paths.appStateDir });
  const epochs = new WeakMap();
  const endpoints = new Set();
  let disposed = false;

  function live(record) {
    try { return !disposed && canAccess(record) === true; } catch { return false; }
  }

  // A monotonic number per window that changes whenever the backend, native
  // session or session scope generation changes. Receipts and pending
  // approvals bound to an older epoch can never be reused.
  function epochFor(record, binding) {
    const prior = epochs.get(record);
    if (prior && prior.backend === binding.backend && prior.generation === binding.generation &&
      prior.sessionId === binding.scope.sessionId && pathKey(prior.root) === pathKey(binding.scope.root)) return prior.epoch;
    const epoch = (prior?.epoch ?? 0) + 1;
    epochs.set(record, { backend: binding.backend, generation: binding.generation, sessionId: binding.scope.sessionId,
      root: binding.scope.root, epoch });
    return epoch;
  }

  async function worktreeFor(workspaceId, root) {
    if (!workspaceId) return undefined;
    const status = await registry.status({ workspaceId }).catch(() => undefined);
    if (!status?.exists || !status.registered || !status.branchMatches || status.phase !== "active") return undefined;
    const checkout = await fs.realpath(status.cwd).catch(() => undefined);
    if (!checkout || !within(checkout, root)) return undefined;
    return { id: workspaceId, root: checkout, branch: status.branch, repository: status.repository, status };
  }

  async function nativeScope(record) {
    if (!live(record)) throw issue("project_environment_scope_unavailable");
    const binding = await capture(record, scopeForRecord, scopeGeneration);
    const { root, sessionId, taskId } = binding.scope;
    const worktree = await worktreeFor(sessionMetadata(sessionId)?.workspaceId, root);
    if (!live(record) || !await isCurrent(binding, scopeForRecord, scopeGeneration)) throw issue("project_environment_scope_unavailable");
    return { record, binding, cwd: root, sessionId, ...(taskId ? { taskId } : {}), worktree, workspaceId: worktree?.id,
      generation: epochFor(record, binding), mode: permissionMode(record) };
  }

  async function assertSame(record, scope) {
    const now = await nativeScope(record);
    if (now.generation !== scope.generation || now.sessionId !== scope.sessionId || pathKey(now.cwd) !== pathKey(scope.cwd) ||
      now.workspaceId !== scope.workspaceId || now.mode !== scope.mode) throw issue("project_environment_scope_changed");
    return now;
  }

  // Change notifications carry no data and only prompt the owning renderer to
  // re-read through the guarded routes, so they are also delivered while a
  // session switch holds the scope.
  function send(record, channel) {
    try {
      if (!disposed && record && !record.closed && !record.window?.isDestroyed()) record.window.webContents.send(channel);
    } catch { /* A closed window has no listener. */ }
  }

  // Multi-folder project references. The execution directory always stays the
  // active session directory; added folders are reference-only.
  const projectSet = createProjectSetService({
    stateDir: path.join(paths.appStateDir, "project-set"),
    protectedRoots,
    async resolveScope(record) {
      const scope = await nativeScope(record);
      return { cwd: scope.cwd, sessionId: scope.sessionId, generation: scope.generation, workspaceId: scope.workspaceId };
    },
    readWorktree: ({ workspaceId }) => registry.status({ workspaceId }),
    async readEnvironment(record, { cwd, sessionId }) {
      const native = await getPowerShellHost().inspect({ sessionId, cwd }).catch(() => undefined);
      return { cwd, sessionId, id: "local", kind: "local", label: process.platform === "win32" ? "Windows AppContainer" : undefined,
        verified: native?.shell?.available === true };
    },
  });
  // Membership changes refresh the composer header of the owning window.
  const notifyingProjectSet = Object.freeze({
    ...projectSet,
    async addPickedFolder(actor, ...rest) {
      try { return await projectSet.addPickedFolder(actor, ...rest); } finally { send(actor, RUN_PREFIX + "changed"); }
    },
    async remove(actor, ...rest) {
      try { return await projectSet.remove(actor, ...rest); } finally { send(actor, RUN_PREFIX + "changed"); }
    },
    async selectReferenceRoot(actor, ...rest) {
      try { return await projectSet.selectReferenceRoot(actor, ...rest); } finally { send(actor, RUN_PREFIX + "changed"); }
    },
  });
  const disposeProjectSet = registerProjectSetIpc({ ipcMain, recordForEvent, canAccess: live, getService: () => notifyingProjectSet, chooseFolder });

  // Execution environments. Local is the only routed target on this host;
  // WSL, containers and SSH keep their native probes and stay unselectable.
  const environments = registerEnvironmentIpc({
    ipcMain, recordForEvent, canAccess: live, safeStorage, nonLocalExecution: false,
    async scopeForRecord(record) {
      const scope = await nativeScope(record);
      return { sessionId: scope.sessionId, cwd: scope.cwd, taskId: scope.taskId ?? null };
    },
    getOptions: () => ({ stateDir: path.join(paths.appStateDir, "environments"), workspaceStateDir: paths.workspaceStateDir,
      sessionDatabase: paths.sessionDatabase, helperPath: paths.sandboxHelper }),
    notify() { /* The panel refreshes from its own action results. */ },
  });

  // Outside-Worktree file approvals brokered for the Pi tool process.
  const escalations = createEscalationService({
    stateDir: path.join(paths.appStateDir, "outside-approvals"),
    helperPath: paths.approvalHelper,
    protectedRoots: [...protectedRoots, paths.workspaceStateDir],
    async resolveScope(record) {
      const scope = await nativeScope(record);
      const workspaceRoot = scope.worktree?.root ?? scope.cwd;
      const projectRoot = scope.worktree?.repository ? await fs.realpath(scope.worktree.repository) : workspaceRoot;
      return { projectRoot, workspaceRoot, cwd: scope.cwd, sessionId: scope.sessionId, generation: scope.generation, mode: scope.mode };
    },
    notify(record) { send(record, "outside-approval:changed"); },
  });
  const escalationIpc = registerEscalationIpc({ ipcMain, recordForEvent, canAccess: live, getService: () => escalations });

  // Run context and explicit network policy for the composer header.
  async function networkView(scope) {
    if (!scope.worktree) return { policy: "blocked", granted: "blocked", supported: false, reason: "network_policy_managed_worktree_required" };
    const privacyGate = getActivePrivacyGate();
    const host = getPowerShellHost();
    const current = await host.networkPolicy({ sessionId: scope.sessionId, cwd: scope.cwd }).catch((error) =>
      ({ policy: "blocked", granted: "blocked", reason: "network_policy_unreadable", detail: String(error?.message ?? "").slice(0, 300) }));
    const { granted, grantId, capabilitySid } = current;
    const airGapLocked = Boolean(privacyGate && privacyGate.resolveSandboxNetwork("internet-client") !== "internet-client");
    const policy = airGapLocked ? "blocked" : current.policy;
    // A grant the native host cannot honour is reported, never silently applied.
    const reason = airGapLocked ? "airgap_sandbox_network_locked" : scope.mode === "plan" ? "network_policy_plan_read_only" :
      current.reason === "network_policy_unreadable" ? current.reason :
        granted === "internet-client" && policy !== "internet-client" ? "network_policy_native_unavailable" : undefined;
    return { policy, granted, ...(grantId ? { grantId } : {}), ...(capabilitySid ? { capabilitySid } : {}),
      supported: !airGapLocked && process.platform === "win32" && process.arch === "x64" && scope.mode !== "plan",
      ...(reason ? { reason } : {}), ...(current.detail || (reason && current.reason && current.reason !== reason) ?
        { detail: String(current.detail ?? current.reason).slice(0, 300) } : {}) };
  }

  async function runContext(record) {
    const scope = await nativeScope(record);
    const host = getPowerShellHost();
    const [shell, policy, state, network, project] = await Promise.all([
      host.inspect({ sessionId: scope.sessionId, cwd: scope.cwd }).catch((error) => ({ managedWorktree: false, shell: { available: false, reason: error?.message } })),
      Promise.resolve().then(() => nativePolicyVerified(record)).catch(() => false),
      Promise.resolve().then(() => readRunState(record)).catch(() => undefined),
      networkView(scope),
      projectSet.view(record).catch(() => undefined),
    ]);
    await assertSame(record, scope);
    const shellAvailable = shell.shell?.available === true && policy === true && scope.mode !== "plan";
    // Stable diagnostic codes for the bilingual renderer; the host's own text stays as detail.
    const shellReason = shell.shell?.available ? undefined : !scope.worktree ? "project_environment_managed_worktree_required" :
      "project_environment_native_shell_unavailable";
    const detail = typeof shell.shell?.reason === "string" ? shell.shell.reason.slice(0, 300) : undefined;
    return {
      scope: { sessionId: scope.sessionId, cwd: scope.cwd, ...(scope.taskId ? { taskId: scope.taskId } : {}) },
      environment: { id: "local", kind: "local", backend: process.platform === "win32" ? "windows-appcontainer" : process.platform,
        verified: shell.shell?.available === true, ...(shellReason ? { reason: shellReason, ...(detail ? { detail } : {}) } : {}) },
      project: project ? { title: project.title, folders: project.folders.length,
        references: project.folders.filter((folder) => !folder.primary).length,
        referenceRoot: project.folders.find((folder) => folder.id === project.referenceRootId)?.label } :
        { title: path.basename(scope.cwd), folders: 1, references: 0 },
      worktree: scope.worktree ? { id: scope.worktree.id, branch: scope.worktree.branch, root: scope.worktree.root } : null,
      permission: { mode: scope.mode, nativePolicy: policy === true, shell: shellAvailable,
        ...(shellAvailable ? {} : { reason: scope.mode === "plan" ? "project_environment_plan_read_only" :
          policy !== true ? "project_environment_native_policy_unverified" : shellReason }) },
      network,
      model: state?.model ? { provider: state.model.provider, id: state.model.id, ...(state.model.name ? { name: state.model.name } : {}) } : null,
      thinking: typeof state?.thinkingLevel === "string" ? state.thinkingLevel : undefined,
      // Plan mode runs this session as a read-only planner; the other modes execute.
      role: { id: scope.mode === "plan" ? "planner" : "executor",
        ...(typeof state?.profile === "string" && state.profile ? { profile: state.profile.slice(0, 40) } : {}) },
      trust: trustView(scope.cwd),
    };
  }

  function trustView(cwd) {
    try {
      const { state, resources, decidedAt } = projectTrust.view(cwd);
      return { state, resources: resources.slice(0, 16), ...(decidedAt ? { decidedAt } : {}) };
    } catch { return { state: "none", resources: [] }; }
  }

  const runRoutes = {
    async context(record, input) {
      if (input !== undefined) throw issue("project_environment_request_invalid");
      return runContext(record);
    },
    async "set-network"(record, input) {
      if (!exactKeys(input, ["policy", "consent"]) || !["blocked", "internet-client"].includes(input.policy) ||
        (input.policy === "internet-client" && input.consent !== NETWORK_CONSENT) ||
        (input.policy === "blocked" && input.consent !== null)) throw issue("project_environment_request_invalid");
      const scope = await nativeScope(record);
      if (!scope.worktree) throw issue("network_policy_managed_worktree_required");
      if (input.policy === "internet-client" && scope.mode === "plan") throw issue("network_policy_plan_read_only");
      if (input.policy === "internet-client" && life(record)?.stop) throw issue("project_environment_scope_changed");
      if (input.policy === "internet-client") {
        const privacyGate = getActivePrivacyGate();
        if (privacyGate && privacyGate.resolveSandboxNetwork(input.policy) !== "internet-client") {
          throw issue("airgap_sandbox_network_locked");
        }
        const native = await getPowerShellHost().getNetworkCapabilities();
        if (!native?.internetClient) throw issue("network_policy_native_unavailable");
      }
      await assertSame(record, scope);
      const result = getPowerShellHost().setNetworkPolicy({ sessionId: scope.sessionId, workspaceId: scope.worktree.id, root: scope.worktree.root },
        input.policy);
      send(record, RUN_PREFIX + "changed");
      return { policy: result.policy, changed: result.changed, ...(result.grantedAt ? { grantedAt: result.grantedAt } : {}) };
    },
    // A trust decision applies to the folder (or, for a managed Worktree, its repository) and reloads Pi.
    async "set-trust"(record, input) {
      if (!exactKeys(input, ["decision"]) || !["trusted", "untrusted", "reset"].includes(input.decision)) {
        throw issue("project_environment_request_invalid");
      }
      const scope = await nativeScope(record);
      const current = life(record);
      if (current?.run || current?.submitting || current?.stop || current?.transition) throw issue("project_environment_run_active");
      await assertSame(record, scope);
      const before = projectTrust.piArgs(scope.cwd);
      projectTrust.decide(scope.cwd, input.decision);
      // Reload Pi only when the resources it should load changed.
      if (JSON.stringify(before) !== JSON.stringify(projectTrust.piArgs(scope.cwd))) await restartForTrust?.(record);
      // r4-plugins: project plugins follow the trust decision (they load only in a trusted workspace).
      try { onTrustChanged?.(record); } catch { /* the plugin snapshot refreshes on the next change */ }
      send(record, RUN_PREFIX + "changed");
      return trustView(scope.cwd);
    },
    async audit(record, input) {
      if (input !== undefined) throw issue("project_environment_request_invalid");
      const scope = await nativeScope(record);
      const host = getPowerShellHost();
      const runs = scope.worktree ? host.executionAudit({ sessionId: scope.sessionId, workspaceId: scope.worktree.id }, 40) : [];
      const network = scope.worktree ? host.networkEvents({ sessionId: scope.sessionId, workspaceId: scope.worktree.id, root: scope.worktree.root }, 20) : [];
      await assertSame(record, scope);
      return { runs, network };
    },
  };
  const pendingRun = new Set();
  for (const [name, route] of Object.entries(runRoutes)) {
    ipcMain.handle(RUN_PREFIX + name, (event, input) => {
      const work = (async () => {
        try {
          const record = recordForEvent(event);
          if (!live(record)) throw issue("project_environment_scope_unavailable");
          const result = await route(record, input);
          if (!live(record)) throw issue("project_environment_scope_unavailable");
          return result;
        } catch (error) {
          const code = /^(?:project_environment|network_policy|escalation|environment|project_set|airgap)_[a-z_]{1,60}$/.test(error?.code ?? "") ? error.code :
            /^(?:project_environment|network_policy|escalation|environment|project_set|airgap)_[a-z_]{1,60}$/.test(error?.message ?? "") ? error.message :
              "project_environment_unavailable";
          throw issue(code);
        }
      })();
      pendingRun.add(work);
      return work.finally(() => pendingRun.delete(work));
    });
  }

  // One private broker endpoint per Pi backend. The Pi tool names its own
  // session and directory; both must equal the window's current native scope.
  function bindBackend(record, backend) {
    if (disposed || !extensionPath) return undefined;
    const endpoint = startOutsideFileEndpoint({
      async authorize({ sessionId, cwd }, { signal } = {}) {
        // A tool call that reaches the broker during Stop is answered only
        // after Pi's abort is in effect, so it cannot start another turn.
        if (escalations.fenced(record)) {
          await escalations.released(record, signal);
          throw issue("escalation_cancelled");
        }
        if (record.backend !== backend || life(record)?.stop) throw issue("escalation_scope_unavailable");
        const scope = await nativeScope(record);
        const actual = await fs.realpath(cwd).catch(() => undefined);
        if (scope.binding.backend !== backend || scope.sessionId !== sessionId || !actual || pathKey(actual) !== pathKey(scope.cwd)) {
          throw issue("escalation_scope_unavailable");
        }
        return record;
      },
      propose: (actor, request, options) => escalations.propose(actor, request, options),
    });
    endpoints.add(endpoint);
    void endpoint.ready.catch(() => endpoint.close());
    return {
      environment: endpoint.environment,
      tools: [OUTSIDE_FILE_TOOL],
      extensions: [extensionPath],
      cancelCurrent() { endpoint.cancelCurrent(); },
      close() {
        endpoints.delete(endpoint);
        endpoint.close();
      },
    };
  }

  function cancelRecord(record) {
    try { escalationIpc.cancelRecord(record); } catch { /* Settlement is best effort; pending items expire. */ }
  }

  return Object.freeze({
    bindBackend,
    /** Pi arguments for the trusted text resources of `cwd`; none unless the person trusted the folder. */
    trustArgs(cwd) { try { return projectTrust.piArgs(cwd); } catch { return []; } },
    trust: Object.freeze({ list: () => projectTrust.list(), revoke: (folder) => projectTrust.revoke(folder), view: (cwd) => projectTrust.view(cwd) }),
    async prepareProjectReferences(record, message, references, options) {
      if (!Array.isArray(references) || !references.length) return message;
      return projectSet.preparePrompt(record, message, references, options);
    },
    onSessionChanging(record) {
      cancelRecord(record);
      send(record, RUN_PREFIX + "changed");
    },
    onStopRequested(record) {
      // Stop fences the window's outside-file approvals at once: a click that
      // lands before Pi applies the abort cannot authorize a read or write.
      try { escalations.fence(record); } catch { /* A disposed service has nothing pending. */ }
      send(record, "outside-approval:changed");
    },
    onStop(record) {
      // After Pi's abort: settle every pending outside-file card for this window
      // and close in-flight broker connections, so nothing runs after Stop.
      cancelRecord(record);
      record.backend?.projectEnvBinding?.cancelCurrent();
    },
    onClose(record) {
      cancelRecord(record);
      const last = epochs.get(record);
      if (last) {
        try { environments.cancelScope({ sessionId: last.sessionId, cwd: last.root }); } catch { /* No active probe grant. */ }
      }
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const name of Object.keys(runRoutes)) ipcMain.removeHandler(RUN_PREFIX + name);
      for (const endpoint of [...endpoints]) endpoint.close();
      endpoints.clear();
      await Promise.allSettled([disposeProjectSet(), environments.dispose(), escalationIpc.dispose(), ...pendingRun]);
    },
  });
}

module.exports = { installProjectEnvironmentDesktop, OUTSIDE_FILE_TOOL, NETWORK_CONSENT };
