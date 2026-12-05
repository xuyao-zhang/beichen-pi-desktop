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
const { CUSTOM_PROVIDER_PREFIX, envNameForProvider, mergeManagedProviders, normalizeCustomApiInput } = require("./custom-api.cjs");
const { isPathInside, pathsEqual } = require("./runtime-utils.cjs");
const { isSameDocumentNavigation, safeExternalUrl } = require("./security.cjs");
const { WorkbenchRuntime } = require("./workbench/runtime.cjs");
const { SessionCatalog } = require("./workbench/sessions.cjs");
const { searchSessionHistory } = require("./workbench/history-search.cjs");
const { createSessionNotifier, registerNotificationIpc } = require("./session-notifications.cjs");
const { createMissionNotifier } = require("./orchestration/mission-notifications.cjs");
const { selectModelKeepingThinking, selectThinkingLevel } = require("./workbench/thinking-selection.cjs");
const { createRendererEventCoalescer } = require("./workbench/renderer-event-coalescer.cjs");
const { WorkbenchStore, isActiveTask } = require("./workbench/store.cjs");
const { createWorkspaceBridge, parseForkArgs, workspaceToolsEnabled } = require("./workbench/workspace-bridge.cjs");
const { registerReviewIpc } = require("./workbench/review-ipc.cjs");
const { WorkspaceCheckpoints } = require("./workspace/checkpoints.cjs");
const { runNativeBranchSummary } = require("./workbench/summary.cjs");
const { normalizePermissionMode, hasNativePermissionPolicy, POLICY_COMMAND, POLICY_REQUIRED, POWERSHELL_TOOL } = require("./workbench/permissions.cjs");
const { createPowerShellHost } = require("./workbench/powershell-host.cjs");
const { searchToolsEnvironment, resolveSearchTool } = require("./workspace/search-tools.cjs");
const { assertPreviewWindow, registerBrowserPreviewIpc } = require("./browser/browser-preview.cjs");
const { createDevServerDiscovery } = require("./browser-discovery/service.cjs");
const { registerDevServerDiscoveryIpc } = require("./browser-discovery/ipc.cjs");
const { createBrowserVerifier } = require("./browser-verifier/service.cjs");
const { createBrowserVerificationRole } = require("./browser-verifier/role.cjs");
const { registerBrowserVerificationRoleIpc, createBrowserVerificationApproval } = require("./browser-verifier/desktop-role-ipc.cjs");
const { createBrowserCheck } = require("./browser-verifier/check.cjs");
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
const { createArtifactDelivery } = require("./artifacts/steering.cjs");
const { createFeedbackIdleQueue } = require("./artifacts/idle-queue.cjs");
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
const { bindDesktopSkillLibrary } = require("./skill-library/desktop.cjs");
const { createNativeAssistScope } = require("./skill-library/native-scope.cjs");
const { bindDesktopComposerAssist, COMPOSER_COMMAND } = require("./composer-assist/desktop.cjs");
const { workspaceScope: rulesWorkspaceScope } = require("./workbench-rules/rule-files.cjs");
const { installWave2Domains } = require("./wave2-registry.cjs");
const { installWave3Domains } = require("./wave3-registry.cjs");
const { installWave4Domains } = require("./wave4-registry.cjs");
const { readState: readStateFile, updateState: updateStateFile, writeJsonAtomic } = require("./config/atomic-json.cjs");
const permissionPreferences = require("./workbench/permission-preferences.cjs");
const { createPermissionModes } = require("./workbench/permission-modes.cjs");
const { createEffectiveRules } = require("./workbench/effective-rules.cjs");
const { setManagedWorktreeResolver } = require("./workspace/review-service.cjs");
const { setManagedGitResolver } = require("./workspace/hardened-git.cjs");
const { createWorktreeService: createManagedGitResolver } = require("./workspace/worktree-service.cjs");
const { watchRenderer } = require("./app/renderer-recovery.cjs");
const { attachContextMenu } = require("./app/context-menu.cjs");
const { initialBounds, trackWindowState } = require("./app/window-state.cjs");
const { assertRendererCommand, assertRendererRaw } = require("./workbench/renderer-commands.cjs");
const { validateRendererRestartPatch } = require("./workbench/launch-config.cjs");
const { createShutdown, flushSessionStorage } = require("./app/shutdown.cjs");
const { stopChild } = require("./app/child-stop.cjs");
const { registerSafetyIpc } = require("./workbench/safety-ipc.cjs");
const { installProjectEnvironmentDesktop } = require("./project-env/desktop.cjs");
const { createSettingsStore } = require("./ipc/settings-store.cjs");
const { createPiBackendClass } = require("./ipc/pi-backend.cjs");
const { attachSmokeHarnesses } = require("./ipc/smoke-harnesses.cjs");
const { createAuthAndModelsService } = require("./ipc/auth-and-models.cjs");
const { registerWorkbenchIpc } = require("./ipc/workbench-ipc.cjs");
const { createDomainWiring } = require("./ipc/domain-wiring.cjs");
const { registerWindowAndShellIpc } = require("./ipc/window-ipc.cjs");

const artifactIdleQueue = createFeedbackIdleQueue();
const pdfEvidence = createPdfEvidenceAuthority();
let wave2Domains;
let wave3Domains;
let wave4Domains;
let managedGitResolver;
const resolveManagedWorktreeGit = (cwd) =>
  (managedGitResolver ??= createManagedGitResolver({ stateDir: workspaceStateDirectory() })).resolveGitBinding({ cwd });
setManagedWorktreeResolver(resolveManagedWorktreeGit);
setManagedGitResolver(resolveManagedWorktreeGit);

app.commandLine.appendSwitch("disable-background-timer-throttling");
if (process.platform === "win32") app.commandLine.appendSwitch("force_high_performance_gpu");
app.setAppUserModelId("com.beichen.pi");

const singleInstance = require("./app/single-instance.cjs");
const pendingSecondInstances = [];
let handleSecondInstance = (request) => { if (pendingSecondInstances.length < 8) pendingSecondInstances.push(request); };
const primaryInstance = singleInstance.acquireSingleInstance(app, { onSecondInstance: (request) => handleSecondInstance(request) });
if (!primaryInstance) {
  process.stderr.write("Beichen is already running for this profile; the request was handed to it.\n");
  app.exit(0);
}

