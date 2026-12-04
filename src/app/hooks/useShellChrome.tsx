import { Suspense, type Dispatch, type RefObject, type SetStateAction } from "react";
import { AppWindow, Command, MessageSquare, Radar, Settings, SquareTerminal } from "lucide-react";
import { DeferredWelcomeStudioCanvas } from "../deferredUi";
import type { Translate } from "../../App";
import { textFromContent } from "../../messageUtils";
import type { NavigationView } from "../../WorkbenchNavigation";
import { BrandMark } from "../../shell/BrandMark";
import type { ShellMenuItem } from "../../shell/ShellMenu";
import type { ShellCopy } from "../../shell/shellCopy";
import { paneTitles } from "../../shell/paneTitles";
import { shellReasonText } from "../../shellReasons";
import { switchThemeAtomically } from "../../themeSwitch";
import type { SettingsPanelProps } from "../../settings/pageTypes.ts";
import { shortcutText } from "../../keyboard/workbenchKeymap.ts";
import { DEFAULT_WORKBENCH_LAYOUT, type ConfigureTab, type InspectorTab, type WorkbenchLayout, type WorkbenchPane, type WorkbenchView } from "./workbenchLayoutLite";
import { isTerminalBackendStatus, workspaceLabel } from "../../uiUtils";
import { formatPercent } from "../appFormat";
import type { WorkbenchText } from "../../workbenchCopy";
import type { WorkbenchPermissionMode, WorkbenchPermissionStatus } from "../../permissionTypes";
import type {
  AgentMessage, BootstrapData, Locale, ModelInfo, PerformanceProfile, PiCommandInfo,
  ProfileId, SessionInfo, SessionStats, SurfaceMode, VisualTheme, WindowConfig,
  WorkbenchSession, WorkbenchSessionPatch, WorkbenchSessionTree,
} from "../../types";
import { CONNECT_MODEL, realModelId } from "./appHelpers";
import { reportRunError } from "./steeringHelpers";

