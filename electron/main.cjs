"use strict";

const { privateWebEnvironment, takeDesktopWebCredentials } = require("./private-environment.cjs");
const desktopWebCredentials = takeDesktopWebCredentials(process.env);
const { app, BaseWindow, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, powerSaveBlocker, safeStorage, session, shell, WebContentsView } = require("electron");
const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { PROFILES, buildSystemPrompt, getProfile } = require("./prompts.cjs");
const { PiStderrReader, allowsContextReports, normalizeContextPolicy, normalizeContextTarget } = require("./context-report.cjs");
const {
  CUSTOM_PROVIDER_PREFIX,
  envNameForProvider,
  mergeManagedProviders,
  normalizeCustomApiInput,
} = require("./custom-api.cjs");
const { isPathInside, pathsEqual } = require("./runtime-utils.cjs");
const { isSameDocumentNavigation, safeExternalUrl } = require("./security.cjs");
const { WorkbenchRuntime } = require("./workbench/runtime.cjs");
const { SessionCatalog } = require("./workbench/sessions.cjs");
const { searchSessionHistory } = require("./workbench/history-search.cjs");
const { createSessionNotifier, registerNotificationIpc } = require("./session-notifications.cjs");
const { createMissionNotifier } = require("./orchestration/mission-notifications.cjs"); // r3-missions
const { selectModelKeepingThinking, selectThinkingLevel } = require("./workbench/thinking-selection.cjs");
const { createRendererEventCoalescer } = require("./workbench/renderer-event-coalescer.cjs");
const { WorkbenchStore, isActiveTask } = require("./workbench/store.cjs");
const { createWorkspaceBridge, parseForkArgs, workspaceToolsEnabled } = require("./workbench/workspace-bridge.cjs");
const { registerReviewIpc } = require("./workbench/review-ipc.cjs");
const { WorkspaceCheckpoints } = require("./workspace/checkpoints.cjs");
const { runNativeBranchSummary } = require("./workbench/summary.cjs");
const { normalizePermissionMode, hasNativePermissionPolicy, POLICY_COMMAND, POLICY_REQUIRED, POWERSHELL_TOOL } =
  require("./workbench/permissions.cjs");
const { createPowerShellHost } = require("./workbench/powershell-host.cjs");
// Native tools: pinned ripgrep/fd for every Pi child (see electron/workspace/search-tools.cjs).
const { searchToolsEnvironment, resolveSearchTool } = require("./workspace/search-tools.cjs");
const { assertPreviewWindow, registerBrowserPreviewIpc } = require("./browser/browser-preview.cjs");
const { createDevServerDiscovery } = require("./browser-discovery/service.cjs");
const { registerDevServerDiscoveryIpc } = require("./browser-discovery/ipc.cjs");
const { createBrowserVerifier } = require("./browser-verifier/service.cjs");
const { createBrowserVerificationRole } = require("./browser-verifier/role.cjs");
const { registerBrowserVerificationRoleIpc, createBrowserVerificationApproval } = require("./browser-verifier/desktop-role-ipc.cjs");
const { createBrowserCheck } = require("./browser-verifier/check.cjs"); // r3-missions: browser_check for the main Agent
const { capture: captureControlScope, isCurrent: controlScopeCurrent } = require("./workbench-control-authority.cjs");
const { createWebToolsConfiguration } = require("./web-tools/desktop-configuration.cjs");
const { registerWebToolsSettingsIpc, createWebToolsDiagnosticApproval } = require("./web-tools/desktop-settings-ipc.cjs");
const { createWebToolsService } = require("./web-tools/service.cjs");
const { createWebToolsNativeHost } = require("./web-tools/native.cjs");
const { createOperatorBroker } = require("./operator-tools/broker.cjs");
const { registerOperatorIpc } = require("./operator-tools/ipc.cjs");
const { createMissionService, registerMissionIpc } = require("./orchestration/mission-ipc.cjs");
const { createDelegation, composeBindings } = require("./orchestration/delegation.cjs");
const { createCodeReviewRecordBinding, createCodeReviewRuntime } = require("./code-review/runtime.cjs");
const { WorkflowService } = require("./workflows/runtime.cjs");
const { registerWorkflowIpc } = require("./workflows/ipc.cjs");
const { createWorkflowMissionAdapter } = require("./workflows/mission-adapter.cjs");
const { createGitPublishHost } = require("./git-publish/desktop-host.cjs");
const { createWorkflowWorkspaceBridge } = require("./workflows/resume.cjs");
const { hasWorkflowAttempt } = require("./workflows/store.cjs");
const { commandIntent: workflowCommandIntent } = require("./workflows/compiler.cjs");
const { startDesktopEcosystem, bindDesktopMcp } = require("./ecosystem/desktop.cjs");
const { withoutMcpBrokerEnvironment } = require("./ecosystem/agent-broker.cjs");
const { DocumentService } = require("./documents/document-service.cjs");
const { bindDocumentRecord, registerDocumentIpc } = require("./documents/ipc.cjs");
const { createPdfEvidenceAuthority } = require("./documents/evidence.cjs");
const { registerArtifactIpc } = require("./artifacts/ipc.cjs");
const { openNativeArtifactStore, resolveArtifactScope } = require("./artifacts/native.cjs");
// r3-missions: artifact feedback reaches an idle owning session as a tracked prompt and waits while it is busy.
const { createArtifactDelivery } = require("./artifacts/steering.cjs");
const { createFeedbackIdleQueue } = require("./artifacts/idle-queue.cjs");
const artifactIdleQueue = createFeedbackIdleQueue();
const { registerWorkspaceLifecycleIpc } = require("./workbench/workspace-lifecycle-ipc.cjs");
const { registerWorktreeArchiveIpc } = require("./workbench/worktree-archive-ipc.cjs");
const { AutomationService } = require("./automations/runtime.cjs");
const { registerAutomationIpc } = require("./automations/ipc.cjs");
const { createNativeAutomationRunner } = require("./automations/managed-runner.cjs");
const { registerSideChatIpc } = require("./side-chat/ipc.cjs");
const { SideChatService } = require("./side-chat/runtime.cjs");
const { createSideChatTransport } = require("./side-chat/transport.cjs");
const { registerTerminalIpc } = require("./terminal/terminal-ipc.cjs");
const { createTerminalService } = require("./terminal/terminal-service.cjs");
const { registerRulesIpc } = require("./workbench-rules/rules-ipc.cjs");
const { registerWorkspaceIndexIpc } = require("./indexing/ipc.cjs");
const { WorkspaceIndex } = require("./indexing/workspace-index.cjs");
const { withWorkspaceReferences } = require("./indexing/prompt.cjs");
const { inspectWorkspacePath, pathKey } = require("./workspace/workspace-paths.cjs");
// Skill library and composer assist (E22/E23/W16/W19).
const { bindDesktopSkillLibrary } = require("./skill-library/desktop.cjs");
const { createNativeAssistScope } = require("./skill-library/native-scope.cjs");
const { bindDesktopComposerAssist, COMPOSER_COMMAND } = require("./composer-assist/desktop.cjs");
const { workspaceScope: rulesWorkspaceScope } = require("./workbench-rules/rule-files.cjs");
const { installWave2Domains } = require("./wave2-registry.cjs");
let wave2Domains;
const { installWave3Domains } = require("./wave3-registry.cjs");
let wave3Domains;
// r2-safety: crash-safe settings files.
const { readState: readStateFile, updateState: updateStateFile, writeJsonAtomic } = require("./config/atomic-json.cjs");
// r2-safety: Plan is per session, Bypass is never restored and needs the Settings unlock, others are remembered per folder.
const permissionPreferences = require("./workbench/permission-preferences.cjs");
// r3-safety: live permission modes and the in-session Plan loop, without restarting Pi.
const { createPermissionModes } = require("./workbench/permission-modes.cjs");
const { createEffectiveRules } = require("./workbench/effective-rules.cjs");
// r3-safety & P1-4: all host Git subsystems reach app-managed Worktrees only through their registered Git
// directory (electron/workspace/hardened-git.cjs); a Worktree whose .git pointer changed is frozen.
const { setManagedWorktreeResolver } = require("./workspace/review-service.cjs");
const { setManagedGitResolver } = require("./workspace/hardened-git.cjs");
const { createWorktreeService: createManagedGitResolver } = require("./workspace/worktree-service.cjs");
let managedGitResolver;
const resolveManagedWorktreeGit = (cwd) =>
  (managedGitResolver ??= createManagedGitResolver({ stateDir: workspaceStateDirectory() })).resolveGitBinding({ cwd });
setManagedWorktreeResolver(resolveManagedWorktreeGit);
setManagedGitResolver(resolveManagedWorktreeGit);
const { watchRenderer } = require("./app/renderer-recovery.cjs");
const { attachContextMenu } = require("./app/context-menu.cjs");
const { initialBounds, trackWindowState } = require("./app/window-state.cjs");
const { assertRendererCommand, assertRendererRaw } = require("./workbench/renderer-commands.cjs");
const { validateRendererRestartPatch } = require("./workbench/launch-config.cjs");

app.commandLine.appendSwitch("disable-background-timer-throttling");
if (process.platform === "win32") app.commandLine.appendSwitch("force_high_performance_gpu");
app.setAppUserModelId("com.beichen.pi");

// r2-safety: one instance per profile. A second launch hands its arguments to this process and exits;
// requests that arrive before the first window exists are handled once startup finishes.
const singleInstance = require("./app/single-instance.cjs");
const pendingSecondInstances = [];
let handleSecondInstance = (request) => { if (pendingSecondInstances.length < 8) pendingSecondInstances.push(request); };
const primaryInstance = singleInstance.acquireSingleInstance(app, { onSecondInstance: (request) => handleSecondInstance(request) });
if (!primaryInstance) {
  // Another Beichen holds this profile and received this launch's request (or the profile folder is unavailable).
  process.stderr.write("Beichen is already running for this profile; the request was handed to it.\n");
  app.exit(0);
}

// Diagnostic logs live in one folder under the user data directory; Settings › About opens it.
function logsDirectory() {
  return path.join(app.getPath("userData"), "logs");
}
function appendDiagnosticLog(name, text) {
  const directory = logsDirectory();
  fs.mkdirSync(directory, { recursive: true });
  fs.appendFileSync(path.join(directory, name), text);
}

for (const stream of [process.stdout, process.stderr]) {
  stream?.on?.("error", (error) => {
    if (error?.code !== "EPIPE") {
      try {
        appendDiagnosticLog("stream-error.log", `${error?.stack || error}\n`);
      } catch {
        // Avoid surfacing a secondary diagnostics failure.
      }
    }
  });
}

const ROOT_DIR = path.resolve(__dirname, "..");
const ICON_PATH = path.join(ROOT_DIR, "output", "北辰标志_极简漩涡聚焦版_v10.png");
const PI_AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
const windows = new Map();
const pendingAuthPrompts = new Map();
const pendingBackendStops = new Set();
let modelRuntimePromise;
let workbenchRuntime;
let powerShellHost;
let appShutdownStarted = false;
require("./quiet-shutdown.cjs").installQuietShutdown(ipcMain, () => appShutdownStarted);
const { createShutdown, flushSessionStorage } = require("./app/shutdown.cjs");
const { stopChild } = require("./app/child-stop.cjs");
let indexSessionMetadata;
let workspaceIndex;
const activeCustomApiEnvNames = new Set();
const SECURITY_NOTICE_VERSION = 1;
const TERMINAL_MISSION_STATES = new Set(["completed", "failed", "cancelled", "blocked", "interrupted"]);
const CONTEXT_SCOPE_COMMANDS = new Set(["new_session", "switch_session", "set_model", "cycle_model", "fork", "clone"]);
const GOVERNED_RUN_COMMANDS = new Set(["prompt", "steer", "follow_up", "compact"]);
const RULES_COMMAND = "beichen-workbench-rules";
const RULES_REQUIRED = "Pi 项目规则扩展未验证。请重新启动北辰或检查安装。";
const DIAGNOSTIC_TAIL_LINES = 24;

function openExternalSafely(rawUrl, sender) {
  const url = safeExternalUrl(rawUrl);
  if (!url) return false;
  void shell.openExternal(url).catch((error) => {
    if (sender && !sender.isDestroyed()) {
      sender.send("auth:event", {
        event: { type: "info", message: `无法打开外部链接：${error instanceof Error ? error.message : String(error)}` },
      });
    }
  });
  return true;
}

function rejectAuthPromptsForSender(senderId, reason = "窗口已关闭") {
  for (const [id, pending] of pendingAuthPrompts.entries()) {
    if (pending.senderId !== senderId) continue;
    pendingAuthPrompts.delete(id);
    pending.reject(new Error(reason));
  }
}

function trackBackendStop(record) {
  const pending = Promise.resolve().then(async () => {
    const restart = record.backendRestartPromise;
    const transition = workbenchRuntime?.life(record).transition;
    if (record.backend) await record.backend.stop();
    if (restart) {
      try {
        await restart;
      } catch {
        // A failed restart still leaves the record ready for authoritative stop.
      }
    }
    if (record.backend) await record.backend.stop();
    if (transition) await transition.catch(() => undefined);
  });
  pendingBackendStops.add(pending);
  pending.then(
    () => pendingBackendStops.delete(pending),
    () => pendingBackendStops.delete(pending),
  );
  return pending;
}

function settleWorkbenchWindow(record, settlement) {
  try { projectEnvironment.onClose(record); } catch { /* project-env: pending approvals also expire on their own. */ }
  try {
    if (workbenchRuntime) {
      const session = workbenchRuntime.life(record).session;
      workbenchRuntime.closeWindow(record, settlement);
      if (session?.id) queueWorktreeSessionClose(session.id);
      if (settlement) void settlement.then(() => worktreeArchiveIpc.wake(), () => worktreeArchiveIpc.wake());
    }
  } catch {
    // The backend must still stop even when task metadata cannot be saved.
  }
}

function worktreeLifecycleDiagnostic() {
  process.stderr.write("A Worktree archive or release could not finish. Its receipt remains available.\n");
}

function queueWorktreeSessionClose(sessionId) {
  void worktreeArchiveIpc.foregroundClosed(sessionId).catch(worktreeLifecycleDiagnostic);
}

function unpackedPath(inputPath) {
  if (!app.isPackaged) return inputPath;
  return inputPath.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
}

function appSettingsPath() {
  return path.join(app.getPath("userData"), "beichen-settings.json");
}

function readJson(filePath, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

// r2-safety: app settings are written atomically (temp file, fsync, rename). An unreadable file is moved
// aside and the last good copy restored instead of being overwritten from an empty object.
let appSettingsRecovery;
function noteSettingsRecovery(read) {
  if (read.status !== "corrupt") return;
  appSettingsRecovery = { recovered: read.recovered ?? "none", reason: read.reason, at: Date.now(),
    ...(read.preserved ? { preserved: read.preserved } : {}), ...(read.locked ? { locked: true } : {}) };
  process.stderr.write(`App settings were unreadable (${read.reason}); recovered from ${appSettingsRecovery.recovered}.\n`);
}

function readAppSettings() {
  const read = readStateFile(appSettingsPath());
  noteSettingsRecovery(read);
  return { ...read.value, restoreLastSession: read.value?.restoreLastSession !== false };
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

const MAX_REMEMBERED_SESSIONS = 64;
function rememberLastSession(cwd, sessionPath) {
  if (appShutdownStarted) return;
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
  if (!record || record.closed || appShutdownStarted || backend !== record.backend) return;
  const cwds = [record.config?.cwd, ...extraCwds].filter(Boolean);
  const knownPath = workbenchRuntime?.life(record).session?.path || record.config?.sessionPath;
  if (knownPath) {
    for (const dir of cwds) rememberLastSession(dir, knownPath);
    return;
  }
  if (!backend?.child) return;
  void backend.command({ type: "get_state" }, 5_000).then((state) => {
    if (backend !== record.backend || record.closed || appShutdownStarted) return;
    if (typeof state?.sessionFile === "string" && path.isAbsolute(state.sessionFile)) {
      record.config.sessionPath = state.sessionFile;
      for (const dir of [record.config.cwd, ...extraCwds].filter(Boolean)) rememberLastSession(dir, state.sessionFile);
    }
  }).catch(() => undefined);
}

function writeAppSettings(updater) {
  const { value, read } = updateStateFile(appSettingsPath(), updater);
  noteSettingsRecovery(read);
  return value;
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

function resolvePiCli() {
  if (app.isPackaged) {
    return path.join(
      process.resourcesPath,
      "app.asar.unpacked",
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "dist",
      "bundle",
      "cli.js",
    );
  }
  return path.join(ROOT_DIR, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
}

function resolveContextExtension() {
  return unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "context-modes.ts"));
}

function resolveWorkspaceExtension() {
  return unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "workbench-tools.ts"));
}

function resolvePermissionExtension() {
  return unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "workbench-permissions.ts"));
}

function resolveRulesExtension() {
  return unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "workbench-rules.ts"));
}

function resolveArtifactExtension() {
  return unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "artifacts.ts"));
}

function resolveMcpExtension() {
  return unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "mcp-tools.ts"));
}

function resolveOperatorExtension() {
  return unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "operator-tools.ts"));
}

function resolveComposerExtension() {
  return unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "composer-suggestion.ts"));
}

function nativeDocuments(config) {
  if (!workspaceToolsEnabled(config)) return undefined;
  const host = unpackedPath(path.join(ROOT_DIR, "electron", "documents", "document-service.cjs"));
  const extension = unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "document-tools.ts"));
  if (!fs.statSync(host, { throwIfNoEntry: false })?.isFile() || !fs.statSync(extension, { throwIfNoEntry: false })?.isFile()) return undefined;
  return { host, extension };
}

let ecosystemRuntime;
let operatorBroker;
let disposeOperatorIpc;
const OPERATOR_COMMAND = "beichen-workbench-operator";
const INTERVIEW_COMMAND = /^\/grill-me(?:\s|$)/i;
const pdfEvidence = createPdfEvidenceAuthority();