function logsDirectory() { return path.join(app.getPath("userData"), "logs"); }
function appendDiagnosticLog(name, text) {
  const directory = logsDirectory();
  fs.mkdirSync(directory, { recursive: true });
  fs.appendFileSync(path.join(directory, name), text);
}

for (const stream of [process.stdout, process.stderr]) {
  stream?.on?.("error", (error) => {
    if (error?.code !== "EPIPE") {
      try { appendDiagnosticLog("stream-error.log", `${error?.stack || error}\n`); } catch { /* Ignore secondary log failures. */ }
    }
  });
}

const ROOT_DIR = path.resolve(__dirname, "..");
const ICON_PATH = path.join(ROOT_DIR, "output", "北辰标志_极简漩涡聚焦版_v10.png");
const PI_AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
const PI_BASE_RPC_ARGS = ["--mode", "rpc", "--no-approve"];
const windows = new Map();
const pendingAuthPrompts = new Map();
const pendingBackendStops = new Set();
let modelRuntimePromise;
let workbenchRuntime;
let powerShellHost;
let appShutdownStarted = false;
let indexSessionMetadata;
let workspaceIndex;
let ecosystemRuntime;
let pluginHost;
let appSettingsRecovery;

// Must be installed before any ipcMain.handle registration (tests/main-errors.test.mjs).
require("./quiet-shutdown.cjs").installQuietShutdown(ipcMain, () => appShutdownStarted);

const SECURITY_NOTICE_VERSION = 1;
const TERMINAL_MISSION_STATES = new Set(["completed", "failed", "cancelled", "blocked", "interrupted"]);
const CONTEXT_SCOPE_COMMANDS = new Set(["new_session", "switch_session", "set_model", "cycle_model", "fork", "clone"]);
const GOVERNED_RUN_COMMANDS = new Set(["prompt", "steer", "follow_up", "compact"]);
const RULES_COMMAND = "beichen-workbench-rules";
const RULES_REQUIRED = "Pi 项目规则扩展未验证。请重新启动北辰或检查安装。";
const OPERATOR_COMMAND = "beichen-workbench-operator";
const INTERVIEW_COMMAND = /^\/grill-me(?:\s|$)/i;
const DIAGNOSTIC_TAIL_LINES = 24;
const DEFAULT_WINDOW_CHROME = Object.freeze({ color: "#1c1c1b", symbolColor: "#bfbcb5", height: 44 });
const OVERLAY_COLOR = /^#[0-9a-f]{6}$/i;
const EMPTY_PLUGIN_CONTRIBUTIONS = Object.freeze({ args: [], tools: [], key: JSON.stringify([[], []]) });
const RENDERER_DIALOGS = new Set(["select", "confirm", "input", "editor"]);

function unpackedPath(inputPath) {
  if (!app.isPackaged) return inputPath;
  return inputPath.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
}
function appSettingsPath() { return path.join(app.getPath("userData"), "beichen-settings.json"); }
function noteSettingsRecovery(read) {
  if (read.status !== "corrupt") return;
  appSettingsRecovery = {
    recovered: read.recovered ?? "none", reason: read.reason, at: Date.now(),
    ...(read.preserved ? { preserved: read.preserved } : {}), ...(read.locked ? { locked: true } : {}),
  };
  process.stderr.write(`App settings were unreadable (${read.reason}); recovered from ${appSettingsRecovery.recovered}.\n`);
}
function readAppSettings() {
  const read = readStateFile(appSettingsPath());
  noteSettingsRecovery(read);
  return { ...read.value, restoreLastSession: read.value?.restoreLastSession !== false };
}

const settingsStore = createSettingsStore({
  fs, path, process, safeStorage, PI_AGENT_DIR, CUSTOM_PROVIDER_PREFIX, envNameForProvider, mergeManagedProviders,
  updateStateFile, writeJsonAtomic, pathKey, getProfile, appSettingsPath, readAppSettings,
  isShuttingDown: () => appShutdownStarted, getWorkbenchRuntime: () => workbenchRuntime, noteSettingsRecovery,
});
const {
  readJson, canonicalCwdKey, writeAppSettings, resolveSavedSession, rememberRecordSession,
  customApiEntries, publicCustomApi, encryptCustomApiKey, syncCustomModelsFile,
  applyCustomApiEnvironment, getPiDefaults, visibleProfileId,
} = settingsStore;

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
    if (restart) { try { await restart; } catch { /* Failed restart still leaves record ready for stop. */ } }
    if (record.backend) await record.backend.stop();
    if (transition) await transition.catch(() => undefined);
  });
  pendingBackendStops.add(pending);
  pending.then(() => pendingBackendStops.delete(pending), () => pendingBackendStops.delete(pending));
  return pending;
}

function worktreeLifecycleDiagnostic() {
  process.stderr.write("A Worktree archive or release could not finish. Its receipt remains available.\n");
}
function queueWorktreeSessionClose(sessionId) {
  void worktreeArchiveIpc.foregroundClosed(sessionId).catch(worktreeLifecycleDiagnostic);
}
function settleWorkbenchWindow(record, settlement) {
  try { domains.projectEnvironment.onClose(record); } catch { /* Pending approvals expire on their own. */ }
  try {
    if (workbenchRuntime) {
      const session = workbenchRuntime.life(record).session;
      workbenchRuntime.closeWindow(record, settlement);
      if (session?.id) queueWorktreeSessionClose(session.id);
      if (settlement) void settlement.then(() => worktreeArchiveIpc.wake(), () => worktreeArchiveIpc.wake());
    }
  } catch { /* Backend must still stop even when task metadata cannot be saved. */ }
}

function resolvePiCli() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "app.asar.unpacked", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
  }
  return path.join(ROOT_DIR, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
}
const resolveContextExtension = () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "context-modes.ts"));
const resolveWorkspaceExtension = () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "workbench-tools.ts"));
const resolvePermissionExtension = () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "workbench-permissions.ts"));
const resolveRulesExtension = () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "workbench-rules.ts"));
const resolveArtifactExtension = () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "artifacts.ts"));
const resolveMcpExtension = () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "mcp-tools.ts"));
const resolveOperatorExtension = () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "operator-tools.ts"));
const resolveComposerExtension = () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "composer-suggestion.ts"));
const resolveSkillRoleHost = () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "skill-role-host.mjs"));
const resolveSideChatResource = (name) => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", name));
const resolveSandboxHelper = () => app.isPackaged
  ? path.join(process.resourcesPath, "native", "beichen-windows-sandbox.exe")
  : path.join(ROOT_DIR, "output", "native", "beichen-windows-sandbox.exe");
