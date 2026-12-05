"use strict";

const { getActivePrivacyGate, resolveModelTargetWithBaseUrl } = require("../local-compute/privacy-gate.cjs");
const AIRGAP_PROMPT_COMMANDS = new Set(["prompt", "steer", "follow_up", "compact"]);

function registerWorkbenchIpc({
  app,
  ipcMain,
  fs,
  path,
  process,
  PROFILES,
  SECURITY_NOTICE_VERSION,
  INTERVIEW_COMMAND,
  POLICY_REQUIRED,
  SessionCatalog,
  searchSessionHistory,
  inspectWorkspacePath,
  isPathInside,
  pathsEqual,
  isActiveTask,
  workspaceToolsEnabled,
  normalizePermissionMode,
  permissionPreferences,
  createEffectiveRules,
  assertRendererCommand,
  assertRendererRaw,
  validateRendererRestartPatch,
  workflowCommandIntent,
  recordForEvent,
  ensureBackend,
  getWorkbench,
  getWorkbenchRuntime,
  permissionModes,
  getPowerShellHost,
  readAppSettings,
  customApiEntries,
  publicCustomApi,
  pluginHostVersion,
  nativeDocuments,
  assertStableCodeScope,
  assertEcosystemRecord,
  getEcosystemRuntime,
  rememberRecordSession,
  restartBackend,
  setRuntimeModel,
  setRuntimeThinking,
  saveCustomApi,
  deleteCustomApi,
  createWindow,
  appendDiagnosticLog,
  overlapsWorkspace,
  withNativeWorktreeLeases,
  missionSessionDirectory,
  getMissionIpc,
  getTerminalIpc,
  getWorktreeArchiveIpc,
  getProjectEnvironment,
  takeRendererRecovery,
}) {
  function withLifecycleMutation(record, authority, operation) {
    const workbench = getWorkbench();
    const selectsSession = authority.action === "create" || authority.action === "fork";
    const run = async () => {
      const { workspaceId, projectCwd, worktreeCwd, originalCwd, integrationCwd, action } = authority;
      const collecting = action === "collect";
      const integrationToCollect = collecting
        ? (await workbench.workspace.lifecycle.listMerges({ workspaceId })).filter(({ phase }) => phase === "applied").map(({ cwd }) => cwd)
        : [];
      const directories = [projectCwd, worktreeCwd, originalCwd, integrationCwd, ...integrationToCollect].filter(Boolean);
      return workbench.withWorkspaceMutation(record, async () => {
        workbench.assertOpen(record);
        const scope = await workbench.workspace.list({ cwd: projectCwd });
        const ids = scope.filter(({ cwd }) => directories.some((directory) => overlapsWorkspace(cwd, directory)))
          .map((item) => item.workspaceId);
        if (workspaceId && !ids.includes(workspaceId)) throw new Error("当前工作树已离开项目范围");
        const ensureAvailable = () => {
          workbench.assertOpen(record);
          if (ids.some((id) => getMissionIpc().usesWorktree(id) || getTerminalIpc().usesWorktree(id) || workbench.removingWorktrees.has(id))) {
            throw new Error("工作树正在供计划任务或终端使用，或正在清理");
          }
          const closing = collecting ? [worktreeCwd, ...integrationToCollect] : action === "merge-close" ? [integrationCwd] : [];
          if (closing.some((directory) => workbench.hasWindowInWorkspace(directory))) {
            throw new Error("请先关闭正在使用此工作树的窗口");
          }
        };
        ensureAvailable();
        return withNativeWorktreeLeases(ids, async () => {
          if (!selectsSession) await workbench.idleState(record);
          ensureAvailable();
          if (!pathsEqual(await fs.promises.realpath(record.config.cwd), await fs.promises.realpath(projectCwd))) {
            throw new Error("当前工作目录已变更");
          }
          if (collecting) workbench.removingWorktrees.add(workspaceId);
          try {
            const result = await operation();
            workbench.invalidateTasks();
            return result;
          } finally {
            if (collecting) workbench.removingWorktrees.delete(workspaceId);
          }
        });
      }, directories);
    };
    return selectsSession ? run() : workbench.replace(record, run);
  }

  async function scopedLifecycleWorktrees(record) {
    const workbench = getWorkbench();
    workbench.assertOpen(record);
    if (!workspaceToolsEnabled(record.config)) throw new Error("工作树管理仅用于完整 Agent 工作台");
    const cwd = record.config.cwd;
    const before = await fs.promises.realpath(cwd);
    const worktrees = await workbench.listWorktrees({ cwd: before });
    workbench.assertOpen(record);
    if (!workspaceToolsEnabled(record.config) || !pathsEqual(cwd, record.config.cwd) ||
      !pathsEqual(before, await fs.promises.realpath(cwd))) throw new Error("当前工作目录已变更");
    return worktrees;
  }

  async function openWorkbenchTask(record, id) {
    const workbench = getWorkbench();
    workbench.assertOpen(record);
    const callerCwd = record.config.cwd;
    const mission = await getMissionIpc().taskSession(record, id);
    if (!mission) return workbench.openTask(record, id);

    return workbench.replace(record, async () => {
      if (!workspaceToolsEnabled(record.config) || !pathsEqual(callerCwd, record.config.cwd)) {
        throw new Error("当前计划的项目目录已变更");
      }
      const verifyReleased = () => {
        workbench.assertOpen(record);
        if (getMissionIpc().usesWorktree(mission.workspaceId)) throw new Error("此工作树仍由计划任务使用");
        if (workbench.removingWorktrees.has(mission.workspaceId)) throw new Error("此计划的工作树正在清理");
      };
      verifyReleased();
      const directory = missionSessionDirectory({ id });
      const workerCatalog = new SessionCatalog({ getRoots: () => [directory], store: workbench.store });
      const [session, checkout] = await Promise.all([
        workerCatalog.find(mission.sessionId),
        workbench.worktreeStatus(mission.workspaceId),
      ]);
      if (!isPathInside(directory, session.path) ||
        !checkout.exists || !checkout.registered || !checkout.branchMatches || !pathsEqual(session.cwd, mission.cwd) ||
        (!pathsEqual(checkout.cwd, mission.cwd) && !isPathInside(checkout.cwd, mission.cwd))) {
        throw new Error("计划会话的工作树已移除或变更");
      }
      verifyReleased();
      workbench.store.bindManagedSession(session.id, mission.workspaceId);
      const bound = await workbench.catalog.details(session.path);
      if (bound.id !== session.id || bound.workspaceId !== mission.workspaceId || !pathsEqual(bound.cwd, mission.cwd)) {
        throw new Error("计划会话已变更");
      }
      const owner = workbench.ownerFor(bound);
      if (owner) {
        workbench.assertOpen(owner);
        if (owner.window.isMinimized()) owner.window.restore();
        owner.window.focus();
        return;
      }
      const life = workbench.life(record);
      const backend = ensureBackend(record);
      const state = await workbench.readState(record, backend);
      verifyReleased();
      if (life.submitting || isActiveTask(life.run?.task.state) ||
        state?.isStreaming || state?.isCompacting || state?.pendingMessageCount > 0) {
        workbench.openForkWindow(record, bound);
      } else {
        await workbench.select(record, bound, backend);
      }
    });
  }

  ipcMain.handle("app:bootstrap", async (event) => {
    const record = recordForEvent(event);
    ensureBackend(record);
    const settings = readAppSettings();
    const visualThemeArg = process.argv.find((arg) => arg.startsWith("--capture-theme="));
    const localeArg = process.argv.find((arg) => arg.startsWith("--capture-locale="));
    const settingsTabArg = process.argv.find((arg) => arg.startsWith("--capture-settings="));
    const automatedUiRun = process.argv.some((arg) =>
      arg.startsWith("--capture-") || arg.startsWith("--smoke-") || arg.startsWith("--benchmark-"));
    return {
      // package.json, the same helper the plugin host uses (app.getVersion() is Electron's own version when tests load main.cjs).
      appVersion: pluginHostVersion(),
      config: { ...record.config, sessionPath: undefined },
      profiles: Object.values(PROFILES).filter((profile) => !profile.hidden),
      customApis: customApiEntries(settings).map(publicCustomApi),
      securityNoticeAccepted: process.argv.includes("--capture-security-notice")
        ? false
        : automatedUiRun || settings.securityNoticeAcceptedVersion === SECURITY_NOTICE_VERSION,
      starSeen: settings.starSeenVersion === app.getVersion(),
      // r4-settings: the three-step setup shows once, for a new profile (or when a test asks for it).
      firstRunPending: process.argv.includes("--capture-first-run")
        || (!automatedUiRun && settings.firstRunCompletedVersion !== 1 && settings.securityNoticeAcceptedVersion !== SECURITY_NOTICE_VERSION),
      restoreLastSession: settings.restoreLastSession !== false,
      platform: process.platform,
      initialWorkbenchReview: record.initialWorkbenchReview,
      visualThemeOverride: visualThemeArg?.slice("--capture-theme=".length),
      localeOverride: localeArg?.slice("--capture-locale=".length),
      settingsTabOverride: settingsTabArg?.slice("--capture-settings=".length),
      tokenPanelOverride: process.argv.includes("--capture-token-panel"),
      customApiFormOverride: process.argv.includes("--capture-custom-api-form"),
      modelControlOverride: process.argv.includes("--capture-model-control"),
      modelControlSubmenuOverride: process.argv.find((arg) => arg.startsWith("--capture-model-submenu="))
        ?.slice("--capture-model-submenu=".length),
      sidebarCollapsedOverride: process.argv.includes("--capture-sidebar-collapsed"),
      searchOpenOverride: process.argv.includes("--capture-search-open"),
      // r2-safety: the renderer reloaded after a crash or hang; shown once.
      rendererRecovered: takeRendererRecovery(record),
    };
  });

  ipcMain.handle("pi:command", async (event, payload) => {
    const record = recordForEvent(event);
    // r2-safety: a window may send only the Pi commands it needs, with their known fields.
    assertRendererCommand(payload);
    if (AIRGAP_PROMPT_COMMANDS.has(payload?.type)) {
      const gate = getActivePrivacyGate();
      if (gate?.isAirGapped?.()) {
        const target = resolveModelTargetWithBaseUrl(
          { provider: record.config?.provider, modelId: record.config?.modelId, baseUrl: record.config?.baseUrl },
          { readAppSettings },
        );
        const check = gate.assertModelAllowed(target);
        if (!check?.allowed) {
          throw Object.assign(new Error(check?.reason || "Air-Gapped privacy mode blocks non-loopback models."), {
            code: check?.code || "airgap_cloud_model_blocked",
          });
        }
      }
    }
    if (record.config.surface === "codex" && payload?.type === "prompt" && workflowCommandIntent(payload.message)) {
      throw new Error("请在工作流面板中审核此工作流命令。");
    }
    if (record.config.surface === "codex" && payload?.type === "prompt") {
      if (typeof payload.message === "string" && INTERVIEW_COMMAND.test(payload.message.trimStart())) {
        throw new Error("operator_use_interview");
      }
      if (record.operatorInterview) throw new Error("operator_interview_pending");
    }
    return getWorkbench().command(record, payload);
  });

  ipcMain.handle("pi:raw", async (event, payload) => {
    const record = recordForEvent(event);
    // r2-safety: raw input is only an answer to a dialog Pi opened for this window.
    const pending = new Set([
      ...(getWorkbenchRuntime()?.life(record).run?.waiting ?? []),
      ...(record.openDialogs?.backend === record.backend ? record.openDialogs.ids : []),
    ]);
    // r3-safety: a plan card can only be dismissed here; approving goes through workbench:plan-decision.
    if (permissionModes().isPlanDialog(record, payload?.id) && payload?.cancelled !== true) {
      throw Object.assign(new Error("plan_decision_required"), { code: "plan_decision_required" });
    }
    return getWorkbench().raw(record, assertRendererRaw(payload, pending));
  });

  ipcMain.handle("backend:restart", async (event, patch) => {
    if (patch && Object.hasOwn(patch, "sessionPath")) throw new Error("请选择工作台中的 Pi 会话");
    // r2-safety: only the fields the window's controls offer, with known values.
    return restartBackend(recordForEvent(event), validateRendererRestartPatch(patch) || {});
  });
  ipcMain.handle("backend:set-model", async (event, provider, modelId) =>
    setRuntimeModel(recordForEvent(event), provider, modelId));
  ipcMain.handle("backend:set-thinking", async (event, level) =>
    setRuntimeThinking(recordForEvent(event), level));

  ipcMain.handle("custom-api:list", () => customApiEntries().map(publicCustomApi));
  ipcMain.handle("ecosystem:available", (event) => {
    try {
      assertEcosystemRecord(recordForEvent(event));
      return Boolean(getEcosystemRuntime());
    } catch { return false; }
  });
  ipcMain.handle("documents:available", (event) => {
    try {
      const record = recordForEvent(event);
      assertStableCodeScope(record, "document_scope_unavailable");
      return Boolean(nativeDocuments(record.config));
    } catch { return false; }
  });
  ipcMain.handle("custom-api:save", (event, input) => saveCustomApi(recordForEvent(event), input));
  ipcMain.handle("custom-api:delete", (event, providerId) => deleteCustomApi(recordForEvent(event), providerId));

  ipcMain.handle("sessions:list", (event) => {
    recordForEvent(event);
    return getWorkbench().catalog.list();
  });
  ipcMain.handle("sessions:switch", async (event, sessionPath) => {
    const record = recordForEvent(event);
    const previousCwd = record.config.cwd;
    const result = await getWorkbench().switchPath(record, sessionPath);
    if (!result?.cancelled) rememberRecordSession(record, record.backend, [previousCwd]);
    return result;
  });

  ipcMain.handle("workbench:sessions", (event, options) => {
    recordForEvent(event);
    return getWorkbench().catalog.list(options);
  });
  // Session history search (S16): read-only body search over the catalog's native Pi files.
  ipcMain.handle("workbench:search-history", (event, options) => {
    recordForEvent(event);
    return searchSessionHistory(getWorkbench().catalog, options);
  });
  ipcMain.handle("workbench:session-nodes", (event) => getWorkbench().nodes(recordForEvent(event)));
  ipcMain.handle("workbench:switch-session", async (event, id) => {
    const record = recordForEvent(event);
    const previousCwd = record.config.cwd;
    const result = await getWorkbench().switchSession(record, id);
    if (!result?.cancelled) rememberRecordSession(record, record.backend, [previousCwd]);
    return result;
  });
  ipcMain.handle("workbench:fork-session", (event, input) => {
    const record = recordForEvent(event);
    if (input?.useWorktree && !workspaceToolsEnabled(record.config)) throw new Error("工作树分叉仅用于完整 Agent 路由");
    const fork = () => getWorkbench().fork(record, input);
    return input?.snapshot ? withLifecycleMutation(record, { projectCwd: record.config.cwd, action: "fork" }, fork) : fork();
  });
  ipcMain.handle("workbench:create-managed-session", async (event, input) => {
    const record = recordForEvent(event);
    const previousCwd = record.config.cwd;
    const create = () => getWorkbench().createManagedSession(record, input);
    const result = await (input?.snapshot ? withLifecycleMutation(record, { projectCwd: record.config.cwd, action: "create" }, create) : create());
    if (!result?.cancelled && !result?.openedInNewWindow) rememberRecordSession(record, record.backend, [previousCwd]);
    return result;
  });
  ipcMain.handle("workbench:update-session", async (event, id, patch) => {
    const record = recordForEvent(event);
    const workbench = getWorkbench();
    const metadata = workbench.store.session(id);
    if (patch?.archived === true && metadata?.workspaceId && !metadata.archived) {
      if (!workspaceToolsEnabled(record.config)) throw new Error("受管工作树归档需要完整 Agent 工作台");
      return getWorktreeArchiveIpc().archive(record, { sessionId: id, snapshot: { untrackedPaths: [] } }, patch).then(({ session }) => session);
    }
    return workbench.updateSession(id, patch);
  });
  ipcMain.handle("workbench:open-task", (event, id) => openWorkbenchTask(recordForEvent(event), id));
  ipcMain.handle("workbench:stop", (event) => getWorkbench().stop(recordForEvent(event)));
  ipcMain.handle("workbench:permissions", async (event) => {
    const record = recordForEvent(event);
    const mode = normalizePermissionMode(record.config.permissionMode);
    if (!workspaceToolsEnabled(record.config)) {
      return { mode, managedWorktree: false, shell: { available: false, reason: "原生 PowerShell 仅在受控 Agent 工作台中提供。" } };
    }
    const backend = ensureBackend(record);
    const [state, verified] = await Promise.all([
      getWorkbench().readState(record, backend),
      backend.nativePermissionPolicyAvailable(),
    ]);
    const native = await getPowerShellHost().inspect({ sessionId: state?.sessionId, cwd: record.config.cwd });
    // r2-safety: the picker offers Bypass only after the Settings unlock and leaves Plan for the folder's mode.
    const preferences = readAppSettings();
    Object.assign(native, {
      bypassUnlocked: permissionPreferences.bypassUnlocked(preferences),
      rememberedMode: permissionPreferences.resolveStartupMode(preferences, record.config.cwd).mode,
    });
    if (!verified) return { ...native, mode, shell: { available: false, reason: POLICY_REQUIRED } };
    if (mode === "plan") return { ...native, mode, shell: { available: false, reason: "Plan 模式只允许读取与检索。 · Plan mode allows reading and searching only." } };
    return { ...native, mode };
  });
  ipcMain.handle("workbench:permissions-mode", async (event, mode) => {
    const record = recordForEvent(event);
    const selected = permissionPreferences.requireSelectableMode(readAppSettings(), mode);
    // r3-safety: a running workbench Pi switches in place (same PID, Side Chat and grants); otherwise restart.
    const live = await permissionModes().switchMode(record, selected);
    return live ?? restartBackend(record, { permissionMode: selected });
  });
  // r3-safety: the person's answer to a beichen_submit_plan card.
  ipcMain.handle("workbench:plan-decision", (event, input) => permissionModes().decide(recordForEvent(event), input));
  // r3-safety: deny an approval card with a note that goes back to the model.
  ipcMain.handle("workbench:approval-deny", (event, input) => permissionModes().denyWithComment(recordForEvent(event), input));
  // r3-safety: the read-only effective policy of the window's current session (mode, protected paths, network, trust, sandbox).
  const effectiveRules = createEffectiveRules({
    readAppSettings, workspaceToolsEnabled, powerShellHost: getPowerShellHost,
    sessionIdFor: async (record) => (await getWorkbench().readState(record, ensureBackend(record)))?.sessionId,
    trustView: (cwd) => getProjectEnvironment().trust.view(cwd),
  });
  ipcMain.handle("workbench:effective-rules", (event) => effectiveRules.describe(recordForEvent(event)));
  ipcMain.handle("workbench:capabilities", async (event) => {
    const record = recordForEvent(event);
    const workbench = getWorkbench();
    const [workspace, checkpointSummary] = await Promise.all([
      workbench.workspace.capabilities(record.config),
      workbench.checkpointSummaryAvailable(record).catch(() => false),
    ]);
    return { ...workspace, applyPatch: workspace.applyPatch && normalizePermissionMode(record.config.permissionMode) !== "plan", checkpointSummary };
  });
  ipcMain.handle("workbench:worktrees", (event) => {
    recordForEvent(event);
    return getWorkbench().listWorktrees();
  });
  ipcMain.handle("workbench:worktree-status", (event, workspaceId) => {
    recordForEvent(event);
    return getWorkbench().worktreeStatus(workspaceId);
  });
  ipcMain.handle("workbench:remove-worktree", (event, workspaceId) => {
    recordForEvent(event);
    const isLeased = () => getMissionIpc().usesWorktree(workspaceId) || getTerminalIpc().usesWorktree(workspaceId);
    if (isLeased()) throw new Error("此工作树仍由计划任务或终端使用");
    return withNativeWorktreeLeases([workspaceId], () => getWorkbench().removeWorktree(workspaceId, isLeased));
  });
  ipcMain.handle("workbench:lifecycle-worktrees", (event) => scopedLifecycleWorktrees(recordForEvent(event)));
  ipcMain.handle("workbench:lifecycle-worktree-status", async (event, workspaceId) => {
    const record = recordForEvent(event);
    const cwd = record.config.cwd;
    const scope = await scopedLifecycleWorktrees(record);
    if (!scope.some((item) => item.workspaceId === workspaceId)) throw new Error("工作树不属于当前项目");
    const status = await getWorkbench().worktreeStatus(workspaceId);
    if (!pathsEqual(cwd, record.config.cwd)) throw new Error("当前工作目录已变更");
    return status;
  });
  // P1-4: safely verify registered Git dir, restore canonical gitdir: pointer, unfreeze, and log audit entry.
  ipcMain.handle("workbench:lifecycle-repair-worktree", async (event, workspaceId) => {
    try {
      const record = recordForEvent(event);
      const cwd = record.config.cwd;
      const scope = await scopedLifecycleWorktrees(record);
      if (!scope.some((item) => item.workspaceId === workspaceId)) {
        return { ok: false, error: "工作树不属于当前项目" };
      }
      const workbench = getWorkbench();
      const result = await withNativeWorktreeLeases([workspaceId], async () => {
        if (!pathsEqual(cwd, record.config.cwd)) throw new Error("当前工作目录已变更");
        return workbench.workspace.lifecycle.repairWorktree({ workspaceId });
      });
      try {
        appendDiagnosticLog("worktree-repair.log",
          `${new Date().toISOString()} repair workspaceId=${workspaceId} previousReason=${result.previousReason ?? "unknown"} auditId=${result.auditId ?? ""}\n`);
      } catch {
        // Audit entry is already persisted in worktree_audit.
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle("workbench:lifecycle-open-review", async (event, input) => {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some((key) => key !== "mergeId" && key !== "path")) throw new Error("合并审阅参数无效");
    const record = recordForEvent(event);
    const cwd = record.config.cwd;
    const workbench = getWorkbench();
    const scope = await scopedLifecycleWorktrees(record);
    const service = workbench.workspace.lifecycle;
    const known = await service.lookupMerge({ mergeId: input.mergeId });
    if (!scope.some((item) => item.workspaceId === known.workspaceId)) throw new Error("合并审阅不属于当前项目");
    const receipt = await service.mergeStatus({ mergeId: known.mergeId });
    if (!["preparing", "conflicts", "ready"].includes(receipt.phase)) throw new Error("合并审阅已经结束");
    let filePath;
    if (input.path !== undefined) {
      const target = await inspectWorkspacePath(receipt.cwd, input.path, "file");
      if (target.info?.isFile()) filePath = target.relative;
    }
    workbench.assertOpen(record);
    if (!pathsEqual(cwd, record.config.cwd) || workbench.hasWorkspaceMutation(receipt.cwd)) throw new Error("合并审阅目录正在改变");
    createWindow({ ...record.config, cwd: receipt.cwd, sessionPath: undefined, freshSession: true,
      initialWorkbenchReview: filePath ? { tab: "files", path: filePath } : { tab: receipt.phase === "ready" ? "files" : "changes" } });
    return true;
  });
  ipcMain.handle("workbench:lifecycle-open-recovery", async (event, workspaceId) => {
    const record = recordForEvent(event);
    const cwd = record.config.cwd;
    const workbench = getWorkbench();
    const scope = await scopedLifecycleWorktrees(record);
    if (!scope.some((item) => item.workspaceId === workspaceId)) throw new Error("恢复工作树不属于当前项目");
    const checkout = await workbench.worktreeStatus(workspaceId);
    workbench.assertOpen(record);
    if (!pathsEqual(cwd, record.config.cwd) || !checkout.exists || !checkout.registered || !checkout.branchMatches ||
      workbench.hasWorkspaceMutation(checkout.cwd) || getMissionIpc().usesWorktree(workspaceId)) throw new Error("恢复工作树正在改变或使用中");
    createWindow({ ...record.config, cwd: checkout.cwd, sessionPath: undefined, freshSession: true, initialWorkbenchReview: { tab: "changes" } });
    return true;
  });
  ipcMain.handle("workbench:checkpoints", (event) => getWorkbench().listCheckpoints(recordForEvent(event)));
  ipcMain.handle("workbench:checkpoint-preview", (event, id) => getWorkbench().previewCheckpoint(recordForEvent(event), id));
  ipcMain.handle("workbench:checkpoint-restore", (event, input) => getWorkbench().restoreCheckpoint(recordForEvent(event), input));
  ipcMain.handle("workbench:checkpoint-summary", (event, id) => getWorkbench().summarizeCheckpoint(recordForEvent(event), id));
  ipcMain.handle("workbench:checkpoint-summary-cancel", (event) => getWorkbench().cancelCheckpointSummary(recordForEvent(event)));

  return {
    withLifecycleMutation,
    scopedLifecycleWorktrees,
    openWorkbenchTask,
  };
}

module.exports = { registerWorkbenchIpc };