function assertStableCodeScope(record, issue) {
  if (appShutdownStarted || !record || record.closed || record.window.isDestroyed() || !workspaceToolsEnabled(record.config) ||
      record.backendRestartPromise || workbenchRuntime?.life(record).transition) throw new Error(issue);
}

function assertEcosystemRecord(record) { assertStableCodeScope(record, "ecosystem_unavailable"); }

function notifyEcosystemChanged() {
  for (const record of windows.values()) {
    if (!record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config)) record.window.webContents.send("ecosystem:changed");
  }
}

function resolveSideChatResource(name) {
  return unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", name));
}

function resolveSandboxHelper() {
  return app.isPackaged ? path.join(process.resourcesPath, "native", "beichen-windows-sandbox.exe")
    : path.join(ROOT_DIR, "output", "native", "beichen-windows-sandbox.exe");
}

function sessionDatabasePath() {
  return path.join(app.getPath("userData"), "workbench", "state.sqlite");
}

function artifactDatabasePath() {
  return path.join(app.getPath("userData"), "workbench", "artifacts.sqlite");
}

function missionDatabasePath() {
  return path.join(app.getPath("userData"), "workbench", "missions.sqlite");
}

function workflowDatabasePath() {
  return path.join(app.getPath("userData"), "workbench", "workflows.sqlite");
}

function getPowerShellHost() {
  powerShellHost ||= createPowerShellHost({
    stateDir: workspaceStateDirectory(), sessionDatabase: sessionDatabasePath(), helperPath: resolveSandboxHelper(),
  });
  return powerShellHost;
}

function workspaceStateDirectory() {
  return path.join(app.getPath("userData"), "workbench", "workspace");
}

function rulesRuntimeOptions() {
  return { stateDir: path.join(app.getPath("userData"), "workbench", "rules"), workspaceStateDir: workspaceStateDirectory(),
    sessionDatabase: sessionDatabasePath(), helperPath: resolveSandboxHelper() };
}

function resolveNodeRuntime() {
  return app.isPackaged ? path.join(process.resourcesPath, "runtime", "node.exe") : process.execPath;
}

function getModelRuntime() {
  if (!modelRuntimePromise) {
    applyCustomApiEnvironment();
    modelRuntimePromise = import("@earendil-works/pi-coding-agent").then(({ ModelRuntime }) =>
      ModelRuntime.create({ allowModelNetwork: false }),
    );
  }
  return modelRuntimePromise;
}

function missionSessionDirectory(task) {
  return path.join(app.getPath("userData"), "workbench", "mission-sessions", task.id);
}

function configuredChildEnvironment() {
  applyCustomApiEnvironment();
  const env = { ...searchToolsEnvironment({ ...withoutWorkbenchBrokerEnvironment(process.env), PI_CODING_AGENT_DIR: PI_AGENT_DIR }),
    BEICHEN_WORKBENCH_SESSION_DATABASE: sessionDatabasePath(),
    BEICHEN_WORKBENCH_SANDBOX_HELPER: resolveSandboxHelper(),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.BEICHEN_DOCUMENT_HOST;
  return env;
}

function withoutWorkbenchBrokerEnvironment(environment) {
  return Object.fromEntries(Object.entries(withoutMcpBrokerEnvironment(environment)).filter(([name]) =>
    !privateWebEnvironment(name) && !/^BEICHEN_(?:OPERATOR|COMPOSER|OUTSIDE_FILE)_/i.test(name)));
}

function backgroundWorkerOptions() {
  return {
    resolveNodeRuntime,
    resolvePiCli,
    resolveScopeExtension: () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "mission-scope.ts")),
    resolveWorkspaceExtension,
    resolveArtifactExtension,
    resolveArtifactDatabase: artifactDatabasePath,
    workspaceStateDirectory,
    sessionDirectory: missionSessionDirectory,
    offline: process.env.PI_OFFLINE === "1",
    childEnvironment: configuredChildEnvironment,
  };
}

function sessionRoots() {
  const base = path.join(PI_AGENT_DIR, "sessions");
  const settings = readJson(path.join(PI_AGENT_DIR, "settings.json"), {});
  const configured = [process.env.PI_CODING_AGENT_SESSION_DIR, settings.sessionDir]
    .filter((value) => typeof value === "string" && value.trim())
    .map((value) => value.startsWith("~/") || value.startsWith("~\\") ? path.join(os.homedir(), value.slice(2)) : path.resolve(value));
  // Mission sessions enter the normal catalog after an authorized terminal open.
  const tasks = appShutdownStarted ? [] : missionIpc.listTasks();
  const leasedWorktrees = new Set(tasks.filter((task) => task.resourcesHeld || !TERMINAL_MISSION_STATES.has(task.missionState))
    .map((task) => task.resource.worktreeId));
  const metadata = tasks.length ? workbenchRuntime.store.sessions() : undefined;
  const missionRoots = tasks.filter((task) => task.sessionId && task.resource.worktreeId && TERMINAL_MISSION_STATES.has(task.missionState) &&
    !leasedWorktrees.has(task.resource.worktreeId) && metadata?.get(task.sessionId)?.workspaceId === task.resource.worktreeId)
    .map(missionSessionDirectory);
  return [base, ...configured, ...missionRoots];
}

// --- session notifications: OS notifications for finished, waiting and failed runs in background windows ---
const sessionNotifier = createSessionNotifier({
  prefs: () => readJson(appSettingsPath(), {}).notifications,
  ownerWindow: (sessionId) => workbenchRuntime?.ownerFor({ id: sessionId })?.window,
  locale: async (win) => win && !win.isDestroyed()
    ? (String(await win.webContents.executeJavaScript("document.documentElement.lang")).startsWith("zh") ? "zh" : "en") : "zh",
});
let notifyTimer;
function scheduleSessionNotifications() {
  if (notifyTimer || appShutdownStarted) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = undefined;
    try { if (workbenchRuntime) sessionNotifier.observe(workbenchRuntime.listTasks()); } catch { /* Notifications never affect a run. */ }
  }, 60);
}
registerNotificationIpc(ipcMain, { read: () => readJson(appSettingsPath(), {}).notifications,
  write: (notifications) => writeAppSettings((current) => ({ ...current, notifications })) });
// --- end session notifications ---

function invalidateWorkbenchTasks() {
  scheduleSessionNotifications();
  indexSessionMetadata = undefined;
  for (const record of windows.values()) {
    if (record.window && !record.window.isDestroyed()) record.window.webContents.send("workbench:tasks", null);
  }
}

// The pinned, hash-verified ripgrep that ships with the app comes first; a copy
// installed under Program Files is only a fallback for unsupported platforms.
async function resolveBundledOrInstalledRipgrep() {
  try {
    const bundled = await resolveSearchTool("rg");
    if (bundled?.path) return bundled.path;
  } catch {
    // Fall back to an installed copy below.
  }
  return resolveInstalledRipgrep();
}

function resolveInstalledRipgrep() {
  const windows = process.platform === "win32";
  const locations = windows ? [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.ProgramW6432]
    : ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];
  const installed = locations.flatMap((location) => {
    if (!location || !path.isAbsolute(location)) return [];
    try { return [fs.realpathSync.native(location)]; }
    catch { return []; }
  });
  const program = windows ? "rg.exe" : "rg";
  for (const directory of (process.env.PATH || "").split(path.delimiter)) {
    const folder = directory.replace(/^"|"$/g, "");
    if (!path.isAbsolute(folder) || !installed.some((root) => pathsEqual(root, folder) || isPathInside(root, folder))) continue;
    try {
      const file = fs.realpathSync.native(path.join(folder, program));
      if (installed.some((root) => isPathInside(root, file)) && fs.statSync(file).isFile()) return file;
    } catch {
      // Try the next installed directory.
    }
  }
  return undefined;
}

async function indexProjectSessions(record, { root, fresh }) {
  const workbench = getWorkbench();
  const own = workbench.life(record).session?.id;
  if (fresh || !indexSessionMetadata || indexSessionMetadata.expires <= Date.now()) {
    indexSessionMetadata = { expires: Date.now() + 1000,
      list: workbench.catalog.list({ includeArchived: true }, { referenceTitles: true }) };
  }
  const rows = await indexSessionMetadata.list;
  const counts = new Map();
  for (const row of rows) counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  return rows.filter((row) => row.id !== own && counts.get(row.id) === 1 && !row.archived && pathsEqual(row.cwd, root))
    .map(({ id, cwd, title, updatedAt }) => ({ id, cwd, title, updatedAt }));
}

function getWorkspaceIndex() {
  return workspaceIndex ??= new WorkspaceIndex({
    databasePath: path.join(app.getPath("userData"), "workbench", "workspace-index.sqlite"),
    resolveRipgrep: resolveBundledOrInstalledRipgrep,
    notify(root) {
      for (const record of windows.values()) {
        if (!record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config) && pathsEqual(root, record.config.cwd)) {
          record.window.webContents.send("indexing:changed");
        }
      }
    },
  });
}

async function prepareWorkspaceReferences(record, message, targets) {
  const root = record.config.cwd;
  const sessions = Array.isArray(targets) && targets.some((item) => item?.kind === "session")
    ? await indexProjectSessions(record, { root, fresh: true }) : [];
  const selected = await getWorkspaceIndex().resolveReferences(root, { targets }, sessions);
  return withWorkspaceReferences(message, selected);
}

function invalidateWorkbenchArtifacts(records = windows.values()) {
  for (const record of records) {
    if (workspaceToolsEnabled(record.config) && !record.closed && !record.window.isDestroyed()) {
      record.window.webContents.send("workbench:artifacts-changed");
    }
  }
}

function overlapsWorkspace(left, right) {
  return pathsEqual(left, right) || isPathInside(left, right) || isPathInside(right, left);
}

function withNativeWorktreeLeases(workspaceIds, operation) {
  if (process.platform !== "win32" || process.arch !== "x64" || !workspaceIds.length) return operation();
  if (!fs.existsSync(resolveSandboxHelper()) && !fs.existsSync(path.join(workspaceStateDirectory(), "native-isolation"))) return operation();
  const host = getPowerShellHost();
  const ids = [...new Set(workspaceIds)].sort();
  return ids.reduceRight((next, id) => () => host.withManagedWorktreeLease(id, next), operation)();
}

function withNativeWorkspaceMutation(record, operation) {
  const cwd = record.config.cwd;
  return getPowerShellHost().withWorkspaceWriteLease(cwd, () => {
    getWorkbench().assertOpen(record);
    if (!pathsEqual(cwd, record.config.cwd)) throw new Error("当前工作目录已变更");
    return operation();
  });
}