const sessionDatabasePath = () => path.join(app.getPath("userData"), "workbench", "state.sqlite");
const artifactDatabasePath = () => path.join(app.getPath("userData"), "workbench", "artifacts.sqlite");
const missionDatabasePath = () => path.join(app.getPath("userData"), "workbench", "missions.sqlite");
const workflowDatabasePath = () => path.join(app.getPath("userData"), "workbench", "workflows.sqlite");
const workspaceStateDirectory = () => path.join(app.getPath("userData"), "workbench", "workspace");
const resolveNodeRuntime = () => app.isPackaged ? path.join(process.resourcesPath, "runtime", "node.exe") : process.execPath;
const missionSessionDirectory = (task) => path.join(app.getPath("userData"), "workbench", "mission-sessions", task.id);
const rulesRuntimeOptions = () => ({
  stateDir: path.join(app.getPath("userData"), "workbench", "rules"),
  workspaceStateDir: workspaceStateDirectory(), sessionDatabase: sessionDatabasePath(), helperPath: resolveSandboxHelper(),
});

function nativeDocuments(config) {
  if (!workspaceToolsEnabled(config)) return undefined;
  const host = unpackedPath(path.join(ROOT_DIR, "electron", "documents", "document-service.cjs"));
  const extension = unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "document-tools.ts"));
  if (!fs.statSync(host, { throwIfNoEntry: false })?.isFile() || !fs.statSync(extension, { throwIfNoEntry: false })?.isFile()) return undefined;
  return { host, extension };
}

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

function getPowerShellHost() {
  return powerShellHost ||= createPowerShellHost({
    stateDir: workspaceStateDirectory(), sessionDatabase: sessionDatabasePath(), helperPath: resolveSandboxHelper(),
  });
}

function getModelRuntime() {
  if (!modelRuntimePromise) {
    applyCustomApiEnvironment();
    modelRuntimePromise = import("@earendil-works/pi-coding-agent").then(({ ModelRuntime }) =>
      ModelRuntime.create({ allowModelNetwork: false }));
  }
  return modelRuntimePromise;
}

function withoutWorkbenchBrokerEnvironment(environment) {
  return Object.fromEntries(Object.entries(withoutMcpBrokerEnvironment(environment)).filter(([name]) =>
    !privateWebEnvironment(name) && !/^BEICHEN_(?:OPERATOR|COMPOSER|OUTSIDE_FILE)_/i.test(name)));
}

function configuredChildEnvironment() {
  applyCustomApiEnvironment();
  const env = {
    ...searchToolsEnvironment({ ...withoutWorkbenchBrokerEnvironment(process.env), PI_CODING_AGENT_DIR: PI_AGENT_DIR }),
    BEICHEN_WORKBENCH_SESSION_DATABASE: sessionDatabasePath(),
    BEICHEN_WORKBENCH_SANDBOX_HELPER: resolveSandboxHelper(),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.BEICHEN_DOCUMENT_HOST;
  return env;
}

function backgroundWorkerOptions() {
  return {
    resolveNodeRuntime, resolvePiCli,
    resolveScopeExtension: () => unpackedPath(path.join(ROOT_DIR, "resources", "pi-extensions", "mission-scope.ts")),
    resolveWorkspaceExtension, resolveArtifactExtension, resolveArtifactDatabase: artifactDatabasePath,
    workspaceStateDirectory, sessionDirectory: missionSessionDirectory,
    offline: process.env.PI_OFFLINE === "1", childEnvironment: configuredChildEnvironment,
  };
}

function sessionRoots() {
  const base = path.join(PI_AGENT_DIR, "sessions");
  const settings = readJson(path.join(PI_AGENT_DIR, "settings.json"), {});
  const configured = [process.env.PI_CODING_AGENT_SESSION_DIR, settings.sessionDir]
    .filter((value) => typeof value === "string" && value.trim())
    .map((value) => value.startsWith("~/") || value.startsWith("~\\") ? path.join(os.homedir(), value.slice(2)) : path.resolve(value));
  const tasks = appShutdownStarted ? [] : domains.missionIpc.listTasks();
  const leasedWorktrees = new Set(tasks.filter((task) => task.resourcesHeld || !TERMINAL_MISSION_STATES.has(task.missionState))
    .map((task) => task.resource.worktreeId));
  const metadata = tasks.length ? workbenchRuntime.store.sessions() : undefined;
  const missionRoots = tasks.filter((task) => task.sessionId && task.resource.worktreeId && TERMINAL_MISSION_STATES.has(task.missionState) &&
    !leasedWorktrees.has(task.resource.worktreeId) && metadata?.get(task.sessionId)?.workspaceId === task.resource.worktreeId)
    .map(missionSessionDirectory);
  return [base, ...configured, ...missionRoots];
}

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
    try { if (workbenchRuntime) sessionNotifier.observe(workbenchRuntime.listTasks()); } catch { /* Ignore notification errors. */ }
  }, 60);
}
registerNotificationIpc(ipcMain, {
  read: () => readJson(appSettingsPath(), {}).notifications,
  write: (notifications) => writeAppSettings((current) => ({ ...current, notifications })),
});

function invalidateWorkbenchTasks() {
  scheduleSessionNotifications();
  indexSessionMetadata = undefined;
  for (const record of windows.values()) {
    if (record.window && !record.window.isDestroyed()) record.window.webContents.send("workbench:tasks", null);
  }
}

