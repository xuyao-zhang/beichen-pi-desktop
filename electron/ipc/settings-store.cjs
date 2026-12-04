"use strict";

const MAX_REMEMBERED_SESSIONS = 64;

function createSettingsStore({
  fs,
  path,
  process,
  safeStorage,
  PI_AGENT_DIR,
  CUSTOM_PROVIDER_PREFIX,
  envNameForProvider,
  mergeManagedProviders,
  updateStateFile,
  writeJsonAtomic,
  pathKey,
  getProfile,
  appSettingsPath,
  readAppSettings,
  isShuttingDown,
  getWorkbenchRuntime,
  noteSettingsRecovery,
}) {
  const activeCustomApiEnvNames = new Set();

  function readJson(filePath, fallback = {}) {
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
      return fallback;
    }
  }

  function canonicalCwdKey(cwd) {
    if (typeof cwd !== "string" || !cwd.trim() || !path.isAbsolute(cwd)) return undefined;
    let resolved = path.resolve(cwd);
    try {
      resolved = fs.realpathSync.native(resolved);
    } catch {
      // Keep normalized path when the directory cannot be realpath'd.
    }
    return pathKey(resolved);
  }

  function writeAppSettings(updater) {
    const { value, read } = updateStateFile(appSettingsPath(), updater);
    noteSettingsRecovery(read);
    return value;
  }

  function rememberLastSession(cwd, sessionPath) {
    if (isShuttingDown()) return;
    const key = canonicalCwdKey(cwd);
    if (!key || typeof sessionPath !== "string" || !path.isAbsolute(sessionPath)) return;
    try {
      if (!fs.statSync(sessionPath).isFile()) return;
    } catch {
      return;
    }
    try {
      const existing = readAppSettings();
      if (existing.lastSessionByCwd && existing.lastSessionByCwd[key] === sessionPath) return;
      writeAppSettings((current) => {
        const previous = current?.lastSessionByCwd && typeof current.lastSessionByCwd === "object" && !Array.isArray(current.lastSessionByCwd)
          ? current.lastSessionByCwd : {};
        const entries = Object.entries(previous).filter(([entryKey, value]) => entryKey !== key && typeof value === "string" && path.isAbsolute(value));
        entries.push([key, sessionPath]);
        const trimmed = entries.slice(-MAX_REMEMBERED_SESSIONS);
        return { ...current, lastSessionByCwd: Object.fromEntries(trimmed) };
      });
    } catch {
      // Best-effort session persistence; never disrupt active turns or switches.
    }
  }

  function readSessionHeaderCwd(sessionPath) {
    let fd;
    try {
      fd = fs.openSync(sessionPath, "r");
      const buf = Buffer.alloc(4096);
      const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
      const firstLine = buf.subarray(0, bytes).toString("utf8").split(/\r?\n/, 1)[0];
      if (!firstLine) return undefined;
      const parsed = JSON.parse(firstLine);
      if (parsed && parsed.type === "session" && typeof parsed.cwd === "string" && path.isAbsolute(parsed.cwd)) {
        return parsed.cwd;
      }
    } catch {
      return undefined;
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    }
    return undefined;
  }

  function resolveSavedSession(settings, cwd) {
    if (settings?.restoreLastSession === false) return undefined;
    const key = canonicalCwdKey(cwd);
    if (!key) return undefined;
    const map = settings?.lastSessionByCwd;
    const saved = map && typeof map === "object" && !Array.isArray(map) ? map[key] : undefined;
    if (typeof saved !== "string" || !path.isAbsolute(saved)) return undefined;
    try {
      if (!fs.statSync(saved).isFile()) return undefined;
    } catch {
      return undefined;
    }
    const headerCwd = readSessionHeaderCwd(saved);
    if (headerCwd) {
      try {
        if (fs.statSync(headerCwd).isDirectory()) return { sessionPath: saved, cwd: headerCwd };
      } catch {
        // Saved session points to a removed worktree or folder: skip restoring it.
        return undefined;
      }
    }
    return { sessionPath: saved, cwd };
  }

  function rememberRecordSession(record, backend = record?.backend, extraCwds = []) {
    if (!record || record.closed || isShuttingDown() || backend !== record.backend) return;
    const cwds = [record.config?.cwd, ...extraCwds].filter(Boolean);
    const knownPath = getWorkbenchRuntime()?.life(record).session?.path || record.config?.sessionPath;
    if (knownPath) {
      for (const dir of cwds) rememberLastSession(dir, knownPath);
      return;
    }
    if (!backend?.child) return;
    void backend.command({ type: "get_state" }, 5_000).then((state) => {
      if (backend !== record.backend || record.closed || isShuttingDown()) return;
      if (typeof state?.sessionFile === "string" && path.isAbsolute(state.sessionFile)) {
        record.config.sessionPath = state.sessionFile;
        for (const dir of [record.config.cwd, ...extraCwds].filter(Boolean)) rememberLastSession(dir, state.sessionFile);
      }
    }).catch(() => undefined);
  }

  function customApiEntries(settings = readAppSettings()) {
    return Array.isArray(settings.customApis)
      ? settings.customApis.filter((entry) => entry && typeof entry.providerId === "string" && entry.providerId.startsWith(CUSTOM_PROVIDER_PREFIX))
      : [];
  }

  function publicCustomApi(entry) {
    return {
      providerId: entry.providerId,
      name: entry.name,
      baseUrl: entry.baseUrl,
      api: entry.api,
      modelId: entry.modelId,
      modelName: entry.modelName,
      contextWindow: entry.contextWindow,
      maxTokens: entry.maxTokens,
      reasoning: Boolean(entry.reasoning),
      imageInput: Boolean(entry.imageInput),
      extendedThinking: Boolean(entry.extendedThinking),
      thinkingFormat: entry.thinkingFormat || "auto",
      supportsDeveloperRole: Boolean(entry.supportsDeveloperRole),
      authHeader: Boolean(entry.authHeader),
      useApiKey: entry.useApiKey !== false,
      hasApiKey: Boolean(entry.encryptedApiKey),
      updatedAt: entry.updatedAt,
    };
  }

  function encryptCustomApiKey(value) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("Windows 系统加密当前不可用，无法安全保存 API Key");
    }
    return safeStorage.encryptString(value).toString("base64");
  }

  function decryptCustomApiKey(entry) {
    if (entry.useApiKey === false) return "beichen-local";
    if (!entry.encryptedApiKey || !safeStorage.isEncryptionAvailable()) return "";
    try {
      return safeStorage.decryptString(Buffer.from(entry.encryptedApiKey, "base64"));
    } catch {
      return "";
    }
  }

  function readModelsConfig() {
    const filePath = path.join(PI_AGENT_DIR, "models.json");
    if (!fs.existsSync(filePath)) return {};
    try {
      const value = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("root must be an object");
      return value;
    } catch (error) {
      throw new Error(`Pi models.json 无法解析，已停止写入以保护原配置：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function syncCustomModelsFile(settings = readAppSettings()) {
    const entries = customApiEntries(settings);
    const managedProviderIds = Array.isArray(settings.managedCustomProviderIds) ? settings.managedCustomProviderIds : [];
    const filePath = path.join(PI_AGENT_DIR, "models.json");
    if (!entries.length && !managedProviderIds.length && !fs.existsSync(filePath)) return entries;
    const next = mergeManagedProviders(readModelsConfig(), entries, managedProviderIds);
    // The user's own models.json: replaced atomically, never backed up next to it.
    writeJsonAtomic(filePath, next, { backup: false });
    return entries;
  }

  function applyCustomApiEnvironment(settings = readAppSettings()) {
    for (const envName of activeCustomApiEnvNames) delete process.env[envName];
    activeCustomApiEnvNames.clear();
    for (const entry of customApiEntries(settings)) {
      const envName = envNameForProvider(entry.providerId);
      const key = decryptCustomApiKey(entry);
      if (!key) continue;
      process.env[envName] = key;
      activeCustomApiEnvNames.add(envName);
    }
  }

  function getPiDefaults() {
    const piSettings = readJson(path.join(PI_AGENT_DIR, "settings.json"), {});
    return {
      provider: typeof piSettings.defaultProvider === "string" ? piSettings.defaultProvider : "google",
      modelId: typeof piSettings.defaultModel === "string" ? piSettings.defaultModel : undefined,
    };
  }

  function visibleProfileId(profileId) {
    const profile = getProfile(profileId);
    return profile.hidden ? "codex" : profile.id;
  }

  return {
    readJson,
    canonicalCwdKey,
    writeAppSettings,
    rememberLastSession,
    readSessionHeaderCwd,
    resolveSavedSession,
    rememberRecordSession,
    customApiEntries,
    publicCustomApi,
    encryptCustomApiKey,
    decryptCustomApiKey,
    readModelsConfig,
    syncCustomModelsFile,
    applyCustomApiEnvironment,
    getPiDefaults,
    visibleProfileId,
  };
}

module.exports = { createSettingsStore };