function withLifecycleMutation(record, authority, operation) {
  const workbench = getWorkbench();
  const selectsSession = authority.action === "create" || authority.action === "fork";
  const run = async () => {
    const { workspaceId, projectCwd, worktreeCwd, originalCwd, integrationCwd, action } = authority;
    const collecting = action === "collect";
    const integrationToCollect = collecting ?
      (await workbench.workspace.lifecycle.listMerges({ workspaceId })).filter(({ phase }) => phase === "applied").map(({ cwd }) => cwd)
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
        if (ids.some((id) => missionIpc.usesWorktree(id) || terminalIpc.usesWorktree(id) || workbench.removingWorktrees.has(id))) {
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

// r3-safety: one mode channel per workbench Pi process; mode changes and plan approvals rewrite it.
let permissionModesService;
function permissionModes() {
  return permissionModesService ??= createPermissionModes({
    directory: path.join(app.getPath("userData"), "workbench", "permission-modes"),
    runtime: getWorkbench, readAppSettings, writeAppSettings, workspaceToolsEnabled,
    raw: (record, payload) => getWorkbench().raw(record, payload),
  });
}

function getWorkbench() {
  if (!workbenchRuntime) {
    if (appShutdownStarted) throw new Error("应用正在退出");
    const store = new WorkbenchStore(sessionDatabasePath());
    workbenchRuntime = new WorkbenchRuntime({
      store,
      catalog: new SessionCatalog({ getRoots: sessionRoots, store }),
      workspace: createWorkspaceBridge(workspaceStateDirectory()),
      checkpoints: new WorkspaceCheckpoints({ stateDir: workspaceStateDirectory() }),
      runBranchSummary: async (request) => runNativeBranchSummary({ ...request, agentDir: PI_AGENT_DIR, modelRuntime: await getModelRuntime() }),
      rawShellBlocked: true,
      ensureBackend,
      isShuttingDown: () => appShutdownStarted,
      getWindows: () => windows.values(),
      invalidateTasks: invalidateWorkbenchTasks,
      onSessionChanging(record) {
        artifactIdleQueue.fence(record); // r3-missions
        projectEnvironment.onSessionChanging(record);
        cancelBackendOperator(record, "scope-changed");
        gitPublishHost.leaveScope({ cwd: record.config.cwd, sessionId: workbenchRuntime?.life(record).session?.id });
        revokeAssistScope(record);
        record.backend?.mcpBinding?.invalidateScope();
        void browserVerificationIpc.revoke(record);
        webSettingsIpc.revoke(record);
        devDiscoveryIpc.revoke(record);
        record.backend?.webBinding?.cancelCurrent();
      },
      onSessionChanged(record, previous) {
        projectEnvironment.onSessionChanging(record);
        record.thinkingPreference = undefined;
        cancelBackendOperator(record, "scope-changed");
        gitPublishHost.leaveScope({ sessionId: previous?.id });
        revokeAssistScope(record);
        closeSideChatForRecord(record);
        void browserVerificationIpc.revoke(record);
        webSettingsIpc.revoke(record);
        devDiscoveryIpc.revoke(record);
        record.backend?.webBinding?.cancelCurrent();
        record.backend?.mcpBinding?.invalidateScope();
        if (previous?.id) browserCheck.forget(previous.id); // r3-missions: origin approvals end with their session
        if (previous?.id) queueWorktreeSessionClose(previous.id);
        rememberRecordSession(record);
      },
      withNativeMutation: withNativeWorkspaceMutation,
      beforeMutatingRun: (record) => withNativeWorkspaceMutation(record, () => {}),
      onStopRequested(record, session) {
        // r3-missions: artifact feedback waiting for this run never starts a model request after Stop.
        artifactIdleQueue.fence(record);
        // Invalidate concurrent operator authorizations; settlement waits until Pi has applied its abort.
        fenceBackendOperator(record, "stop");
        // Outside-file cards refuse decisions now and settle only in onStopAborted.
        projectEnvironment.onStopRequested(record);
        // Git publication runs outside the Agent loop, so its pending commit or push stops immediately.
        gitPublishHost.stopScope({ cwd: record.config.cwd, sessionId: session?.id });
      },
      onStopAborted(record, session) {
        // Settling outside-file cards releases their tool calls, so it waits until Pi has applied its abort.
        projectEnvironment.onStop(record);
        cancelBackendOperator(record, "stop");
        revokeAssistScope(record, "stop");
        record.backend?.mcpBinding?.cancelCurrent();
        record.backend?.webBinding?.cancelCurrent();
        if (session?.id && workspaceToolsEnabled(record.config)) rulesIpc.cancelHooks({ sessionId: session.id, cwd: record.config.cwd });
      },
      prepareWorkspaceReferences,
      preparePdfEvidence: pdfEvidence.prepare,
      prepareTranscriptQuotes: (record, message, quotes, assertCurrent) => composerAssist.preparePrompt(record, message, quotes, assertCurrent),
      prepareProjectReferences: (...args) => projectEnvironment.prepareProjectReferences(...args),
      openForkWindow: (record, session, { inheritSessionSelection = true } = {}) =>
        createWindow({ ...record.config, routeTier: "full", cwd: session.cwd, sessionPath: session.path, inheritSessionSelection }),
    });
    // r3-ux: checkpoints older than 30 days are swept once per run (every new checkpoint also sweeps).
    setTimeout(() => void workbenchRuntime?.checkpoints.sweep().catch(() => undefined), 20_000).unref?.();
  }
  return workbenchRuntime;
}

async function openWorkbenchTask(record, id) {
  const workbench = getWorkbench();
  workbench.assertOpen(record);
  const callerCwd = record.config.cwd;
  const mission = await missionIpc.taskSession(record, id);
  if (!mission) return workbench.openTask(record, id);

  return workbench.replace(record, async () => {
    if (!workspaceToolsEnabled(record.config) || !pathsEqual(callerCwd, record.config.cwd)) {
      throw new Error("当前计划的项目目录已变更");
    }
    const verifyReleased = () => {
      workbench.assertOpen(record);
      if (missionIpc.usesWorktree(mission.workspaceId)) throw new Error("此工作树仍由计划任务使用");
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

function bindBackendMcp(record, backend) {
  if (!ecosystemRuntime || !workspaceToolsEnabled(backend.config)) return undefined;
  return bindDesktopMcp({ broker: ecosystemRuntime.broker, record, backend, assertRecord: assertEcosystemRecord,
    lifecycle: (record) => workbenchRuntime?.life(record),
    allowExternalCalls: (record) => normalizePermissionMode(record.config.permissionMode) !== "plan",
  });
}

function makeBackend(record, config) {
  return new PiBackend(record.window, config, (backend, channel, payload) => {
    workbenchRuntime?.observe(record, backend, channel, payload);
    if (backend === record.backend && channel === "backend:status" && (payload.state === "stopped" || payload.state === "error")) {
      closeSideChatForRecord(record);
      void browserVerificationIpc.revoke(record);
      webSettingsIpc.revoke(record);
      devDiscoveryIpc.revoke(record);
      revokeAssistScope(record);
    }
    if (channel === "pi:event") composerAssist.observe(record, backend, payload);
    // r2-safety: remember dialogs only the renderer can answer, so a renderer crash can settle them.
    if (channel === "pi:event") trackRendererDialog(record, backend, payload);
    // r3-safety: plan cards are answered only through workbench:plan-decision.
    if (channel === "pi:event") permissionModes().trackDialog(record, backend, payload);
    if (backend === record.backend && channel === "pi:event" && payload.type === "tool_execution_end" &&
      (payload.toolName === "publish_artifact" || payload.toolName === "beichen_submit_plan") && !payload.isError) invalidateWorkbenchArtifacts([record]);
    // r3-missions: feedback that waited for this run goes out once it settles on its own.
    if (backend === record.backend && channel === "pi:event" && payload.type === "agent_settled") void artifactIdleQueue.settled(record);
    // r4-plugins: a plugin change that needs a new Pi waits for the run to settle.
    if (backend === record.backend && channel === "pi:event" && payload.type === "agent_settled") pluginHost?.settled(record);
    // P0-8: persist active session path per workspace after each completed turn.
    if (backend === record.backend && channel === "pi:event" && (payload.type === "agent_end" || payload.type === "agent_settled")) {
      rememberRecordSession(record, backend);
    }
  }, { filterEnvironment: withoutWorkbenchBrokerEnvironment, bindMcp: (backend) => bindBackendMcp(record, backend),
    bindWeb: (backend) => bindBackendWeb(record, backend), bindOperator: (backend) => bindBackendOperator(record, backend),
    bindComposer: (backend) => bindBackendComposer(backend),
    // The project-env binding is composed with delegate_task (electron/orchestration/delegation.cjs)
    // and, r3-missions, browser_check (electron/browser-verifier/check.cjs).
    bindProjectEnv: (backend) => workspaceToolsEnabled(backend.config)
      ? composeBindings(projectEnvironment.bindBackend(record, backend), delegation.bindBackend(record, backend),
        permissionModes().bindBackend(record, backend), browserCheck.bindBackend(record, backend),
        wave2Domains?.bindBackend(record, backend)) : undefined,
    documents: nativeDocuments(config) });
}

class PiBackend {
  constructor(ownerWindow, config, observeEvent = undefined, { filterEnvironment, bindMcp, bindWeb, bindOperator, bindComposer, bindProjectEnv, documents } = {}) {
    this.ownerWindow = ownerWindow;
    this.config = config;
    this.observeEvent = observeEvent;
    this.filterEnvironment = filterEnvironment;
    this.bindMcp = bindMcp;
    this.bindWeb = bindWeb;
    this.bindOperator = bindOperator;
    this.bindComposer = bindComposer;
    this.bindProjectEnv = bindProjectEnv;
    this.documents = documents;
    this.child = null;
    this.stdoutBuffer = "";
    this.stderrTail = [];
    this.pending = new Map();
    this.sequence = 0;
    this.nativeEvents = new EventEmitter();
    this.readySignalSent = false;
    this.stopPromise = null;
    this.contextEnabled = allowsContextReports(config);
  }

  emit(channel, payload) {
    try {
      this.observeEvent?.(this, channel, payload);
    } catch {
      if (!this.ownerWindow.isDestroyed()) this.ownerWindow.webContents.send("workbench:tasks", null);
    }
    if (channel === "pi:event") this.nativeEvents.emit("pi", payload);
    if (channel === "backend:status" && (payload.state === "stopped" || payload.state === "error")) {
      this.nativeEvents.emit("pi", { type: "worker_exit" });
    }
    if (!this.ownerWindow.isDestroyed()) {
      // r3-ux: the renderer gets accumulated tool output at most 10 times a second per tool (observers above see every event).
      this.rendererEvents ??= createRendererEventCoalescer((name, data) => {
        if (!this.ownerWindow.isDestroyed()) this.ownerWindow.webContents.send(name, data);
      });
      this.rendererEvents.send(channel, payload);
    }
  }

  onNativeEvent(listener) {
    this.nativeEvents.on("pi", listener);
    return () => this.nativeEvents.off("pi", listener);
  }

  releaseToolBindings() {
    this.mcpBinding?.revoke();
    this.mcpBinding = undefined;
    this.webBinding?.close();
    this.webBinding = undefined;
    const operator = this.operatorBinding;
    this.operatorBinding = undefined;
    try { operator?.dispose(); } catch { process.stderr.write("Operator question settlement unavailable.\n"); }
    this.projectEnvBinding?.close();
    this.projectEnvBinding = undefined;
  }

  buildArgs() {
    const profile = getProfile(this.config.profile);
    const lightRoute = this.config.routeTier === "light";
    // Never let an opened folder trust itself: a trusted project's .pi/settings.json can name an arbitrary
    // package-manager executable that Pi runs on the host for missing project packages before any permission check.
    const args = ["--mode", "rpc", "--no-approve"];
    // r4-plugins: enabled plugins add skills and prompt templates; approved ones add Pi extensions (and their tools).
    const plugins = pluginPiContributions(this.config);
    this.pluginKey = plugins.key;

    if (!this.config.sessionPath || !this.config.inheritSessionSelection) {
      if (this.config.provider) args.push("--provider", this.config.provider);
      if (this.config.modelId) args.push("--model", this.config.modelId);
      args.push("--thinking", this.config.thinkingLevel || profile.recommendedThinking);
    }
    if (this.config.sessionPath) args.push("--session", this.config.sessionPath);

    args.push("--system-prompt", buildSystemPrompt(this.config.surface, this.config.profile, this.config.routeTier));

    if (lightRoute) {
      args.push("--no-tools", "--no-skills", "--no-extensions", "--no-prompt-templates", "--no-context-files");
    } else if (this.config.surface === "chatgpt") {
      args.push("--no-tools");
    } else if (!workspaceToolsEnabled(this.config)) {
      // r2-safety: an unknown surface or route never starts Pi with built-in tools the permission extension does not gate.
      args.push("--no-tools", "--no-skills", "--no-extensions", "--no-prompt-templates");
    } else {
      const tools = ["read", POWERSHELL_TOOL, "edit", "write", "grep", "find", "ls"];
      if (this.contextEnabled) tools.push("beichen_recall_tool_result");
      if (workspaceToolsEnabled(this.config)) tools.push("apply_patch", "multi_edit", "read_artifact", "publish_artifact");
      if (this.mcpBinding) tools.push("mcp_list", "mcp_call");
      if (this.webBinding) tools.push("web_search", "web_fetch");
      if (this.operatorBinding) tools.push("AskUserQuestion", "TodoWrite");
      if (this.documents) tools.push("read_document");
      if (this.projectEnvBinding) tools.push(...this.projectEnvBinding.tools);
      tools.push(...plugins.tools.filter((tool) => !tools.includes(tool)));
      args.push("--no-extensions");
      args.push("--tools", tools.join(","));
      if (workspaceToolsEnabled(this.config)) args.push("--extension", resolveRulesExtension(), "--extension", resolvePermissionExtension());
      args.push("--extension", resolveContextExtension());
      if (workspaceToolsEnabled(this.config)) args.push("--extension", resolveWorkspaceExtension());
      if (workspaceToolsEnabled(this.config)) args.push("--extension", resolveArtifactExtension());
      if (this.mcpBinding) args.push("--extension", resolveMcpExtension());
      if (this.webBinding) args.push("--extension", unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "web-tools.ts")));
      if (this.operatorBinding) args.push("--extension", resolveOperatorExtension());
      if (this.documents) args.push("--extension", this.documents.extension);
      if (this.composerAssist) args.push("--extension", resolveComposerExtension());
      for (const extension of this.projectEnvBinding?.extensions ?? []) args.push("--extension", extension);
      // r2-safety: a folder the person explicitly trusted adds its skills and prompt templates (text only).
      args.push(...projectEnvironment.trustArgs(this.config.cwd));
      args.push(...plugins.args);
    }

    return args;
  }

  start() {
    if (this.child) return;
    if (this.stopPromise) throw new Error("Pi 引擎正在停止");

    // A PiBackend instance can be reused after an unexpected process exit.  All
    // process-scoped state must therefore be reset before every spawn.
    this.readySignalSent = false;
    this.stdoutBuffer = "";
    this.stderrTail = [];
    this.stderrReader = new PiStderrReader();
    this.contextRun = 0;
    this.contextTransitions = 0;
    this.rawContextTransitions = [];
    this.clearContextReport();
    this.releaseToolBindings();
    applyCustomApiEnvironment();
    const cliPath = resolvePiCli();
    const profile = getProfile(this.config.profile);
    try { this.mcpBinding = this.bindMcp?.(this); }
    catch { process.stderr.write("MCP broker binding unavailable.\n"); }
    try { this.webBinding = this.bindWeb?.(this); }
    catch { process.stderr.write("Web evidence broker binding unavailable.\n"); }
    try { this.operatorBinding = this.bindOperator?.(this); }
    catch { process.stderr.write("Operator broker binding unavailable.\n"); }
    try { this.composerAssist = this.bindComposer?.(this); }
    catch {
      this.composerAssist = undefined;
      process.stderr.write("Composer assist binding unavailable.\n");
    }
    try { this.projectEnvBinding = this.bindProjectEnv?.(this); }
    catch { process.stderr.write("Outside-file approval broker binding unavailable.\n"); }
    const env = {
      ...searchToolsEnvironment(this.filterEnvironment?.(process.env) ?? process.env, { exclude: [this.config.cwd] }),
      ...this.mcpBinding?.environment,
      ...this.webBinding?.environment,
      ...this.operatorBinding?.environment,
      ...this.composerAssist?.environment,
      ...this.projectEnvBinding?.environment,
      BEICHEN_CONTEXT_MODE: profile.contextMode,
      BEICHEN_CONTEXT_POLICY: this.contextEnabled ? normalizeContextPolicy(this.config.contextPolicy) : "off",
      BEICHEN_CONTEXT_TARGET_TOKENS: String(normalizeContextTarget(this.config.contextTargetTokens)),
      BEICHEN_WORKBENCH_WORKSPACE_STATE: workspaceToolsEnabled(this.config) ? workspaceStateDirectory() : "",
      BEICHEN_WORKBENCH_RULES_STATE: workspaceToolsEnabled(this.config) ? rulesRuntimeOptions().stateDir : "",
      BEICHEN_WORKBENCH_SESSION_DATABASE: sessionDatabasePath(),
      BEICHEN_WORKBENCH_SANDBOX_HELPER: resolveSandboxHelper(),
      BEICHEN_WORKBENCH_PERMISSION_MODE: normalizePermissionMode(this.config.permissionMode),
      BEICHEN_ARTIFACT_DATABASE: workspaceToolsEnabled(this.config) ? artifactDatabasePath() : "",
      BEICHEN_ARTIFACT_ACCESS: workspaceToolsEnabled(this.config) ? "publish" : "",
      BEICHEN_ARTIFACT_TASK_ID: "",
      BEICHEN_DOCUMENT_HOST: this.documents?.host ?? "",
      FORCE_COLOR: "0",
    };
    if (!app.isPackaged) env.ELECTRON_RUN_AS_NODE = "1";

    this.emit("backend:status", { state: "starting", message: "正在启动 Pi 引擎" });
    let child;
    try {
      child = spawn(resolveNodeRuntime(), [cliPath, ...this.buildArgs()], {
        cwd: this.config.cwd,
        env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      this.releaseToolBindings();
      this.emit("backend:status", {
        state: "error",
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    this.child = child;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk) => {
      if (this.child === child) this.consumeStdout(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (this.child === child) this.consumeStderr(chunk);
    });

    let finalized = false;
    const handleProcessError = (error) => {
      if (finalized || this.child !== child) return;
      finalized = true;
      this.child = null;
      this.releaseToolBindings();
      this.clearContextReport();
      this.emit("backend:status", { state: "error", message: error.message });
      this.rejectPending(error);
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // The process may have already exited after closing its input pipe.
        }
      }
    };

    // Without an error listener, an EPIPE from a crashed child can terminate the
    // Electron main process before the child-process exit event is delivered.
    child.stdin.on("error", handleProcessError);
    child.once("error", handleProcessError);

    child.once("exit", (code, signal) => {
      if (finalized) return;
      finalized = true;
      if (this.child !== child) return;
      this.stderrReader.finish((line) => this.rememberDiagnostic(line));
      const details = this.stderrTail.at(-1) || `Pi 已退出（${code ?? signal ?? "unknown"}）`;
      this.child = null;
      this.releaseToolBindings();
      this.clearContextReport();
      this.emit("backend:status", { state: "stopped", message: details });
      this.rejectPending(new Error(details));
    });
  }

  rememberDiagnostic(line) {
    this.stderrTail.push(line);
    if (this.stderrTail.length > DIAGNOSTIC_TAIL_LINES) this.stderrTail.shift();
  }

  clearContextReport() {
    this.eligibleContextRun = 0;
    this.nextContextReport = null;
    if (this.contextEnabled) this.emit("context:report", null);
  }

  consumeStderr(chunk) {
    let currentReport;
    this.stderrReader.consume(
      chunk,
      (report) => {
        if (!this.contextEnabled || this.contextTransitions || this.rawContextTransitions.length) return;
        if (report.run === this.eligibleContextRun) currentReport = report;
        // Stderr and stdout are independent pipes. Retain one report that
        // arrives before its corresponding agent_start on stdout.
        else if (report.run === this.contextRun + 1) this.nextContextReport = report;
      },
      (line) => this.rememberDiagnostic(line),
    );
    if (currentReport) this.emit("context:report", currentReport);
  }

  startContextRun() {
    this.contextRun += 1;
    const report = this.nextContextReport;
    this.nextContextReport = null;
    if (this.contextTransitions || this.rawContextTransitions.length) return;
    this.eligibleContextRun = this.contextRun;
    this.emit("context:report", report?.run === this.contextRun ? report : null);
  }

  consumeStdout(chunk) {
    this.stdoutBuffer += chunk;
    let newlineIndex;
    while ((newlineIndex = this.stdoutBuffer.indexOf("\n")) >= 0) {
      const raw = this.stdoutBuffer.slice(0, newlineIndex).replace(/\r$/, "");
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      if (!raw.trim()) continue;

      let message;
      try {
        message = JSON.parse(raw);
      } catch {
        this.rememberDiagnostic(`无法解析 Pi 输出：${raw.slice(0, 180)}`);
        continue;
      }

      if (!this.readySignalSent) {
        this.readySignalSent = true;
        this.emit("backend:status", { state: "ready", message: "Pi 引擎已就绪" });
      }

      if (message.type === "response" && message.id && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.success) pending.resolve(message.data ?? null);
        else pending.reject(new Error(message.error || `${message.command || "command"} failed`));
        continue;
      }
      if (message.type === "response" && this.rawContextTransitions.length) {
        const transitionIndex = this.rawContextTransitions.findIndex(
          (transition) => transition.type === message.command && transition.id === message.id,
        );
        if (transitionIndex >= 0) this.rawContextTransitions.splice(transitionIndex, 1);
      }

      if (message.type === "agent_start" && this.contextEnabled) this.startContextRun();
      if (message.type === "agent_settled" && workspaceToolsEnabled(this.config)) worktreeArchiveIpc.wake();
      this.emit("pi:event", message);
    }
  }

  async command(payload, timeoutMs, beforeWrite) {
    if (workspaceToolsEnabled(this.config) && GOVERNED_RUN_COMMANDS.has(payload.type)) {
      const capabilities = await this.nativeWorkbenchExtensions();
      if (!capabilities.permission) throw new Error(POLICY_REQUIRED);
      if (!capabilities.rules) throw new Error(RULES_REQUIRED);
    }
    beforeWrite?.();
    const result = await this.sendCommand(payload, timeoutMs);
    if (payload.type === "get_commands" && Array.isArray(result?.commands)) {
      return { ...result, commands: result.commands.filter(({ name }) => ![POLICY_COMMAND, RULES_COMMAND, OPERATOR_COMMAND, COMPOSER_COMMAND].includes(name)) };
    }
    return result;
  }

  async nativePermissionPolicyAvailable() {
    return (await this.nativeWorkbenchExtensions()).permission;
  }

  async nativeWorkbenchExtensions() {
    this.start();
    const child = this.child;
    const extensions = await this.sendCommand({ type: "get_commands" }, 15_000);
    if (child !== this.child) throw new Error("Pi 引擎在扩展检查期间已变更");
    const rules = extensions?.commands?.some(({ name, source, sourceInfo }) =>
      name === RULES_COMMAND && source === "extension" && pathsEqual(sourceInfo?.path, resolveRulesExtension()));
    const operator = this.operatorBinding && [OPERATOR_COMMAND, "grill-me"].every((command) =>
      extensions?.commands?.some(({ name, source, sourceInfo }) =>
        name === command && source === "extension" && pathsEqual(sourceInfo?.path, resolveOperatorExtension())));
    return { permission: hasNativePermissionPolicy(extensions?.commands, resolvePermissionExtension()), rules: rules === true,
      operator: operator === true };
  }

  sendCommand(payload, timeoutMs) {
    this.start();
    const child = this.child;
    const id = payload.id || `desktop-${Date.now()}-${++this.sequence}`;
    if (this.pending.has(id)) return Promise.reject(new Error("Pi 命令 ID 已在使用"));
    const command = { ...payload, id };
    const effectiveTimeout =
      timeoutMs || (payload.type === "compact" || payload.type === "export_html" ? 10 * 60_000 : 120_000);

    const changesContextScope = this.contextEnabled && CONTEXT_SCOPE_COMMANDS.has(payload.type);
    if (changesContextScope) {
      this.contextTransitions += 1;
      this.clearContextReport();
    }
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${payload.type} 超时`));
      }, effectiveTimeout);
      this.pending.set(id, { resolve, reject, timer });

      try {
        child.stdin.write(`${JSON.stringify(command)}\n`, (error) => {
          if (!error || !this.pending.has(id)) return;
          clearTimeout(timer);
          this.pending.delete(id);
          reject(error);
        });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
    if (!changesContextScope) return response;
    return response.finally(() => {
      if (this.child === child) this.contextTransitions -= 1;
    });
  }

  raw(payload) {
    this.start();
    const child = this.child;
    let transition;
    if (this.contextEnabled && CONTEXT_SCOPE_COMMANDS.has(payload?.type)) {
      transition = { type: payload.type, id: payload.id };
      this.rawContextTransitions.push(transition);
      this.clearContextReport();
    }
    return new Promise((resolve, reject) => {
      const onWritten = (error) => {
        if (!error) {
          resolve();
          return;
        }
        if (transition && this.child === child) {
          this.rawContextTransitions = this.rawContextTransitions.filter((pending) => pending !== transition);
        }
        reject(error);
      };
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`, onWritten);
      } catch (error) {
        onWritten(error);
      }
    });
  }

  rejectPending(error) {
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.pending.clear();
  }

  async stop() {
    if (this.stopPromise) return this.stopPromise;
    if (!this.child) return;
    const child = this.child;
    this.child = null;
    this.releaseToolBindings();
    this.nativeEvents.emit("pi", { type: "worker_exit" });
    this.clearContextReport();
    this.rejectPending(new Error("Pi 引擎正在重启"));

    // The stop is done when the process is gone AND its pipes are closed (see app/child-stop.cjs), so no pipe flush is
    // still queued for libuv when the app goes on to quit.
    const stopPromise = stopChild(child, { timers: { setTimeout, clearTimeout } });

    this.stopPromise = stopPromise;
    try {
      await stopPromise;
    } finally {
      if (this.stopPromise === stopPromise) this.stopPromise = null;
    }
  }
}

// r4-settings: with no remembered workspace the agent starts in a scratch folder of its own
// (<userData>/scratch), never in the whole Documents tree. The first-run setup offers to pick a project.
function scratchFolder() {
  const folder = path.join(app.getPath("userData"), "scratch");
  fs.mkdirSync(folder, { recursive: true });
  return folder;
}

// If the scratch folder cannot be created, a scratch folder under the temp directory stands in for it.
// Never the home folder: that is a far broader tree than the agent should start in.
function defaultWorkingFolder() {
  for (const candidate of [() => scratchFolder(), () => {
    const folder = path.join(os.tmpdir(), "beichen-pi-scratch");
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  }]) {
    try {
      const folder = candidate();
      if (fs.statSync(folder).isDirectory()) return folder;
    } catch {
      // Try the next candidate.
    }
  }
  return os.tmpdir();
}

function createInitialConfig(overrides = {}) {
  const appSettings = readAppSettings();
  const piDefaults = getPiDefaults();
  const stored = appSettings.defaults || {};
  // createInitialConfig is only called from createWindow after app.whenReady(),
  // so Electron's userData path is available here.
  const defaultCwd = defaultWorkingFolder();
  const requestedCwd = overrides.cwd || stored.cwd || defaultCwd;
  let cwd = defaultCwd;
  if (typeof requestedCwd === "string" && requestedCwd.trim()) {
    try {
      if (fs.statSync(requestedCwd).isDirectory()) cwd = requestedCwd;
    } catch {
      // Missing or inaccessible saved workspaces fall back to the scratch folder.
    }
  }
  const profile = visibleProfileId(overrides.profile || stored.profile || "codex");

  const restoredSession = !overrides.sessionPath && overrides.freshSession !== true
    ? resolveSavedSession(appSettings, cwd)
    : undefined;
  const effectiveCwd = restoredSession?.cwd || cwd;

  return {
    cwd: effectiveCwd,
    surface: overrides.surface || stored.surface || "codex",
    profile,
    routeTier: overrides.routeTier || "full",
    provider: overrides.provider || stored.provider || piDefaults.provider,
    modelId: overrides.modelId || stored.modelId || piDefaults.modelId,
    thinkingLevel: overrides.thinkingLevel || stored.thinkingLevel || getProfile(profile).recommendedThinking,
    // r2-safety: an explicit override (a fork of this window) keeps its mode; a fresh window or restart uses the folder's remembered mode.
    permissionMode: overrides.permissionMode && (overrides.permissionMode !== "bypass" || permissionPreferences.bypassUnlocked(appSettings))
      ? normalizePermissionMode(overrides.permissionMode) : permissionPreferences.resolveStartupMode(appSettings, effectiveCwd).mode,
    contextPolicy: normalizeContextPolicy(overrides.contextPolicy ?? stored.contextPolicy),
    contextTargetTokens: normalizeContextTarget(overrides.contextTargetTokens ?? stored.contextTargetTokens),
    composerSuggestions: (overrides.composerSuggestions ?? stored.composerSuggestions) === true,
    sessionPath: overrides.sessionPath || restoredSession?.sessionPath,
    inheritSessionSelection: Boolean(overrides.inheritSessionSelection),
  };
}

function windowsHasRecord(win) {
  for (const record of windows.values()) if (record.window === win && !record.closed) return true;
  return false;
}

// The window background and the native caption start in the colours the renderer last reported through
// window:set-title-bar-overlay (the resolved theme's canvas and muted text), so a light theme never opens dark.
// Obsidian, the default theme, is the fallback for a profile that has not reported yet.
const DEFAULT_WINDOW_CHROME = Object.freeze({ color: "#1c1c1b", symbolColor: "#bfbcb5", height: 44 });
const OVERLAY_COLOR = /^#[0-9a-f]{6}$/i;
function savedWindowChrome(settings) {
  const saved = settings?.windowChrome;
  return saved && OVERLAY_COLOR.test(saved.color) && OVERLAY_COLOR.test(saved.symbolColor)
    && Number.isInteger(saved.height) && saved.height >= 32 && saved.height <= 64 ? saved : DEFAULT_WINDOW_CHROME;
}

function createWindow(overrides = {}) {
  const config = createInitialConfig(overrides);
  // r4: the first window opens where the last one closed; later ones cascade (electron/app/window-state.cjs).
  const { screen } = require("electron");
  const startSettings = readAppSettings();
  const chrome = savedWindowChrome(startSettings);
  const bounds = initialBounds(startSettings.windowState, screen.getAllDisplays(), screen.getPrimaryDisplay().workArea,
    BrowserWindow.getAllWindows().filter((entry) => !entry.isDestroyed() && windowsHasRecord(entry)).length);
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 980,
    minHeight: 660,
    // Round 4: native Windows caption buttons (Snap Layouts, high contrast) over the renderer's own title bar.
    // The renderer recolours the overlay per theme through window:set-title-bar-overlay.
    ...(process.platform === "win32"
      ? { titleBarStyle: "hidden", titleBarOverlay: { color: chrome.color, symbolColor: chrome.symbolColor, height: chrome.height } }
      : { frame: false }),
    backgroundColor: chrome.color,
    title: "北辰 Pi",
    icon: ICON_PATH,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Packaged builds ship without DevTools; development keeps them.
      devTools: !app.isPackaged,
    },
  });

  const webContentsId = win.webContents.id;
  const record = { window: win, config, backend: null, backendRestartPromise: null, closed: false,
    initialWorkbenchReview: overrides.initialWorkbenchReview };
  windows.set(webContentsId, record);

  const allowedRendererPermissions = new Set(["clipboard-sanitized-write"]);
  win.webContents.session.setPermissionCheckHandler((_webContents, permission) =>
    allowedRendererPermissions.has(permission));
  win.webContents.session.setPermissionRequestHandler((_webContents, permission, callback) =>
    callback(allowedRendererPermissions.has(permission)));

  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    const currentUrl = win.webContents.getURL();
    if (currentUrl && isSameDocumentNavigation(currentUrl, url)) return;
    event.preventDefault();
    openExternalSafely(url);
  });

  if (bounds.maximized) win.maximize();
  trackWindowState(win, (windowState) => writeAppSettings((current) => ({ ...current, windowState })));
  // r4: the native Cut/Copy/Paste/spelling menu; renderer menus prevent it where they offer their own.
  attachContextMenu(win, { Menu, clipboard, openLink: (url) => openExternalSafely(url),
    localeFor: () => record.uiLocale ?? (app.getLocale().toLowerCase().startsWith("zh") ? "zh" : "en") });
  let appNavigationStarted = false;
  let readyToShow = false;
  const onAppLoaded = (callback) => {
    const listener = () => {
      if (win.isDestroyed()) return;
      const url = win.webContents.getURL();
      if (!url || url === "about:blank") return;
      win.webContents.removeListener("did-finish-load", listener);
      callback();
    };
    win.webContents.on("did-finish-load", listener);
  };
  win.once("ready-to-show", () => {
    readyToShow = true;
    if (appNavigationStarted && !win.isDestroyed()) win.show();
  });
  win.on("closed", () => {
    record.rendererWatch?.dispose();
    rejectAuthPromptsForSender(webContentsId);
    const current = windows.get(webContentsId);
    if (current) {
      current.closed = true;
      closeSideChatForRecord(current);
      revokeAssistScope(current);
      const settling = current.backend || current.backendRestartPromise || workbenchRuntime?.life(current).transition
        ? trackBackendStop(current) : undefined;
      settleWorkbenchWindow(current, settling);
      windows.delete(webContentsId);
    }
  });

  // Electron 44 pushes sandboxed renderer startupData over Mojo on navigation commit.
  // Committing about:blank first initializes the initial frame's startupData binding
  // before the file:// renderer swap, preventing null startupData errors on cold launch.
  const loadApp = () => {
    if (win.isDestroyed()) return;
    appNavigationStarted = true;
    // r2-safety: attach renderer recovery right before the app document loads so about:blank priming never fires onReplaced.
    record.rendererWatch = watchRenderer(win, {
      onGone(details) {
        record.rendererRecovered = details;
        settleOrphanedDialogs(record);
      },
      // r3-safety: a reload (Ctrl+R) also leaves the old page's approval and plan cards unanswerable: settle them as not approved.
      onReplaced() { settleOrphanedDialogs(record); },
      onGiveUp() {
        const zh = app.getLocale().toLowerCase().startsWith("zh");
        void dialog.showMessageBox(win, { type: "error", noLink: true, cancelId: 1, defaultId: 0,
          buttons: zh ? ["重新加载", "关闭窗口"] : ["Reload", "Close window"],
          message: zh ? "此窗口多次意外退出。" : "This window stopped unexpectedly several times.",
          detail: zh ? "会话仍在后台运行。可以重新加载窗口，或关闭它。" : "The session is still running. Reload the window or close it." })
          .then(({ response }) => {
            if (win.isDestroyed()) return;
            if (response === 0) {
              // Choosing Reload starts a fresh crash count, so the next crash reloads on its own again.
              record.rendererWatch?.reset();
              win.webContents.reload();
            }
            else win.close();
          }, () => undefined);
      },
    });
    onAppLoaded(() => {
      if (readyToShow && !win.isDestroyed() && !win.isVisible()) win.show();
    });
    if (process.env.VITE_DEV_SERVER_URL) {
      void win.loadURL(process.env.VITE_DEV_SERVER_URL);
    } else {
      void win.loadFile(path.join(ROOT_DIR, "dist", "index.html"));
    }
  };
  void win.loadURL("about:blank").then(loadApp, loadApp);

  const captureArg = process.argv.find((arg) => arg.startsWith("--capture-ui="));
  const smokeArg = process.argv.find((arg) => arg.startsWith("--smoke-output="));
  const controlsSmokeArg = process.argv.find((arg) => arg.startsWith("--smoke-controls-output="));
  const customApiSmokeArg = process.argv.find((arg) => arg.startsWith("--smoke-custom-api-output="));
  const fixesSmokeArg = process.argv.find((arg) => arg.startsWith("--smoke-fixes-output="));
  const contextBenchmarkArg = process.argv.find((arg) => arg.startsWith("--benchmark-context-output="));
  const liveThinkingSmokeArg = process.argv.find((arg) => arg.startsWith("--smoke-live-thinking-output="));
  if (liveThinkingSmokeArg) {
    const liveThinkingOutputPath = liveThinkingSmokeArg.slice("--smoke-live-thinking-output=".length);
    onAppLoaded(() => {
      setTimeout(async () => {
        const settingsFile = appSettingsPath();
        const settingsExisted = fs.existsSync(settingsFile);
        const settingsSnapshot = settingsExisted ? fs.readFileSync(settingsFile) : null;
        const original = { ...record.config };
        const report = { success: false, profile: "ghost" };
        let sessionFile;
        try {
          await restartBackend(record, {
            cwd: original.cwd,
            surface: "codex",
            profile: "ghost",
            routeTier: "full",
            provider: original.provider,
            modelId: original.modelId,
            thinkingLevel: "max",
            sessionPath: undefined,
          });
          const backend = ensureBackend(record);
          await backend.command({
            type: "prompt",
            message: "这是实时 thinking 界面验证，不要调用任何工具。请在内部详细比较四种分布式一致性协议在双区域故障、网络分区、写入延迟和恢复复杂度方面的差异，完成充分推理后最终只输出一行推荐。",
          });
          const deadline = Date.now() + 3 * 60_000;
          let observation;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 350));
            observation = await win.webContents.executeJavaScript(`(() => {
              const panel = document.querySelector('.thinking-only-message.live .thinking-content');
              const liveBadge = document.querySelector('.thinking-only-message.live .reasoning-live-badge');
              return {
                thinkingChars: panel?.innerText?.length || 0,
                liveBadge: liveBadge?.textContent?.trim() || '',
                thinkingOnly: Boolean(document.querySelector('.thinking-only-message.live')),
                toolTimelineVisible: Boolean(document.querySelector('.tool-timeline')),
              };
            })()`);
            if (observation?.thinkingChars >= 120 && observation?.liveBadge) break;
            const state = await backend.command({ type: "get_state" });
            if (!state?.isStreaming) break;
          }
          const image = await win.webContents.capturePage();
          fs.mkdirSync(path.dirname(liveThinkingOutputPath), { recursive: true });
          fs.writeFileSync(liveThinkingOutputPath, image.toPNG());
          const stateDuringCapture = await backend.command({ type: "get_state" });
          report.observation = observation;
          report.stateDuringCapture = { isStreaming: stateDuringCapture?.isStreaming, thinkingLevel: stateDuringCapture?.thinkingLevel };
          report.success = Boolean(
            observation?.thinkingChars >= 120 &&
            observation?.liveBadge &&
            observation?.thinkingOnly &&
            !observation?.toolTimelineVisible &&
            stateDuringCapture?.isStreaming
          );
          if (stateDuringCapture?.isStreaming) await backend.command({ type: "abort" });
          const settleDeadline = Date.now() + 30_000;
          while (Date.now() < settleDeadline) {
            const state = await backend.command({ type: "get_state" });
            if (!state?.isStreaming) {
              sessionFile = state?.sessionFile;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        } catch (error) {
          report.error = error instanceof Error ? error.message : String(error);
        } finally {
          if (record.backend) {
            await record.backend.stop();
            record.backend = null;
          }
          if (sessionFile) {
            const sessionsRoot = path.join(PI_AGENT_DIR, "sessions");
            const safe = isPathInside(sessionsRoot, sessionFile);
            try {
              if (safe && fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile);
              report.sessionCleanup = { safe, removed: safe && !fs.existsSync(sessionFile) };
              if (!report.sessionCleanup.removed) report.success = false;
            } catch (error) {
              report.sessionCleanup = { safe, removed: false, error: error instanceof Error ? error.message : String(error) };
              report.success = false;
            }
          } else {
            report.sessionCleanup = { safe: false, removed: false, error: "Session file was unavailable after live capture" };
            report.success = false;
          }
          try {
            if (settingsExisted && settingsSnapshot) fs.writeFileSync(settingsFile, settingsSnapshot);
            else if (fs.existsSync(settingsFile)) fs.unlinkSync(settingsFile);
            report.settingsRestored = true;
          } catch (error) {
            report.settingsRestored = false;
            report.settingsRestoreError = error instanceof Error ? error.message : String(error);
            report.success = false;
          }
          fs.writeFileSync(`${liveThinkingOutputPath}.json`, `${JSON.stringify(report, null, 2)}\n`, "utf8");
          app.exit(report.success ? 0 : 1);
        }
      }, 1800);
    });
  } else if (contextBenchmarkArg) {
    const benchmarkOutputPath = contextBenchmarkArg.slice("--benchmark-context-output=".length);
    onAppLoaded(() => {
      setTimeout(async () => {
        const settingsFile = appSettingsPath();
        const settingsExisted = fs.existsSync(settingsFile);
        const settingsSnapshot = settingsExisted ? fs.readFileSync(settingsFile) : null;
        const original = { ...record.config };
        const generatedSessionFiles = [];
        const report = {
          success: false,
          model: { provider: original.provider, id: original.modelId },
          requestedThinkingLevel: "max",
          modes: [],
        };
        const requestedProfilesArg = process.argv.find((arg) => arg.startsWith("--benchmark-context-profiles="));
        const allowedProfiles = ["codex", "ultra", "quantum", "ghost"];
        const requestedProfiles = requestedProfilesArg
          ?.slice("--benchmark-context-profiles=".length)
          .split(",")
          .map((profile) => profile.trim())
          .filter((profile) => allowedProfiles.includes(profile));
        const profiles = requestedProfiles?.length ? [...new Set(requestedProfiles)] : allowedProfiles;
        const prompts = [
          `这是上下文占用基准的第 1 轮，禁止调用任何工具或读取文件。请在内部充分推理：为六个服务 A-F 设计两区域部署。约束：A 与 B 不得同区；C 必须与 A 同区；D 依赖 B 和 C；E 只能在区域二但故障时要由区域一接管；F 必须靠近 D；区域一容量 11，区域二容量 10；A-F 容量分别为 3、4、2、3、2、3；跨区依赖每条成本 5，同区成本 1；还要满足任一区域故障后核心链 A/C/D/F 中至少三个服务可在剩余区域以降级容量运行。比较可行方案并找出最低成本稳健方案。最终只输出一行：T1:<部署>|<成本>|<故障结论>。`,
          `这是同一基准的第 2 轮，禁止调用工具。沿用上一轮状态并充分推理：现在区域二容量下降 2，B 的容量需求增加 1，新增约束是 D 与 F 在正常状态必须同区，但故障恢复时允许拆分；迁移一个服务成本 4，跨区依赖成本仍为 5。判断应保留原方案、局部迁移还是重新布局，并验证两种单区故障。最终只输出一行：T2:<策略>|<迁移集合>|<新成本>|<是否满足>。`,
          `这是同一基准的第 3 轮，禁止调用工具。继续沿用前两轮结论并充分推理：加入三档流量低/中/高，概率 0.25/0.5/0.25；高流量时 A、B、D 各增加容量 1；每单位预留容量成本 2，故障时每个未恢复核心服务罚分 20。比较至少三个候选布局的期望成本、最坏情况和迁移代价，不能只看平均值。最终只输出一行：T3:<首选布局>|<期望成本>|<最坏成本>|<关键理由>。`,
          `这是同一基准的第 4 轮，禁止调用工具。基于前三轮完整状态做最终压力复核：区域一发生故障的概率调整为 0.08，区域二为 0.12，同时要求正常状态跨区依赖不超过两条、任一故障下核心链恢复时间不超过 8 分钟；A/C 恢复各 2 分钟，B/D/F 各 3 分钟，可并行两项。检查前一轮首选是否仍最优，必要时修正，并给出唯一最终方案。最终只输出一行：T4:<最终布局>|<正常跨区数>|<最坏恢复时间>|<总评>。`,
        ];

        const sumUsage = (messages) => messages
          .filter((message) => message?.role === "assistant" && message.usage)
          .reduce((totals, message) => {
            for (const key of ["input", "output", "reasoning", "cacheRead", "cacheWrite", "totalTokens"]) {
              totals[key] += Number(message.usage?.[key] || 0);
            }
            return totals;
          }, { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 });

        const runTurn = async (backend, prompt, turnNumber) => {
          const beforeMessages = await backend.command({ type: "get_messages" });
          const beforeCount = beforeMessages?.messages?.length || 0;
          await backend.command({ type: "prompt", message: prompt });
          const deadline = Date.now() + 5 * 60_000;
          let newMessages = [];
          let finalState;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 600));
            const [state, messageData] = await Promise.all([
              backend.command({ type: "get_state" }),
              backend.command({ type: "get_messages" }),
            ]);
            newMessages = (messageData?.messages || []).slice(beforeCount);
            finalState = state;
            if (!state?.isStreaming && newMessages.some((message) => message.role === "assistant")) break;
          }
          if (!newMessages.some((message) => message.role === "assistant")) {
            throw new Error(`第 ${turnNumber} 轮等待模型完成超时`);
          }
          const assistants = newMessages.filter((message) => message.role === "assistant");
          const failed = assistants.find((message) => message.stopReason === "error");
          if (failed) throw new Error(`第 ${turnNumber} 轮模型错误：${failed.errorMessage || "unknown"}`);
          const stats = await backend.command({ type: "get_session_stats" });
          const thinkingChars = assistants.reduce((sum, message) => sum + (
            Array.isArray(message.content)
              ? message.content.filter((block) => block.type === "thinking").reduce((blockSum, block) => blockSum + String(block.thinking || "").length, 0)
              : 0
          ), 0);
          const finalText = [...assistants].reverse().flatMap((message) =>
            Array.isArray(message.content)
              ? message.content.filter((block) => block.type === "text").map((block) => block.text || "")
              : [String(message.content || "")]
          ).find((text) => text.trim()) || "";
          const allAssistantText = assistants.flatMap((message) =>
            Array.isArray(message.content)
              ? message.content.filter((block) => block.type === "text").map((block) => String(block.text || ""))
              : [String(message.content || "")]
          ).join("\n");
          return {
            turn: turnNumber,
            context: stats?.contextUsage || null,
            usage: sumUsage(assistants),
            thinkingChars,
            assistantMessages: assistants.length,
            finalText: finalText.trim().slice(0, 300),
            internalMarkerLeak: /<\/?(?:reasoning_digest|reasoning_removed)(?:\s[^>]*)?>/i.test(allAssistantText),
            state: { sessionId: finalState?.sessionId, thinkingLevel: finalState?.thinkingLevel },
          };
        };

        try {
          for (const profile of profiles) {
            await restartBackend(record, {
              cwd: original.cwd,
              surface: "codex",
              profile,
              routeTier: "full",
              provider: original.provider,
              modelId: original.modelId,
              thinkingLevel: "max",
              sessionPath: undefined,
            });
            const backend = ensureBackend(record);
            const state = await backend.command({ type: "get_state" });
            const modeResult = {
              profile,
              model: state?.model ? { provider: state.model.provider, id: state.model.id } : null,
              effectiveThinkingLevel: state?.thinkingLevel,
              turns: [],
            };
            for (let index = 0; index < prompts.length; index += 1) {
              modeResult.turns.push(await runTurn(backend, prompts[index], index + 1));
            }
            const finalState = await backend.command({ type: "get_state" });
            const finalStats = await backend.command({ type: "get_session_stats" });
            modeResult.finalContext = finalStats?.contextUsage || null;
            modeResult.sessionTotals = finalStats?.tokens || null;
            report.modes.push(modeResult);
            if (finalState?.sessionFile) generatedSessionFiles.push(finalState.sessionFile);
            await backend.stop();
            record.backend = null;
          }
          report.success = report.modes.length === profiles.length && report.modes.every((mode) =>
            mode.turns.length === prompts.length && mode.turns.every((turn) => turn.context?.tokens != null && !turn.internalMarkerLeak));
        } catch (error) {
          report.error = error instanceof Error ? error.message : String(error);
        } finally {
          if (record.backend) {
            await record.backend.stop();
            record.backend = null;
          }
          const sessionsRoot = path.join(PI_AGENT_DIR, "sessions");
          report.sessionCleanup = generatedSessionFiles.map((sessionFile) => {
            const safe = isPathInside(sessionsRoot, sessionFile);
            try {
              if (safe && fs.existsSync(sessionFile)) fs.unlinkSync(sessionFile);
              return { file: path.basename(sessionFile), safe, removed: safe && !fs.existsSync(sessionFile) };
            } catch (error) {
              report.success = false;
              return { file: path.basename(sessionFile), safe, removed: false, error: error instanceof Error ? error.message : String(error) };
            }
          });
          if (report.sessionCleanup.length !== profiles.length || report.sessionCleanup.some((entry) => !entry.safe || !entry.removed)) {
            report.success = false;
          }
          try {
            if (settingsExisted && settingsSnapshot) {
              fs.writeFileSync(settingsFile, settingsSnapshot);
            } else if (fs.existsSync(settingsFile)) {
              fs.unlinkSync(settingsFile);
            }
            report.settingsRestored = true;
          } catch (error) {
            report.settingsRestored = false;
            report.settingsRestoreError = error instanceof Error ? error.message : String(error);
            report.success = false;
          }
          fs.mkdirSync(path.dirname(benchmarkOutputPath), { recursive: true });
          fs.writeFileSync(benchmarkOutputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
          app.exit(report.success ? 0 : 1);
        }
      }, 1800);
    });
  } else if (fixesSmokeArg) {
    const fixesOutputPath = fixesSmokeArg.slice("--smoke-fixes-output=".length);
    onAppLoaded(() => {
      setTimeout(async () => {
        const originalOpenExternal = shell.openExternal;
        const openedExternalUrls = [];
        const report = { success: false };
        try {
          shell.openExternal = async (url) => {
            openedExternalUrls.push(url);
          };
          const windowsBefore = BrowserWindow.getAllWindows().length;
          await win.webContents.executeJavaScript(`
            for (const url of [
              "https://example.com/docs",
              "mailto:test@example.com",
              "file:///C:/Windows/System32/calc.exe",
              "javascript:globalThis.__unsafeLinkExecuted = true",
              "data:text/html,unsafe"
            ]) {
              const anchor = document.createElement("a");
              anchor.href = url;
              anchor.target = "_blank";
              anchor.rel = "noopener noreferrer";
              anchor.click();
            }
          `);
          await new Promise((resolve) => setTimeout(resolve, 250));
          const windowsAfter = BrowserWindow.getAllWindows().length;
          const unsafeExecuted = await win.webContents.executeJavaScript("Boolean(globalThis.__unsafeLinkExecuted)");

          let authPromptRejected = false;
          const authSmokeId = crypto.randomUUID();
          pendingAuthPrompts.set(authSmokeId, {
            senderId: webContentsId,
            resolve() {},
            reject() { authPromptRejected = true; },
          });
          rejectAuthPromptsForSender(webContentsId, "smoke cleanup");

          Object.assign(report, {
            success:
              windowsAfter === windowsBefore &&
              !unsafeExecuted &&
              openedExternalUrls.length === 2 &&
              openedExternalUrls.includes("https://example.com/docs") &&
              openedExternalUrls.includes("mailto:test@example.com") &&
              authPromptRejected &&
              !pendingAuthPrompts.has(authSmokeId),
            windowsBefore,
            windowsAfter,
            unsafeExecuted,
            openedExternalUrls,
            authPromptRejected,
            authPromptRemoved: !pendingAuthPrompts.has(authSmokeId),
          });
        } catch (error) {
          report.error = error instanceof Error ? error.message : String(error);
        } finally {
          shell.openExternal = originalOpenExternal;
          fs.mkdirSync(path.dirname(fixesOutputPath), { recursive: true });
          fs.writeFileSync(fixesOutputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
          if (record.backend) await record.backend.stop();
          app.exit(report.success ? 0 : 1);
        }
      }, 1200);
    });
  } else if (customApiSmokeArg) {
    const customApiOutputPath = customApiSmokeArg.slice("--smoke-custom-api-output=".length);
    const customApiBaseArg = process.argv.find((arg) => arg.startsWith("--smoke-custom-api-base="));
    const customApiPromptArg = process.argv.find((arg) => arg.startsWith("--smoke-custom-api-prompt="));
    const customApiExpectedArg = process.argv.find((arg) => arg.startsWith("--smoke-custom-api-expected="));
    onAppLoaded(() => {
      setTimeout(async () => {
        const settingsFile = appSettingsPath();
        const modelsFile = path.join(PI_AGENT_DIR, "models.json");
        const settingsExisted = fs.existsSync(settingsFile);
        const modelsExisted = fs.existsSync(modelsFile);
        const settingsSnapshot = settingsExisted ? fs.readFileSync(settingsFile) : null;
        const modelsSnapshot = modelsExisted ? fs.readFileSync(modelsFile) : null;
        const secret = `beichen-smoke-${crypto.randomUUID()}`;
        const report = { success: false };
        try {
          const saved = await saveCustomApi(record, {
            name: "Beichen Custom API Smoke",
            baseUrl: customApiBaseArg?.slice("--smoke-custom-api-base=".length) || "http://127.0.0.1:65534/v1",
            api: "openai-completions",
            apiKey: secret,
            modelId: "beichen-smoke-model",
            modelName: "Beichen Smoke Model",
            contextWindow: 32768,
            maxTokens: 4096,
            reasoning: true,
            imageInput: false,
            extendedThinking: true,
            thinkingFormat: "openai",
            supportsDeveloperRole: false,
            authHeader: false,
            useApiKey: true,
          });
          const backend = ensureBackend(record);
          const [state, models] = await Promise.all([
            backend.command({ type: "get_state" }),
            backend.command({ type: "get_available_models" }),
          ]);
          const settingsText = fs.readFileSync(settingsFile, "utf8");
          const modelsText = fs.readFileSync(modelsFile, "utf8");
          const registered = (models?.models || []).some((model) =>
            model.provider === saved.providerId && model.id === saved.modelId);
          const encryptedAtRest = !settingsText.includes(secret) && settingsText.includes("encryptedApiKey");
          const modelsUseEnvironment = !modelsText.includes(secret) && modelsText.includes(envNameForProvider(saved.providerId));
          const publicShapeIsSafe = saved.customApis.every((entry) => !("apiKey" in entry) && !("encryptedApiKey" in entry));
          let promptVerified = true;
          let assistantText;
          if (customApiPromptArg) {
            const beforeMessages = await backend.command({ type: "get_messages" });
            const beforeAssistantCount = (beforeMessages?.messages || []).filter((message) => message.role === "assistant").length;
            await backend.command({ type: "prompt", message: customApiPromptArg.slice("--smoke-custom-api-prompt=".length) });
            const deadline = Date.now() + 45_000;
            while (Date.now() < deadline) {
              await new Promise((resolve) => setTimeout(resolve, 300));
              const [currentState, currentMessages] = await Promise.all([
                backend.command({ type: "get_state" }),
                backend.command({ type: "get_messages" }),
              ]);
              const assistants = (currentMessages?.messages || []).filter((message) => message.role === "assistant");
              if (!currentState?.isStreaming && assistants.length > beforeAssistantCount) {
                const lastAssistant = assistants.at(-1);
                assistantText = Array.isArray(lastAssistant?.content)
                  ? lastAssistant.content.filter((block) => block.type === "text").map((block) => block.text || "").join("")
                  : String(lastAssistant?.content || "");
                break;
              }
            }
            const expected = customApiExpectedArg?.slice("--smoke-custom-api-expected=".length);
            promptVerified = Boolean(assistantText) && (!expected || assistantText.includes(expected));
          }
          const deleted = await deleteCustomApi(record, saved.providerId);
          const removedFromPublicList = !deleted.customApis.some((entry) => entry.providerId === saved.providerId);
          Object.assign(report, {
            success:
              registered &&
              state?.model?.provider === saved.providerId &&
              state?.model?.id === saved.modelId &&
              encryptedAtRest &&
              modelsUseEnvironment &&
              publicShapeIsSafe &&
              promptVerified &&
              removedFromPublicList,
            providerId: saved.providerId,
            modelId: saved.modelId,
            registered,
            activeModel: state?.model ? { provider: state.model.provider, id: state.model.id } : null,
            encryptedAtRest,
            modelsUseEnvironment,
            publicShapeIsSafe,
            promptVerified,
            assistantText,
            removedFromPublicList,
          });
        } catch (error) {
          report.error = error instanceof Error ? error.message : String(error);
        } finally {
          if (record.backend) await record.backend.stop();
          try {
            if (settingsExisted && settingsSnapshot) {
              fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
              fs.writeFileSync(settingsFile, settingsSnapshot);
            } else if (fs.existsSync(settingsFile)) {
              fs.unlinkSync(settingsFile);
            }
            if (modelsExisted && modelsSnapshot) {
              fs.mkdirSync(path.dirname(modelsFile), { recursive: true });
              fs.writeFileSync(modelsFile, modelsSnapshot);
            } else if (fs.existsSync(modelsFile)) {
              fs.unlinkSync(modelsFile);
            }
            applyCustomApiEnvironment(readJson(settingsFile, {}));
            modelRuntimePromise = undefined;
            report.originalFilesRestored = true;
          } catch (restoreError) {
            report.originalFilesRestored = false;
            report.restoreError = restoreError instanceof Error ? restoreError.message : String(restoreError);
            report.success = false;
          }
          fs.mkdirSync(path.dirname(customApiOutputPath), { recursive: true });
          fs.writeFileSync(customApiOutputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
          app.exit(report.success ? 0 : 1);
        }
      }, 1800);
    });
  } else if (controlsSmokeArg) {
    const controlsOutputPath = controlsSmokeArg.slice("--smoke-controls-output=".length);
    onAppLoaded(() => {
      setTimeout(async () => {
        const original = { ...record.config, routeTier: "full" };
        const report = { success: false };
        let generatedSessionDir;
        let generatedSessionFile;
        try {
          let backend = ensureBackend(record);
          let before = await backend.command({ type: "get_state" });
          if (!before?.sessionFile || !fs.existsSync(before.sessionFile)) {
            const sessionId = before?.sessionId || crypto.randomUUID();
            const sessionsRoot = path.join(PI_AGENT_DIR, "sessions");
            fs.mkdirSync(sessionsRoot, { recursive: true });
            if (before?.sessionFile && isPathInside(sessionsRoot, before.sessionFile)) {
              generatedSessionFile = before.sessionFile;
              fs.mkdirSync(path.dirname(generatedSessionFile), { recursive: true });
            } else {
              generatedSessionDir = fs.mkdtempSync(path.join(sessionsRoot, "beichen-pi-session-smoke-"));
              generatedSessionFile = path.join(generatedSessionDir, `${new Date().toISOString().replace(/[:.]/g, "-")}_${sessionId}.jsonl`);
            }
            fs.writeFileSync(generatedSessionFile, `${JSON.stringify({
              type: "session",
              version: 3,
              id: sessionId,
              timestamp: new Date().toISOString(),
              cwd: record.config.cwd,
            })}\n`, "utf8");
            await restartBackend(record, { sessionPath: generatedSessionFile, routeTier: "full" });
            backend = ensureBackend(record);
            before = await backend.command({ type: "get_state" });
          }
          const available = await backend.command({ type: "get_available_thinking_levels" });
          const levels = available?.levels || ["off"];
          const requested = ["low", "medium", "off", "high", "xhigh", "max", "minimal"]
            .find((level) => levels.includes(level) && level !== before?.thinkingLevel) || before?.thinkingLevel || "off";
          const modelSwitch = before?.model
            ? await setRuntimeModel(record, before.model.provider, before.model.id)
            : null;
          const thinkingSwitch = await setRuntimeThinking(record, requested);
          const afterDirectSwitch = await backend.command({ type: "get_state" });
          const sameCwdVariant = process.platform === "win32"
            ? record.config.cwd.replace(/^([a-zA-Z]):/, (_match, drive) => `${drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase()}:`)
            : path.join(record.config.cwd, ".");
          const sessionFileBeforeSameCwdRestart = (await backend.command({ type: "get_state" }))?.sessionFile;
          await restartBackend(record, { cwd: sameCwdVariant, routeTier: "full" });
          backend = ensureBackend(record);
          const afterSameCwdRestart = await backend.command({ type: "get_state" });
          const sameCwdSessionPreserved = Boolean(before?.sessionId) && afterSameCwdRestart?.sessionId === before.sessionId;
          const alternateProfile = record.config.profile === "quantum" ? "ghost" : "quantum";
          await restartBackend(record, { profile: alternateProfile, routeTier: "full" });
          backend = ensureBackend(record);
          const afterProfileSwitch = await backend.command({ type: "get_state" });
          await restartBackend(record, { routeTier: "light" });
          backend = ensureBackend(record);
          const afterLightRouteSwitch = await backend.command({ type: "get_state" });
          Object.assign(report, {
            success:
              thinkingSwitch.level === requested &&
              afterDirectSwitch?.thinkingLevel === requested &&
              sameCwdSessionPreserved &&
              afterProfileSwitch?.thinkingLevel === requested &&
              afterLightRouteSwitch?.thinkingLevel === requested,
            before: {
              provider: before?.model?.provider,
              modelId: before?.model?.id,
              thinkingLevel: before?.thinkingLevel,
            },
            availableLevels: levels,
            requested,
            modelSwitch,
            thinkingSwitch,
            afterDirectSwitch: afterDirectSwitch?.thinkingLevel,
            sameCwdVariant,
            sameCwdSessionPreserved,
            sessionIdBefore: before?.sessionId,
            sessionFileBeforeSameCwdRestart,
            configuredSessionPathAfterSameCwdRestart: record.config.sessionPath,
            sessionIdAfterSameCwdRestart: afterSameCwdRestart?.sessionId,
            sessionFileAfterSameCwdRestart: afterSameCwdRestart?.sessionFile,
            exercisedProfile: alternateProfile,
            afterProfileSwitch: afterProfileSwitch?.thinkingLevel,
            afterLightRouteSwitch: afterLightRouteSwitch?.thinkingLevel,
          });
        } catch (error) {
          report.error = error instanceof Error ? error.message : String(error);
        } finally {
          try {
            await restartBackend(record, {
              cwd: original.cwd,
              surface: original.surface,
              profile: original.profile,
              routeTier: "full",
              provider: original.provider,
              modelId: original.modelId,
              thinkingLevel: original.thinkingLevel,
              sessionPath: original.sessionPath,
            });
            const restored = await ensureBackend(record).command({ type: "get_state" });
            report.restoredThinkingLevel = restored?.thinkingLevel;
          } catch (restoreError) {
            report.restoreError = restoreError instanceof Error ? restoreError.message : String(restoreError);
            report.success = false;
          }
          if (record.backend) await record.backend.stop();
          if (generatedSessionFile) {
            const sessionsRoot = path.join(PI_AGENT_DIR, "sessions");
            if (!isPathInside(sessionsRoot, generatedSessionFile) || (generatedSessionDir && !isPathInside(sessionsRoot, generatedSessionDir))) {
              report.generatedSessionCleanupError = "Generated session path escaped the Pi sessions directory";
              report.success = false;
            } else {
              try {
                if (fs.existsSync(generatedSessionFile)) fs.unlinkSync(generatedSessionFile);
                if (generatedSessionDir && fs.existsSync(generatedSessionDir)) fs.rmdirSync(generatedSessionDir);
                report.generatedSessionCleaned = !fs.existsSync(generatedSessionFile) && (!generatedSessionDir || !fs.existsSync(generatedSessionDir));
              } catch (cleanupError) {
                report.generatedSessionCleaned = false;
                report.generatedSessionCleanupError = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
                report.success = false;
              }
            }
          }
          fs.mkdirSync(path.dirname(controlsOutputPath), { recursive: true });
          fs.writeFileSync(controlsOutputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
          app.exit(report.success ? 0 : 1);
        }
      }, 1800);
    });
  } else if (smokeArg) {
    const smokeOutputPath = smokeArg.slice("--smoke-output=".length);
    const autoRouteSmoke = process.argv.includes("--smoke-auto-route");
    onAppLoaded(() => {
      setTimeout(async () => {
        let backend = ensureBackend(record);
        try {
          const before = await backend.command({ type: "get_state" });
          const beforeMessages = await backend.command({ type: "get_messages" });
          const beforeAssistantCount = (beforeMessages?.messages || []).filter((message) => message.role === "assistant").length;
          await backend.command({ type: "prompt", message: autoRouteSmoke ? "你好" : "只回复：北辰 Pi RPC 正常" });
          const deadline = Date.now() + 180_000;
          let settledMessages;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 700));
            const [state, currentMessages] = await Promise.all([
              backend.command({ type: "get_state" }),
              backend.command({ type: "get_messages" }),
            ]);
            const assistantCount = (currentMessages?.messages || []).filter((message) => message.role === "assistant").length;
            if (
              !state?.isStreaming &&
              assistantCount > beforeAssistantCount &&
              (state?.messageCount || 0) > (before?.messageCount || 0)
            ) {
              settledMessages = currentMessages.messages;
              break;
            }
          }
          if (!settledMessages) throw new Error("等待助手最终回复超时");
          const lastAssistant = [...settledMessages].reverse().find((message) => message.role === "assistant");
          const last = Array.isArray(lastAssistant?.content)
            ? lastAssistant.content.filter((block) => block.type === "text").map((block) => block.text || "").join("")
            : String(lastAssistant?.content || "");
          let restored;
          if (autoRouteSmoke) {
            await restartBackend(record, { routeTier: "full" });
            backend = ensureBackend(record);
            const [restoredState, restoredCommands, restoredMessages] = await Promise.all([
              backend.command({ type: "get_state" }),
              backend.command({ type: "get_commands" }),
              backend.command({ type: "get_messages" }),
            ]);
            restored = {
              routeTier: record.config.routeTier,
              thinkingLevel: restoredState?.thinkingLevel,
              commandCount: restoredCommands?.commands?.length || 0,
              messageCount: restoredMessages?.messages?.length || 0,
            };
          }
          await new Promise((resolve) => setTimeout(resolve, 900));
          const image = await win.webContents.capturePage();
          fs.mkdirSync(path.dirname(smokeOutputPath), { recursive: true });
          fs.writeFileSync(smokeOutputPath, image.toPNG());
          fs.writeFileSync(
            `${smokeOutputPath}.json`,
            `${JSON.stringify({
              success: lastAssistant?.stopReason !== "error",
              lastAssistantText: last,
              error: lastAssistant?.stopReason === "error" ? lastAssistant.errorMessage : undefined,
              provider: lastAssistant?.provider,
              model: lastAssistant?.model,
              usage: lastAssistant?.usage,
              autoRouteSmoke,
              restored,
            }, null, 2)}\n`,
            "utf8",
          );
          console.log(`[beichen-smoke] ${JSON.stringify(last)}`);
        } catch (error) {
          fs.writeFileSync(
            `${smokeOutputPath}.json`,
            `${JSON.stringify({ success: false, error: error instanceof Error ? error.message : String(error) }, null, 2)}\n`,
            "utf8",
          );
          console.error("[beichen-smoke]", error);
        } finally {
          await backend.stop();
          app.exit(0);
        }
      }, 2200);
    });
  } else if (captureArg) {
    const capturePath = captureArg.slice("--capture-ui=".length);
    const captureLayoutReportArg = process.argv.find((arg) => arg.startsWith("--capture-layout-report="));
    onAppLoaded(() => {
      setTimeout(async () => {
        try {
          if (process.argv.includes("--capture-scroll-bottom")) {
            await win.webContents.executeJavaScript(
              `document.querySelector('.settings-content')?.scrollTo({ top: document.querySelector('.settings-content')?.scrollHeight || 0, behavior: 'instant' })`,
            );
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          const captureTopContext = process.argv.includes("--capture-top-context");
          win.webContents.sendInputEvent({
            type: "mouseMove",
            x: captureTopContext ? 440 : 1320,
            y: captureTopContext ? 68 : 720,
            movementX: 0,
            movementY: 0,
          });
          await new Promise((resolve) => setTimeout(resolve, 180));
          const image = await win.webContents.capturePage();
          fs.mkdirSync(path.dirname(capturePath), { recursive: true });
          fs.writeFileSync(capturePath, image.toPNG());
          if (captureLayoutReportArg) {
            const reportPath = captureLayoutReportArg.slice("--capture-layout-report=".length);
            const layout = await win.webContents.executeJavaScript(`(() => {
              const rect = (selector) => {
                const value = document.querySelector(selector)?.getBoundingClientRect();
                return value ? { x: value.x, y: value.y, width: value.width, height: value.height, right: value.right } : null;
              };
              const search = document.querySelector('.sidebar-search');
              const input = document.querySelector('.sidebar-search input');
              const searchStyle = search ? getComputedStyle(search) : null;
              const inputStyle = input ? getComputedStyle(input) : null;
              return {
                viewport: { width: innerWidth, height: innerHeight },
                sidebarCollapsed: document.querySelector('.app-shell')?.classList.contains('sidebar-collapsed') || false,
                sidebar: rect('.sidebar'),
                workspace: rect('.workspace'),
                transcript: rect('.transcript-inner'),
                composer: rect('.composer'),
                search: rect('.sidebar-search'),
                searchStyle: searchStyle ? { backgroundColor: searchStyle.backgroundColor, borderColor: searchStyle.borderColor, color: searchStyle.color } : null,
                inputStyle: inputStyle ? { backgroundColor: inputStyle.backgroundColor, color: inputStyle.color, boxShadow: inputStyle.boxShadow } : null,
              };
            })()`);
            fs.mkdirSync(path.dirname(reportPath), { recursive: true });
            fs.writeFileSync(reportPath, `${JSON.stringify(layout, null, 2)}\n`, "utf8");
          }
        } finally {
          if (record.backend) await record.backend.stop();
          app.exit(0);
        }
      }, 5000);
    });
  }

  return win;
}