async function resolveBundledOrInstalledRipgrep() {
  try {
    const bundled = await resolveSearchTool("rg");
    if (bundled?.path) return bundled.path;
  } catch { /* Fall back to installed copy. */ }
  const isWin = process.platform === "win32";
  const locations = isWin ? [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.ProgramW6432]
    : ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];
  const installed = locations.flatMap((location) => {
    if (!location || !path.isAbsolute(location)) return [];
    try { return [fs.realpathSync.native(location)]; } catch { return []; }
  });
  const program = isWin ? "rg.exe" : "rg";
  for (const directory of (process.env.PATH || "").split(path.delimiter)) {
    const folder = directory.replace(/^"|"$/g, "");
    if (!path.isAbsolute(folder) || !installed.some((root) => pathsEqual(root, folder) || isPathInside(root, folder))) continue;
    try {
      const file = fs.realpathSync.native(path.join(folder, program));
      if (installed.some((root) => isPathInside(root, file)) && fs.statSync(file).isFile()) return file;
    } catch { /* Try next directory. */ }
  }
  return undefined;
}

async function indexProjectSessions(record, { root, fresh }) {
  const workbench = getWorkbench();
  const own = workbench.life(record).session?.id;
  if (fresh || !indexSessionMetadata || indexSessionMetadata.expires <= Date.now()) {
    indexSessionMetadata = { expires: Date.now() + 1000, list: workbench.catalog.list({ includeArchived: true }, { referenceTitles: true }) };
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
        artifactIdleQueue.fence(record);
        domains.projectEnvironment.onSessionChanging(record);
        domains.cancelBackendOperator(record, "scope-changed");
        domains.gitPublishHost.leaveScope({ cwd: record.config.cwd, sessionId: workbenchRuntime?.life(record).session?.id });
        domains.revokeAssistScope(record);
        record.backend?.mcpBinding?.invalidateScope();
        void domains.revokeRecordDomains(record);
        record.backend?.webBinding?.cancelCurrent();
      },
      onSessionChanged(record, previous) {
        domains.projectEnvironment.onSessionChanging(record);
        record.thinkingPreference = undefined;
        domains.cancelBackendOperator(record, "scope-changed");
        domains.gitPublishHost.leaveScope({ sessionId: previous?.id });
        domains.revokeAssistScope(record);
        domains.closeSideChatForRecord(record);
        void domains.revokeRecordDomains(record);
        record.backend?.webBinding?.cancelCurrent();
        record.backend?.mcpBinding?.invalidateScope();
        if (previous?.id) domains.browserCheck.forget(previous.id);
        if (previous?.id) queueWorktreeSessionClose(previous.id);
        rememberRecordSession(record);
      },
      withNativeMutation: withNativeWorkspaceMutation,
      beforeMutatingRun: (record) => withNativeWorkspaceMutation(record, () => {}),
      onStopRequested(record, session) {
        artifactIdleQueue.fence(record);
        domains.fenceBackendOperator(record, "stop");
        domains.projectEnvironment.onStopRequested(record);
        domains.gitPublishHost.stopScope({ cwd: record.config.cwd, sessionId: session?.id });
      },
      onStopAborted(record, session) {
        domains.projectEnvironment.onStop(record);
        domains.cancelBackendOperator(record, "stop");
        domains.revokeAssistScope(record, "stop");
        record.backend?.mcpBinding?.cancelCurrent();
        record.backend?.webBinding?.cancelCurrent();
        if (session?.id && workspaceToolsEnabled(record.config)) domains.rulesIpc.cancelHooks({ sessionId: session.id, cwd: record.config.cwd });
      },
      prepareWorkspaceReferences,
      preparePdfEvidence: pdfEvidence.prepare,
      prepareTranscriptQuotes: (record, message, quotes, assertCurrent) => domains.composerAssist.preparePrompt(record, message, quotes, assertCurrent),
      prepareProjectReferences: (...args) => domains.projectEnvironment.prepareProjectReferences(...args),
      openForkWindow: (record, session, { inheritSessionSelection = true } = {}) =>
        createWindow({ ...record.config, routeTier: "full", cwd: session.cwd, sessionPath: session.path, inheritSessionSelection }),
    });
    setTimeout(() => void workbenchRuntime?.checkpoints.sweep().catch(() => undefined), 20_000).unref?.();
  }
  return workbenchRuntime;
}

function bindBackendMcp(record, backend) {
  if (!ecosystemRuntime || !workspaceToolsEnabled(backend.config)) return undefined;
  return bindDesktopMcp({
    broker: ecosystemRuntime.broker, record, backend, assertRecord: assertEcosystemRecord,
    lifecycle: (rec) => workbenchRuntime?.life(rec),
    allowExternalCalls: (rec) => normalizePermissionMode(rec.config.permissionMode) !== "plan",
  });
}

function takeRendererRecovery(record) {
  const recovered = record.rendererRecovered;
  record.rendererRecovered = undefined;
  return recovered ? { reason: String(recovered.reason ?? "crashed").slice(0, 40), at: recovered.at } : undefined;
}
function trackRendererDialog(record, backend, payload) {
  if (payload?.type !== "extension_ui_request" || !RENDERER_DIALOGS.has(payload.method) || typeof payload.id !== "string") return;
  if (record.openDialogs?.backend !== backend) record.openDialogs = { backend, ids: new Set() };
  record.openDialogs.ids.add(payload.id);
  if (record.openDialogs.ids.size > 32) record.openDialogs.ids.delete(record.openDialogs.ids.values().next().value);
}
function settleOrphanedDialogs(record) {
  const tracked = record.openDialogs?.backend === record.backend ? [...record.openDialogs.ids] : [];
  record.openDialogs = undefined;
  const ids = new Set([...(workbenchRuntime?.life(record).run?.waiting ?? []), ...tracked]);
  for (const id of ids) {
    if (!record.backend) break;
    void getWorkbench().raw(record, { type: "extension_ui_response", id, cancelled: true }).catch(() => undefined);
  }
}