export function buildShellChrome(p: {
  locale: Locale;
  theme: VisualTheme;
  setTheme: (next: VisualTheme | ((current: VisualTheme) => VisualTheme)) => void;
  t: Translate;
  wb: WorkbenchText;
  shell: ShellCopy;
  prefs: Record<string, any>;
  config: WindowConfig;
  bootstrap: BootstrapData;
  profiles: PerformanceProfile[];
  commands: PiCommandInfo[];
  messages: AgentMessage[];
  sessions: SessionInfo[];
  filteredSessions: SessionInfo[];
  navigationSessions: WorkbenchSession[];
  sessionStats: SessionStats | null;
  sessionTitle: string;
  engineModels: ModelInfo[];
  activeModel?: ModelInfo;
  thinkingLevel: string;
  thinkingOptions: string[];
  modelAccess: any;
  settingsTab: string;
  setSettingsTab: Dispatch<SetStateAction<string>>;
  busy: boolean;
  workbench: boolean;
  fullCode: boolean;
  empty: boolean;
  backendStatus: { state: string; message?: string };
  permissionStatus: WorkbenchPermissionStatus | null;
  changes: any;
  runContextApi?: typeof window.beichen.runContext;
  runContext: { context: any; failure?: unknown; refresh: () => void };
  composerAssistApi?: any;
  webSettings?: any;
  indexScope: string;
  workbenchLayout: WorkbenchLayout;
  updateWorkbenchLayout: (updater: (layout: WorkbenchLayout) => WorkbenchLayout) => void;
  workbenchView: WorkbenchView;
  workbenchTree: WorkbenchSessionTree | null;
  maxPane: WorkbenchPane | null;
  focusedPaneRef: RefObject<WorkbenchPane>;
  secondaryViewVisible: boolean;
  missionAvailable: boolean;
  missionVisible: boolean;
  workflowLabel?: string;
  workflowVisible: boolean;
  automationLabel?: string;
  automationVisible: boolean;
  customizeVisible: boolean;
  lastAgentsTab: RefObject<"mission" | "workflow" | "automation">;
  waitingCount: number;
  macKeys: boolean;
  isCompacting: boolean;
  contextPercent: number | null;
  compactionEstimate: number | null;
  contextWindow: number | null;
  environmentOpen: boolean;
  setEnvironmentOpen: Dispatch<SetStateAction<boolean>>;
  setWorkbenchRevision: Dispatch<SetStateAction<number>>;
  setShortcutSheetOpen: Dispatch<SetStateAction<boolean>>;
  setToast: Dispatch<SetStateAction<string | null>>;
  pickDirectory: () => Promise<void>;
  applyProfile: (profile: ProfileId) => void;
  changeContextSettings: (patch: Partial<Pick<WindowConfig, "contextPolicy" | "contextTargetTokens">>) => void;
  insertCommand: (entry: PiCommandInfo) => void;
  changePermissionMode: (mode: WorkbenchPermissionMode) => Promise<void>;
  restartWith: (patch: Partial<WindowConfig>, options?: { background?: boolean }) => Promise<boolean>;
  requestWorkbenchFork: (entryId: string, clearInput?: boolean | string) => Promise<void>;
  openInspectorTab: (tab: InspectorTab | ConfigureTab) => void;
  openSettingsTab: (tab: string) => void;
  toggleDensity: () => void;
  toggleMaxPane: (pane: WorkbenchPane) => void;
  setView: (view: WorkbenchView) => void;
  switchSurface: (surface: SurfaceMode, nextView?: WorkbenchView) => void;
}) {
  const {
    locale, theme, setTheme, t, wb, shell, prefs, config, bootstrap, profiles, commands, messages,
    filteredSessions, navigationSessions, sessionStats, sessionTitle, engineModels, activeModel,
    thinkingLevel, thinkingOptions, modelAccess, settingsTab, setSettingsTab, busy, workbench,
    fullCode, empty, backendStatus, permissionStatus, changes, runContextApi, runContext,
    composerAssistApi, webSettings, indexScope, workbenchLayout, updateWorkbenchLayout,
    workbenchView, workbenchTree, maxPane, focusedPaneRef, secondaryViewVisible, missionAvailable,
    missionVisible, workflowLabel, workflowVisible, automationLabel, automationVisible,
    customizeVisible, lastAgentsTab, waitingCount, macKeys, isCompacting, contextPercent,
    compactionEstimate, contextWindow, environmentOpen, setEnvironmentOpen, setWorkbenchRevision,
    setShortcutSheetOpen, setToast, pickDirectory, applyProfile, changeContextSettings,
    insertCommand, changePermissionMode, restartWith, requestWorkbenchFork, openInspectorTab,
    openSettingsTab, toggleDensity, toggleMaxPane, setView, switchSurface,
  } = p;

  const settingsProps: Omit<SettingsPanelProps, "open" | "onClose"> = {
    activeTab: settingsTab, setActiveTab: setSettingsTab, config, profiles,
    providers: modelAccess.providers, selectedProvider: modelAccess.selectedProvider, setSelectedProvider: modelAccess.setSelectedProvider,
    providerPicked: modelAccess.providerPicked, onPickProvider: modelAccess.onPickProvider,
    authMode: modelAccess.authMode, setAuthMode: modelAccess.setAuthMode, models: modelAccess.providerModels,
    selectedModel: modelAccess.selectedModel, setSelectedModel: modelAccess.setSelectedModel,
    customApis: modelAccess.customApis, customApiFormOpen: bootstrap.customApiFormOverride, commands, busy,
    onPickDirectory: () => void pickDirectory(), onNewWindow: () => window.beichen.newWindow(),
    onConnect: () => void modelAccess.connectProvider(), onLogout: () => void modelAccess.logoutProvider(),
    onApplyModel: () => void modelAccess.applySelectedModel(), onSaveCustomApi: modelAccess.saveCustomApi,
    onDeleteCustomApi: modelAccess.removeCustomApi, onProfile: applyProfile,
    onContextPolicy: (contextPolicy) => changeContextSettings({ contextPolicy }),
    onContextTarget: (contextTargetTokens) => changeContextSettings({ contextTargetTokens }),
    onInsertCommand: insertCommand, onOpenPluginRoot: () => void window.beichen.openPluginRoot(),
    locale, theme, t, onTheme: (next) => switchThemeAtomically(() => setTheme(next as VisualTheme)),
    appVersion: bootstrap.appVersion, platform: bootstrap.platform, thinkingLevel, thinkingOptions,
    onThinking: (level) => void modelAccess.changeRuntimeThinking(level),
    permissionMode: permissionStatus?.mode ?? config.permissionMode,
    onPermissionMode: permissionStatus && window.beichen.setWorkbenchPermissionMode ? (mode) => void changePermissionMode(mode) : undefined,
    composerSuggestions: config.composerSuggestions === true,
    onComposerSuggestions: composerAssistApi ? (enabled) => void restartWith({ composerSuggestions: enabled }) : undefined,
    webSettings, webScopeKey: indexScope,
    layout: workbench ? { navigation: workbenchLayout.navigation, inspector: Boolean(workbenchLayout.inspector), inspectorSide: workbenchLayout.inspectorSide } : undefined,
    onLayout: workbench ? (patch) => updateWorkbenchLayout((layout) => ({
      ...layout,
      ...(patch.navigation === undefined ? {} : { navigation: patch.navigation }),
      ...(patch.inspector === undefined ? {} : { inspector: patch.inspector ? layout.inspector ?? "details" : null }),
      ...(patch.inspectorSide === undefined ? {} : { inspectorSide: patch.inspectorSide }),
    })) : undefined,
    onResetLayout: workbench ? () => updateWorkbenchLayout(() => ({ ...DEFAULT_WORKBENCH_LAYOUT, inspector: null })) : undefined,
  };

  const modelReady = modelAccess.providers.some((provider: any) => provider.ready) || modelAccess.customApis.length > 0 || engineModels.length > 0;
  const realConfiguredModel = realModelId(config.modelId);
  const currentModelSelection = config.provider && realConfiguredModel ? { provider: config.provider, modelId: realConfiguredModel, thinkingLevel } : undefined;
  const modelNameNow = activeModel?.name || realModelId(config.modelId);
  const connectionDot = backendStatus.state === "ready"
    ? (modelNameNow || modelReady ? undefined : { state: "none" as const, label: shell.connectionNone })
    : isTerminalBackendStatus(backendStatus.state)
      ? { state: "error" as const, label: shell.connection(`${modelNameNow || t("chooseModel")} · ${wb.failed}`) }
      : { state: "starting" as const, label: shell.connection(`${modelNameNow || t("chooseModel")} · ${wb.starting}`) };

  const chatSurface = !workbench;
  const runCtx = runContext.context;
  const runWarningLabel = runContextApi && runContext.failure ? (locale === "zh" ? "环境异常" : "Env error")
    : permissionStatus?.mode === "bypass" ? (locale === "zh" ? "已绕过审批" : "Bypass")
    : runCtx?.network.policy === "internet-client" ? (locale === "zh" ? "网络已开放" : "Network on") : undefined;
  const runWarning = runContextApi && runContext.failure ? (locale === "zh" ? "运行环境读取失败" : "Run context could not be read")
    : permissionStatus?.mode === "bypass" ? (locale === "zh" ? "已绕过权限审批" : "Bypass permissions is on")
    : runCtx?.network.policy === "internet-client" ? (locale === "zh" ? "本会话允许联网" : "Network access is allowed") : undefined;
  const noWorktreeReason = Boolean(permissionStatus && !permissionStatus.shell.available && !runCtx?.worktree && permissionStatus.shell.reason?.startsWith("当前会话尚未绑定"));
  const shellNote = permissionStatus && !permissionStatus.shell.available && !noWorktreeReason
    ? (shellReasonText(permissionStatus.shell.reason, locale) || (locale === "zh" ? "暂时无法运行命令" : "Commands cannot run right now")) : undefined;
  const breadcrumb = workbench && prefs["interface.breadcrumb"] ? {
    project: workspaceLabel(config.cwd), path: config.cwd,
    branch: runCtx?.worktree?.branch || changes?.branch || undefined,
    environment: runCtx ? paneTitles[locale].environment[runCtx.environment.kind] ?? runCtx.environment.kind : undefined,
    warning: runWarning, warningLabel: runWarningLabel,
  } : null;

  const currentSession = navigationSessions.find((session) => session.id === sessionStats?.sessionId);
  const updateSession = window.beichen.updateWorkbenchSession;
  const patchSession = updateSession ? (session: WorkbenchSession, patch: WorkbenchSessionPatch) => {
    void updateSession(session.id, patch).then(() => setWorkbenchRevision((value) => value + 1),
      (error: unknown) => reportRunError(error, locale, setToast));
  } : undefined;
  const renameSession = currentSession && updateSession ? async (title: string) => {
    await updateSession(currentSession.id, { title });
    setWorkbenchRevision((value) => value + 1);
  } : undefined;
  const liveSessionId = sessionStats?.sessionId;

  const sessionMenu = (): ShellMenuItem[] => [
    ...(renameSession ? [{ id: "rename", label: shell.rename, onSelect: () => undefined }] : []),
    ...(!busy && workbenchTree?.leafId && window.beichen.forkWorkbenchSession ? [{ id: "fork", label: shell.fork,
      onSelect: () => { if (workbenchTree.leafId) void requestWorkbenchFork(workbenchTree.leafId); } }] : []),
    ...(currentSession && patchSession ? [{ id: "archive", label: currentSession.archived ? shell.unarchive : shell.archive,
      onSelect: () => patchSession(currentSession, { archived: !currentSession.archived }) }] : []),
    ...(liveSessionId ? [{ id: "copy-id", label: shell.copySessionId,
      onSelect: () => void navigator.clipboard.writeText(liveSessionId).then(() => setToast(shell.sessionIdCopied), () => undefined) }] : []),
    ...(messages.length ? [{ id: "export", label: shell.copyMarkdown, onSelect: () => {
      const markdown = [`# ${sessionTitle}`, ...messages.flatMap((message) => {
        const body = textFromContent(message.content).trim();
        if (!body || (message.role !== "user" && message.role !== "assistant")) return [];
        return [message.role === "user" ? body.split("\n").map((line) => `> ${line}`).join("\n") : body];
      })].join("\n\n");
      void navigator.clipboard.writeText(markdown).then(() => setToast(shell.markdownCopied), () => undefined);
    } }] : []),
    ...(fullCode ? [{ id: "details", label: shell.sessionDetails, separatorBefore: true, onSelect: () => openInspectorTab("details") }] : []),
  ];

  const overflow = (): ShellMenuItem[] => [
    { id: "new-window", label: shell.newWindow, icon: <AppWindow size={14} />, onSelect: () => void window.beichen.newWindow() },
    { id: "shortcuts", label: shell.shortcuts, icon: <Command size={14} />, shortcut: shortcutText("shortcuts", macKeys), onSelect: () => setShortcutSheetOpen(true) },
    { id: "density", label: shell.density(prefs["appearance.density"] === "compact"), onSelect: toggleDensity },
    ...(workbench && !secondaryViewVisible ? [{ id: "maximize", label: maxPane ? shell.restorePane : shell.maximizePane,
      shortcut: shortcutText("maximize", macKeys), onSelect: () => toggleMaxPane(focusedPaneRef.current) }] : []),
    { id: "settings", label: shell.openSettings, icon: <Settings size={14} />, separatorBefore: true, onSelect: () => openSettingsTab("general") },
  ];

  const agentTabs: Array<{ id: "mission" | "workflow" | "automation"; label: string }> = [
    ...(workbench && missionAvailable ? [{ id: "mission" as const, label: shell.missions }] : []),
    ...(workflowLabel ? [{ id: "workflow" as const, label: shell.workflows }] : []),
    ...(automationLabel ? [{ id: "automation" as const, label: shell.automations }] : []),
  ];
  const agentsCapable = missionAvailable || Boolean(window.beichen.workflows) || Boolean(window.beichen.automations);
  const navigationViews: NavigationView[] = [
    { id: "code", label: wb.code, icon: <SquareTerminal size={16} strokeWidth={1.75} aria-hidden="true" />,
      active: workbench && workbenchView === "code", disabled: chatSurface && busy,
      onSelect: () => { if (workbench) setView("code"); else switchSurface("codex", "code"); } },
    ...(agentsCapable ? [{ id: "agents", label: shell.agents, icon: <Radar size={16} strokeWidth={1.75} aria-hidden="true" />,
      active: missionVisible || workflowVisible || automationVisible, badge: waitingCount || undefined, disabled: chatSurface && busy,
      onSelect: () => {
        const target = agentTabs.some((tab) => tab.id === lastAgentsTab.current) ? lastAgentsTab.current : (agentTabs[0]?.id ?? "mission");
        if (workbench) setView(target);
        else switchSurface("codex", target);
      } }] : []),
    { id: "chat", label: wb.chat, icon: <MessageSquare size={16} strokeWidth={1.75} aria-hidden="true" />,
      active: chatSurface && !customizeVisible, disabled: workbench && busy,
      onSelect: () => { if (workbench) switchSurface("chatgpt", "code"); else setView("code"); } },
  ];

  const chatSessions: WorkbenchSession[] = chatSurface ? filteredSessions.map((session) => ({ ...session, pinned: false, archived: false })) : [];
  const contextMeter = isCompacting ? t("compacting") : contextPercent == null
    ? compactionEstimate != null && contextWindow ? `${t("context")} ≈${formatPercent(compactionEstimate / contextWindow * 100)}%` : t("contextReady")
    : `${t("context")} ${formatPercent(contextPercent)}%`;

  const welcome = empty ? (
    <div className="empty-state">
      <div className="empty-logo"><BrandMark size={32} /></div>
      <h1>{workbench ? shell.emptyTitle : shell.chatEmptyTitle}</h1>
      {workbench ? <button type="button" className="shell-empty-meta" title={config.cwd} aria-haspopup="dialog" aria-expanded={environmentOpen}
        onClick={() => setEnvironmentOpen((open) => !open)}>
        {[workspaceLabel(config.cwd), breadcrumb?.branch, breadcrumb?.environment].filter(Boolean).join(" · ")}</button> : null}
      {!modelReady ? <button type="button" className="shell-empty-primary" onClick={() => openSettingsTab("models")}>
        {CONNECT_MODEL[locale]}</button> : null}
      {workbench ? (
        <Suspense fallback={null}>
          <DeferredWelcomeStudioCanvas
            locale={locale}
            cwd={config.cwd}
            branch={breadcrumb?.branch}
            modelReady={modelReady}
            onOpenSettings={openSettingsTab}
            onPrompt={(text) => window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "welcome-prompt", text } }))}
          />
        </Suspense>
      ) : null}
    </div>
  ) : null;

  return {
    settingsProps, modelReady, currentModelSelection, connectionDot, chatSurface, runCtx,
    runWarning, shellNote, breadcrumb, updateSession, patchSession, renameSession,
    sessionMenu, overflow, agentTabs, navigationViews, chatSessions, contextMeter, welcome,
  };
}