function recordForEvent(event) {
  const record = windows.get(event.sender.id);
  if (!record) throw new Error("窗口状态不存在");
  return record;
}

function ensureBackend(record) {
  if (record.closed || record.window?.isDestroyed?.()) throw new Error("窗口已关闭");
  if (appShutdownStarted) throw new Error("应用正在退出");
  if (!record.backend) {
    const backend = makeBackend(record, record.config);
    backend.start();
    record.backend = backend;
  }
  return record.backend;
}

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

  closeSideChatForRecord(record);
  revokeAssistScope(record);
  await browserVerificationIpc.revoke(record);
  webSettingsIpc.revoke(record);
  devDiscoveryIpc.revoke(record);
  if (record.backend) await record.backend.stop();
  if (record.closed || record.window?.isDestroyed?.()) throw new Error("窗口已关闭");
  if (appShutdownStarted) throw new Error("应用正在退出");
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
  if (cwdChanged) pluginHost?.refresh();

  return { ...record.config, sessionPath: undefined };
}

function restartBackend(record, patch) {
  if (workbenchRuntime?.life(record).transition) return Promise.reject(new Error("会话正在切换，请稍候"));
  const requestedPatch = patch && typeof patch === "object" && !Array.isArray(patch) ? { ...patch } : {};
  const previous = record.backendRestartPromise || Promise.resolve();
  const operation = previous
    .catch(() => undefined)
    .then(() => {
      if (record.closed || record.window?.isDestroyed?.()) throw new Error("窗口已关闭");
      if (appShutdownStarted) throw new Error("应用正在退出");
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
  const life = workbenchRuntime?.life(record);
  if (record.backend !== backend || record.backendRestartPromise || life?.transition || life?.stop || life?.submitting ||
    isActiveTask(life?.run?.task.state)) throw new Error("请在当前回合结束后再切换模型或思考强度");
}

async function setRuntimeModel(record, provider, modelId) {
  if (typeof provider !== "string" || !provider || typeof modelId !== "string" || !modelId) {
    throw new Error("模型参数无效");
  }
  const backend = ensureBackend(record);
  const assertIdle = () => assertRuntimeSelectionIdle(record, backend);
  assertIdle();
  if (record.config.provider !== provider || record.config.modelId !== modelId) closeSideChatForRecord(record);
  const { state, levels } = await selectModelKeepingThinking(backend, { provider, modelId, assertIdle,
    preferred: record.thinkingPreference ?? record.config.thinkingLevel });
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
  modelRuntimePromise = undefined;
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
  modelRuntimePromise = undefined;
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
  }));
}