const PiBackend = createPiBackendClass({
  app, path, process, spawn, EventEmitter, setTimeout, clearTimeout,
  ROOT_DIR, PI_BASE_RPC_ARGS, CONTEXT_SCOPE_COMMANDS, GOVERNED_RUN_COMMANDS,
  POLICY_COMMAND, POLICY_REQUIRED, POWERSHELL_TOOL, RULES_COMMAND, RULES_REQUIRED,
  OPERATOR_COMMAND, COMPOSER_COMMAND, DIAGNOSTIC_TAIL_LINES,
  PiStderrReader, allowsContextReports, normalizeContextPolicy, normalizeContextTarget,
  normalizePermissionMode, hasNativePermissionPolicy, workspaceToolsEnabled,
  createRendererEventCoalescer, searchToolsEnvironment, buildSystemPrompt, getProfile,
  pathsEqual, stopChild, unpackedPath, applyCustomApiEnvironment,
  resolveNodeRuntime, resolvePiCli, resolveContextExtension, resolveWorkspaceExtension,
  resolvePermissionExtension, resolveRulesExtension, resolveArtifactExtension,
  resolveMcpExtension, resolveOperatorExtension, resolveComposerExtension,
  workspaceStateDirectory, rulesRuntimeOptions, sessionDatabasePath, artifactDatabasePath,
  resolveSandboxHelper, pluginPiContributions,
  getProjectEnvironment: () => domains.projectEnvironment,
  getWorktreeArchiveIpc: () => worktreeArchiveIpc,
  readAppSettings,
  PI_AGENT_DIR,
});

