"use strict";

function createDomainWiring({
  app,
  BaseWindow,
  WebContentsView,
  dialog,
  ipcMain,
  nativeImage,
  safeStorage,
  fs,
  path,
  process,
  setTimeout,
  pathToFileURL,
  ROOT_DIR,
  MAIN_DIR,
  PI_AGENT_DIR,
  desktopWebCredentials,
  windows,
  artifactIdleQueue,
  pdfEvidence,
  isShuttingDown,
  recordForEvent,
  ensureBackend,
  getWorkbench,
  getWorkbenchRuntime,
  getModelRuntime,
  getPowerShellHost,
  getWorkspaceIndex,
  getEcosystemRuntime,
  getPluginHost,
  getWave2Domains,
  getSettingsRecovery,
  permissionModes,
  readAppSettings,
  writeAppSettings,
  readJson,
  appSettingsPath,
  workspaceStateDirectory,
  sessionDatabasePath,
  artifactDatabasePath,
  missionDatabasePath,
  workflowDatabasePath,
  rulesRuntimeOptions,
  resolveNodeRuntime,
  resolvePiCli,
  resolveContextExtension,
  resolveRulesExtension,
  resolveComposerExtension,
  resolveSkillRoleHost,
  resolveSideChatResource,
  resolveSandboxHelper,
  unpackedPath,
  configuredChildEnvironment,
  backgroundWorkerOptions,
  assertStableCodeScope,
  worktreeLifecycleDiagnostic,
  invalidateWorkbenchTasks,
  invalidateWorkbenchArtifacts,
  indexProjectSessions,
  overlapsWorkspace,
  withNativeWorktreeLeases,
  withNativeWorkspaceMutation,
  withLifecycleMutation,
  rememberRecordSession,
  restartBackend,
  getProfile,
  allowsContextReports,
  normalizeContextPolicy,
  normalizeContextTarget,
  normalizePermissionMode,
  workspaceToolsEnabled,
  isPathInside,
  pathsEqual,
  captureControlScope,
  controlScopeCurrent,
  registerReviewIpc,
  registerWorkspaceLifecycleIpc,
  registerWorktreeArchiveIpc,
  assertPreviewWindow,
  registerBrowserPreviewIpc,
  createDevServerDiscovery,
  registerDevServerDiscoveryIpc,
  createBrowserVerifier,
  createBrowserVerificationRole,
  registerBrowserVerificationRoleIpc,
  createBrowserVerificationApproval,
  createBrowserCheck,
  createWebToolsConfiguration,
  registerWebToolsSettingsIpc,
  createWebToolsDiagnosticApproval,
  createWebToolsService,
  createWebToolsNativeHost,
  createOperatorBroker,
  registerOperatorIpc,
  DocumentService,
  bindDocumentRecord,
  registerDocumentIpc,
  registerArtifactIpc,
  openNativeArtifactStore,
  resolveArtifactScope,
  createArtifactDelivery,
  registerSideChatIpc,
  SideChatService,
  createSideChatTransport,
  registerTerminalIpc,
  createTerminalService,
  registerWorkspaceIndexIpc,
  registerRulesIpc,
  rulesWorkspaceScope,
  bindDesktopSkillLibrary,
  createNativeAssistScope,
  bindDesktopComposerAssist,
  createMissionService,
  registerMissionIpc,
  createMissionNotifier,
  createDelegation,
  createCodeReviewRecordBinding,
  createCodeReviewRuntime,
  WorkflowService,
  registerWorkflowIpc,
  createWorkflowMissionAdapter,
  createWorkflowWorkspaceBridge,
  hasWorkflowAttempt,
  createGitPublishHost,
  AutomationService,
  registerAutomationIpc,
  createNativeAutomationRunner,
  registerSafetyIpc,
  installProjectEnvironmentDesktop,
}) {
  let operatorBroker;
  let disposeOperatorIpc;

  async function artifactBinding(record) {
    const workbench = getWorkbench();
    workbench.assertOpen(record);
    const life = workbench.life(record);
    const transition = record.backendRestartPromise || life.transition;
    if (transition) await transition;
    if (!workspaceToolsEnabled(record.config)) throw new Error("交付物仅用于完整 Agent 工作台");
    const backend = ensureBackend(record);
    const cwd = record.config.cwd;
    const state = await workbench.readState(record, backend);
    const scope = await resolveArtifactScope(artifactDatabasePath(), cwd, state?.sessionId);
    const assertBinding = () => {
      workbench.assertOpen(record);
      if (backend !== record.backend || !workspaceToolsEnabled(record.config) ||
        !pathsEqual(cwd, record.config.cwd) || life.session?.id !== scope.sessionId) {
        throw new Error("交付物所绑定的 Pi 会话已切换");
      }
    };
    assertBinding();
    if (record.backendRestartPromise || life.transition) throw new Error("交付物所绑定的 Pi 会话正在切换");
    return { scope, state, workbench, assertBinding, backend };
  }

  // r3-missions: the idle owning session receives feedback through the runtime's tracked prompt path.
  const dispatchArtifactSteering = createArtifactDelivery({
    async bind(record, target) {
      const { scope, state, workbench, assertBinding, backend } = await artifactBinding(record);
      if (state.sessionId !== target.sessionId) throw new Error("交付物所绑定的 Pi 会话已切换");
      return {
        ...scope,
        onEvent: (listener) => backend.onNativeEvent(listener),
        command: (payload, timeout) => {
          assertBinding();
          return backend.command(payload, timeout);
        },
        prompt: (message) => {
          assertBinding();
          return workbench.command(record, { type: "prompt", message, expectedSessionId: target.sessionId });
        },
      };
    },
  });

  function artifactSessionBusy(record, state) {
    const life = getWorkbench().life(record);
    return Boolean(state?.isStreaming || state?.pendingMessageCount > 0 || life.submitting || life.run || life.stop);
  }

  function lazyTurnReview() {
    let review;
    return () => review ??= require("../workspace/turn-review.cjs").createTurnReview({ checkpoints: getWorkbench().checkpoints });
  }

  const disposeReview = registerReviewIpc({
    ipcMain,
    recordForEvent,
    getDatabasePath: () => path.join(app.getPath("userData"), "workbench", "review-comments.sqlite"),
    assertReviewWindow(record) {
      getWorkbench().assertOpen(record);
      if (!workspaceToolsEnabled(record.config)) throw new Error("文件与变更审阅仅用于完整 Agent 工作台");
    },
    withMutation: (record, operation) => getWorkbench().replace(record, () =>
      getWorkbench().withWorkspaceMutation(record, () => withNativeWorkspaceMutation(record, operation))),
    beforeSave: (record, input, state) => getWorkbench().checkpointEditorSave(record, input, state),
    beforeDiscard: (record, input, state) => getWorkbench().checkpointEditorSave(record, input, state, "discard"),
    // "This turn" Diff scope over the session's prompt and turn-end checkpoints.
    turnReview: { scope: (record) => getWorkbench().turnReviewScope(record), service: lazyTurnReview() },
  });

  // ---- Workflow Integrate stage (electron/workflows/integration.cjs) ----
  function workflowIntegration() {
    return {
      service: require("../workflows/integration.cjs").createWorkflowIntegration({ stateDirectory: workspaceStateDirectory() }),
      status: (workspaceId) => getWorkbench().workspace.status({ workspaceId }),
      // The project changes only between runs, under the workspace mutation
      // fences, and after a Rewind checkpoint of the project as it was.
      projectWrite: (record, label, operation) => getWorkbench().replace(record, () => getWorkbench().withWorkspaceMutation(record, () =>
        withNativeWorkspaceMutation(record, async () => {
          const state = record.backend ? await record.backend.command({ type: "get_state" }, 15_000) : null;
          if (state?.isStreaming || state?.isCompacting || state?.pendingMessageCount > 0) throw new Error("workflow_integration_project_busy");
          if (state?.sessionId) await getWorkbench().checkpointProject(record, state, label);
          return operation();
        }))),
    };
  }

  const disposeWorkspaceLifecycle = registerWorkspaceLifecycleIpc({
    ipcMain,
    recordForEvent,
    getService: () => getWorkbench().workspace.lifecycle,
    withMutation: withLifecycleMutation,
    createManagedSession: (record, input) => getWorkbench().createManagedSession(record, input),
  });

  const worktreeArchiveIpc = registerWorktreeArchiveIpc({
    ipcMain, recordForEvent, getWorkbench, withNativeWorktreeLeases,
    missionUses: (id) => missionIpc.usesWorktree(id),
    readBackgroundLease(id) {
      const mission = missionIpc.readWorktreeLease(id);
      const automation = automationIpc.readWorktreeLease(id);
      return mission === undefined || automation === undefined ? undefined : mission || automation;
    },
    terminalUses: (id) => terminalIpc.usesWorktree(id),
    notify: () => {
      for (const record of windows.values()) {
        if (!record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config)) {
          record.window.webContents.send("workbench:archive-changed");
        }
      }
    },
    warn: worktreeLifecycleDiagnostic,
  });

  const disposeBrowserPreview = registerBrowserPreviewIpc({
    ipcMain, recordForEvent, getStateDirectory: workspaceStateDirectory,
    getArtifactScope: async (record) => (await artifactBinding(record)).scope,
    isCurrentSession: (record, sessionId) => getWorkbenchRuntime()?.life(record).session?.id === sessionId,
  });

  function desktopControlGeneration(record) { return getWorkbench().life(record).scopeGeneration; }

  async function desktopEvidenceScope(record) {
    assertStableCodeScope(record, "workbench_control_scope_unavailable");
    return (await artifactBinding(record)).scope;
  }

  const devDiscoveryIpc = registerDevServerDiscoveryIpc({
    ipcMain, recordForEvent,
    scopeForRecord: async (record) => { assertPreviewWindow(record); return desktopEvidenceScope(record); },
    scopeGenerationForRecord: desktopControlGeneration,
    service: createDevServerDiscovery(),
  });

  function canAccessOperator(record) {
    const backend = record?.backend;
    return Boolean(operatorBroker && backend?.child && backend.operatorBinding && !isShuttingDown() && !record.closed &&
      !record.window.isDestroyed() && workspaceToolsEnabled(record.config) && !record.backendRestartPromise &&
      !getWorkbench().life(record).transition);
  }

  async function captureOperatorScope(record, expectedBackend = record?.backend) {
    if (!canAccessOperator(record) || record.backend !== expectedBackend) throw new Error("operator_scope_unavailable");
    const child = expectedBackend.child;
    const capture = await captureControlScope(record, desktopEvidenceScope, desktopControlGeneration);
    if (!canAccessOperator(record) || capture.backend !== expectedBackend || expectedBackend.child !== child) {
      throw new Error("operator_scope_unavailable");
    }
    return {
      capture, child,
      scope: { sessionId: capture.scope.sessionId, taskId: capture.scope.taskId ?? null, cwd: capture.scope.root },
    };
  }

  function bindBackendOperator(record, backend) {
    if (!operatorBroker || !workspaceToolsEnabled(backend.config)) return undefined;
    return operatorBroker.bind({
      async resolveScope() {
        const life = getWorkbench().life(record);
        if (life.stop) throw new Error("operator_scope_unavailable");
        const { scope } = await captureOperatorScope(record, backend);
        if (life.stop) throw new Error("operator_scope_unavailable");
        return scope;
      },
    });
  }

  function fenceBackendOperator(record, cause) {
    try { record.backend?.operatorBinding?.fence(cause); }
    catch { process.stderr.write("Operator question fence unavailable.\n"); }
  }

  function cancelBackendOperator(record, cause) {
    try { record.backend?.operatorBinding?.cancel(cause); }
    catch { process.stderr.write("Operator question settlement unavailable.\n"); }
  }

  function notifyOperatorChanged({ type, scope }) {
    const runtime = getWorkbenchRuntime();
    if (!runtime) return;
    for (const record of windows.values()) {
      if (!canAccessOperator(record)) {
        if (type !== "question-closed" || record.closed || record.window.isDestroyed() ||
          runtime.life(record).session?.id !== scope.sessionId) continue;
        record.window.webContents.send("operator:changed");
        void Promise.resolve(record.backendRestartPromise).catch(() => undefined).then(() => {
          if (!record.closed && !record.window.isDestroyed()) record.window.webContents.send("operator:changed");
        });
        continue;
      }
      void captureOperatorScope(record).then(({ scope: current }) => {
        if (canAccessOperator(record) && current.sessionId === scope.sessionId && current.taskId === (scope.taskId ?? null) &&
          pathsEqual(current.cwd, scope.cwd) && current.sessionId === runtime.life(record).session?.id) {
          record.window.webContents.send("operator:changed");
        }
      }).catch(() => undefined);
    }
  }

  ipcMain.handle("operator:available", async (event) => {
    try {
      const record = recordForEvent(event);
      const { capture, child } = await captureOperatorScope(record);
      const { backend } = capture;
      return (await backend.nativeWorkbenchExtensions()).operator && backend.child === child && canAccessOperator(record) &&
        await controlScopeCurrent(capture, desktopEvidenceScope, desktopControlGeneration);
    } catch { return false; }
  });

  ipcMain.handle("operator:interview", async (event, message) => {
    const args = typeof message === "string" && /^\/grill-me(?:[ \t]+([^\r\n]*))?$/i.exec(message.trim());
    const topic = args?.[1]?.trim() ?? "";
    if (!args || topic.length > 480 || /[\u0000-\u001f\u007f]/.test(topic)) throw new Error("operator_interview_invalid");
    const record = recordForEvent(event);
    if (record.operatorInterview) throw new Error("operator_interview_pending");
    const life = getWorkbench().life(record);
    const runGeneration = life.generation;
    const request = Symbol("operator interview");
    record.operatorInterview = request;
    try {
      const { capture, child } = await captureOperatorScope(record);
      const { backend } = capture;
      const assertCurrent = () => {
        if (!canAccessOperator(record) || record.backend !== backend || backend.child !== child || life.stop ||
          life.generation !== runGeneration || life.scopeGeneration !== capture.generation || life.submitting ||
          record.operatorInterview !== request) throw new Error("operator_scope_unavailable");
      };
      const capabilities = await backend.nativeWorkbenchExtensions();
      const state = await getWorkbench().readState(record, backend);
      if (!capabilities.operator || !state || state.isStreaming || state.isCompacting || state.pendingMessageCount > 0 ||
          !await controlScopeCurrent(capture, desktopEvidenceScope, desktopControlGeneration)) throw new Error("operator_scope_unavailable");
      assertCurrent();
      return await backend.command({ type: "prompt", message: topic ? `/grill-me ${topic}` : "/grill-me" }, 150_000, assertCurrent);
    } finally {
      if (record.operatorInterview === request) record.operatorInterview = undefined;
    }
  });

  async function startOperatorBroker() {
    let broker;
    try {
      broker = createOperatorBroker({ stateDir: path.join(app.getPath("userData"), "workbench", "operator"), notify: notifyOperatorChanged });
      await broker.start();
      if (isShuttingDown()) {
        await broker.dispose();
        return;
      }
      disposeOperatorIpc = registerOperatorIpc({
        ipcMain, broker, recordForEvent, canAccess: canAccessOperator,
        scopeForRecord: async (record) => captureOperatorScope(record),
        assertCurrent: async (record, initial) => {
          const now = await captureOperatorScope(record);
          return now.capture.backend === initial.capture.backend && now.child === initial.child &&
            now.capture.generation === initial.capture.generation && now.capture.key === initial.capture.key;
        },
      });
      operatorBroker = broker;
    } catch {
      await broker?.dispose().catch(() => undefined);
      process.stderr.write("Operator integration unavailable.\n");
    }
  }

  function activeWebScope({ root, sessionId }) {
    const runtime = getWorkbenchRuntime();
    if (isShuttingDown() || !runtime) return false;
    return [...windows.values()].some((record) => {
      const life = runtime.life(record);
      return !record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config) && record.backend &&
        !record.backendRestartPromise && !life.transition && life.session?.id === sessionId && pathsEqual(record.config.cwd, root);
    });
  }

  const webConfiguration = createWebToolsConfiguration({
    stateDirectory: path.join(app.getPath("userData"), "workbench", "web-evidence"),
    assertScope: activeWebScope, safeStorage,
  });
  const webService = createWebToolsService({
    assertScope: activeWebScope, readPolicy: webConfiguration.readPolicy, readCredential: webConfiguration.readCredential,
  });
  const webNative = createWebToolsNativeHost(webService);
  const webSettingsIpc = registerWebToolsSettingsIpc({
    ipcMain, recordForEvent, scopeForRecord: desktopEvidenceScope, scopeGenerationForRecord: desktopControlGeneration,
    configuration: webConfiguration, service: webService, approve: createWebToolsDiagnosticApproval(dialog),
    credentialAliases: desktopWebCredentials.aliases,
    readDesktopCredential: desktopWebCredentials.read,
  });

  function bindBackendWeb(record, backend) {
    const allowed = () => workspaceToolsEnabled(backend.config) && normalizePermissionMode(backend.config.permissionMode) !== "plan";
    if (!workspaceToolsEnabled(backend.config)) return;
    return webNative.bindForeground({
      cwd: backend.config.cwd,
      async resolveScope() {
        if (record.backend !== backend || !allowed()) return;
        const binding = await captureControlScope(record, desktopEvidenceScope, desktopControlGeneration);
        if (binding.backend !== backend) return;
        return {
          scope: binding.scope,
          async isCurrent() {
            return allowed() && await controlScopeCurrent(binding, desktopEvidenceScope, desktopControlGeneration);
          },
        };
      },
    });
  }

  const browserVerificationIpc = registerBrowserVerificationRoleIpc({
    ipcMain, recordForEvent, scopeForRecord: desktopEvidenceScope, scopeGenerationForRecord: desktopControlGeneration,
    canRun: (record) => normalizePermissionMode(record.config.permissionMode) !== "plan",
    async modelsForScope() {
      const module = unpackedPath(path.join(MAIN_DIR, "browser-verifier", "model-choices.mjs"));
      const { configuredBrowserModels } = await import(pathToFileURL(module).href);
      return configuredBrowserModels(await getModelRuntime(), path.join(path.dirname(resolvePiCli()), "index.js"));
    },
    createVerifier: (binding) => createBrowserVerifier({ ...binding, BaseWindow, WebContentsView, nativeImage, stateDirectory: workspaceStateDirectory() }),
    createRole: (binding) => createBrowserVerificationRole({
      ...binding, resolveNodeRuntime, resolvePiCli,
      resolveRoleHost: () => unpackedPath(path.join(MAIN_DIR, "browser-verifier", "role-host.mjs")),
      resolveVerificationExtension: () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "browser-verification.ts")),
      agentDirectory: () => PI_AGENT_DIR,
      childEnvironment: () => Object.fromEntries(Object.entries(configuredChildEnvironment()).filter(([name]) =>
        !/^BEICHEN_(?:WORKBENCH|ARTIFACT|DOCUMENT|WEB_TOOLS)_/i.test(name))),
      async resolveConfiguredModel(_scope, selection) {
        return (await getModelRuntime()).getAvailableSnapshot().find(({ provider, id }) =>
          provider === selection.provider && id === selection.modelId);
      },
    }),
    showApproval: createBrowserVerificationApproval(dialog),
  });

  function authorizeDocumentRecord(record) { assertStableCodeScope(record, "document_scope_unavailable"); }
  const disposeDocuments = registerDocumentIpc({
    ipcMain, dialog, recordForEvent, createService: () => new DocumentService(),
    authorizeRecord: authorizeDocumentRecord,
    bindRecord: (record) => bindDocumentRecord({ record, workbench: getWorkbench(), backend: ensureBackend(record), authorizeRecord: authorizeDocumentRecord }),
    prepareResult: pdfEvidence.issue,
  });

  const disposeArtifacts = registerArtifactIpc({
    ipcMain,
    recordForEvent,
    scopeForRecord: async (record) => (await artifactBinding(record)).scope,
    createStore: () => openNativeArtifactStore(artifactDatabasePath(), workspaceStateDirectory()),
    authorizeDelivery: async (record, target) => {
      const { scope, state } = await artifactBinding(record);
      if (state.sessionId !== target.sessionId || !pathsEqual(scope.root, target.root) ||
        scope.taskId !== target.taskId) throw new Error("交付物所绑定的 Pi 会话已切换");
      if (state.isCompacting) throw new Error("Pi 正在压缩上下文，请稍后再发送反馈");
      return { busy: artifactSessionBusy(record, state) };
    },
    dispatchSteering: dispatchArtifactSteering,
    idleQueue: artifactIdleQueue,
    notify: invalidateWorkbenchArtifacts,
  });

  const sideChatIpc = registerSideChatIpc({
    ipcMain,
    recordForEvent,
    createService: () => new SideChatService({
      modelRouter: { resolveRoute: (purpose, fallback) => getWave2Domains() ? getWave2Domains().modelRouter.resolveRoute(purpose, fallback) : fallback },
      openTransport: createSideChatTransport({
        resolveNodeRuntime,
        resolvePiCli,
        resolveHost: () => resolveSideChatResource("side-chat-host.mjs"),
        resolveScopeExtension: () => resolveSideChatResource("side-chat-scope.ts"),
        resolveContextExtension,
        agentDirectory: () => PI_AGENT_DIR,
        settingsForRecord: () => readJson(path.join(PI_AGENT_DIR, "settings.json"), {}),
        childEnvironment: (record) => ({
          ...configuredChildEnvironment(),
          BEICHEN_CONTEXT_MODE: getProfile(record.config.profile).contextMode,
          BEICHEN_CONTEXT_POLICY: normalizeContextPolicy(record.config.contextPolicy),
          BEICHEN_CONTEXT_TARGET_TOKENS: String(normalizeContextTarget(record.config.contextTargetTokens)),
        }),
      }),
      async parentForRecord(record) {
        const workbench = getWorkbench();
        workbench.assertOpen(record);
        const transition = record.backendRestartPromise || workbench.life(record).transition;
        if (transition) await transition;
        const backend = ensureBackend(record);
        const config = { ...record.config };
        return {
          backend, cwd: config.cwd,
          stillCurrent: () =>
            !isShuttingDown() && !record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config) &&
            backend === record.backend && pathsEqual(config.cwd, record.config.cwd) &&
            config.provider === record.config.provider && config.modelId === record.config.modelId && config.thinkingLevel === record.config.thinkingLevel &&
            !record.backendRestartPromise && !workbench.life(record).transition && !workbench.hasWorkspaceMutation(config.cwd),
        };
      },
      sendEvent(record, event) {
        if (!record.closed && !record.window.isDestroyed()) record.window.webContents.send("side-chat:event", event);
      },
    }),
  });

  function closeSideChatForRecord(record) {
    void sideChatIpc.closeForRecord(record)?.catch(() => undefined);
  }

  const terminalIpc = registerTerminalIpc({
    ipcMain,
    recordForEvent,
    getService: () => createTerminalService({
      stateDir: workspaceStateDirectory(),
      sessionDatabase: sessionDatabasePath(),
      helperPath: resolveSandboxHelper(),
      onReleased: () => worktreeArchiveIpc.wake(),
      notify(event) {
        const scope = event.type === "output" ? event : event.tab;
        for (const record of windows.values()) {
          if (!record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config) &&
            scope.sessionId === getWorkbenchRuntime()?.life(record).session?.id && pathsEqual(scope.sessionCwd, record.config.cwd)) {
            record.window.webContents.send("workbench:terminal-event", event);
          }
        }
      },
    }),
    async scopeForRecord(record) {
      const workbench = getWorkbench();
      const cwd = record.config.cwd;
      const backend = ensureBackend(record);
      const state = await workbench.readState(record, backend);
      workbench.assertOpen(record);
      if (!state?.sessionId || backend !== record.backend || record.backendRestartPromise || !pathsEqual(cwd, record.config.cwd)) {
        throw new Error("所绑定的终端会话已变更");
      }
      return { sessionId: state.sessionId, cwd };
    },
    withOpen(record, scope, operation) {
      const workbench = getWorkbench();
      return workbench.replace(record, () => workbench.withWorkspaceMutation(record, async () => {
        const state = await workbench.idleState(record);
        const workspaceId = workbench.store.session(scope.sessionId).workspaceId;
        if (state?.sessionId !== scope.sessionId) throw new Error("所绑定的终端会话已变更");
        if (workspaceId && (missionIpc.usesWorktree(workspaceId) || workbench.removingWorktrees.has(workspaceId))) {
          throw new Error("此工作树仍由计划任务使用或正在清理");
        }
        return operation();
      }));
    },
  });

  // P0-4: 1-click worktree binding for the integrated terminal (Contract A).
  ipcMain.handle("workbench:terminal-bind-worktree", async (event) => {
    if (isShuttingDown()) return { ok: false, error: "应用正在退出" };
    let record;
    try {
      record = recordForEvent(event);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!workspaceToolsEnabled(record.config)) {
      return { ok: false, error: "集成终端需要完整 Agent 工作台" };
    }
    try {
      const workbench = getWorkbench();
      const previousCwd = record.config.cwd;
      const backend = ensureBackend(record);
      const state = await workbench.readState(record, backend);
      workbench.assertOpen(record);
      if (state?.sessionId) {
        const existingWorkspaceId = workbench.store.session(state.sessionId)?.workspaceId;
        if (existingWorkspaceId) {
          const checkout = await workbench.worktreeStatus(existingWorkspaceId).catch(() => undefined);
          if (checkout?.exists && checkout.registered && checkout.branchMatches && checkout.phase === "active" && !checkout.locked && !checkout.frozen) {
            return { ok: true, workspaceId: existingWorkspaceId, sessionId: state.sessionId };
          }
        }
      }
      const created = await workbench.createManagedSession(record, { title: "Terminal Worktree" });
      if (created?.cancelled) return { ok: false, error: "工作树会话切换已取消" };
      if (created?.openedInNewWindow) return { ok: false, error: "当前任务仍在运行，请在新窗口或等待任务结束后打开终端" };
      const sessionId = created?.session?.id;
      const workspaceId = created?.session?.workspaceId || (sessionId ? workbench.store.session(sessionId)?.workspaceId : undefined);
      if (!sessionId || !workspaceId) return { ok: false, error: "无法绑定受管工作树会话" };
      rememberRecordSession(record, record.backend, [previousCwd]);
      return { ok: true, workspaceId, sessionId };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  const disposeWorkspaceIndex = registerWorkspaceIndexIpc({
    ipcMain,
    recordForEvent,
    sessionReferences: indexProjectSessions,
    currentSession: (record) => getWorkbenchRuntime()?.life(record).session?.id,
    createIndex: getWorkspaceIndex,
  });

  const rulesIpc = registerRulesIpc({
    ipcMain, recordForEvent, getOptions: rulesRuntimeOptions,
    async scopeForRecord(record) {
      const workbench = getWorkbench();
      const cwd = record.config.cwd;
      const backend = ensureBackend(record);
      const [state, { getWorkbenchRuleBytes }] = await Promise.all([
        workbench.readState(record, backend), import(pathToFileURL(resolveRulesExtension()).href),
      ]);
      if (record.backend !== backend || record.backendRestartPromise || !pathsEqual(cwd, record.config.cwd)) {
        throw new Error("规则会话已变更");
      }
      return {
        cwd, sessionId: state?.sessionId,
        maxContextBytes: getWorkbenchRuleBytes(
          allowsContextReports(record.config) ? normalizeContextPolicy(record.config.contextPolicy) : "off",
          String(normalizeContextTarget(record.config.contextTargetTokens)), state?.model,
        ),
      };
    },
    runMutation(record, operation) {
      return getWorkbench().replace(record, operation);
    },
  });

  function canUseAssistScope(record) {
    return Boolean(!isShuttingDown() && record && !record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config) &&
      record.backend && !record.backendRestartPromise && !getWorkbenchRuntime()?.life(record).transition);
  }
  const nativeAssistScope = createNativeAssistScope({
    capture: (record) => captureControlScope(record, desktopEvidenceScope, desktopControlGeneration),
    stillCurrent: ({ record, backend, cwd, generation }) => canUseAssistScope(record) && record.backend === backend &&
      pathsEqual(record.config.cwd, cwd) && desktopControlGeneration(record) === generation,
    projectRoot: async (cwd) => (await rulesWorkspaceScope({ cwd })).root,
    readState: (record, backend) => getWorkbench().readState(record, backend),
  });
  const skillLibraryIpc = bindDesktopSkillLibrary({
    ipcMain, dialog, recordForEvent, canAccess: canUseAssistScope,
    scopeForRecord: (record) => nativeAssistScope.skill(record),
    readNativeState: (record) => nativeAssistScope.nativeState(record),
    stateDir: path.join(app.getPath("userData"), "workbench", "skills"),
    getEcosystemStore: () => getEcosystemRuntime()?.store,
    locale: () => /^zh/i.test(app.getLocale()) ? "zh" : "en",
    role: {
      resolveNodeRuntime,
      resolvePiBundle: () => path.join(path.dirname(resolvePiCli()), "index.js"),
      resolveRoleHost: resolveSkillRoleHost,
      agentDirectory: () => PI_AGENT_DIR,
      childEnvironment: () => configuredChildEnvironment(),
    },
  });
  const composerAssist = bindDesktopComposerAssist({
    ipcMain, recordForEvent, canAccess: canUseAssistScope,
    stateDir: path.join(app.getPath("userData"), "workbench", "composer-assist"),
    resolveScope: (record) => nativeAssistScope.composer(record, async (backend) =>
      backend.config.composerSuggestions === true && Boolean(backend.composerAssist) && await composerAssist.verified(backend)),
    readTimeline: (record, scope) => nativeAssistScope.timeline(record, scope),
    notify(record) {
      if (!record.closed && !record.window.isDestroyed()) record.window.webContents.send("composer-assist:changed");
    },
    extensionPath: resolveComposerExtension, samePath: pathsEqual,
  });

  function bindBackendComposer(backend) {
    if (!workspaceToolsEnabled(backend.config)) return undefined;
    return { environment: composerAssist.environment(backend.config) };
  }

  function revokeAssistScope(record, cause = "scope") {
    try {
      if (cause === "stop") skillLibraryIpc.cancelRole(record);
      else skillLibraryIpc.cancelRecord(record);
    } catch { process.stderr.write("Skill role settlement unavailable.\n"); }
    try { composerAssist.invalidate(record); } catch { process.stderr.write("Composer assist settlement unavailable.\n"); }
  }

  function canUseWorkflowCheckout({ checkoutRoot, workspaceId, missionId }) {
    try {
      if (isShuttingDown() || !path.isAbsolute(checkoutRoot ?? "") || typeof workspaceId !== "string") return false;
      const workbench = getWorkbench();
      return !workbench.hasWindowInWorkspace(checkoutRoot) && !workbench.hasWorkspaceMutation(checkoutRoot) &&
        !workbench.removingWorktrees.has(workspaceId) && !terminalIpc.usesWorktree(workspaceId) &&
        missionIpc.readWorktreeLease(workspaceId, missionId) === false && automationIpc.readWorktreeLease(workspaceId) === false;
    } catch {
      return false;
    }
  }

  async function verifyWorkflowCheckout(scope) {
    if (!canUseWorkflowCheckout(scope) || (process.platform === "win32" && process.arch === "x64" && !fs.existsSync(resolveSandboxHelper()))) {
      throw new Error("workflow_checkout_authority_unavailable");
    }
    const { workspaceId } = scope;
    const archived = await getWorkbench().workspace.lifecycle.listWorktreeArchives({ workspaceId });
    if (archived.length) throw new Error("workflow_resume_checkout_unavailable");
    await withNativeWorktreeLeases([workspaceId], () => {
      if (!canUseWorkflowCheckout(scope)) throw new Error("workflow_checkout_authority_unavailable");
    });
  }

  function lazyArtifactReader() {
    let store;
    const open = () => store ??= openNativeArtifactStore(artifactDatabasePath(), workspaceStateDirectory());
    return {
      list: (scope) => open().list(scope),
      read: (scope, id, revision) => open().read(scope, id, revision),
      confirm: (scope, input) => open().confirmDelivery(scope, input),
      close: () => { store?.close(); store = undefined; },
    };
  }

  function notifyWorkflowsChanged(cwd) {
    if (isShuttingDown()) return;
    for (const record of windows.values()) {
      if (!record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config) && (!cwd || pathsEqual(cwd, record.config.cwd))) {
        record.window.webContents.send("workflow:changed");
      }
    }
  }

  const missionNotifier = createMissionNotifier({
    prefs: () => readJson(appSettingsPath(), {}).notifications,
    windowFor: (cwd) => [...windows.values()].find((record) => !record.closed && record.window && !record.window.isDestroyed() &&
      workspaceToolsEnabled(record.config) && pathsEqual(record.config.cwd, cwd))?.window,
    locale: async (win) => win && !win.isDestroyed()
      ? (String(await win.webContents.executeJavaScript("document.documentElement.lang")).startsWith("zh") ? "zh" : "en") : "zh",
  });
  let missionNotifyTimer;
  function scheduleMissionNotifications() {
    if (missionNotifyTimer || isShuttingDown()) return;
    missionNotifyTimer = setTimeout(() => {
      missionNotifyTimer = undefined;
      try { missionNotifier.observe(missionIpc.snapshot()); } catch { /* Notifications never affect a Mission. */ }
    }, 80);
  }

  function notifyMissionChanged() {
    invalidateWorkbenchTasks();
    notifyWorkflowsChanged();
    worktreeArchiveIpc.wake();
    scheduleMissionNotifications();
  }

  const missionIpc = registerMissionIpc({
    ipcMain,
    recordForEvent,
    isWorkflowAttempt: (id) => hasWorkflowAttempt(workflowDatabasePath(), id) || codeReviewRuntime.ownsMission(id),
    createService: () => createMissionService({
      databasePath: missionDatabasePath(),
      workspace: createWorkflowWorkspaceBridge({
        workspace: getWorkbench().workspace,
        databasePath: workflowDatabasePath(),
        async isCheckoutBusy(scope) {
          try { await verifyWorkflowCheckout(scope); return false; }
          catch { return true; }
        },
      }),
      workflowAccess: {
        ownsAttempt: (id) => hasWorkflowAttempt(workflowDatabasePath(), id),
        canUse: canUseWorkflowCheckout, verify: verifyWorkflowCheckout,
      },
      readSelectedState: (record) => getWorkbench().readState(record),
      resolveConfiguredModel: async (_record, selection) => (await getModelRuntime()).getModel(selection.provider, selection.modelId),
      notify: notifyMissionChanged,
      isShuttingDown,
      isWorkspaceBusy: (cwd) => getWorkbench().hasWorkspaceMutation(cwd),
      worker: {
        ...backgroundWorkerOptions(), workerExtras: (task) => codeReviewRuntime.workerExtras(task),
        resolveRulesExtension, rulesStateDirectory: () => rulesRuntimeOptions().stateDir,
      },
      settingsPath: path.join(app.getPath("userData"), "workbench", "mission-scheduler.json"),
      artifacts: lazyArtifactReader(),
    }),
  });

  const delegation = createDelegation({
    extensionPath: unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "delegate-tasks.ts")),
    missions: () => missionIpc.service(),
    isStopping: (record) => Boolean(getWorkbench().life(record)?.stop),
    scopeOf: async (record, backend) => ({ sessionId: (await getWorkbench().readState(record, backend))?.sessionId, cwd: record.config.cwd }),
  });

  const browserCheckDiscovery = createDevServerDiscovery();
  async function browserCheckCurrent(record, backend, scope) {
    if (isShuttingDown() || record.closed || record.window?.isDestroyed?.() || record.backend !== backend ||
      !workspaceToolsEnabled(record.config) || record.backendRestartPromise) return false;
    const life = getWorkbench().life(record);
    if (life.stop || life.transition || life.session?.id !== scope?.sessionId) return false;
    const actual = await fs.promises.realpath(record.config.cwd).catch(() => undefined);
    return Boolean(actual && scope?.root && pathsEqual(actual, scope.root) && record.backend === backend && !getWorkbench().life(record).stop);
  }
  const browserCheck = createBrowserCheck({
    extensionPath: unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "browser-check.ts")),
    createVerifier: (binding) => createBrowserVerifier({ ...binding, BaseWindow, WebContentsView, nativeImage, stateDirectory: workspaceStateDirectory() }),
    async scopeOf(record, backend) {
      if (record.backend !== backend) throw new Error("browser_check_scope_unavailable");
      return (await artifactBinding(record)).scope;
    },
    isCurrent: browserCheckCurrent,
    readOnly: (record) => normalizePermissionMode(record.config.permissionMode) === "plan",
    discover: (record, scope, signal) => browserCheckDiscovery.discover(scope, {
      signal,
      scopeCurrent: () => browserCheckCurrent(record, record.backend, scope),
    }),
    async approveOrigin(record, { origin, startPath }, signal) {
      const window = record.window;
      if (!window || window.isDestroyed()) return false;
      const zh = String(await window.webContents.executeJavaScript("document.documentElement.lang").catch(() => "zh")).startsWith("zh");
      const choice = await dialog.showMessageBox(window, {
        type: "question", title: zh ? "浏览器检查" : "Browser check",
        message: zh ? "允许 Agent 在隔离浏览器中打开并检查此本机地址？" : "Allow the agent to open and check this local address in an isolated browser?",
        detail: origin + startPath + "\n" + (zh ? "本次会话内对此地址有效。" : "Applies to this address for this session."),
        buttons: zh ? ["取消", "允许"] : ["Cancel", "Allow"], defaultId: 0, cancelId: 0, noLink: true, signal,
      });
      return choice.response === 1 && !signal.aborted;
    },
  });

  const codeReviewRuntime = createCodeReviewRuntime({
    ipcMain, recordForEvent, isEnabled: workspaceToolsEnabled, listWindows: () => windows.values(),
    scopeForRecord: createCodeReviewRecordBinding({ getWorkbench, ensureBackend, isEnabled: workspaceToolsEnabled, isShuttingDown }),
    databasePath: path.join(app.getPath("userData"), "workbench", "code-review.sqlite"),
    commentsDatabasePath: path.join(app.getPath("userData"), "workbench", "review-comments.sqlite"),
    stateDirectory: path.join(app.getPath("userData"), "workbench"),
    missionDatabasePath: missionDatabasePath(),
    getMissions: () => missionIpc.service(),
    resolveReviewExtension: () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "code-review-tools.ts")),
  });

  const disposeWorkflows = registerWorkflowIpc({
    ipcMain,
    recordForEvent: (event) => isShuttingDown() ? undefined : recordForEvent(event),
    createService: () => {
      const missions = createWorkflowMissionAdapter({
        databasePath: missionDatabasePath(), missions: missionIpc.service(),
        plannerArtifacts: true, resume: true,
        async verifyResume(layout) {
          for (const binding of layout.checkouts) {
            const state = await getWorkbench().workspace.status({ workspaceId: binding.workspaceId });
            if (!state.exists || !state.registered || !state.branchMatches || state.locked ||
                (!pathsEqual(state.cwd, binding.cwd) && !isPathInside(state.cwd, binding.cwd))) {
              throw new Error("workflow_resume_checkout_unavailable");
            }
            await verifyWorkflowCheckout({ ...binding, checkoutRoot: state.cwd });
          }
        },
      });
      let artifacts;
      try {
        artifacts = openNativeArtifactStore(artifactDatabasePath(), workspaceStateDirectory());
        return new WorkflowService({
          databasePath: workflowDatabasePath(), missionAdapter: missions, artifactStore: artifacts,
          ownsArtifactStore: true, scopeForRecord: async (record) => (await artifactBinding(record)).scope, notify: notifyWorkflowsChanged,
          verifyCiEvidence: (scope, origin) => gitPublishHost.verifyCiEvidence(scope, origin),
          resolveModel: async (selection) => (await getModelRuntime()).getModel(selection.provider, selection.modelId),
          integration: workflowIntegration(),
          readPolicy: (root) => require("../workflows/worker-policy.cjs").workerPolicy({ stateDir: rulesRuntimeOptions().stateDir, cwd: root }),
        });
      } catch (error) {
        artifacts?.close();
        void missions.close().catch(() => {});
        throw error;
      }
    },
  });

  async function gitPublishScope(record) {
    const workbench = getWorkbench();
    const life = workbench.life(record);
    const runGeneration = life.generation;
    if (life.stop) throw new Error("git_publish_stopped");
    const capture = await captureControlScope(record, desktopEvidenceScope, desktopControlGeneration);
    const { root, sessionId, taskId } = capture.scope;
    const assertCurrent = () => {
      if (isShuttingDown() || life.stop || life.generation !== runGeneration) throw new Error("git_publish_stopped");
      if (record.closed || record.window.isDestroyed() || !workspaceToolsEnabled(record.config) || record.backend !== capture.backend ||
        record.backendRestartPromise || life.transition || life.scopeGeneration !== capture.generation ||
        !pathsEqual(record.config.cwd, capture.cwd) || life.session?.id !== sessionId) throw new Error("git_publish_scope_unavailable");
    };
    assertCurrent();
    return { cwd: root, sessionId, ...(taskId ? { taskId } : {}), assertCurrent };
  }

  function withGitPublishMutation(record, operation) {
    const workbench = getWorkbench();
    const cwd = record.config.cwd;
    return workbench.withWorkspaceMutation(record, async () => {
      const checkouts = await workbench.workspace.list({ cwd }).catch(() => []);
      const ids = checkouts.filter((item) => overlapsWorkspace(item.cwd, cwd)).map((item) => item.workspaceId);
      const ensureAvailable = () => {
        workbench.assertOpen(record);
        if (!pathsEqual(cwd, record.config.cwd) || ids.some((id) => missionIpc.usesWorktree(id) || terminalIpc.usesWorktree(id) ||
          workbench.removingWorktrees.has(id))) throw new Error("git_publish_workspace_busy");
      };
      ensureAvailable();
      return withNativeWorkspaceMutation(record, () => { ensureAvailable(); return operation(); });
    });
  }

  function notifyGitPublishChanged(cwd, sessionId) {
    const runtime = getWorkbenchRuntime();
    if (isShuttingDown() || !runtime) return;
    for (const record of windows.values()) {
      if (record.closed || record.window.isDestroyed() || !workspaceToolsEnabled(record.config)) continue;
      if (runtime.life(record).session?.id === sessionId && pathsEqual(record.config.cwd, cwd)) {
        record.window.webContents.send("git-publish:changed");
      }
    }
  }

  const gitPublishHost = createGitPublishHost({
    ipcMain, safeStorage, getModelRuntime,
    stateDir: path.join(app.getPath("userData"), "workbench", "git-publish"),
    workspaceStateDir: workspaceStateDirectory(),
    protectedRoots: [app.getPath("userData"), PI_AGENT_DIR],
    getWorkflows: () => disposeWorkflows.service(),
    recordForEvent: (event) => isShuttingDown() ? undefined : windows.get(event.sender.id),
    scopeForRecord: gitPublishScope,
    withMutation: withGitPublishMutation,
    notify: notifyGitPublishChanged,
  });

  const automationIpc = registerAutomationIpc({
    ipcMain,
    recordForEvent,
    isShuttingDown,
    createService: () => {
      const workbench = getWorkbench();
      const runner = createNativeAutomationRunner({
        schedulerOptions: {
          databasePath: missionDatabasePath(), onChange: notifyMissionChanged, canDispatch: () => !isShuttingDown(),
        },
        worker: backgroundWorkerOptions(),
        workspace: workbench.workspace,
        resolveConfiguredModel: async ({ selection }) => (await getModelRuntime()).getModel(selection.provider, selection.modelId),
        isWorkspaceBusy: (cwd) => workbench.hasWorkspaceMutation(cwd),
      });
      try {
        return new AutomationService({
          databasePath: path.join(app.getPath("userData"), "workbench", "automations.sqlite"),
          runner, integration: workflowIntegration(),
          notify: () => {
            for (const record of windows.values()) {
              if (!record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config)) {
                record.window.webContents.send("automation:changed");
              }
            }
          },
        });
      } catch (error) {
        void runner.close();
        throw error;
      }
    },
  });

  registerSafetyIpc({
    ipcMain, recordForEvent, readSettings: readAppSettings, writeSettings: writeAppSettings,
    settingsHealth: getSettingsRecovery, windows: () => windows.values(),
    projectTrust: () => projectEnvironment.trust,
    permissionModes,
    sandboxTools: () => (process.platform === "win32" && process.arch === "x64" ? getPowerShellHost().sandboxToolchains() : undefined),
    onPermissionRules(rules) { for (const record of windows.values()) permissionModes().publishRules(record, rules); },
    notify() {
      for (const record of windows.values()) {
        if (!record.closed && !record.window.isDestroyed()) record.window.webContents.send("safety:changed");
      }
    },
  });

  const projectEnvironment = installProjectEnvironmentDesktop({
    ipcMain, dialog, safeStorage, recordForEvent,
    canAccess(record) {
      try { assertStableCodeScope(record, "project_environment_scope_unavailable"); return true; } catch { return false; }
    },
    scopeForRecord: desktopEvidenceScope, scopeGeneration: desktopControlGeneration,
    sessionMetadata: (sessionId) => getWorkbench().store.session(sessionId),
    permissionMode: (record) => normalizePermissionMode(record.config.permissionMode),
    getPowerShellHost, life: (record) => getWorkbench().life(record),
    nativePolicyVerified: (record) => ensureBackend(record).nativePermissionPolicyAvailable(),
    async readRunState(record) {
      const state = await getWorkbench().readState(record, ensureBackend(record));
      const profile = getProfile(record.config.profile);
      return { model: state?.model, thinkingLevel: state?.thinkingLevel, profile: profile.label };
    },
    paths: {
      appStateDir: path.join(app.getPath("userData"), "workbench"), workspaceStateDir: workspaceStateDirectory(),
      sessionDatabase: sessionDatabasePath(), sandboxHelper: resolveSandboxHelper(),
      approvalHelper: app.isPackaged ? path.join(process.resourcesPath, "native", "beichen-approved-file.exe")
        : path.join(ROOT_DIR, "output", "native", "beichen-approved-file.exe"),
    },
    protectedRoots: [app.getPath("userData"), PI_AGENT_DIR],
    extensionPath: unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "outside-files.ts")),
    restartForTrust: (record) => restartBackend(record, {}),
    onTrustChanged: () => getPluginHost()?.refresh(),
  });

  async function revokeRecordDomains(record) {
    await browserVerificationIpc.revoke(record);
    webSettingsIpc.revoke(record);
    devDiscoveryIpc.revoke(record);
  }

  return {
    worktreeArchiveIpc,
    missionIpc,
    terminalIpc,
    automationIpc,
    rulesIpc,
    composerAssist,
    delegation,
    browserCheck,
    gitPublishHost,
    projectEnvironment,
    bindBackendWeb,
    bindBackendOperator,
    fenceBackendOperator,
    cancelBackendOperator,
    bindBackendComposer,
    closeSideChatForRecord,
    revokeAssistScope,
    revokeRecordDomains,
    startOperatorBroker,
    fenceSteps: [
      { name: "browser preview", run: () => disposeBrowserPreview() },
      { name: "dev discovery", run: () => devDiscoveryIpc.dispose() },
      { name: "rules", run: () => rulesIpc.dispose() },
      { name: "web settings", run: () => webSettingsIpc.dispose() },
      { name: "web native", run: () => webNative.dispose() },
      { name: "web service", run: () => webService.dispose() },
      { name: "web configuration", run: () => webConfiguration.dispose() },
      { name: "operator ipc", run: () => disposeOperatorIpc?.() },
      { name: "operator handlers", run: () => { ipcMain.removeHandler("operator:available"); ipcMain.removeHandler("operator:interview"); } },
    ],
    settleSteps: () => [
      { name: "workflows", run: () => disposeWorkflows().finally(() => missionIpc.dispose()) },
      { name: "automations", run: () => automationIpc.dispose() },
      { name: "side chat", run: () => sideChatIpc.dispose() },
      { name: "terminals", run: () => terminalIpc.dispose() },
      { name: "artifacts", run: () => disposeArtifacts() },
      { name: "workspace lifecycle", run: () => disposeWorkspaceLifecycle() },
      { name: "workspace index", run: () => disposeWorkspaceIndex() },
      { name: "documents", run: () => disposeDocuments() },
      { name: "browser verification", run: () => browserVerificationIpc.dispose() },
      { name: "browser check", run: () => browserCheck.dispose() },
      { name: "operator broker", run: () => operatorBroker?.dispose() },
      { name: "git publish", run: () => gitPublishHost.dispose() },
      { name: "skill library", run: () => skillLibraryIpc.dispose() },
      { name: "composer assist", run: () => composerAssist.dispose() },
      { name: "project environment", run: () => projectEnvironment.dispose() },
    ],
    releaseSteps: [
      { name: "worktree archive", run: () => worktreeArchiveIpc.dispose() },
      { name: "code review", run: () => codeReviewRuntime.dispose() },
      { name: "review", run: () => disposeReview() },
    ],
  };
}

module.exports = { createDomainWiring };