async function beginAuthFlow(record, providerId, type) {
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

  modelRuntimePromise = undefined;
  return { providerId, type: credential.type };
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

function takeRendererRecovery(record) {
  const recovered = record.rendererRecovered;
  record.rendererRecovered = undefined;
  return recovered ? { reason: String(recovered.reason ?? "crashed").slice(0, 40), at: recovered.at } : undefined;
}

const RENDERER_DIALOGS = new Set(["select", "confirm", "input", "editor"]);
function trackRendererDialog(record, backend, payload) {
  if (payload?.type !== "extension_ui_request" || !RENDERER_DIALOGS.has(payload.method) || typeof payload.id !== "string") return;
  if (record.openDialogs?.backend !== backend) record.openDialogs = { backend, ids: new Set() };
  record.openDialogs.ids.add(payload.id);
  // Answered ids are not removed here; a late cancel for one is ignored by Pi. Keep the set small.
  if (record.openDialogs.ids.size > 32) record.openDialogs.ids.delete(record.openDialogs.ids.values().next().value);
}

// Approval dialogs live only in the renderer. When it dies they are answered as cancelled,
// so the tool call that waits on them ends instead of hanging until Stop.
function settleOrphanedDialogs(record) {
  const tracked = record.openDialogs?.backend === record.backend ? [...record.openDialogs.ids] : [];
  record.openDialogs = undefined;
  const ids = new Set([...(workbenchRuntime?.life(record).run?.waiting ?? []), ...tracked]);
  for (const id of ids) {
    if (!record.backend) break;
    void getWorkbench().raw(record, { type: "extension_ui_response", id, cancelled: true }).catch(() => undefined);
  }
}

ipcMain.handle("pi:command", async (event, payload) => {
  const record = recordForEvent(event);
  // r2-safety: a window may send only the Pi commands it needs, with their known fields.
  assertRendererCommand(payload);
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
  const pending = new Set([...(workbenchRuntime?.life(record).run?.waiting ?? []),
    ...(record.openDialogs?.backend === record.backend ? record.openDialogs.ids : [])]);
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
    return Boolean(ecosystemRuntime);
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
    return worktreeArchiveIpc.archive(record, { sessionId: id, snapshot: { untrackedPaths: [] } }, patch).then(({ session }) => session);
  }
  return workbench.updateSession(id, patch);
});
ipcMain.handle("workbench:list-tasks", (event) => {
  recordForEvent(event);
  // A list asked for after the stores closed (the window is going away) is an empty list, not an error.
  if (appShutdownStarted) return [];
  // Mission rows carry display telemetry only; worker sessions stay private.
  const missions = missionIpc.listTasks().map(({ id, title, cwd, updatedAt, state, missionState, activeTool, missionId, missionTitle, kind,
    reason, startedAt, finishedAt, run }) => ({ id, title, cwd, updatedAt, state, missionState, activeTool, missionId, missionTitle, kind,
    reason, startedAt, finishedAt, run }));
  return [...getWorkbench().listTasks(), ...missions];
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
  Object.assign(native, { bypassUnlocked: permissionPreferences.bypassUnlocked(preferences),
    rememberedMode: permissionPreferences.resolveStartupMode(preferences, record.config.cwd).mode });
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
const effectiveRules = createEffectiveRules({ readAppSettings, workspaceToolsEnabled, powerShellHost: getPowerShellHost,
  sessionIdFor: async (record) => (await getWorkbench().readState(record, ensureBackend(record)))?.sessionId,
  trustView: (cwd) => projectEnvironment.trust.view(cwd) });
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
  const isLeased = () => missionIpc.usesWorktree(workspaceId) || terminalIpc.usesWorktree(workspaceId);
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
    workbench.hasWorkspaceMutation(checkout.cwd) || missionIpc.usesWorktree(workspaceId)) throw new Error("恢复工作树正在改变或使用中");
  createWindow({ ...record.config, cwd: checkout.cwd, sessionPath: undefined, freshSession: true, initialWorkbenchReview: { tab: "changes" } });
  return true;
});
ipcMain.handle("workbench:checkpoints", (event) => getWorkbench().listCheckpoints(recordForEvent(event)));
ipcMain.handle("workbench:checkpoint-preview", (event, id) => getWorkbench().previewCheckpoint(recordForEvent(event), id));
ipcMain.handle("workbench:checkpoint-restore", (event, input) => getWorkbench().restoreCheckpoint(recordForEvent(event), input));
ipcMain.handle("workbench:checkpoint-summary", (event, id) => getWorkbench().summarizeCheckpoint(recordForEvent(event), id));
ipcMain.handle("workbench:checkpoint-summary-cancel", (event) => getWorkbench().cancelCheckpointSummary(recordForEvent(event)));