function makeBackend(record, config) {
  return new PiBackend(record.window, config, (backend, channel, payload) => {
    workbenchRuntime?.observe(record, backend, channel, payload);
    if (backend === record.backend && channel === "backend:status" && (payload.state === "stopped" || payload.state === "error")) {
      domains.closeSideChatForRecord(record);
      void domains.revokeRecordDomains(record);
      domains.revokeAssistScope(record);
    }
    if (channel === "pi:event") domains.composerAssist.observe(record, backend, payload);
    if (channel === "pi:event") trackRendererDialog(record, backend, payload);
    if (channel === "pi:event") permissionModes().trackDialog(record, backend, payload);
    if (backend === record.backend && channel === "pi:event" && payload.type === "tool_execution_end" &&
      (payload.toolName === "publish_artifact" || payload.toolName === "beichen_submit_plan") && !payload.isError) invalidateWorkbenchArtifacts([record]);
    if (backend === record.backend && channel === "pi:event" && payload.type === "agent_settled") void artifactIdleQueue.settled(record);
    if (backend === record.backend && channel === "pi:event" && payload.type === "agent_settled") pluginHost?.settled(record);
    if (backend === record.backend && channel === "pi:event" && (payload.type === "agent_end" || payload.type === "agent_settled")) {
      rememberRecordSession(record, backend);
    }
    wave4Domains?.observeEvent(record, backend, channel, payload);
  }, {
    filterEnvironment: withoutWorkbenchBrokerEnvironment,
    bindMcp: (backend) => bindBackendMcp(record, backend),
    bindWeb: (backend) => domains.bindBackendWeb(record, backend),
    bindOperator: (backend) => domains.bindBackendOperator(record, backend),
    bindComposer: (backend) => domains.bindBackendComposer(backend),
    bindProjectEnv: (backend) => workspaceToolsEnabled(backend.config)
      ? composeBindings(domains.projectEnvironment.bindBackend(record, backend), domains.delegation.bindBackend(record, backend),
        permissionModes().bindBackend(record, backend), domains.browserCheck.bindBackend(record, backend),
        wave2Domains?.bindBackend(record, backend), wave4Domains?.bindBackend(record, backend))
      : wave4Domains?.localCompute?.bindBackend?.(record, backend),
    documents: nativeDocuments(config),
  });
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

function scratchFolder() {
  const folder = path.join(app.getPath("userData"), "scratch");
  fs.mkdirSync(folder, { recursive: true });
  return folder;
}
function defaultWorkingFolder() {
  for (const candidate of [() => scratchFolder(), () => {
    const folder = path.join(os.tmpdir(), "beichen-pi-scratch");
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  }]) {
    try {
      const folder = candidate();
      if (fs.statSync(folder).isDirectory()) return folder;
    } catch { /* Try next candidate. */ }
  }
  return os.tmpdir();
}

function createInitialConfig(overrides = {}) {
  const appSettings = readAppSettings();
  const piDefaults = getPiDefaults();
  const stored = appSettings.defaults || {};
  const defaultCwd = defaultWorkingFolder();
  const requestedCwd = overrides.cwd || stored.cwd || defaultCwd;
  let cwd = defaultCwd;
  if (typeof requestedCwd === "string" && requestedCwd.trim()) {
    try { if (fs.statSync(requestedCwd).isDirectory()) cwd = requestedCwd; } catch { /* Fall back to scratch folder. */ }
  }
  const profile = visibleProfileId(overrides.profile || stored.profile || "codex");
  const restoredSession = !overrides.sessionPath && overrides.freshSession !== true ? resolveSavedSession(appSettings, cwd) : undefined;
  const effectiveCwd = restoredSession?.cwd || cwd;
  return {
    cwd: effectiveCwd,
    surface: overrides.surface || stored.surface || "codex",
    profile,
    routeTier: overrides.routeTier || "full",
    provider: overrides.provider || stored.provider || piDefaults.provider,
    modelId: overrides.modelId || stored.modelId || piDefaults.modelId,
    thinkingLevel: overrides.thinkingLevel || stored.thinkingLevel || getProfile(profile).recommendedThinking,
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
function savedWindowChrome(settings) {
  const saved = settings?.windowChrome;
  return saved && OVERLAY_COLOR.test(saved.color) && OVERLAY_COLOR.test(saved.symbolColor)
    && Number.isInteger(saved.height) && saved.height >= 32 && saved.height <= 64 ? saved : DEFAULT_WINDOW_CHROME;
}

function createWindow(overrides = {}) {
  const config = createInitialConfig(overrides);
  const { screen } = require("electron");
  const startSettings = readAppSettings();
  const chrome = savedWindowChrome(startSettings);
  const bounds = initialBounds(startSettings.windowState, screen.getAllDisplays(), screen.getPrimaryDisplay().workArea,
    BrowserWindow.getAllWindows().filter((entry) => !entry.isDestroyed() && windowsHasRecord(entry)).length);
  const win = new BrowserWindow({
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    minWidth: 980, minHeight: 660,
    ...(process.platform === "win32"
      ? { titleBarStyle: "hidden", titleBarOverlay: { color: chrome.color, symbolColor: chrome.symbolColor, height: chrome.height } }
      : { frame: false }),
    backgroundColor: chrome.color, title: "北辰 Pi", icon: ICON_PATH, show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: !app.isPackaged,
    },
  });

  const webContentsId = win.webContents.id;
  const record = { window: win, config, backend: null, backendRestartPromise: null, closed: false, initialWorkbenchReview: overrides.initialWorkbenchReview };
  windows.set(webContentsId, record);

  const allowedRendererPermissions = new Set(["clipboard-sanitized-write"]);
  win.webContents.session.setPermissionCheckHandler((_webContents, permission) => allowedRendererPermissions.has(permission));
  win.webContents.session.setPermissionRequestHandler((_webContents, permission, callback) => callback(allowedRendererPermissions.has(permission)));
  win.webContents.setWindowOpenHandler(({ url }) => { openExternalSafely(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (event, url) => {
    const currentUrl = win.webContents.getURL();
    if (currentUrl && isSameDocumentNavigation(currentUrl, url)) return;
    event.preventDefault();
    openExternalSafely(url);
  });

  if (bounds.maximized) win.maximize();
  trackWindowState(win, (windowState) => writeAppSettings((current) => ({ ...current, windowState })));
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
      domains.closeSideChatForRecord(current);
      domains.revokeAssistScope(current);
      const settling = current.backend || current.backendRestartPromise || workbenchRuntime?.life(current).transition
        ? trackBackendStop(current) : undefined;
      settleWorkbenchWindow(current, settling);
      windows.delete(webContentsId);
    }
  });

  // Prime about:blank first so Electron 44 initializes sandboxed renderer startupData before the file:// swap.
  const loadApp = () => {
    if (win.isDestroyed()) return;
    appNavigationStarted = true;
    record.rendererWatch = watchRenderer(win, {
      onGone(details) { record.rendererRecovered = details; settleOrphanedDialogs(record); },
      onReplaced() { settleOrphanedDialogs(record); },
      onGiveUp() {
        const zh = app.getLocale().toLowerCase().startsWith("zh");
        void dialog.showMessageBox(win, {
          type: "error", noLink: true, cancelId: 1, defaultId: 0,
          buttons: zh ? ["重新加载", "关闭窗口"] : ["Reload", "Close window"],
          message: zh ? "此窗口多次意外退出。" : "This window stopped unexpectedly several times.",
          detail: zh ? "会话仍在后台运行。可以重新加载窗口，或关闭它。" : "The session is still running. Reload the window or close it.",
        }).then(({ response }) => {
          if (win.isDestroyed()) return;
          if (response === 0) { record.rendererWatch?.reset(); win.webContents.reload(); }
          else win.close();
        }, () => undefined);
      },
    });
    onAppLoaded(() => { if (readyToShow && !win.isDestroyed() && !win.isVisible()) win.show(); });
    if (process.env.VITE_DEV_SERVER_URL) void win.loadURL(process.env.VITE_DEV_SERVER_URL);
    else void win.loadFile(path.join(ROOT_DIR, "dist", "index.html"));
  };
  void win.loadURL("about:blank").then(loadApp, loadApp);

  attachSmokeHarnesses({
    win, record, webContentsId, onAppLoaded,
    deps: {
      app, BrowserWindow, shell, crypto, fs, path, process, setTimeout, PI_AGENT_DIR,
      isPathInside, envNameForProvider, appSettingsPath, readJson, applyCustomApiEnvironment,
      clearModelRuntime: () => { modelRuntimePromise = undefined; }, pendingAuthPrompts, rejectAuthPromptsForSender,
      ensureBackend, restartBackend, setRuntimeModel, setRuntimeThinking, saveCustomApi, deleteCustomApi,
    },
  });
  return win;
}

const authAndModels = createAuthAndModelsService({
  ipcMain, crypto, AbortController, AbortSignal, CUSTOM_PROVIDER_PREFIX, normalizeCustomApiInput,
  normalizeContextPolicy, normalizeContextTarget, permissionPreferences, selectModelKeepingThinking,
  selectThinkingLevel, isActiveTask, pathsEqual, windows, pendingAuthPrompts, recordForEvent,
  isShuttingDown: () => appShutdownStarted, getWorkbenchRuntime: () => workbenchRuntime,
  getPluginHost: () => pluginHost, ensureBackend, makeBackend, getModelRuntime,
  clearModelRuntime: () => { modelRuntimePromise = undefined; },
  readAppSettings, writeAppSettings, customApiEntries, publicCustomApi, encryptCustomApiKey,
  syncCustomModelsFile, applyCustomApiEnvironment, getPiDefaults, visibleProfileId, openExternalSafely,
  closeSideChatForRecord: (record) => domains.closeSideChatForRecord(record),
  revokeAssistScope: (record) => domains.revokeAssistScope(record),
  revokeRecordDomains: (record) => domains.revokeRecordDomains(record),
});
const { restartBackend, setRuntimeModel, setRuntimeThinking, saveCustomApi, deleteCustomApi } = authAndModels;

const workbenchIpc = registerWorkbenchIpc({
  app, ipcMain, fs, path, process, PROFILES, SECURITY_NOTICE_VERSION, INTERVIEW_COMMAND, POLICY_REQUIRED,
  SessionCatalog, searchSessionHistory, inspectWorkspacePath, isPathInside, pathsEqual, isActiveTask,
  workspaceToolsEnabled, normalizePermissionMode, permissionPreferences, createEffectiveRules,
  assertRendererCommand, assertRendererRaw, validateRendererRestartPatch, workflowCommandIntent,
  recordForEvent, ensureBackend, getWorkbench, getWorkbenchRuntime: () => workbenchRuntime,
  permissionModes, getPowerShellHost, readAppSettings, customApiEntries, publicCustomApi,
  pluginHostVersion, nativeDocuments, assertStableCodeScope, assertEcosystemRecord,
  getEcosystemRuntime: () => ecosystemRuntime, rememberRecordSession, restartBackend,
  setRuntimeModel, setRuntimeThinking, saveCustomApi, deleteCustomApi, createWindow, appendDiagnosticLog,
  overlapsWorkspace, withNativeWorktreeLeases, missionSessionDirectory,
  getMissionIpc: () => domains.missionIpc, getTerminalIpc: () => domains.terminalIpc,
  getWorktreeArchiveIpc: () => worktreeArchiveIpc, getProjectEnvironment: () => domains.projectEnvironment,
  takeRendererRecovery,
});

ipcMain.handle("workbench:list-tasks", (event) => {
  recordForEvent(event);
  if (appShutdownStarted) return [];
  const missions = domains.missionIpc.listTasks().map(({ id, title, cwd, updatedAt, state, missionState, activeTool, missionId, missionTitle, kind,
    reason, startedAt, finishedAt, run }) => ({ id, title, cwd, updatedAt, state, missionState, activeTool, missionId, missionTitle, kind,
    reason, startedAt, finishedAt, run }));
  return [...getWorkbench().listTasks(), ...missions];
});

const domains = createDomainWiring({
  app, BaseWindow, WebContentsView, dialog, ipcMain, nativeImage, safeStorage, fs, path, process,
  setTimeout, pathToFileURL, ROOT_DIR, MAIN_DIR: __dirname, PI_AGENT_DIR, desktopWebCredentials,
  windows, artifactIdleQueue, pdfEvidence, isShuttingDown: () => appShutdownStarted, recordForEvent,
  ensureBackend, getWorkbench, getWorkbenchRuntime: () => workbenchRuntime, getModelRuntime, getPowerShellHost,
  getWorkspaceIndex, getEcosystemRuntime: () => ecosystemRuntime, getPluginHost: () => pluginHost,
  getWave2Domains: () => wave2Domains, getSettingsRecovery: () => appSettingsRecovery, permissionModes,
  readAppSettings, writeAppSettings, readJson, appSettingsPath, workspaceStateDirectory, sessionDatabasePath,
  artifactDatabasePath, missionDatabasePath, workflowDatabasePath, rulesRuntimeOptions, resolveNodeRuntime,
  resolvePiCli, resolveContextExtension, resolveRulesExtension, resolveComposerExtension, resolveSkillRoleHost,
  resolveSideChatResource, resolveSandboxHelper, unpackedPath, configuredChildEnvironment, backgroundWorkerOptions,
  assertStableCodeScope, worktreeLifecycleDiagnostic, invalidateWorkbenchTasks, invalidateWorkbenchArtifacts,
  indexProjectSessions, overlapsWorkspace, withNativeWorktreeLeases, withNativeWorkspaceMutation,
  withLifecycleMutation: workbenchIpc.withLifecycleMutation, rememberRecordSession, restartBackend, getProfile,
  allowsContextReports, normalizeContextPolicy, normalizeContextTarget, normalizePermissionMode,
  workspaceToolsEnabled, isPathInside, pathsEqual, captureControlScope, controlScopeCurrent,
  registerReviewIpc, registerWorkspaceLifecycleIpc, registerWorktreeArchiveIpc, assertPreviewWindow,
  registerBrowserPreviewIpc, createDevServerDiscovery, registerDevServerDiscoveryIpc, createBrowserVerifier,
  createBrowserVerificationRole, registerBrowserVerificationRoleIpc, createBrowserVerificationApproval,
  createBrowserCheck, createWebToolsConfiguration, registerWebToolsSettingsIpc, createWebToolsDiagnosticApproval,
  createWebToolsService, createWebToolsNativeHost, createOperatorBroker, registerOperatorIpc, DocumentService,
  bindDocumentRecord, registerDocumentIpc, registerArtifactIpc, openNativeArtifactStore, resolveArtifactScope,
  createArtifactDelivery, registerSideChatIpc, SideChatService, createSideChatTransport, registerTerminalIpc,
  createTerminalService, registerWorkspaceIndexIpc, registerRulesIpc, rulesWorkspaceScope, bindDesktopSkillLibrary,
  createNativeAssistScope, bindDesktopComposerAssist, createMissionService, registerMissionIpc,
  createMissionNotifier, createDelegation, createCodeReviewRecordBinding, createCodeReviewRuntime,
  WorkflowService, registerWorkflowIpc, createWorkflowMissionAdapter, createWorkflowWorkspaceBridge,
  hasWorkflowAttempt, createGitPublishHost, AutomationService, registerAutomationIpc,
  createNativeAutomationRunner, registerSafetyIpc, installProjectEnvironmentDesktop,
});
const { worktreeArchiveIpc } = domains;

authAndModels.registerAuthIpc();
registerWindowAndShellIpc({
  app, dialog, ipcMain, powerSaveBlocker, shell, fs, path, process,
  PI_AGENT_DIR, SECURITY_NOTICE_VERSION, OVERLAY_COLOR, windows, recordForEvent,
  logsDirectory, scratchFolder, readAppSettings, writeAppSettings,
});

ipcMain.handle("window:new", (event) => {
  if (appShutdownStarted) return undefined;
  const record = recordForEvent(event);
  const win = createWindow({ ...record.config, routeTier: "full", sessionPath: undefined, freshSession: true, permissionMode: undefined });
  return win.webContents.id;
});
ipcMain.handle("app:set-restore-last-session", (_event, enabled) => {
  const next = enabled !== false;
  writeAppSettings((current) => ({ ...current, restoreLastSession: next }));
  return next;
});

function installWaveDomains() {
  if (!wave2Domains) {
    wave2Domains = installWave2Domains({
      ipcMain, dialog, shell, userData: app.getPath("userData"), recordForEvent, windows,
      readAppSettings, writeAppSettings, canonicalCwd: canonicalCwdKey,
      projectTrust: () => domains.projectEnvironment.trust, workspaceToolsEnabled, unpackedPath, rootDir: ROOT_DIR,
    });
  }
  if (!wave3Domains) {
    wave3Domains = installWave3Domains({
      app, BrowserWindow, globalShortcut, ipcMain, dialog, shell, userData: app.getPath("userData"),
      recordForEvent, windows, readAppSettings, writeAppSettings, canonicalCwd: canonicalCwdKey,
      projectTrust: () => domains.projectEnvironment.trust, workspaceToolsEnabled, unpackedPath, rootDir: ROOT_DIR,
      preloadPath: path.join(__dirname, "preload.cjs"), devServerUrl: process.env.VITE_DEV_SERVER_URL,
      distIndexPath: path.join(ROOT_DIR, "dist", "index.html"), pluginHost: () => pluginHost,
      focusMainWindow: () => {
        const open = [...windows.values()].filter((r) => !r.closed && !r.window.isDestroyed());
        if (open.length) { singleInstance.focusWindow(open.at(-1).window); return open.at(-1); }
        return undefined;
      },
    });
  }
  if (!wave4Domains) {
    wave4Domains = installWave4Domains({
      app, ipcMain, dialog, shell, userData: app.getPath("userData"), recordForEvent, windows,
      readAppSettings, writeAppSettings, canonicalCwd: canonicalCwdKey, pathsEqual, readJson,
      projectTrust: () => domains.projectEnvironment.trust, workspaceToolsEnabled, unpackedPath, rootDir: ROOT_DIR,
      piAgentDir: PI_AGENT_DIR, sessionDatabasePath, workspaceStateDirectory, ensureBackend,
      getWorkbench: () => getWorkbench(), getWorkbenchRuntime: () => workbenchRuntime, getModelRuntime,
      clearModelRuntime: () => { modelRuntimePromise = undefined; },
      getWave2Domains: () => wave2Domains, isShuttingDown: () => appShutdownStarted,
      resolveNodeRuntime, resolvePiCli, resolveContextExtension, resolveSideChatResource, configuredChildEnvironment,
    });
  }
}

function pluginRouteFor(config) {
  return config?.routeTier !== "light" && config?.surface !== "chatgpt" && workspaceToolsEnabled(config);
}
function pluginPiContributions(config) {
  try { return pluginHost?.forBackend(config) ?? EMPTY_PLUGIN_CONTRIBUTIONS; }
  catch { process.stderr.write("Plugin contributions unavailable.\n"); return EMPTY_PLUGIN_CONTRIBUTIONS; }
}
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
    trusted: (cwd) => domains.projectEnvironment.trust.view(cwd)?.state === "trusted",
    usesPlugins: pluginRouteFor, idle: pluginRecordIdle,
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

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  installWaveDomains();
  if (app.isPackaged) Menu.setApplicationMenu(null);
  let forkArgs;
  try { forkArgs = parseForkArgs(process.argv); }
  catch (error) { process.stderr.write(`${error.message}\n`); app.exit(2); return; }
  try {
    const settings = readAppSettings();
    syncCustomModelsFile(settings);
    applyCustomApiEnvironment(settings);
  } catch (error) {
    try { appendDiagnosticLog("custom-api.log", `${error?.stack || error}\n`); } catch { /* Continue startup. */ }
  }
  try {
    const safeAppPath = (name, fallback) => {
      try { const value = app.getPath(name); if (typeof value === "string" && path.isAbsolute(value)) return value; } catch { /* Isolated profile fallback. */ }
      return typeof fallback === "string" && path.isAbsolute(fallback) ? fallback : undefined;
    };
    const homeDir = safeAppPath("home", process.env.USERPROFILE || process.env.HOME || os.homedir()) || os.homedir();
    const appDataDir = safeAppPath("appData", process.env.APPDATA || (process.platform === "win32" ? path.join(homeDir, "AppData", "Roaming") : undefined));
    ecosystemRuntime = await startDesktopEcosystem({
      ipcMain, recordForEvent, authorizeRecord: assertEcosystemRecord,
      stateDir: path.join(app.getPath("userData"), "workbench"), home: homeDir, appData: appDataDir,
      safeStorage, notify: notifyEcosystemChanged,
    });
    pluginHost?.syncMcp();
  } catch (error) { process.stderr.write(`Ecosystem integration unavailable: ${error?.message ?? error}\n`); }
  await domains.startOperatorBroker();
  try { domains.missionIpc.start(); } catch (error) { process.stderr.write(`Mission scheduler startup failed: ${error.message}\n`); }
  try { domains.automationIpc.start(); } catch { process.stderr.write("Automation runtime startup failed.\n"); }
  const smokeModelArg = process.argv.find((arg) => arg.startsWith("--smoke-model="));
  const autoRouteSmoke = process.argv.includes("--smoke-auto-route");
  const overrides = {
    sessionPath: process.argv.find((arg) => arg.startsWith("--capture-session="))?.slice("--capture-session=".length),
    cwd: process.argv.find((arg) => arg.startsWith("--capture-cwd="))?.slice("--capture-cwd=".length),
    profile: process.argv.find((arg) => arg.startsWith("--capture-profile="))?.slice("--capture-profile=".length),
  };
  if (forkArgs) {
    try {
      const branch = await getWorkbench().forkById(forkArgs);
      createWindow({ surface: "codex", routeTier: "full", cwd: branch.cwd, sessionPath: branch.path, inheritSessionSelection: true });
    } catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); app.exit(1); return; }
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
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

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

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });

