"use strict";

const { getActivePrivacyGate, resolveModelTargetWithBaseUrl } = require("../local-compute/privacy-gate.cjs");

function createAuthAndModelsService({
  ipcMain,
  crypto,
  AbortController,
  AbortSignal,
  CUSTOM_PROVIDER_PREFIX,
  normalizeCustomApiInput,
  normalizeContextPolicy,
  normalizeContextTarget,
  permissionPreferences,
  selectModelKeepingThinking,
  selectThinkingLevel,
  isActiveTask,
  pathsEqual,
  windows,
  pendingAuthPrompts,
  recordForEvent,
  isShuttingDown,
  getWorkbenchRuntime,
  getPluginHost,
  ensureBackend,
  makeBackend,
  getModelRuntime,
  clearModelRuntime,
  readAppSettings,
  writeAppSettings,
  customApiEntries,
  publicCustomApi,
  encryptCustomApiKey,
  syncCustomModelsFile,
  applyCustomApiEnvironment,
  getPiDefaults,
  visibleProfileId,
  openExternalSafely,
  closeSideChatForRecord,
  revokeAssistScope,
  revokeRecordDomains,
}) {
  function assertPrivacyModelAllowed(target) {
    const gate = getActivePrivacyGate();
    if (!gate?.isAirGapped?.()) return;
    const resolved = resolveModelTargetWithBaseUrl(target, { readAppSettings });
    const check = gate.assertModelAllowed(resolved);
    if (!check?.allowed) {
      throw Object.assign(new Error(check?.reason || "Air-Gapped privacy mode blocks non-loopback models."), {
        code: check?.code || "airgap_cloud_model_blocked",
      });
    }
  }

  async function performBackendRestart(record, patch) {
    const preferencePatch = {
      ...(Object.hasOwn(patch, "contextPolicy") ? { contextPolicy: normalizeContextPolicy(patch.contextPolicy) } : {}),
      ...(Object.hasOwn(patch, "contextTargetTokens") ? { contextTargetTokens: normalizeContextTarget(patch.contextTargetTokens) } : {}),
      ...(Object.hasOwn(patch, "permissionMode") ? { permissionMode: permissionPreferences.requireSelectableMode(readAppSettings(), patch.permissionMode) } : {}),
      ...(Object.hasOwn(patch, "composerSuggestions") ? { composerSuggestions: patch.composerSuggestions === true } : {}),
    };
    const preferenceKeys = Object.keys(preferencePatch);
    const preferencesOnly = preferenceKeys.length > 0 && preferenceKeys.length === Object.keys(patch).length;
    patch = {
      ...patch,
      ...preferencePatch,
      ...(patch.profile ? { profile: visibleProfileId(patch.profile) } : {}),
    };
    let sessionPath = record.config.sessionPath;
    let thinkingLevel = patch.thinkingLevel || record.config.thinkingLevel;
    let model;
    const cwdChanged = Boolean(patch.cwd) && !pathsEqual(patch.cwd, record.config.cwd);
    if (record.backend) {
      let state;
      try {
        state = await record.backend.command({ type: "get_state" }, 15_000);
      } catch {
        // Resume the previously known session when state retrieval is unavailable.
      }
      if (preferenceKeys.length && (state?.isStreaming || state?.isCompacting || state?.pendingMessageCount)) {
        if (Object.hasOwn(preferencePatch, "permissionMode")) throw new Error("当前任务未结束，暂时无法更改权限模式");
        throw new Error("正在运行或压缩上下文，暂时无法更改上下文设置");
      }
      if (!cwdChanged) sessionPath = state?.sessionFile || sessionPath;
      thinkingLevel = patch.thinkingLevel || state?.thinkingLevel || thinkingLevel;
      if (preferencesOnly) model = state?.model;
    }

    const candidateProvider = Object.hasOwn(patch, "provider") ? patch.provider : (model?.provider || record.config.provider);
    const candidateModelId = Object.hasOwn(patch, "modelId") ? patch.modelId : (model?.id || record.config.modelId);
    const candidateBaseUrl = Object.hasOwn(patch, "baseUrl") ? patch.baseUrl : record.config.baseUrl;
    assertPrivacyModelAllowed({ provider: candidateProvider, modelId: candidateModelId, baseUrl: candidateBaseUrl });

    closeSideChatForRecord(record);
    revokeAssistScope(record);
    await revokeRecordDomains(record);
    if (record.backend) await record.backend.stop();
    if (record.closed || record.window?.isDestroyed?.()) throw new Error("窗口已关闭");
    if (isShuttingDown()) throw new Error("应用正在退出");
    const nextConfig = {
      ...record.config,
      ...(model?.provider && model?.id ? { provider: model.provider, modelId: model.id } : {}),
      // r2-safety: a different folder opens in its own remembered mode unless this change picks one.
      ...(cwdChanged && !Object.hasOwn(patch, "permissionMode")
        ? { permissionMode: permissionPreferences.resolveStartupMode(readAppSettings(), patch.cwd).mode } : {}),
      ...patch,
      thinkingLevel,
      inheritSessionSelection: false,
      sessionPath: cwdChanged
        ? undefined
        : Object.prototype.hasOwnProperty.call(patch, "sessionPath") ? patch.sessionPath : sessionPath,
    };
    const nextBackend = makeBackend(record, nextConfig);
    nextBackend.start();
    try {
      const { permissionMode: chosenMode, ...storedPreferences } = preferencePatch;
      writeAppSettings((current) => {
        const next = {
          ...current,
          defaults: {
            ...(current.defaults || {}),
            ...(preferencesOnly ? {} : {
              cwd: nextConfig.cwd,
              surface: nextConfig.surface,
              profile: nextConfig.profile,
              provider: nextConfig.provider,
              modelId: nextConfig.modelId,
              thinkingLevel: nextConfig.thinkingLevel,
            }),
            ...storedPreferences,
          },
        };
        // r2-safety: never store Plan or Bypass; remember the others for this folder.
        return permissionPreferences.rememberMode(next, nextConfig.cwd, chosenMode);
      });
    } catch (error) {
      await nextBackend.stop();
      throw error;
    }
    record.config = nextConfig;
    record.backend = nextBackend;
    // r4-plugins: a different workspace can bring different project plugins.
    if (cwdChanged) getPluginHost()?.refresh();

    return { ...record.config, sessionPath: undefined };
  }

  function restartBackend(record, patch) {
    if (getWorkbenchRuntime()?.life(record).transition) return Promise.reject(new Error("会话正在切换，请稍候"));
    const requestedPatch = patch && typeof patch === "object" && !Array.isArray(patch) ? { ...patch } : {};
    const previous = record.backendRestartPromise || Promise.resolve();
    const operation = previous
      .catch(() => undefined)
      .then(() => {
        if (record.closed || record.window?.isDestroyed?.()) throw new Error("窗口已关闭");
        if (isShuttingDown()) throw new Error("应用正在退出");
        return performBackendRestart(record, requestedPatch);
      });
    record.backendRestartPromise = operation;
    return operation.finally(() => {
      if (record.backendRestartPromise === operation) record.backendRestartPromise = null;
    });
  }

  function persistRuntimeSelection(record) {
    writeAppSettings((current) => ({
      ...current,
      defaults: {
        ...(current.defaults || {}),
        provider: record.config.provider,
        modelId: record.config.modelId,
        thinkingLevel: record.config.thinkingLevel,
      },
    }));
  }

  // Session controls (S05): model and reasoning level change only between turns.
  // The level chosen in this window survives a model switch and is clamped by Pi.
  function assertRuntimeSelectionIdle(record, backend) {
    if (record.closed || record.window?.isDestroyed?.()) throw new Error("窗口已关闭");
    const life = getWorkbenchRuntime()?.life(record);
    if (record.backend !== backend || record.backendRestartPromise || life?.transition || life?.stop || life?.submitting ||
      isActiveTask(life?.run?.task.state)) throw new Error("请在当前回合结束后再切换模型或思考强度");
  }

  async function setRuntimeModel(record, provider, modelId) {
    if (typeof provider !== "string" || !provider || typeof modelId !== "string" || !modelId) {
      throw new Error("模型参数无效");
    }
    assertPrivacyModelAllowed({ provider, modelId });
    const prevProvider = record.config.provider;
    const prevModelId = record.config.modelId;
    if (!record.backend && getActivePrivacyGate()?.isAirGapped?.()) {
      record.config.provider = provider;
      record.config.modelId = modelId;
    }
    let backend;
    try {
      backend = ensureBackend(record);
    } catch (error) {
      record.config.provider = prevProvider;
      record.config.modelId = prevModelId;
      throw error;
    }
    const assertIdle = () => assertRuntimeSelectionIdle(record, backend);
    assertIdle();
    if (record.config.provider !== provider || record.config.modelId !== modelId) closeSideChatForRecord(record);
    const { state, levels } = await selectModelKeepingThinking(backend, {
      provider, modelId, assertIdle,
      preferred: record.thinkingPreference ?? record.config.thinkingLevel,
    });
    assertIdle();
    record.config.provider = state?.model?.provider || provider;
    record.config.modelId = state?.model?.id || modelId;
    record.config.thinkingLevel = state?.thinkingLevel || "off";
    persistRuntimeSelection(record);
    return { model: state?.model || null, thinkingLevel: record.config.thinkingLevel, levels };
  }

  async function setRuntimeThinking(record, level) {
    if (typeof level !== "string" || !level) throw new Error("思考强度无效");
    const backend = ensureBackend(record);
    const assertIdle = () => assertRuntimeSelectionIdle(record, backend);
    assertIdle();
    if (record.config.thinkingLevel !== level) closeSideChatForRecord(record);
    const { state, levels } = await selectThinkingLevel(backend, level, { assertIdle });
    assertIdle();
    record.thinkingPreference = level;
    record.config.thinkingLevel = state?.thinkingLevel || "off";
    persistRuntimeSelection(record);
    return { level: record.config.thinkingLevel, levels };
  }

  async function restartWindowsForRegistryChange(targetRecord, patchForRecord) {
    const ordered = [...windows.values()].sort((left, right) => {
      if (left === targetRecord) return 1;
      if (right === targetRecord) return -1;
      return 0;
    });
    for (const currentRecord of ordered) {
      if (currentRecord.closed || currentRecord.window?.isDestroyed?.()) continue;
      await restartBackend(currentRecord, patchForRecord(currentRecord));
    }
  }

  async function saveCustomApi(record, input) {
    const currentSettings = readAppSettings();
    const entries = customApiEntries(currentSettings);
    const requestedProviderId = typeof input?.providerId === "string" ? input.providerId : undefined;
    const existing = requestedProviderId ? entries.find((entry) => entry.providerId === requestedProviderId) : undefined;
    if (requestedProviderId && !existing) throw new Error("找不到要编辑的自定义 API");

    const providerId = existing?.providerId || `${CUSTOM_PROVIDER_PREFIX}${crypto.randomUUID().slice(0, 12)}`;
    const normalized = normalizeCustomApiInput(input, { providerId });
    const privacyGate = getActivePrivacyGate();
    if (privacyGate?.isAirGapped?.()) {
      const apiCheck = privacyGate.assertCustomApiAllowed(normalized);
      if (!apiCheck?.allowed) {
        throw Object.assign(new Error(apiCheck?.reason || "Air-Gapped mode blocks non-loopback custom API."), {
          code: apiCheck?.code || "airgap_cloud_preset_blocked",
        });
      }
    }
    let encryptedApiKey = existing?.encryptedApiKey || "";
    if (normalized.useApiKey) {
      if (normalized.apiKey) encryptedApiKey = encryptCustomApiKey(normalized.apiKey);
      if (!encryptedApiKey) throw new Error("请填写 API Key；本地无密钥服务请关闭“使用 API Key”");
    } else {
      encryptedApiKey = "";
    }

    const piDefaults = getPiDefaults();
    const currentProviderIsCustom = entries.some((entry) => entry.providerId === record.config.provider);
    const fallbackProvider = existing?.fallbackProvider || (currentProviderIsCustom ? piDefaults.provider : record.config.provider) || piDefaults.provider;
    const fallbackModelId = existing?.fallbackModelId || (currentProviderIsCustom ? piDefaults.modelId : record.config.modelId) || piDefaults.modelId;
    const { apiKey: _discardedApiKey, ...safeConfig } = normalized;
    const savedEntry = {
      ...safeConfig,
      providerId,
      encryptedApiKey,
      fallbackProvider,
      fallbackModelId,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
    const nextEntries = existing
      ? entries.map((entry) => (entry.providerId === providerId ? savedEntry : entry))
      : [...entries, savedEntry];
    const nextSettings = writeAppSettings((current) => ({
      ...current,
      customApis: nextEntries,
      managedCustomProviderIds: [...new Set([
        ...(Array.isArray(current.managedCustomProviderIds) ? current.managedCustomProviderIds : []),
        providerId,
      ])],
    }));

    syncCustomModelsFile(nextSettings);
    applyCustomApiEnvironment(nextSettings);
    clearModelRuntime();
    await restartWindowsForRegistryChange(record, (currentRecord) =>
      currentRecord === record || currentRecord.config.provider === providerId
        ? { provider: providerId, modelId: savedEntry.modelId, routeTier: "full" }
        : { routeTier: "full" });

    return {
      providerId,
      modelId: savedEntry.modelId,
      config: { ...record.config, sessionPath: undefined },
      customApis: nextEntries.map(publicCustomApi),
    };
  }

  async function deleteCustomApi(record, providerId) {
    if (typeof providerId !== "string" || !providerId.startsWith(CUSTOM_PROVIDER_PREFIX)) {
      throw new Error("自定义 API 标识无效");
    }
    const currentSettings = readAppSettings();
    const entries = customApiEntries(currentSettings);
    const removed = entries.find((entry) => entry.providerId === providerId);
    if (!removed) throw new Error("自定义 API 已不存在");
    const nextEntries = entries.filter((entry) => entry.providerId !== providerId);
    const nextSettings = writeAppSettings((current) => ({ ...current, customApis: nextEntries }));

    syncCustomModelsFile(nextSettings);
    applyCustomApiEnvironment(nextSettings);
    clearModelRuntime();
    const piDefaults = getPiDefaults();
    const fallbackProvider = removed.fallbackProvider || piDefaults.provider;
    const fallbackModelId = removed.fallbackModelId || piDefaults.modelId;
    await restartWindowsForRegistryChange(record, (currentRecord) =>
      currentRecord.config.provider === providerId
        ? { provider: fallbackProvider, modelId: fallbackModelId, routeTier: "full" }
        : { routeTier: "full" });

    return {
      config: { ...record.config, sessionPath: undefined },
      customApis: nextEntries.map(publicCustomApi),
    };
  }

  async function listProviders() {
    const runtime = await getModelRuntime();
    const providers = runtime.getProviders();
    return Promise.all(
      providers.map(async (provider) => {
        let auth;
        try {
          auth = await runtime.checkAuth(provider.id, { signal: AbortSignal.timeout(2500) });
        } catch {
          auth = undefined;
        }
        return {
          id: provider.id,
          name: provider.name,
          ready: Boolean(auth),
          authSource: auth?.source,
          apiKey: provider.auth?.apiKey
            ? { name: provider.auth.apiKey.name || "API Key", canLogin: Boolean(provider.auth.apiKey.login) }
            : null,
          oauth: provider.auth?.oauth
            ? {
                name: provider.auth.oauth.name || "OAuth",
                loginLabel: provider.auth.oauth.loginLabel || "连接订阅",
                isSubscription: Boolean(provider.auth.oauth.isSubscription),
              }
            : null,
          modelCount: runtime.getModels(provider.id).length,
        };
      }),
    );
  }

  async function modelsForProvider(providerId) {
    const runtime = await getModelRuntime();
    return runtime.getModels(providerId).map((model) => ({
      id: model.id,
      provider: model.provider,
      name: model.name || model.id,
      reasoning: Boolean(model.reasoning),
      input: model.input || [],
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      ...(typeof model.baseUrl === "string" && model.baseUrl ? { baseUrl: model.baseUrl } : {}),
    }));
  }

  async function beginAuthFlow(record, providerId, type) {
    const privacyGate = getActivePrivacyGate();
    if (privacyGate?.isAirGapped?.()) {
      throw Object.assign(new Error("纯本地离线（Air-Gapped）模式下已禁用云端账号登录。"), {
        code: "airgap_auth_blocked",
      });
    }
    const runtime = await getModelRuntime();
    const controller = new AbortController();
    const sender = record.window.webContents;

    const credential = await runtime.login(providerId, type, {
      signal: controller.signal,
      prompt(prompt) {
        const id = crypto.randomUUID();
        return new Promise((resolve, reject) => {
          const onAbort = () => {
            pendingAuthPrompts.delete(id);
            reject(new Error("登录已取消"));
          };
          controller.signal.addEventListener("abort", onAbort, { once: true });
          pendingAuthPrompts.set(id, {
            senderId: sender.id,
            resolve(value) {
              controller.signal.removeEventListener("abort", onAbort);
              resolve(value);
            },
            reject(error) {
              controller.signal.removeEventListener("abort", onAbort);
              reject(error);
            },
          });
          sender.send("auth:prompt", { id, providerId, prompt });
        });
      },
      notify(authEvent) {
        sender.send("auth:event", { providerId, event: authEvent });
        if (authEvent.type === "auth_url" && authEvent.url) {
          if (!openExternalSafely(authEvent.url, sender)) {
            sender.send("auth:event", {
              providerId,
              event: { type: "info", message: "已阻止不安全的授权链接" },
            });
          }
        }
      },
    });

    clearModelRuntime();
    return { providerId, type: credential.type };
  }

  function registerAuthIpc() {
    ipcMain.handle("auth:list-providers", () => listProviders());
    ipcMain.handle("auth:list-models", (_event, providerId) => modelsForProvider(providerId));
    ipcMain.handle("auth:login", (event, providerId, type) => beginAuthFlow(recordForEvent(event), providerId, type));
    ipcMain.handle("auth:logout", async (_event, providerId) => {
      const runtime = await getModelRuntime();
      await runtime.logout(providerId);
      clearModelRuntime();
      return true;
    });
    ipcMain.handle("auth:reply", (event, id, value) => {
      const pending = pendingAuthPrompts.get(id);
      if (!pending || pending.senderId !== event.sender.id) return false;
      pendingAuthPrompts.delete(id);
      pending.resolve(String(value ?? ""));
      return true;
    });
    ipcMain.handle("auth:cancel", (event, id) => {
      const pending = pendingAuthPrompts.get(id);
      if (!pending || pending.senderId !== event.sender.id) return false;
      pendingAuthPrompts.delete(id);
      pending.reject(new Error("用户取消登录"));
      return true;
    });
  }

  return {
    performBackendRestart,
    restartBackend,
    setRuntimeModel,
    setRuntimeThinking,
    saveCustomApi,
    deleteCustomApi,
    listProviders,
    modelsForProvider,
    beginAuthFlow,
    registerAuthIpc,
  };
}

module.exports = { createAuthAndModelsService };