const disposeReview = registerReviewIpc({
  ipcMain,
  recordForEvent,
  getDatabasePath: () => path.join(app.getPath("userData"), "workbench", "review-comments.sqlite"),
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
    service: require("./workflows/integration.cjs").createWorkflowIntegration({ stateDirectory: workspaceStateDirectory() }),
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

function lazyTurnReview() {
  let review;
  return () => review ??= require("./workspace/turn-review.cjs").createTurnReview({ checkpoints: getWorkbench().checkpoints });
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
  isCurrentSession: (record, sessionId) => workbenchRuntime?.life(record).session?.id === sessionId,
});
function desktopControlGeneration(record) { return getWorkbench().life(record).scopeGeneration; }
// ---- Local dev server discovery (O15): Browser picker candidates under the preview's own window gate and
// native session scope. It only fills the address field; opening a candidate still goes through browser:open.
// Managed terminals carry no network capability, so candidates come from bounded project declarations.
const devDiscoveryIpc = registerDevServerDiscoveryIpc({
  ipcMain, recordForEvent,
  scopeForRecord: async (record) => { assertPreviewWindow(record); return desktopEvidenceScope(record); },
  scopeGenerationForRecord: desktopControlGeneration,
  service: createDevServerDiscovery(),
});
// ---- end dev server discovery ----

async function desktopEvidenceScope(record) {
  assertStableCodeScope(record, "workbench_control_scope_unavailable");
  return (await artifactBinding(record)).scope;
}

function canAccessOperator(record) {
  const backend = record?.backend;
  return Boolean(operatorBroker && backend?.child && backend.operatorBinding && !appShutdownStarted && !record.closed &&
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
  return { capture, child, scope: { sessionId: capture.scope.sessionId, taskId: capture.scope.taskId ?? null,
    cwd: capture.scope.root } };
}

function bindBackendOperator(record, backend) {
  if (!operatorBroker || !workspaceToolsEnabled(backend.config)) return undefined;
  return operatorBroker.bind({ async resolveScope() {
    const life = getWorkbench().life(record);
    if (life.stop) throw new Error("operator_scope_unavailable");
    const { scope } = await captureOperatorScope(record, backend);
    if (life.stop) throw new Error("operator_scope_unavailable");
    return scope;
  } });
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
  if (!workbenchRuntime) return;
  for (const record of windows.values()) {
    if (!canAccessOperator(record)) {
      // A question closed because this window's Pi process exited or is restarting: let the renderer drop the
      // card now and read the durable outcome again once the replacement process is ready.
      if (type !== "question-closed" || record.closed || record.window.isDestroyed() ||
        workbenchRuntime.life(record).session?.id !== scope.sessionId) continue;
      record.window.webContents.send("operator:changed");
      void Promise.resolve(record.backendRestartPromise).catch(() => undefined).then(() => {
        if (!record.closed && !record.window.isDestroyed()) record.window.webContents.send("operator:changed");
      });
      continue;
    }
    void captureOperatorScope(record).then(({ scope: current }) => {
      if (canAccessOperator(record) && current.sessionId === scope.sessionId && current.taskId === (scope.taskId ?? null) &&
        pathsEqual(current.cwd, scope.cwd) && current.sessionId === workbenchRuntime.life(record).session?.id) {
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
    // Pi dispatches this verified local extension command before provider preflight.
    return await backend.command({ type: "prompt", message: topic ? `/grill-me ${topic}` : "/grill-me" }, 150_000, assertCurrent);
  } finally {
    if (record.operatorInterview === request) record.operatorInterview = undefined;
  }
});

function activeWebScope({ root, sessionId }) {
  if (appShutdownStarted || !workbenchRuntime) return false;
  return [...windows.values()].some((record) => {
    const life = workbenchRuntime.life(record);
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
  // r3-safety: bound in Plan too, so leaving Plan without a restart offers Web; every call re-checks the live mode.
  if (!workspaceToolsEnabled(backend.config)) return;
  return webNative.bindForeground({ cwd: backend.config.cwd, async resolveScope() {
    if (record.backend !== backend || !allowed()) return;
    const binding = await captureControlScope(record, desktopEvidenceScope, desktopControlGeneration);
    if (binding.backend !== backend) return;
    return { scope: binding.scope, async isCurrent() {
      return allowed() && await controlScopeCurrent(binding, desktopEvidenceScope, desktopControlGeneration);
    } };
  } });
}

const browserVerificationIpc = registerBrowserVerificationRoleIpc({
  ipcMain, recordForEvent, scopeForRecord: desktopEvidenceScope, scopeGenerationForRecord: desktopControlGeneration,
  canRun: (record) => normalizePermissionMode(record.config.permissionMode) !== "plan",
  async modelsForScope() {
    const module = unpackedPath(path.join(__dirname, "browser-verifier", "model-choices.mjs"));
    const { configuredBrowserModels } = await import(pathToFileURL(module).href);
    return configuredBrowserModels(await getModelRuntime(), path.join(path.dirname(resolvePiCli()), "index.js"));
  },
  createVerifier: (binding) => createBrowserVerifier({ ...binding, BaseWindow, WebContentsView, nativeImage,
    stateDirectory: workspaceStateDirectory() }),
  createRole: (binding) => createBrowserVerificationRole({
    ...binding, resolveNodeRuntime, resolvePiCli,
    resolveRoleHost: () => unpackedPath(path.join(__dirname, "browser-verifier", "role-host.mjs")),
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
const disposeDocuments = registerDocumentIpc({ ipcMain, dialog, recordForEvent, createService: () => new DocumentService(),
  authorizeRecord: authorizeDocumentRecord,
  bindRecord: (record) => bindDocumentRecord({ record, workbench: getWorkbench(), backend: ensureBackend(record), authorizeRecord: authorizeDocumentRecord }),
  prepareResult: pdfEvidence.issue });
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
    modelRouter: { resolveRoute: (purpose, fallback) => wave2Domains ? wave2Domains.modelRouter.resolveRoute(purpose, fallback) : fallback },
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
      return { backend, cwd: config.cwd, stillCurrent: () =>
        !appShutdownStarted && !record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config) &&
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
          scope.sessionId === workbenchRuntime?.life(record).session?.id && pathsEqual(scope.sessionCwd, record.config.cwd)) {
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
  if (appShutdownStarted) return { ok: false, error: "应用正在退出" };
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
  currentSession: (record) => workbenchRuntime?.life(record).session?.id,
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
    return { cwd, sessionId: state?.sessionId, maxContextBytes: getWorkbenchRuleBytes(
      allowsContextReports(record.config) ? normalizeContextPolicy(record.config.contextPolicy) : "off",
      String(normalizeContextTarget(record.config.contextTargetTokens)), state?.model) };
  },
  runMutation(record, operation) {
    return getWorkbench().replace(record, operation);
  },
});

// ---- Skill library and composer assist (E22/E23/W16/W19) ----
// Authority comes from the actual Pi session, the realpath directory and an
// epoch that advances with the session scope generation or a new Pi child.
function canUseAssistScope(record) {
  return Boolean(!appShutdownStarted && record && !record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config) &&
    record.backend && !record.backendRestartPromise && !workbenchRuntime?.life(record).transition);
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
  getEcosystemStore: () => ecosystemRuntime?.store,
  locale: () => /^zh/i.test(app.getLocale()) ? "zh" : "en",
  role: {
    resolveNodeRuntime,
    resolvePiBundle: () => path.join(path.dirname(resolvePiCli()), "index.js"),
    resolveRoleHost: () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "skill-role-host.mjs")),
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
  // Stop ends the separate role and quote preparation; scope changes also drop pack previews.
  try {
    if (cause === "stop") skillLibraryIpc.cancelRole(record);
    else skillLibraryIpc.cancelRecord(record);
  } catch { process.stderr.write("Skill role settlement unavailable.\n"); }
  try { composerAssist.invalidate(record); } catch { process.stderr.write("Composer assist settlement unavailable.\n"); }
}
// ---- End skill library and composer assist ----

function canUseWorkflowCheckout({ checkoutRoot, workspaceId, missionId }) {
  try {
    if (appShutdownStarted || !path.isAbsolute(checkoutRoot ?? "") || typeof workspaceId !== "string") return false;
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
    workflowAccess: { ownsAttempt: (id) => hasWorkflowAttempt(workflowDatabasePath(), id),
      canUse: canUseWorkflowCheckout, verify: verifyWorkflowCheckout },
    readSelectedState: (record) => getWorkbench().readState(record),
    resolveConfiguredModel: async (_record, selection) => (await getModelRuntime()).getModel(selection.provider, selection.modelId),
    notify: notifyMissionChanged,
    isShuttingDown: () => appShutdownStarted,
    isWorkspaceBusy: (cwd) => getWorkbench().hasWorkspaceMutation(cwd),
    // Mission and Workflow workers carry the project rules and lifecycle hooks.
    worker: { ...backgroundWorkerOptions(), workerExtras: (task) => codeReviewRuntime.workerExtras(task),
      resolveRulesExtension, rulesStateDirectory: () => rulesRuntimeOptions().stateDir },
    // Mission Control limits and read-only access to each worker's artifacts.
    settingsPath: path.join(app.getPath("userData"), "workbench", "mission-scheduler.json"),
    artifacts: lazyArtifactReader(),
  }),
});

// ---- delegate_task: read-only sub-tasks the main Agent hands to fresh Mission workers ----
const delegation = createDelegation({
  extensionPath: unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "delegate-tasks.ts")),
  missions: () => missionIpc.service(),
  isStopping: (record) => Boolean(getWorkbench().life(record)?.stop),
  scopeOf: async (record, backend) => ({ sessionId: (await getWorkbench().readState(record, backend))?.sessionId, cwd: record.config.cwd }),
});

// ---- r3-missions: browser_check — the main Agent checks an approved local page in the isolated verifier ----
// Authority: the backend's actual Pi session and normalized folder, no Stop in progress; the person approves
// each loopback origin once per session; without a URL the project's declared dev server is used.
const browserCheckDiscovery = createDevServerDiscovery();
async function browserCheckCurrent(record, backend, scope) {
  if (appShutdownStarted || record.closed || record.window?.isDestroyed?.() || record.backend !== backend ||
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
  discover: (record, scope, signal) => browserCheckDiscovery.discover(scope, { signal,
    scopeCurrent: () => browserCheckCurrent(record, record.backend, scope) }),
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
// ---- end browser_check ----

function lazyArtifactReader() {
  let store;
  const open = () => store ??= openNativeArtifactStore(artifactDatabasePath(), workspaceStateDirectory());
  return { list: (scope) => open().list(scope), read: (scope, id, revision) => open().read(scope, id, revision),
    // r3-missions: Pi's message_start for a Planner revision prompt confirms its feedback delivery.
    confirm: (scope, input) => open().confirmDelivery(scope, input),
    close: () => { store?.close(); store = undefined; } };
}

// Code Review: an explicitly started, read-only Reviewer Mission over an
// immutable Git snapshot. Scope comes from the window's actual Pi session.
const codeReviewRuntime = createCodeReviewRuntime({
  ipcMain, recordForEvent, isEnabled: workspaceToolsEnabled, listWindows: () => windows.values(),
  scopeForRecord: createCodeReviewRecordBinding({ getWorkbench, ensureBackend, isEnabled: workspaceToolsEnabled,
    isShuttingDown: () => appShutdownStarted }),
  databasePath: path.join(app.getPath("userData"), "workbench", "code-review.sqlite"),
  commentsDatabasePath: path.join(app.getPath("userData"), "workbench", "review-comments.sqlite"),
  stateDirectory: path.join(app.getPath("userData"), "workbench"),
  missionDatabasePath: missionDatabasePath(),
  getMissions: () => missionIpc.service(),
  resolveReviewExtension: () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "code-review-tools.ts")),
});

const disposeWorkflows = registerWorkflowIpc({
  ipcMain,
  recordForEvent: (event) => appShutdownStarted ? undefined : recordForEvent(event),
  createService: () => {
    const missions = createWorkflowMissionAdapter({ databasePath: missionDatabasePath(), missions: missionIpc.service(),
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
      return new WorkflowService({ databasePath: workflowDatabasePath(), missionAdapter: missions, artifactStore: artifacts,
        ownsArtifactStore: true, scopeForRecord: async (record) => (await artifactBinding(record)).scope, notify: notifyWorkflowsChanged,
        verifyCiEvidence: (scope, origin) => gitPublishHost.verifyCiEvidence(scope, origin),
        resolveModel: async (selection) => (await getModelRuntime()).getModel(selection.provider, selection.modelId),
        integration: workflowIntegration(),
        // r3-missions: the project rules and hooks workers carry are reviewed with the Workflow (contentHash).
        readPolicy: (root) => require("./workflows/worker-policy.cjs").workerPolicy({ stateDir: rulesRuntimeOptions().stateDir, cwd: root }) });
    } catch (error) {
      artifacts?.close();
      void missions.close().catch(() => {});
      throw error;
    }
  },
});

// ── Git publication: commit, push, GitHub PR/checks and reviewed CI repair (full Code sessions) ──────────
// Authority is the actual Pi session, its normalized directory, the backend and both lifecycle generations,
// re-verified synchronously after every await inside the services. Stop advances the run generation.
async function gitPublishScope(record) {
  const workbench = getWorkbench();
  const life = workbench.life(record);
  const runGeneration = life.generation;
  if (life.stop) throw new Error("git_publish_stopped");
  const capture = await captureControlScope(record, desktopEvidenceScope, desktopControlGeneration);
  const { root, sessionId, taskId } = capture.scope;
  const assertCurrent = () => {
    if (appShutdownStarted || life.stop || life.generation !== runGeneration) throw new Error("git_publish_stopped");
    if (record.closed || record.window.isDestroyed() || !workspaceToolsEnabled(record.config) || record.backend !== capture.backend ||
      record.backendRestartPromise || life.transition || life.scopeGeneration !== capture.generation ||
      !pathsEqual(record.config.cwd, capture.cwd) || life.session?.id !== sessionId) throw new Error("git_publish_scope_unavailable");
  };
  assertCurrent();
  return { cwd: root, sessionId, ...(taskId ? { taskId } : {}), assertCurrent };
}

// The same leases as code saves, patches and rewind: the workbench mutation, then withNativeWorkspaceMutation,
// which takes the native lease of every active managed Worktree under cwd (held for its whole life by a live
// ConPTY or sandbox command). Mission and terminal checkouts in this directory also block, before and inside it.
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
  if (appShutdownStarted || !workbenchRuntime) return;
  for (const record of windows.values()) {
    if (record.closed || record.window.isDestroyed() || !workspaceToolsEnabled(record.config)) continue;
    if (workbenchRuntime.life(record).session?.id === sessionId && pathsEqual(record.config.cwd, cwd)) {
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
  recordForEvent: (event) => appShutdownStarted ? undefined : windows.get(event.sender.id),
  scopeForRecord: gitPublishScope,
  withMutation: withGitPublishMutation,
  notify: notifyGitPublishChanged,
});
// ── End Git publication ───────────────────────────────────────────────────────────────────────────────

function notifyWorkflowsChanged(cwd) {
  if (appShutdownStarted) return;
  for (const record of windows.values()) {
    if (!record.closed && !record.window.isDestroyed() && workspaceToolsEnabled(record.config) && (!cwd || pathsEqual(cwd, record.config.cwd))) {
      record.window.webContents.send("workflow:changed");
    }
  }
}

function notifyMissionChanged() {
  invalidateWorkbenchTasks();
  notifyWorkflowsChanged();
  worktreeArchiveIpc.wake();
  scheduleMissionNotifications(); // r3-missions
}

// ---- r3-missions: Mission notifications (electron/orchestration/mission-notifications.cjs) ----
const missionNotifier = createMissionNotifier({
  prefs: () => readJson(appSettingsPath(), {}).notifications,
  windowFor: (cwd) => [...windows.values()].find((record) => !record.closed && record.window && !record.window.isDestroyed() &&
    workspaceToolsEnabled(record.config) && pathsEqual(record.config.cwd, cwd))?.window,
  locale: async (win) => win && !win.isDestroyed()
    ? (String(await win.webContents.executeJavaScript("document.documentElement.lang")).startsWith("zh") ? "zh" : "en") : "zh",
});
let missionNotifyTimer;
function scheduleMissionNotifications() {
  if (missionNotifyTimer || appShutdownStarted) return;
  missionNotifyTimer = setTimeout(() => {
    missionNotifyTimer = undefined;
    try { missionNotifier.observe(missionIpc.snapshot()); } catch { /* Notifications never affect a Mission. */ }
  }, 80);
}
// ---- end Mission notifications ----

const automationIpc = registerAutomationIpc({
  ipcMain,
  recordForEvent,
  isShuttingDown: () => appShutdownStarted,
  createService: () => {
    const workbench = getWorkbench();
    const runner = createNativeAutomationRunner({
      schedulerOptions: {
        databasePath: missionDatabasePath(), onChange: notifyMissionChanged, canDispatch: () => !appShutdownStarted,
      },
      worker: backgroundWorkerOptions(),
      workspace: workbench.workspace,
      resolveConfiguredModel: async ({ selection }) => (await getModelRuntime()).getModel(selection.provider, selection.modelId),
      isWorkspaceBusy: (cwd) => workbench.hasWorkspaceMutation(cwd),
    });
    try {
      return new AutomationService({
        databasePath: path.join(app.getPath("userData"), "workbench", "automations.sqlite"),
        runner, integration: workflowIntegration(), // r3-missions: Inbox merges through the integration service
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

ipcMain.handle("auth:list-providers", () => listProviders());
ipcMain.handle("auth:list-models", (_event, providerId) => modelsForProvider(providerId));
ipcMain.handle("auth:login", (event, providerId, type) => beginAuthFlow(recordForEvent(event), providerId, type));
ipcMain.handle("auth:logout", async (_event, providerId) => {
  const runtime = await getModelRuntime();
  await runtime.logout(providerId);
  modelRuntimePromise = undefined;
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

ipcMain.handle("dialog:pick-directory", async (event) => {
  const record = recordForEvent(event);
  const result = await dialog.showOpenDialog(record.window, {
    title: "选择 Codex 工作目录",
    defaultPath: record.config.cwd,
    properties: ["openDirectory", "createDirectory"],
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle("app:open-logs", async () => {
  fs.mkdirSync(logsDirectory(), { recursive: true });
  return shell.openPath(logsDirectory());
});

ipcMain.handle("plugins:open-root", async () => {
  fs.mkdirSync(PI_AGENT_DIR, { recursive: true });
  return shell.openPath(PI_AGENT_DIR);
});

ipcMain.handle("shell:show-item", (_event, filePath) => {
  if (typeof filePath !== "string" || !path.isAbsolute(filePath)) return false;
  shell.showItemInFolder(filePath);
  return true;
});

ipcMain.handle("app:mark-star", () => {
  writeAppSettings((current) => ({ ...current, starSeenVersion: app.getVersion() }));
  return true;
});
ipcMain.handle("first-run:scratch-folder", () => scratchFolder());
ipcMain.handle("first-run:complete", () => {
  writeAppSettings((current) => ({ ...current, firstRunCompletedVersion: 1 }));
  return true;
});
ipcMain.handle("app:accept-security-notice", () => {
  writeAppSettings((current) => ({ ...current, securityNoticeAcceptedVersion: SECURITY_NOTICE_VERSION }));
  return true;
});

ipcMain.handle("window:new", (event) => {
  // Shutting down: a window opened now would fail to start its engine and flash away.
  if (appShutdownStarted) return undefined;
  const record = recordForEvent(event);
  // r2-safety: a new window starts in the folder's remembered mode, never in this window's Plan or Bypass.
  const win = createWindow({ ...record.config, routeTier: "full", sessionPath: undefined, freshSession: true, permissionMode: undefined });
  return win.webContents.id;
});
ipcMain.handle("app:set-restore-last-session", (_event, enabled) => {
  const next = enabled !== false;
  writeAppSettings((current) => ({ ...current, restoreLastSession: next }));
  return next;
});
ipcMain.handle("app:ui-locale", (event, locale) => {
  const record = windows.get(event.sender.id);
  if (!record || (locale !== "zh" && locale !== "en")) return false;
  record.uiLocale = locale;
  return true;
});
ipcMain.handle("window:minimize", (event) => recordForEvent(event).window.minimize());
// r4-settings: Settings › General › Keep the computer awake while a turn runs (one blocker per renderer).
const sleepBlockers = new Map();
ipcMain.handle("power:prevent-sleep", (event, active) => {
  const id = event.sender.id;
  const current = sleepBlockers.get(id);
  if (active === true && current === undefined) {
    sleepBlockers.set(id, powerSaveBlocker.start("prevent-app-suspension"));
    event.sender.once("destroyed", () => { const blocker = sleepBlockers.get(id); if (blocker !== undefined) powerSaveBlocker.stop(blocker); sleepBlockers.delete(id); });
  } else if (active !== true && current !== undefined) {
    powerSaveBlocker.stop(current);
    sleepBlockers.delete(id);
  }
  return sleepBlockers.has(id);
});
ipcMain.handle("window:toggle-maximize", (event) => {
  const win = recordForEvent(event).window;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
});
ipcMain.handle("window:close", (event) => recordForEvent(event).window.close());
// The renderer reports the resolved theme's canvas and caption colours on every theme change. The window background
// follows at once (the area behind the page while it resizes or reloads), and the values are saved so the next window
// opens in them (savedWindowChrome above). The title bar spans the whole window and is the canvas colour, so the caption
// never sits over another surface and one colour covers it.
let lastReportedChrome = "";
ipcMain.handle("window:set-title-bar-overlay", (event, input) => {
  const win = recordForEvent(event).window;
  const color = typeof input?.color === "string" && OVERLAY_COLOR.test(input.color) ? input.color : undefined;
  const symbolColor = typeof input?.symbolColor === "string" && OVERLAY_COLOR.test(input.symbolColor) ? input.symbolColor : undefined;
  const height = Number.isInteger(input?.height) && input.height >= 32 && input.height <= 64 ? input.height : undefined;
  if (!color || !symbolColor || !height || win.isDestroyed()) return false;
  win.setBackgroundColor(color);
  const key = `${color}|${symbolColor}|${height}`;
  if (key !== lastReportedChrome) {
    lastReportedChrome = key;
    const saved = readAppSettings().windowChrome;
    if (saved?.color !== color || saved?.symbolColor !== symbolColor || saved?.height !== height) {
      try { writeAppSettings((current) => ({ ...current, windowChrome: { color, symbolColor, height } })); } catch { /* The colours are a convenience; a failed save only means the next window starts in the default. */ }
    }
  }
  if (process.platform !== "win32" || typeof win.setTitleBarOverlay !== "function") return false;
  win.setTitleBarOverlay({ color, symbolColor, height });
  return true;
});

// --- r2-safety: Settings → Safety (Bypass unlock, settings file health) ---
require("./workbench/safety-ipc.cjs").registerSafetyIpc({
  ipcMain, recordForEvent, readSettings: readAppSettings, writeSettings: writeAppSettings,
  settingsHealth: () => appSettingsRecovery, windows: () => windows.values(),
  projectTrust: () => projectEnvironment.trust,
  permissionModes,
  // r3-safety: Settings → Safety → Sandbox tools and environment.
  sandboxTools: () => (process.platform === "win32" && process.arch === "x64" ? getPowerShellHost().sandboxToolchains() : undefined),
  // r3-safety: changed permission rules reach every running Pi through its mode channel.
  onPermissionRules(rules) { for (const record of windows.values()) permissionModes().publishRules(record, rules); },
  notify() {
    for (const record of windows.values()) {
      if (!record.closed && !record.window.isDestroyed()) record.window.webContents.send("safety:changed");
    }
  },
});

// --- project-env: multi-folder projects, execution environments, network policy, outside-file approvals ---
const { installProjectEnvironmentDesktop } = require("./project-env/desktop.cjs");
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
  paths: { appStateDir: path.join(app.getPath("userData"), "workbench"), workspaceStateDir: workspaceStateDirectory(),
    sessionDatabase: sessionDatabasePath(), sandboxHelper: resolveSandboxHelper(),
    approvalHelper: app.isPackaged ? path.join(process.resourcesPath, "native", "beichen-approved-file.exe")
      : path.join(ROOT_DIR, "output", "native", "beichen-approved-file.exe") },
  protectedRoots: [app.getPath("userData"), PI_AGENT_DIR],
  extensionPath: unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "outside-files.ts")),
  // r2-safety: a trust decision reloads Pi so it loads (or drops) the folder's skills and prompts.
  restartForTrust: (record) => restartBackend(record, {}),
  onTrustChanged: () => pluginHost?.refresh(),
});
// --- end project-env ---

// --- Wave 2 Phase 2.0 plugin-style domain registrar (electron/wave2-registry.cjs) ---
wave2Domains = installWave2Domains({
  ipcMain, dialog, shell, userData: app.getPath("userData"), recordForEvent, windows,
  readAppSettings, writeAppSettings, canonicalCwd: canonicalCwdKey,
  projectTrust: () => projectEnvironment.trust, workspaceToolsEnabled, unpackedPath, rootDir: ROOT_DIR,
});

// --- Wave 3 Phase 3.0 plugin-style domain registrar (electron/wave3-registry.cjs) ---
wave3Domains = installWave3Domains({
  app, BrowserWindow, globalShortcut, ipcMain, dialog, shell, userData: app.getPath("userData"),
  recordForEvent, windows, readAppSettings, writeAppSettings, canonicalCwd: canonicalCwdKey,
  projectTrust: () => projectEnvironment.trust, workspaceToolsEnabled, unpackedPath, rootDir: ROOT_DIR,
  preloadPath: path.join(__dirname, "preload.cjs"), devServerUrl: process.env.VITE_DEV_SERVER_URL,
  distIndexPath: path.join(ROOT_DIR, "dist", "index.html"), pluginHost: () => pluginHost,
  focusMainWindow: () => {
    const open = [...windows.values()].filter((r) => !r.closed && !r.window.isDestroyed());
    if (open.length) { singleInstance.focusWindow(open.at(-1).window); return open.at(-1); }
    return undefined;
  },
});

// --- r4-plugins: plugin host (electron/plugins/, docs/PLUGINS.md) ---
let pluginHost;
const EMPTY_PLUGIN_CONTRIBUTIONS = Object.freeze({ args: [], tools: [], key: JSON.stringify([[], []]) });
/** The workspace-tools route is the only one that loads skills, prompt templates and extensions. */
function pluginRouteFor(config) {
  return config?.routeTier !== "light" && config?.surface !== "chatgpt" && workspaceToolsEnabled(config);
}
function pluginPiContributions(config) {
  try { return pluginHost?.forBackend(config) ?? EMPTY_PLUGIN_CONTRIBUTIONS; }
  catch { process.stderr.write("Plugin contributions unavailable.\n"); return EMPTY_PLUGIN_CONTRIBUTIONS; }
}
// The app version plugins declare hostVersion against: package.json (app.getVersion() is Electron's own version when tests load main.cjs).
function pluginHostVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")).version || app.getVersion(); } catch { return app.getVersion(); }
}
function pluginRecordIdle(record) {
  if (record.closed || record.window?.isDestroyed?.() || !record.backend || record.backendRestartPromise) return false;
  const life = workbenchRuntime?.life(record);
  return !(life?.transition || life?.stop || life?.submitting || isActiveTask(life?.run?.task.state));
}
try {
  const { installPluginHost } = require("./plugins/desktop.cjs");
  pluginHost = installPluginHost({
    ipcMain, dialog, shell, safeStorage, userData: app.getPath("userData"), appVersion: pluginHostVersion(),
    builtinRoot: app.isPackaged ? path.join(process.resourcesPath, "plugins") : path.join(ROOT_DIR, "resources", "plugins"),
    windows: () => windows.values(), recordForEvent,
    trusted: (cwd) => projectEnvironment.trust.view(cwd)?.state === "trusted",
    usesPlugins: pluginRouteFor, idle: pluginRecordIdle,
    // The same reload a trust decision uses: the session resumes in a new Pi with the new arguments.
    restart: (record) => restartBackend(record, {}),
    syncMcpServers: async (servers) => {
      if (!ecosystemRuntime?.pluginServers) return;
      await ecosystemRuntime.pluginServers.sync(servers.map((server) => server.command === "node"
        ? { ...server, command: resolveNodeRuntime(), env: { ...server.env, ...(app.isPackaged ? {} : { ELECTRON_RUN_AS_NODE: "1" }) } } : server));
      notifyEcosystemChanged();
    },
    log: (message) => process.stderr.write(message + "\n"),
  });
} catch (error) {
  process.stderr.write(`Plugin host unavailable: ${error?.message ?? error}\n`);
}
// --- end r4-plugins ---

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  // Without an application menu a packaged build has no default reload or DevTools accelerators.
  if (app.isPackaged) Menu.setApplicationMenu(null);
  let forkArgs;
  try {
    forkArgs = parseForkArgs(process.argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    app.exit(2);
    return;
  }
  try {
    const settings = readAppSettings();
    syncCustomModelsFile(settings);
    applyCustomApiEnvironment(settings);
  } catch (error) {
    try {
      appendDiagnosticLog("custom-api.log", `${error?.stack || error}\n`);
    } catch {
      // Startup should continue even if diagnostics cannot be written.
    }
  }
  try {
    const safeAppPath = (name, fallback) => {
      try {
        const value = app.getPath(name);
        if (typeof value === "string" && path.isAbsolute(value)) return value;
      } catch {
        // Known-folder lookups can fail in isolated profiles with overridden env paths.
      }
      return typeof fallback === "string" && path.isAbsolute(fallback) ? fallback : undefined;
    };
    const homeDir = safeAppPath("home", process.env.USERPROFILE || process.env.HOME || os.homedir()) || os.homedir();
    const appDataDir = safeAppPath("appData", process.env.APPDATA || (process.platform === "win32" ? path.join(homeDir, "AppData", "Roaming") : undefined));
    ecosystemRuntime = await startDesktopEcosystem({ ipcMain, recordForEvent, authorizeRecord: assertEcosystemRecord,
      stateDir: path.join(app.getPath("userData"), "workbench"), home: homeDir, appData: appDataDir,
      safeStorage, notify: notifyEcosystemChanged });
    pluginHost?.syncMcp(); // r4-plugins
  } catch (error) { process.stderr.write(`Ecosystem integration unavailable: ${error?.message ?? error}\n`); }
  let broker;
  try {
    broker = createOperatorBroker({ stateDir: path.join(app.getPath("userData"), "workbench", "operator"), notify: notifyOperatorChanged });
    await broker.start();
    if (appShutdownStarted) {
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
  try {
    missionIpc.start();
  } catch (error) {
    process.stderr.write(`Mission scheduler startup failed: ${error.message}\n`);
  }
  try {
    automationIpc.start();
  } catch {
    process.stderr.write("Automation runtime startup failed.\n");
  }
  const smokeModelArg = process.argv.find((arg) => arg.startsWith("--smoke-model="));
  const autoRouteSmoke = process.argv.includes("--smoke-auto-route");
  const captureSessionArg = process.argv.find((arg) => arg.startsWith("--capture-session="));
  const captureCwdArg = process.argv.find((arg) => arg.startsWith("--capture-cwd="));
  const captureProfileArg = process.argv.find((arg) => arg.startsWith("--capture-profile="));
  const overrides = {
    sessionPath: captureSessionArg?.slice("--capture-session=".length),
    cwd: captureCwdArg?.slice("--capture-cwd=".length),
    profile: captureProfileArg?.slice("--capture-profile=".length),
  };
  if (forkArgs) {
    try {
      const branch = await getWorkbench().forkById(forkArgs);
      createWindow({ surface: "codex", routeTier: "full", cwd: branch.cwd, sessionPath: branch.path, inheritSessionSelection: true });
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      app.exit(1);
      return;
    }
  } else if (smokeModelArg) {
    const modelSpec = smokeModelArg.slice("--smoke-model=".length);
    const separator = modelSpec.indexOf("/");
    createWindow({
      ...overrides,
      provider: separator > 0 ? modelSpec.slice(0, separator) : undefined,
      modelId: separator > 0 ? modelSpec.slice(separator + 1) : modelSpec,
      profile: autoRouteSmoke ? "ultra" : "codex",
      routeTier: autoRouteSmoke ? "light" : "full",
    });
  } else {
    createWindow(overrides);
  }
  worktreeArchiveIpc.wake();
  const startupDeepLink = process.argv.find((arg) => typeof arg === "string" && /^beichen:\/\//i.test(arg));
  if (startupDeepLink) wave3Domains?.handleDeepLink(startupDeepLink);
  handleSecondInstance = (request) => { void openSecondInstance(request); };
  for (const request of pendingSecondInstances.splice(0)) handleSecondInstance(request);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// r2-safety: a later launch opens its fork or folder here, or brings the most recent window to the front.
async function openSecondInstance({ argv, cwd }) {
  if (appShutdownStarted) return;
  try {
    const deepLinkArg = Array.isArray(argv) ? argv.find((arg) => typeof arg === "string" && /^beichen:\/\//i.test(arg)) : undefined;
    if (deepLinkArg && wave3Domains?.handleDeepLink(deepLinkArg)) return;
    let fork;
    try { fork = parseForkArgs(argv); } catch { fork = undefined; }
    if (fork) {
      const branch = await getWorkbench().forkById(fork);
      singleInstance.focusWindow(createWindow({ surface: "codex", routeTier: "full", cwd: branch.cwd, sessionPath: branch.path, inheritSessionSelection: true }));
      return;
    }
    const folder = singleInstance.folderArgument(argv, cwd, { exclude: [app.getAppPath(), app.getPath("userData")] });
    const open = [...windows.values()].filter((record) => !record.closed && !record.window.isDestroyed());
    if (folder) {
      const existing = open.find((record) => pathsEqual(record.config.cwd, folder));
      singleInstance.focusWindow(existing ? existing.window : createWindow({ cwd: folder, routeTier: "full", sessionPath: undefined }));
      return;
    }
    if (open.length) singleInstance.focusWindow(open.at(-1).window);
    else createWindow();
  } catch (error) {
    process.stderr.write(`Second launch request failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// The quit order lives in app/shutdown.cjs (fence, settle, release, drain, quit) and is tested there. Nothing that owns a
// process, a pipe, a worker or a timer may still be running when Electron tears its event loop down: a late completion
// then crashes the process on exit.
let allowQuitAfterBackendStop = false;
const appShutdown = createShutdown({
  log: (message) => process.stderr.write(message + "\n"),
  fence: [
    { name: "reject new requests", run: () => { appShutdownStarted = true; } },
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
  settle: () => {
    const steps = [...pendingBackendStops].map((pending) => ({ name: "backend stop", run: () => pending }));
    steps.push(
      { name: "workflows", run: () => disposeWorkflows().finally(() => missionIpc.dispose()) },
      { name: "automations", run: () => automationIpc.dispose() },
      { name: "side chat", run: () => sideChatIpc.dispose() },
      { name: "terminals", run: () => terminalIpc.dispose() },
      { name: "artifacts", run: () => disposeArtifacts() },
      { name: "workspace lifecycle", run: () => disposeWorkspaceLifecycle() },
      { name: "workspace index", run: () => disposeWorkspaceIndex().then(() => workspaceIndex?.close()) },
      { name: "ecosystem", run: () => ecosystemRuntime?.close() },
      { name: "documents", run: () => disposeDocuments() },
      { name: "browser verification", run: () => browserVerificationIpc.dispose() },
      { name: "browser check", run: () => browserCheck.dispose() },
      { name: "operator broker", run: () => operatorBroker?.dispose() },
      { name: "git publish", run: () => gitPublishHost.dispose() },
      { name: "skill library", run: () => skillLibraryIpc.dispose() },
      { name: "composer assist", run: () => composerAssist.dispose() },
      { name: "project environment", run: () => projectEnvironment.dispose() },
      { name: "plugin host", run: () => pluginHost?.dispose() },
      { name: "wave2 domains", run: () => wave2Domains?.dispose() },
      { name: "wave3 domains", run: () => wave3Domains?.dispose() },
    );
    for (const record of windows.values()) {
      steps.push({ name: "window backend", run: () => {
        const settling = record.backend || record.backendRestartPromise || workbenchRuntime?.life(record).transition
          ? trackBackendStop(record) : undefined;
        settleWorkbenchWindow(record, settling);
        return settling;
      } });
    }
    return steps;
  },
  release: [
    { name: "worktree archive", run: () => worktreeArchiveIpc.dispose() },
    { name: "code review", run: () => codeReviewRuntime.dispose() },
    { name: "review", run: () => disposeReview() },
    { name: "workbench store", run: () => workbenchRuntime?.store.close() },
    { name: "session storage", run: () => flushSessionStorage(session.defaultSession) },
  ],
  quit: () => { allowQuitAfterBackendStop = true; app.quit(); },
});
// Once the bounded shutdown above has finished (including flushing Chromium session storage in `release`),
// the process ends itself instead of walking Electron's native teardown, where a late libuv completion
// sometimes crashed it (0x80000003). Handlers that already ran for will-quit get their turn first.
app.on("will-quit", () => {
  if (!allowQuitAfterBackendStop) return;
  setImmediate(() => app.exit(typeof process.exitCode === "number" ? process.exitCode : 0));
});
app.on("before-quit", (event) => {
  if (allowQuitAfterBackendStop) return;
  event.preventDefault();
  void appShutdown.start();
});