let allowQuitAfterBackendStop = false;
const appShutdown = createShutdown({
  log: (message) => process.stderr.write?.(message + "\n"),
  fence: [
    { name: "reject new requests", run: () => { appShutdownStarted = true; } },
    ...domains.fenceSteps,
  ],
  settle: () => {
    const steps = [...pendingBackendStops].map((pending) => ({ name: "backend stop", run: () => pending }));
    steps.push(
      ...domains.settleSteps(),
      { name: "workspace index close", run: () => workspaceIndex?.close() },
      { name: "ecosystem", run: () => ecosystemRuntime?.close() },
      { name: "plugin host", run: () => pluginHost?.dispose() },
      { name: "wave3 domains", run: () => wave3Domains?.dispose() },
    );
    for (const record of windows.values()) {
      steps.push({
        name: "window backend",
        run: () => {
          const settling = record.backend || record.backendRestartPromise || workbenchRuntime?.life(record).transition
            ? trackBackendStop(record) : undefined;
          settleWorkbenchWindow(record, settling);
          return settling;
        },
      });
    }
    return steps;
  },
  release: [
    ...domains.releaseSteps,
    { name: "wave2 domains", run: () => wave2Domains?.dispose() },
    { name: "wave4 domains", run: () => wave4Domains?.dispose() },
    { name: "workbench store", run: () => workbenchRuntime?.store.close() },
    { name: "session storage", run: () => session?.defaultSession && flushSessionStorage(session.defaultSession) },
  ],
  quit: () => { allowQuitAfterBackendStop = true; app.quit(); },
});

app.on("quit", (_event, exitCode) => {
  if (!allowQuitAfterBackendStop) return;
  setImmediate(() => app.exit(typeof process.exitCode === "number" ? process.exitCode : (typeof exitCode === "number" ? exitCode : 0)));
});
app.on("before-quit", (event) => {
  if (allowQuitAfterBackendStop) return;
  event.preventDefault();
  void appShutdown.start();
});
