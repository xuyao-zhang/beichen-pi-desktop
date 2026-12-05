import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { Sparkles } from "lucide-react";
import { createLiveMessageStore, type LiveMessageShape } from "./streaming/liveMessageStore";
import { createToolUpdateBatcher } from "./streaming/toolUpdateBatcher";
import { useWorkbenchLayout, WorkbenchSeparator } from "./WorkbenchControls";
import { switchThemeAtomically } from "./themeSwitch";
import { WorkbenchNavigation } from "./WorkbenchNavigation";
import { TitleBar } from "./shell/TitleBar";
import type { CustomizeTab } from "./customize/CustomizePage";
import type { TranscriptViewportHandle } from "./transcript/WorkbenchTranscriptViewport";
import type { WorkspaceSourceRequest } from "./WorkbenchFileEditor";
import type { PluginCommandContribution } from "./plugins/pluginTypes";
import type { CheckoutRequest } from "./workbenchCommandWorktrees";
import type { WorkbenchMentionDraft } from "./workbenchMentionState";
import type { IndexHit } from "../electron/indexing/contracts";
import type { CodeReviewPanelIntent } from "./workbenchCodeReviewTypes";
import { surfaceLabels } from "./workbenchSurfaceLabels";
import type { WorkflowCommand } from "../electron/workflows/contracts";
import { paneTitles } from "./shell/paneTitles";
import { parsePlanCard } from "./permissionParse";
import { WorkbenchErrorBoundary } from "./WorkbenchErrorBoundary";
import { useProjectReferences, useRunContext } from "./WorkbenchRunContext";
import type { WorkbenchPermissionMode } from "./permissionTypes";
import { rewindEscapeTap } from "./rewindState";
import { useSessionAttention } from "./useSessionAttention";
import { useDraftRecovery } from "./draftRecovery";
import { adjacentTurn, turnKey } from "./turnNavigation";
import { matchShortcuts, shortcutText, type ShortcutId } from "./keyboard/workbenchKeymap.ts";
import { runLoadedShortcut, useEffectiveShortcuts } from "./keyboard/useEffectiveShortcuts.ts";
import { setShellLocale, setShellTheme, useShellPreferences } from "./settings/useShellPreferences.ts";
import { setPreference } from "./settings/usePreferences.ts";
import { usePromptHistory } from "./composer/usePromptHistory.ts";
import { useUndoNotice } from "./composer/UndoNotice";
import { useComposerClearance } from "./composer/useComposerClearance";
import { attentionCopy } from "./sessionAttentionCopy";
import { resolveSessionTitle } from "./sessionAttention";
import type { MessageMenuRequest } from "./WorkbenchMessageMenu";
import type { SteeringQueue } from "./sessionControlsTypes";
import {
  isConfigureTab, setWorkbenchInspector, WORKBENCH_PANE_DRAG,
  type ConfigureTab, type InspectorTab, type WorkbenchPane, type WorkbenchView,
} from "./app/hooks/workbenchLayoutLite";
import { isSilentProfileActive, isTerminalBackendStatus, shouldSubmitComposer } from "./uiUtils";
import {
  DeferredAttention, DeferredCommandCenterHost, DeferredEnvironmentPopover, DeferredFindBarHost,
  DeferredFirstRun, DeferredInspectorHost, DeferredModalsHost, DeferredSecondaryViews,
  DeferredSettingsPanel, DeferredTranscriptHost, DeferredWave4Overlays, prefetchSettings, SettingsLoading,
  useDeferredUiPrefetch,
} from "./app/deferredUi";
import { usePluginSnapshot } from "./plugins/usePlugins.ts";
import {
  emptyIndexSearch, FailedTurnActions, realModelId, retry, sortThinkingLevels, useVisitedInspector,
} from "./app/hooks/appHelpers";
import { AppBootScreen } from "./app/hooks/AppBootScreen";
import { usePiEventStream } from "./app/hooks/usePiEventStream";
import { useModelAccess } from "./app/hooks/useModelAccess";
import {
  reconcileMentionDraftFast, useComposerAssistState, useLazyMentions, useLazySlashMenu, useTranscriptQuotes,
} from "./app/hooks/useComposerHelpers";
import { useComposerSubmit } from "./app/hooks/useComposerSubmit";
import { useSessionLifecycle } from "./app/hooks/useSessionLifecycle";
import { useShellWindowEffects, useWorkbenchCapabilities, useWorkbenchSessions, useWorkbenchTasks } from "./app/hooks/useNavigationState";
import { useSideChatState } from "./app/hooks/useSideChatState";
import { buildShellChrome } from "./app/hooks/useShellChrome";
import { useWorkbenchActions } from "./app/hooks/useWorkbenchActions";
import { WorkbenchComposer } from "./app/hooks/WorkbenchComposer";
import { EMPTY_STEERING_QUEUE } from "./app/hooks/steeringHelpers";
import type { TranscriptRowsSnapshot } from "./app/hooks/DeferredTranscriptHost";
import type {
  AgentMessage, Attachment, AuthPromptRequest, BootstrapData, ContextReport, ExtensionDialog,
  Locale, MessageUsage, ModelInfo, PerformanceProfile, PiCommandInfo, SessionInfo, SessionStats,
  ToolRun, WindowConfig, WorkbenchSession, WorkbenchSessionTree,
} from "./types";

export type UIKey = import("./app/appCopy").UIKey;
export type Translate = (key: UIKey) => string;

export default function App() {
  const pluginSnapshot = usePluginSnapshot();
  const { preferences, theme, locale, appearance, pluginTheme } = useShellPreferences(pluginSnapshot.themes);
  const prefs = preferences;
  const setTheme = setShellTheme;
  const setLocale = setShellLocale;
  const shortcuts = useEffectiveShortcuts();
  const zoomLevel = preferences["appearance.zoom"];
  useEffect(() => { window.beichen.setZoomLevel?.(zoomLevel); }, [zoomLevel]);

  const localeRef = useRef(locale);
  localeRef.current = locale;
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(null);
  const [config, setConfig] = useState<WindowConfig | null>(null);
  const [workbenchLayout, updateWorkbenchLayout] = useWorkbenchLayout(config?.cwd ?? "");
  const [workbenchView, setWorkbenchView] = useState<WorkbenchView>("code");
  const [workflowIntent, setWorkflowIntent] = useState<{ scope: string; request: WorkflowCommand & { requestId: string } }>();
  const [workflowFocus, setWorkflowFocus] = useState<{ scope: string; request: { id: string; requestId: string } }>();
  const [codeReviewIntent, setCodeReviewIntent] = useState<{ scope: string; request: CodeReviewPanelIntent }>();
  const [documentTarget, setDocumentTarget] = useState<{ scope: string; source?: { path: string }; attachment?: { file: File } }>();
  const [maxPane, setMaxPane] = useState<WorkbenchPane | null>(null);
  const [workbenchTree, setWorkbenchTree] = useState<WorkbenchSessionTree | null>(null);
  const [workbenchRevision, setWorkbenchRevision] = useState(0);
  const [sourceRequest, setSourceRequest] = useState<WorkspaceSourceRequest>();
  const [indexBranch, setIndexBranch] = useState<{ scope: string; hit: Extract<IndexHit, { kind: "branch" }> }>();
  const [terminalFocusRequest, setTerminalFocusRequest] = useState(0);
  const openedStartupReview = useRef(false);
  const [workbenchArchived, setWorkbenchArchived] = useState(false);
  const [workbenchSessionEditor, setWorkbenchSessionEditor] = useState<WorkbenchSession | null>(null);
  const [workbenchFork, setWorkbenchFork] = useState<{ entryId: string; clearInput: boolean | string } | null>(null);
  const [managedDialogOpen, setManagedDialogOpen] = useState(false);
  const [rewinding, setRewinding] = useState(false);
  const [commandCenterOpen, setCommandCenterOpen] = useState(false);
  const [shortcutSheetOpen, setShortcutSheetOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [checkoutRequest, setCheckoutRequest] = useState<CheckoutRequest | null>(null);
  const [profiles, setProfiles] = useState<PerformanceProfile[]>([]);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [toolRuns, setToolRuns] = useState<ToolRun[]>([]);
  const [commands, setCommands] = useState<PiCommandInfo[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [engineModels, setEngineModels] = useState<ModelInfo[]>([]);
  const [availableThinkingLevels, setAvailableThinkingLevels] = useState<string[]>([]);
  const [thinkingLevel, setThinkingLevel] = useState("—");
  const [contextPercent, setContextPercent] = useState<number | null>(null);
  const [contextTokens, setContextTokens] = useState<number | null>(null);
  const [contextWindow, setContextWindow] = useState<number | null>(null);
  const [contextReport, setContextReport] = useState<ContextReport | null>(null);
  const [sessionStats, setSessionStats] = useState<SessionStats | null>(null);
  const [tokenRate, setTokenRate] = useState(0);
  const [runTokens, setRunTokens] = useState(0);
  const [runElapsed, setRunElapsed] = useState(0);
  const [rateHistory, setRateHistory] = useState<number[]>([0]);
  const [usageSource, setUsageSource] = useState<"reported" | "estimated">("estimated");
  const [autoCompactionEnabled, setAutoCompactionEnabled] = useState(true);
  const [isStreaming, setIsStreaming] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  const [steeringQueue, setSteeringQueue] = useState<SteeringQueue>(EMPTY_STEERING_QUEUE);
  const [messageMenu, setMessageMenu] = useState<MessageMenuRequest | null>(null);
  const [historyJump, setHistoryJump] = useState<{ sessionId: string; entryId: string } | null>(null);
  const [historyHighlight, setHistoryHighlight] = useState<string | null>(null);
  const [compactionEstimate, setCompactionEstimate] = useState<number | null>(null);
  const [switching, setSwitching] = useState(false);
  const [routeRestoring, setRouteRestoring] = useState(false);
  const [composerDraft, setComposerDraft] = useState<WorkbenchMentionDraft>({ text: "", references: [] });
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [universalAttachments, setUniversalAttachments] = useState<UniversalAttachment[]>([]);
  const [pendingAttachmentCount, setPendingAttachmentCount] = useState(0);
  const [backendStatus, setBackendStatus] = useState<{ state: string; message?: string }>({ state: "starting" });
  const [toast, setToast] = useState<string | null>(null);
  const [toastHeld, setToastHeld] = useState(false);
  const [sessionSearch, setSessionSearch] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [firstRunOpen, setFirstRunOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState("general");
  const [authPrompt, setAuthPrompt] = useState<AuthPromptRequest | null>(null);
  const [extensionDialog, setExtensionDialog] = useState<ExtensionDialog | null>(null);
  const [securityNoticeAccepted, setSecurityNoticeAccepted] = useState(true);
  const [customizeTab, setCustomizeTab] = useState<CustomizeTab>("plugins");
  const [usagePin, setUsagePin] = useState(0);
  const [environmentOpen, setEnvironmentOpen] = useState(false);
  const [find, setFind] = useState<{ open: boolean; token: number }>({ open: false, token: 0 });
  const [emptyInspectorPin, setEmptyInspectorPin] = useState(false);
  const [bootSlow, setBootSlow] = useState(false);
  const [retryPending, setRetryPending] = useState(false);
  const [operatorInspectorVisible, setOperatorInspectorVisible] = useState(false);
  const [terminalVisible, setTerminalVisible] = useState(false);
  const inspectorToggleMaxRef = useRef<() => void>(() => undefined);
  const [transcriptSnapshot, setTranscriptSnapshot] = useState<TranscriptRowsSnapshot>({ rowIds: [], turns: [], messages: [] });

  const liveStore = useMemo(() => createLiveMessageStore(), []);
  const [liveShape, setLiveShape] = useState<LiveMessageShape | null>(null);
  const [liveUsage, setLiveUsage] = useState<MessageUsage | undefined>();
  useEffect(() => liveStore.onShape(setLiveShape), [liveStore]);
  const toolUpdates = useMemo(() => createToolUpdateBatcher((updates) => setToolRuns((runs) =>
    runs.map((run) => updates.has(run.id) ? { ...run, partial: updates.get(run.id) } : run))), []);
  const resetLiveOutput = useCallback(() => {
    liveStore.clear();
    toolUpdates.cancel();
    setToolRuns([]);
  }, [liveStore, toolUpdates]);

  const pluginCommandsRef = useRef<{ commands: readonly PluginCommandContribution[]; reserved: string[] }>({ commands: [], reserved: [] });
  const [pluginRuntime, setPluginRuntime] = useState<typeof import("./plugins/pluginRuntime") | null>(null);
  const pluginRuntimeRef = useRef<typeof import("./plugins/pluginRuntime") | null>(null);
  pluginRuntimeRef.current = pluginRuntime;
  useEffect(() => { void import("./plugins/pluginRuntime").then(setPluginRuntime, () => undefined); }, []);

  const input = composerDraft.text;
  const indexScopeRef = useRef("");
  const setInput = useCallback((next: string | ((input: string) => string)) => {
    setComposerDraft((current) => reconcileMentionDraftFast(current, typeof next === "function" ? next(current.text) : next, indexScopeRef.current));
  }, []);
  useDraftRecovery(input, setInput, Boolean(config && bootstrap));
  useDeferredUiPrefetch(Boolean(config && bootstrap));

  const universalAttachmentsRef = useRef<UniversalAttachment[]>([]);
  const replaceUniversalAttachments = useCallback((next: UniversalAttachment[]) => {
    universalAttachmentsRef.current = next;
    setUniversalAttachments(next);
  }, []);
  const appendUniversalAttachments = useCallback((items: UniversalAttachment[]) => {
    if (!items.length) return;
    const seen = new Set(universalAttachmentsRef.current.map((item) => item.id));
    replaceUniversalAttachments([...universalAttachmentsRef.current, ...items.filter((item) => !seen.has(item.id))]);
  }, [replaceUniversalAttachments]);

  const changePermissionModeRef = useRef<(mode: WorkbenchPermissionMode) => Promise<void>>(async () => undefined);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const transcriptViewport = useRef<TranscriptViewportHandle>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const focusedPaneRef = useRef<WorkbenchPane>("conversation");
  const workbenchKeyHandler = useRef<(event: globalThis.KeyboardEvent) => void>(() => {});
  const lastRewindEscape = useRef<number | null>(null);
  const configRef = useRef<WindowConfig | null>(null);
  const settleRef = useRef<() => void>(() => undefined);
  const runSettledRef = useRef(false);
  const restoreFullAfterLightRef = useRef(false);
  const restoreRouteRef = useRef<() => Promise<boolean>>(async () => false);
  const routeRestorePromiseRef = useRef<Promise<boolean> | null>(null);
  const attachmentsRef = useRef<Attachment[]>([]);
  const pendingAttachmentCountRef = useRef(0);
  const runMetricsRef = useRef({ startedAt: 0, estimatedTokens: 0, actualTokens: 0 });
  const streamingNow = useRef(false);
  streamingNow.current = isStreaming;
  const lastAgentsTab = useRef<"mission" | "workflow" | "automation">("mission");
  const lastNonCustomizeView = useRef<WorkbenchView>("code");
  const composerComposingRef = useRef(false);
  const findReturnFocus = useRef<HTMLElement | null>(null);
  const paneUndoRef = useRef<number | undefined>(undefined);
  const sendRef = useRef<() => void>(() => undefined);
  const sessionLoadSeqRef = useRef(0);

  const command = useCallback(<T,>(payload: Record<string, unknown>) => window.beichen.command(payload) as Promise<T>, []);
  const replaceAttachments = useCallback((next: Attachment[]) => {
    attachmentsRef.current = next;
    setAttachments(next);
  }, []);

  const [copyModules, setCopyModules] = useState<{
    ui: import("./app/appCopy").UICopy;
    workbenchText: typeof import("./workbenchCopy").workbenchText;
    shellCopy: typeof import("./shell/shellCopy").shellCopy;
  } | null>(null);
  useEffect(() => {
    void Promise.all([
      import("./app/appCopy"),
      import("./workbenchCopy"),
      import("./shell/shellCopy"),
    ]).then(([appMod, wbMod, shellMod]) =>
      setCopyModules({ ui: appMod.UI, workbenchText: wbMod.workbenchText, shellCopy: shellMod.shellCopy }),
    );
  }, []);
  const ui = copyModules?.ui ?? null;
  const t = useCallback<Translate>((key) => ui?.[locale][key] ?? "", [locale, ui]);

  const workbench = config?.surface === "codex";
  const fullCode = workbench && config?.routeTier === "full";
  const workspaceIndex = fullCode ? window.beichen.workspaceIndex : undefined;
  const memoryApi = workbench ? window.beichen.memory : undefined;
  const workbenchRules = fullCode && sessionStats?.sessionId ? window.beichen.rules : undefined;
  const worktreeArchiveApi = fullCode && sessionStats?.sessionId ? window.beichen.worktreeArchives : undefined;
  const rulesScope = JSON.stringify([config?.cwd, sessionStats?.sessionId, config?.provider, config?.modelId,
    config?.contextPolicy, config?.contextTargetTokens, config?.permissionMode]);
  const indexScope = JSON.stringify([config?.surface, config?.routeTier, config?.cwd, sessionStats?.sessionId]);
  indexScopeRef.current = indexScope;
  const permissionScope = JSON.stringify([config?.cwd, sessionStats?.sessionId, config?.permissionMode]);

  const promptHistory = usePromptHistory(bootstrap?.platform === "win32" ? (config?.cwd ?? "").toLowerCase() : config?.cwd ?? "", setInput);
  const undoNotice = useUndoNotice();
  const wb = copyModules?.workbenchText(locale);
  const shell = copyModules?.shellCopy(locale);
  const attentionText = attentionCopy(locale);
  const toggleDensity = () => setPreference("appearance.density", prefs["appearance.density"] === "compact" ? "comfortable" : "compact");

  const missionAvailable = typeof window.beichen.listWorkbenchTasks === "function" && typeof window.beichen.openWorkbenchTask === "function";
  const automationApi = fullCode ? window.beichen.automations : undefined;
  const automationLabel = automationApi ? surfaceLabels(locale).automation : undefined;
  const workflowApi = fullCode ? window.beichen.workflows : undefined;
  const workflowLabel = workflowApi ? surfaceLabels(locale).workflows : undefined;
  const missionPlansAvailable = config?.routeTier === "full" && typeof window.beichen.listWorkbenchMissions === "function";
  const worktreesAvailable = Boolean(window.beichen.listWorkbenchWorktrees && window.beichen.getWorkbenchWorktreeStatus);
  const reviewFilesAvailable = config?.routeTier === "full" && Boolean(window.beichen.listWorkbenchFiles && window.beichen.readWorkbenchFile);
  const reviewChangesAvailable = fullCode && Boolean(window.beichen.listWorkbenchChanges && window.beichen.readWorkbenchDiff);
  const rewindAvailable = workbench && config?.routeTier === "full" && Boolean(window.beichen.listWorkbenchCheckpoints &&
    window.beichen.previewWorkbenchCheckpoint && window.beichen.restoreWorkbenchCheckpoint);
  const browserAvailable = workbench && config?.routeTier === "full" && Boolean(window.beichen.getWorkbenchPreview &&
    window.beichen.openWorkbenchPreview && window.beichen.navigateWorkbenchPreview &&
    window.beichen.setWorkbenchPreviewBounds && window.beichen.closeWorkbenchPreview);
  const browserVerification = fullCode && sessionStats?.sessionId ? window.beichen.browserVerification : undefined;
  const webSettings = fullCode && sessionStats?.sessionId ? window.beichen.webSettings : undefined;
  const artifactsAvailable = fullCode && Boolean(window.beichen.listWorkbenchArtifacts && window.beichen.readWorkbenchArtifact);
  const sideChatApi = fullCode ? window.beichen.sideChat : undefined;
  const terminalApi = fullCode ? window.beichen.terminal : undefined;
  const gitPublishApi = fullCode && sessionStats?.sessionId ? window.beichen.gitPublish : undefined;
  const skillLibraryApi = fullCode && sessionStats?.sessionId ? window.beichen.skills : undefined;
  const composerAssistApi = fullCode && sessionStats?.sessionId ? window.beichen.composerAssist : undefined;
  const runContextApi = fullCode && sessionStats?.sessionId ? window.beichen.runContext : undefined;
  const outsideApprovalApi = fullCode && sessionStats?.sessionId ? window.beichen.outsideApprovals : undefined;
  const agentStudioApi = window.beichen.agentStudio;

  const missionVisible = workbench && missionAvailable && workbenchView === "mission";
  const automationVisible = Boolean(automationApi && workbenchView === "automation");
  const workflowVisible = Boolean(workflowApi && workbenchView === "workflow");
  const customizeVisible = workbenchView === "customize";
  const secondaryViewVisible = missionVisible || automationVisible || workflowVisible || customizeVisible;
  const pageChrome = secondaryViewVisible || settingsOpen;

  const {
    ecosystemApi, operatorApi, documentsApi, workflowPlans, permissionStatus, canCreateManaged, changes,
  } = useWorkbenchCapabilities({
    fullCode, config, sessionId: sessionStats?.sessionId, indexScope, permissionScope, switching,
    workbenchRevision, workflowVisible, reviewChangesAvailable, isStreaming, prefs,
    workbenchLayout, workbenchView, maxPane, updateWorkbenchLayout,
  });
  const lifecycleApi = canCreateManaged ? window.beichen.workspaceLifecycle : undefined;
  const nextDocument = documentTarget?.scope === indexScope ? documentTarget : undefined;

  useEffect(() => {
    setComposerDraft((current) => current.references.every((reference) => reference.scopeKey === indexScope) ? current : { ...current, references: [] });
    setIndexBranch((current) => current?.scope === indexScope ? current : undefined);
    setDocumentTarget((current) => current?.scope === indexScope ? current : undefined);
    const actual = attachmentsRef.current.filter((item) => item.kind === "image" || item.scope === indexScope);
    if (actual.length !== attachmentsRef.current.length) replaceAttachments(actual);
  }, [indexScope, replaceAttachments]);

  const mentions = useLazyMentions({
    scopeKey: indexScope, draft: composerDraft, textareaRef: composerRef,
    search: workspaceIndex?.search ?? emptyIndexSearch, onDraftChange: setComposerDraft,
    disabled: !workspaceIndex || !sessionStats?.sessionId || switching || stopping || rewinding || routeRestoring,
  });

  const projectEnvRevision = JSON.stringify([config?.permissionMode, config?.provider, config?.modelId, config?.profile, thinkingLevel,
    workbenchRevision, isStreaming, toolRuns.length, backendStatus.state]);
  const runContext = useRunContext(runContextApi, indexScope, projectEnvRevision);
  const projectRefs = useProjectReferences(indexScope);

  const { sideScope, sideChatContext, sideChatOpen, sideChatPaneApi, showRewind, showSideChat, dismissSideChat } = useSideChatState({
    config, sessionId: sessionStats?.sessionId, sideChatApi, setWorkbenchView, setMaxPane, updateWorkbenchLayout,
  });

  const { quoteDraftRef, pendingQuotes, replaceQuoteDraft, addTranscriptQuote, removeTranscriptQuote } = useTranscriptQuotes({
    indexScope, indexScopeRef, locale, composerRef, setToast,
  });

  const { view: composerAssistView, suggestion: composerSuggestion } = useComposerAssistState({
    api: composerAssistApi, scopeKey: indexScope, draft: input,
    blocked: switching || isStreaming || isCompacting || routeRestoring || rewinding || stopping || Boolean(extensionDialog),
    onAdopt: (text) => {
      setInput(text);
      window.requestAnimationFrame(() => {
        const field = composerRef.current;
        if (field) field.setSelectionRange(field.value.length, field.value.length);
      });
    },
  });

  useEffect(() => {
    setSteeringQueue(EMPTY_STEERING_QUEUE);
    setCompactionEstimate(null);
    setMessageMenu(null);
  }, [sessionStats?.sessionId]);

  const taskData = useWorkbenchTasks(workbench);
  const taskSessions = useMemo(() => [...new Set(taskData.tasks.flatMap((task) => task.sessionId ? [task.sessionId] : []))].sort().join(","), [taskData.tasks]);
  const navigationData = useWorkbenchSessions(workbench, sessions, sessionSearch, workbenchArchived, `${workbenchRevision}:${taskSessions}`);
  const sessionTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const session of sessions) if (session.id && session.title?.trim()) map.set(session.id, session.title.trim());
    for (const session of navigationData.sessions) if (session.id && session.title?.trim()) map.set(session.id, session.title.trim());
    return map;
  }, [navigationData.sessions, sessions]);
  const sessionAttention = useSessionAttention({
    tasks: taskData.tasks, loaded: taskData.loaded, currentSessionId: sessionStats?.sessionId,
    activeBusy: isStreaming, titlesBySession: sessionTitleMap,
  });

  const primaryKey = bootstrap?.platform === "darwin" ? "⌘" : "Ctrl";
  const macKeys = bootstrap?.platform === "darwin";

  useEffect(() => { if (workbenchView !== "workflow") { setWorkflowIntent(undefined); setWorkflowFocus(undefined); } }, [workbenchView]);
  useEffect(() => { document.documentElement.lang = locale === "zh" ? "zh-CN" : "en"; }, [locale]);

  const readWorkbenchTree = useCallback(() => {
    if (configRef.current?.surface !== "codex") return Promise.resolve(null);
    return window.beichen.getWorkbenchSessionNodes?.().catch(() => null) ?? Promise.resolve(null);
  }, []);

  const activeProfile = useMemo(() => profiles.find((profile) => profile.id === config?.profile) || profiles[0], [profiles, config?.profile]);
  const activeModel = useMemo<ModelInfo | undefined>(() => {
    const matched = engineModels.find((model) => model.provider === config?.provider && model.id === config?.modelId);
    if (matched) return matched;
    const configuredId = realModelId(config?.modelId);
    if (configuredId) {
      return engineModels.find((model) => model.id === configuredId)
        ?? { id: configuredId, provider: config?.provider || "", name: configuredId, reasoning: false, input: [] };
    }
    const lastModelMsg = [...messages].reverse().find((m) => m.role === "assistant" && realModelId(typeof m.model === "string" ? m.model : undefined));
    if (lastModelMsg?.model) {
      return engineModels.find((m) => m.id === lastModelMsg.model && (!lastModelMsg.provider || m.provider === lastModelMsg.provider))
        ?? { id: lastModelMsg.model, provider: lastModelMsg.provider || "", name: lastModelMsg.model, reasoning: false, input: [] };
    }
    return undefined;
  }, [engineModels, config?.provider, config?.modelId, messages]);
  const thinkingOptions = useMemo(() => {
    const levels = thinkingLevel && thinkingLevel !== "—" ? [...availableThinkingLevels, thinkingLevel] : availableThinkingLevels;
    return sortThinkingLevels(levels.length ? levels : ["off"]);
  }, [availableThinkingLevels, thinkingLevel]);
  const historicalUsage = useMemo(() => [...messages].reverse().find((message) => message.role === "assistant" && message.usage)?.usage, [messages]);
  const latestUsage = (liveShape ? liveUsage : undefined) ?? historicalUsage;
  const filteredSessions = useMemo(() => {
    const query = sessionSearch.trim().toLowerCase();
    return query ? sessions.filter((session) => `${session.title} ${session.cwd}`.toLowerCase().includes(query)) : sessions;
  }, [sessions, sessionSearch]);

  const loadEngineState = useCallback(async () => {
    const seq = ++sessionLoadSeqRef.current;
    const [stateData, messageData, modelData, commandData, levelData, statsData, tree] = await retry(() =>
      Promise.all([
        command<any>({ type: "get_state" }),
        command<any>({ type: "get_messages" }),
        command<any>({ type: "get_available_models" }),
        command<any>({ type: "get_commands" }),
        command<any>({ type: "get_available_thinking_levels" }),
        command<any>({ type: "get_session_stats" }),
        readWorkbenchTree(),
      ]),
    );
    if (seq !== sessionLoadSeqRef.current) return;
    const availableModels = (modelData?.models || []).map((model: any) => ({
      id: model.id, provider: model.provider, name: model.name || model.id,
      reasoning: Boolean(model.reasoning), input: model.input || [],
      contextWindow: model.contextWindow, maxTokens: model.maxTokens,
    }));
    setMessages(messageData?.messages || []);
    setEngineModels(availableModels);
    setCommands(commandData?.commands || []);
    setThinkingLevel(stateData?.thinkingLevel || "off");
    setAvailableThinkingLevels(sortThinkingLevels(levelData?.levels || ["off"]));
    setContextPercent(statsData?.contextUsage?.percent ?? null);
    setContextTokens(statsData?.contextUsage?.tokens ?? null);
    setContextWindow(statsData?.contextUsage?.contextWindow ?? stateData?.model?.contextWindow ?? null);
    setSessionStats(statsData || null);
    if (stateData) setBackendStatus((status) => status.state === "starting" ? { state: "ready" } : status);
    setWorkbenchTree(tree);
    setWorkbenchRevision((value) => value + 1);
    setAutoCompactionEnabled(stateData?.autoCompactionEnabled !== false);
    const currentConfig = configRef.current;
    if (stateData?.model && currentConfig) {
      const merged = { ...currentConfig, provider: stateData.model.provider, modelId: stateData.model.id, thinkingLevel: stateData?.thinkingLevel || "off" };
      configRef.current = merged;
      setConfig(merged);
    }
  }, [command, readWorkbenchTree]);

  const refreshAfterRun = useCallback(async () => {
    const seq = ++sessionLoadSeqRef.current;
    try {
      const [messageData, statsData, nextSessions, tree, stateData] = await Promise.all([
        command<any>({ type: "get_messages" }),
        command<any>({ type: "get_session_stats" }),
        window.beichen.listSessions(),
        readWorkbenchTree(),
        command<any>({ type: "get_state" }).catch(() => null),
      ]);
      if (seq !== sessionLoadSeqRef.current) return;
      const serverMessages: AgentMessage[] = messageData?.messages || [];
      setMessages((current) => {
        const lastCurrent = current[current.length - 1];
        const lastServer = serverMessages[serverMessages.length - 1];
        if (
          lastCurrent?.role === "assistant" &&
          (lastCurrent.stopReason === "error" || Boolean(lastCurrent.errorMessage)) &&
          lastServer?.role === "user"
        ) {
          return [...serverMessages, lastCurrent];
        }
        return serverMessages;
      });
      setContextPercent(statsData?.contextUsage?.percent ?? null);
      setContextTokens(statsData?.contextUsage?.tokens ?? null);
      setContextWindow(statsData?.contextUsage?.contextWindow ?? stateData?.model?.contextWindow ?? null);
      setSessionStats(statsData || null);
      setSessions(nextSessions);
      setWorkbenchTree(tree);
      setWorkbenchRevision((value) => value + 1);
      const currentConfig = configRef.current;
      if (stateData?.model && currentConfig) {
        const merged = {
          ...currentConfig,
          provider: stateData.model.provider,
          modelId: stateData.model.id,
          thinkingLevel: stateData?.thinkingLevel || currentConfig.thinkingLevel || "off",
        };
        configRef.current = merged;
        setConfig(merged);
      }
      resetLiveOutput();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "刷新会话失败");
    }
  }, [command, readWorkbenchTree, resetLiveOutput]);

  // Explicit command wrappers keep every renderer RPC command type visible in App.tsx (tests/renderer-commands.test.mjs).
  const abortCommand = useCallback(() => command({ type: "abort" }), [command]);
  const newSessionCommand = useCallback(() => command<any>({ type: "new_session" }), [command]);
  const clearQueueCommand = useCallback(() => command({ type: "clear_queue" }), [command]);
  const compactCommand = useCallback((customInstructions?: string) =>
    command<{ tokensBefore?: number; estimatedTokensAfter?: number } | undefined>({ type: "compact", ...(customInstructions ? { customInstructions } : {}) }), [command]);
  const sendPromptCommand = useCallback((fields: Record<string, unknown>) => command({ type: "prompt", ...fields }), [command]);

  const modelAccess = useModelAccess({
    locale, t, configRef, setConfig, settingsOpen, firstRunOpen, settingsTab, setSettingsOpen,
    switching, setSwitching, isStreaming, thinkingLevel, setThinkingLevel, setAvailableThinkingLevels,
    loadEngineState, setToast,
  });

  usePiEventStream({
    localeRef, configRef, liveStore, toolUpdates, resetLiveOutput, runMetricsRef, runSettledRef, settleRef,
    restoreFullAfterLightRef, restoreRouteRef, loadEngineState, isStreaming, setBootstrap, setConfig,
    setTheme, setLocale, setSettingsTab, setSettingsOpen, setProfiles, setCustomApis: modelAccess.setCustomApis,
    setSecurityNoticeAccepted, setFirstRunOpen, setSessions, setMessages, setToolRuns, setContextReport,
    setBackendStatus, setAuthPrompt, setExtensionDialog, setToast, setInput, setWorkbenchView, setMaxPane,
    setIsStreaming, setIsCompacting, setCompactionEstimate, setSteeringQueue, setTokenRate, setRunTokens,
    setRunElapsed, setRateHistory, setUsageSource, setLiveUsage,
  });

  useEffect(() => {
    if (!toast || toastHeld) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast, toastHeld]);

  const busy = switching || isStreaming || isCompacting || routeRestoring || rewinding;
  const dockedApproval = fullCode && window.beichen.getWorkbenchPermissions && extensionDialog?.method === "confirm" ? extensionDialog : null;
  const planDialog = fullCode && window.beichen.decideWorkbenchPlan && extensionDialog?.method === "editor" && parsePlanCard(extensionDialog.title) ? extensionDialog : null;
  const treeInView = sessionStats?.sessionId === workbenchTree?.sessionId ? workbenchTree : null;
  const silentProfileActive = isSilentProfileActive(config?.surface || "codex", Boolean(activeProfile?.silent));
  const liveHasThinking = Boolean(liveShape?.hasThinking);
  const showLive = Boolean(liveShape && (!silentProfileActive || liveHasThinking));
  const empty = messages.length === 0 && !showLive;
  const canForkMessage = Boolean(window.beichen.forkWorkbenchSession);
  const canShowFork = canForkMessage && !busy;

  const openSettingsTab = useCallback((tab: string) => { setSettingsTab(tab); setSettingsOpen(true); }, []);
  const setView = useCallback((view: WorkbenchView) => {
    if (view === "mission" || view === "workflow" || view === "automation") lastAgentsTab.current = view;
    if (view !== "customize") lastNonCustomizeView.current = view;
    setWorkbenchView(view);
    setMaxPane(null);
  }, []);
  const exitCustomize = useCallback(() => setView(workbench ? lastNonCustomizeView.current : "code"), [setView, workbench]);
  const focusComposer = useCallback(() => {
    setWorkbenchView("code");
    setMaxPane(null);
    window.requestAnimationFrame(() => composerRef.current?.focus());
  }, []);
  const handleWave4Prompt = useCallback((text: string) => {
    setInput(text);
    focusComposer();
  }, [setInput, focusComposer]);
  const openInspectorTab = useCallback((tab: InspectorTab | ConfigureTab) => {
    if (isConfigureTab(tab)) {
      if (tab === "web") { openSettingsTab("web"); return; }
      setCustomizeTab(tab === "ecosystem" ? "mcp" : tab);
      setView("customize");
      return;
    }
    setView("code");
    if (empty) setEmptyInspectorPin(true);
    updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, tab));
  }, [empty, openSettingsTab, setView, updateWorkbenchLayout]);

  useEffect(() => {
    const onReveal = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: InspectorTab | ConfigureTab; auto?: boolean }>).detail;
      if (!detail?.tab) return;
      if (detail.tab === "artifacts" && !artifactsAvailable) return;
      if (detail.auto && (workbenchView !== "code" || maxPane !== null || settingsOpen)) return;
      openInspectorTab(detail.tab);
    };
    window.addEventListener("beichen:open-inspector-tab", onReveal);
    return () => window.removeEventListener("beichen:open-inspector-tab", onReveal);
  }, [artifactsAvailable, maxPane, openInspectorTab, settingsOpen, workbenchView]);

  const lifecycle = useSessionLifecycle({
    locale, attachmentLimitText: t("attachmentLimit"), attachmentReadErrorText: t("attachmentReadError"), noForkPointText: wb?.noForkPoint ?? "",
    configRef, setConfig, switching, setSwitching, stopping, setStopping, isStreaming, setIsStreaming,
    isCompacting, setIsCompacting, routeRestoring, setRouteRestoring, busy, canCreateManaged, lifecycleApi,
    documentsApi, indexScope, permissionStatus, planDialog, extensionDialog, setExtensionDialog, workbenchTree,
    sessionStats, navigationSessions: navigationData.sessions, steeringQueue, setSteeringQueue, streamingNow,
    composerRef, liveStore, resetLiveOutput, loadEngineState, refreshAfterRun, readWorkbenchTree, setSessions,
    setWorkbenchView, setMaxPane, setWorkbenchRevision, setWorkbenchFork, setManagedDialogOpen, setHistoryJump,
    setCompactionEstimate, setDocumentTarget, openInspectorTab, setInput, setTokenRate, setRunTokens, setRunElapsed,
    setRateHistory, setToast, settleRef, restoreFullAfterLightRef, restoreRouteRef, routeRestorePromiseRef,
    lastAgentsTab, lastNonCustomizeView, attachmentsRef, pendingAttachmentCountRef, setPendingAttachmentCount,
    replaceAttachments, undoNotice, abortCommand, newSessionCommand, clearQueueCommand,
    requeueRawCommand: command, compactCommand,
  });
  const {
    restartWith, applyProfile, switchSurface, forkFromNode, clearForkCommand, requestWorkbenchFork, stopRun,
    receiveComposerFiles, newSession, selectSession, openHistoryHit, restoreHistorySession, copyMessageText,
    editQueuedMessages, takeQueuedMessage, pickDirectory, openMissionTask, refreshAfterRewind,
    changePermissionMode, decidePlan, completeManagedSession, newManagedSession, requestManagedSession,
    respondToExtension, compactSession,
  } = lifecycle;
  changePermissionModeRef.current = changePermissionMode;

  useEffect(() => {
    const initial = bootstrap?.initialWorkbenchReview;
    if (initial === undefined || !config?.cwd || openedStartupReview.current) return;
    openedStartupReview.current = true;
    if (initial.path) setSourceRequest({ cwd: config.cwd, source: { path: initial.path } });
    updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, initial.tab));
  }, [bootstrap?.initialWorkbenchReview, config?.cwd, updateWorkbenchLayout]);

  const sendPrompt = useComposerSubmit({
    locale, input, setInput, composerDraft, setComposerDraft, attachments, attachmentsRef, replaceAttachments,
    universalAttachmentsRef, replaceUniversalAttachments, pendingAttachmentCount, switching, stopping, rewinding,
    routeRestoring, isStreaming, isCompacting, messagesLength: messages.length, configRef, indexScope, indexScopeRef,
    restoreFullAfterLightRef, restoreRouteRef, pluginRuntimeRef, pluginCommandsRef, promptHistory, permissionStatus,
    changePermissionModeRef, workflowApi, setWorkflowIntent, setWorkbenchView, setMaxPane, setCodeReviewIntent,
    openInspectorTab, operatorApi, sideChatApi, showSideChat, rewindAvailable, showRewind, compactSession,
    readWorkbenchTree, sessionStats, setWorkbenchTree, requestWorkbenchFork, noForkPointLabel: wb?.noForkPoint ?? "",
    composerAssistApi, quoteDraftRef, replaceQuoteDraft, workspaceIndex, runContextApi, projectRefs, restartWith,
    transcriptViewport, setMessages, sendPromptCommand, setToast,
  });

  const insertPluginCommand = useCallback((pluginCmd: PluginCommandContribution, args = "") => {
    setInput(pluginRuntimeRef.current?.expandPluginCommand(pluginCmd.body, args) ?? pluginCmd.body);
    focusComposer();
  }, [focusComposer, setInput]);

  const openUsage = useCallback(() => { setMaxPane(null); setUsagePin((value) => value + 1); }, []);
  const focusTerminal = useCallback(() => {
    setWorkbenchView("code");
    setMaxPane((current) => current === "inspector" ? current : null);
    updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, "terminal"));
    setTerminalFocusRequest((value) => value + 1);
  }, [updateWorkbenchLayout]);

  const pinSession = useRef(sessionStats?.sessionId);
  useEffect(() => {
    const id = sessionStats?.sessionId;
    if (pinSession.current && id && id !== pinSession.current) setEmptyInspectorPin(false);
    if (id) pinSession.current = id;
  }, [sessionStats?.sessionId]);

  const navigationVisible = workbenchLayout.navigation && (!maxPane || maxPane === "navigation");
  const inspectorQuiet = empty && !emptyInspectorPin;
  const inspectorVisible = !secondaryViewVisible && !!workbenchLayout.inspector && !inspectorQuiet && (!maxPane || maxPane === "inspector");
  const mountInspectorHost = useVisitedInspector(inspectorVisible, "window");
  const conversationVisible = !secondaryViewVisible && (!maxPane || maxPane === "conversation");
  useComposerClearance(workbench && conversationVisible && !settingsOpen);
  const mountCustomize = useVisitedInspector(customizeVisible, "window");
  useEffect(() => { if (terminalVisible) setTerminalFocusRequest((current) => current || 1); }, [terminalVisible]);

  const workbenchTurns = transcriptSnapshot.turns;
  const sessionTitle = resolveSessionTitle(sessionStats?.sessionId, [navigationData.sessions, sessions], workbenchTurns[0]?.label ?? wb?.newSession ?? "");
  const liveSessionRow = workbench && !workbenchArchived && !sessionSearch.trim() && sessionStats?.sessionId
    && !navigationData.sessions.some((session) => session.id === sessionStats.sessionId)
    ? { id: sessionStats.sessionId, path: "", title: sessionTitle, cwd: config?.cwd ?? "", updatedAt: Date.now(), pinned: false, archived: false } : undefined;
  const sidebarSessions = liveSessionRow && !navigationData.loading ? [liveSessionRow, ...navigationData.sessions] : navigationData.sessions;
  const closedPanelsRef = useRef(workbenchLayout.closed);
  closedPanelsRef.current = workbenchLayout.closed;

  const actions = useWorkbenchActions({
    locale, config, sessionId: sessionStats?.sessionId, messages, workbench, navigationVisible, inspectorQuiet,
    workbenchLayout, updateWorkbenchLayout, maxPane, setMaxPane, setEmptyInspectorPin, inspectorToggleMaxRef,
    undoNotice, paneUndoRef, sessionAttention, attentionText, openMissionTask, reviewFilesAvailable, setSourceRequest,
    openInspectorTab, workspaceIndex, indexScopeRef, setIndexBranch, selectSession, showSideChat, focusTerminal,
    setInput, focusComposer, setWorkbenchRevision, transcriptViewport, setHistoryJump, historyHighlight,
    setHistoryHighlight, setCommandQuery, setCommandCenterOpen, setFind, findReturnFocus, composerRef,
    openSettingsTab, setRetryPending, setToast, busy, workbenchTree, newSession, requestWorkbenchFork,
    rewindAvailable, showRewind, compactSession, sideChatApi, operatorApi, artifactsAvailable, workflowApi,
    missionAvailable, missionVisible, setView, reviewChangesAvailable, terminalApi, openUsage,
  });
  const {
    transcriptScope, transcriptState, saveTranscriptPosition, toggleMaxPane, restorePanel,
    toggleNavigation, toggleInspector, jumpToAttention, markAllSessionsRead, openIndexSource,
    openIndexTarget, selectInspectorTab, insertReviewText, refreshWorkbenchViews, jumpToTurn,
    onHistoryJumpResolved, openCommandCenter, openPermissionModeMenu, openFind, closeFind,
    revealFindRow, failedTurnActions, slashActions,
  } = actions;

  useShellWindowEffects({
    config, bootstrap, theme, appearance, pluginThemeId: pluginTheme?.id, prefs, reviewFilesAvailable,
    openIndexSource, openMissionTask, openSettingsTab, setCustomizeTab, setWorkbenchView,
    setMaxPane, setInput, focusComposer,
  });

  const slashCodeSurface = workbench && config?.surface === "codex";
  const slash = useLazySlashMenu({
    draft: input, locale, commands, pluginRuntime, pluginCommands: pluginSnapshot.commands,
    pluginCommandsRef, insertPluginCommand, actions: slashActions, textareaRef: composerRef,
    setDraft: setInput, disabled: !slashCodeSurface || !securityNoticeAccepted,
  });
  const composerGhost = slash.open || (workspaceIndex && mentions.open) ? undefined : composerSuggestion.visible;

  // Keep exact composer key order verified by tests/composer-actions.test.mjs.
  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (composerComposingRef.current) return;
    if (composerGhost && composerSuggestion.onKeyDown(event)) return;
    if (workspaceIndex && mentions.keyDown(event)) return;
    if (slash.keyDown(event)) return;
    if (workbench && promptHistory.keyDown(event)) return;
    if (shouldSubmitComposer({
      key: event.key, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
      isComposing: event.nativeEvent.isComposing, keyCode: event.nativeEvent.keyCode,
      sendKey: preferences["general.sendKey"],
    })) {
      event.preventDefault();
      void sendPrompt();
    }
  };
  const addAttachments = lifecycle.addAttachments;

  const workbenchTone = appearance["data-theme-dark"] === "true" ? "charcoal" : "parchment";
  const toggleWorkbenchTone = () => switchThemeAtomically(() => setTheme(() => workbenchTone === "parchment" ? "codex" : "paper"));
  const closeMessageMenu = useCallback(() => setMessageMenu(null), []);
  const insertCommand = (entry: PiCommandInfo) => { setInput(`/${entry.name} `); setSettingsOpen(false); };
  const changeContextSettings = (patch: Partial<Pick<WindowConfig, "contextPolicy" | "contextTargetTokens">>) => {
    if (switching || isStreaming || isCompacting || routeRestoring) return;
    void restartWith(patch);
  };

  useEffect(() => { if (!conversationVisible || settingsOpen) setFind((current) => current.open ? { ...current, open: false } : current); }, [conversationVisible, settingsOpen]);
  useEffect(() => { setEnvironmentOpen(false); }, [indexScope]);

  const keepAwake = Boolean(isStreaming && preferences["general.preventSleep"]);
  useEffect(() => { void window.beichen.setPreventSleep?.(keepAwake); }, [keepAwake]);

  workbenchKeyHandler.current = (event) => {
    const modal = Boolean(settingsOpen || firstRunOpen || authPrompt || extensionDialog || workbenchSessionEditor || commandCenterOpen ||
      shortcutSheetOpen || workbenchFork || document.querySelector("dialog[open]"));
    const tap = rewindEscapeTap(lastRewindEscape.current, performance.now(), {
      key: event.key, composerFocused: document.activeElement === composerRef.current, draft: input, attachments: attachments.length,
      modal: modal || !rewindAvailable || !securityNoticeAccepted || event.defaultPrevented, busy,
      composing: event.isComposing || event.keyCode === 229, repeat: event.repeat,
      modified: event.ctrlKey || event.metaKey || event.altKey || event.shiftKey,
    });
    lastRewindEscape.current = tap.previous;
    if (tap.open) { event.preventDefault(); showRewind(); return; }
    if (customizeVisible && securityNoticeAccepted && !modal && !event.defaultPrevented && !event.isComposing && !event.repeat
      && event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      event.preventDefault(); exitCustomize(); return;
    }
    if (!workbench && securityNoticeAccepted && !modal && !event.defaultPrevented && !event.isComposing && !event.repeat
      && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
      event.preventDefault(); openCommandCenter(); return;
    }
    if (!workbench || !securityNoticeAccepted || event.defaultPrevented || event.isComposing || event.repeat || modal) return;
    const jumpTurnBy = (direction: "previous" | "next") => {
      if (!turnKey({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
        altGraph: event.getModifierState("AltGraph") }, document.activeElement) || !conversationVisible || !workbenchTurns.length) return false;
      const rowIndex = new Map(transcriptSnapshot.rowIds.map((rowId, index) => [rowId, index]));
      const turnRows = workbenchTurns.map((turn) => rowIndex.get(turn.id)).filter((index): index is number => index !== undefined);
      const focusedRow = document.activeElement?.closest<HTMLElement>("[data-transcript-row]")?.dataset.transcriptRow;
      const position = transcriptViewport.current?.capture();
      const anchor = focusedRow && rowIndex.has(focusedRow) ? { index: rowIndex.get(focusedRow) as number, offset: 0 }
        : position?.following ? { index: transcriptSnapshot.rowIds.length, offset: 0 } : position?.anchor;
      const target = adjacentTurn(turnRows, anchor, direction);
      if (target === undefined) return false;
      jumpToTurn(transcriptSnapshot.rowIds[target]);
      return true;
    };
    const cyclePane = (backwards: boolean) => {
      const panes = [...document.querySelectorAll<HTMLElement>("[data-workbench-pane]")]
        .filter((pane) => !pane.hidden && pane.getClientRects().length)
        .sort((left, right) => left.getBoundingClientRect().left - right.getBoundingClientRect().left);
      const current = panes.findIndex((pane) => pane.contains(document.activeElement));
      const pane = panes[current < 0 ? 0 : (current + panes.length + (backwards ? -1 : 1)) % panes.length];
      if (!pane) return false;
      pane.querySelector<HTMLElement>("textarea, input, button:not(:disabled)")?.focus();
      return true;
    };
    const runShortcut = (id: ShortcutId): boolean => {
      switch (id) {
        case "command-center": openCommandCenter(); return true;
        case "settings": setSettingsOpen(true); return true;
        case "toggle-sidebar": toggleNavigation(); return true;
        case "toggle-inspector": if (secondaryViewVisible) return false; toggleInspector(); return true;
        case "find": if (!conversationVisible) return false; openFind(); return true;
        case "changes": if (!reviewChangesAvailable) return false; openInspectorTab("changes"); return true;
        case "browser": if (!browserAvailable) return false; openInspectorTab("browser"); return true;
        case "shortcuts": setShortcutSheetOpen(true); return true;
        case "terminal": if (!terminalApi) return false; focusTerminal(); return true;
        case "new-session": if (busy) return false; void newSession(); return true;
        case "side-chat": if (!sideChatApi) return false; showSideChat(); return true;
        case "permission-mode": return openPermissionModeMenu();
        case "maximize": if (secondaryViewVisible) return false; toggleMaxPane(focusedPaneRef.current); return true;
        case "restore-pane": restorePanel(); return true;
        case "toggle-view": if (!missionAvailable) return false; setView(missionVisible ? "code" : "mission"); return true;
        case "attention-next": jumpToAttention(); return true;
        case "mark-all-read": markAllSessionsRead(); return true;
        case "stop":
          if (!isStreaming || stopping || document.activeElement !== composerRef.current) return false;
          void stopRun();
          return true;
        case "restore-layout": if (!maxPane) return false; setMaxPane(null); return true;
        case "turn-previous": return jumpTurnBy("previous");
        case "turn-next": return jumpTurnBy("next");
        case "pane-next": return cyclePane(false);
        case "pane-previous": return cyclePane(true);
        case "undo": {
          const target = document.activeElement;
          if (!undoNotice.pending || (target instanceof HTMLElement && (target.isContentEditable ||
            target.closest("input, textarea, select, .xterm")))) return false;
          return undoNotice.take();
        }
        default: return runLoadedShortcut(id, { event, busy, sessions: navigationData.sessions, sessionId: sessionStats?.sessionId,
          select: (session) => void selectSession(session), rename: window.beichen.updateWorkbenchSession ? setWorkbenchSessionEditor : undefined,
          zoom: preferences["appearance.zoom"] });
      }
    };
    for (const id of matchShortcuts({ type: event.type, key: event.key, code: event.code, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
      shiftKey: event.shiftKey, altKey: event.altKey, altGraph: event.getModifierState("AltGraph") }, shortcuts)) {
      if (runShortcut(id)) { event.preventDefault(); return; }
    }
    // ---- end window shortcuts ----
  };
  useEffect(() => {
    const handleKey = (event: globalThis.KeyboardEvent) => workbenchKeyHandler.current(event);
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  useEffect(() => { if (!retryPending) return; setRetryPending(false); sendRef.current(); }, [retryPending]);
  const lastMessage = messages[messages.length - 1];
  const failedTurnKey = lastMessage?.role === "assistant" && (lastMessage.stopReason === "error" || lastMessage.errorMessage)
    ? `${lastMessage.timestamp ?? messages.length}` : "";
  useEffect(() => { if (failedTurnKey) transcriptViewport.current?.setFollowing(true); }, [failedTurnKey]);
  sendRef.current = () => { void sendPrompt(); };
  useEffect(() => {
    if (config && bootstrap) return;
    const timer = window.setTimeout(() => setBootSlow(true), 10_000);
    return () => window.clearTimeout(timer);
  }, [config, bootstrap]);

  if (!config || !bootstrap || !ui || !wb || !shell) {
    return <AppBootScreen theme={theme} locale={locale} appearance={appearance} backendStatus={backendStatus} bootSlow={bootSlow} />;
  }

  const waitingCount = sessionAttention.items.filter((item) => item.status === "waiting").length;
  const chrome = buildShellChrome({
    locale, theme, setTheme, t, wb, shell, prefs, config, bootstrap, profiles, commands, messages,
    sessions, filteredSessions, navigationSessions: navigationData.sessions, sessionStats, sessionTitle,
    engineModels, activeModel, thinkingLevel, thinkingOptions, modelAccess, settingsTab, setSettingsTab,
    busy, workbench, fullCode, empty, backendStatus, permissionStatus, changes, runContextApi, runContext,
    composerAssistApi, webSettings, indexScope, workbenchLayout, updateWorkbenchLayout, workbenchView,
    workbenchTree, maxPane, focusedPaneRef, secondaryViewVisible, missionAvailable, missionVisible,
    workflowLabel, workflowVisible, automationLabel, automationVisible, customizeVisible, lastAgentsTab,
    waitingCount, macKeys, isCompacting, contextPercent, compactionEstimate, contextWindow, environmentOpen,
    setEnvironmentOpen, setWorkbenchRevision, setShortcutSheetOpen, setToast, pickDirectory, applyProfile,
    changeContextSettings, insertCommand, changePermissionMode, restartWith, requestWorkbenchFork,
    openInspectorTab, openSettingsTab, toggleDensity, toggleMaxPane, setView, switchSurface,
  });
  const anyModalOpen = Boolean(shortcutSheetOpen || messageMenu || (workbench && (workbenchSessionEditor || workbenchFork || (managedDialogOpen && lifecycleApi)))
    || authPrompt || !securityNoticeAccepted || (extensionDialog && !dockedApproval && !planDialog));

  return (
    <div className={`app-shell workbench-shell theme-${theme === "paper" ? "cream theme-paper" : theme} locale-${locale}`} {...appearance}
      style={{ ...appearance.style, "--wb-navigation-width": `${workbenchLayout.navigationWidth}px` } as CSSProperties}
      data-navigation={navigationVisible ? "open" : "closed"}
      data-settings-open={settingsOpen ? "" : undefined}
      data-docked={dockedApproval || planDialog ? "" : undefined}
      data-art={["ink", "wuxia", "nekomimi", "midnight", "cream", "cyber"].includes(theme) ? "" : undefined}
      data-surface={workbench ? "code" : "chat"}
      data-workbench-tone={workbenchTone}
      data-workbench-density={prefs["appearance.density"] === "compact" ? "compact" : "comfortable"}
      data-plugin-theme={pluginTheme ? pluginTheme.id : undefined}
      onFocusCapture={(event) => {
        const panel = event.target.closest<HTMLElement>("[data-workbench-pane]")?.dataset.workbenchPane;
        if (panel) focusedPaneRef.current = panel as WorkbenchPane;
      }}
      onPointerDownCapture={(event) => {
        const panel = (event.target as Element).closest<HTMLElement>("[data-workbench-pane]")?.dataset.workbenchPane;
        if (panel) focusedPaneRef.current = panel as WorkbenchPane;
      }}
    >
      <TitleBar locale={locale} shell={shell} navigation={navigationVisible} onToggleNavigation={toggleNavigation}
        title={settingsOpen ? (locale === "zh" ? "设置" : "Settings") : customizeVisible ? shell.customizeTitle : secondaryViewVisible ? shell.agents
          : chrome.chatSurface ? (sessions.find((session) => session.id === sessionStats?.sessionId)?.title ?? wb.chat) : sessionTitle}
        editable={workbench && !pageChrome} onRename={chrome.renameSession}
        sessionMenu={workbench && !pageChrome ? chrome.sessionMenu : undefined}
        breadcrumb={!pageChrome ? chrome.breadcrumb : null} environmentOpen={environmentOpen && !pageChrome}
        onBreadcrumb={() => setEnvironmentOpen((open) => !open)}
        environment={<Suspense fallback={null}><DeferredEnvironmentPopover locale={locale} path={config.cwd} warning={chrome.runWarning ?? chrome.shellNote}
          context={chrome.runCtx} failure={runContext.failure} onRetry={runContext.refresh}
          onClose={(refocus) => {
            setEnvironmentOpen(false);
            if (refocus) window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".shell-breadcrumb")?.focus());
          }}
          onSwitchWorkspace={busy ? undefined : () => void pickDirectory()}
          onWorktree={!busy && canCreateManaged ? requestManagedSession : undefined}
          onProject={runContextApi ? () => openInspectorTab("project") : undefined}
          onAgentSettings={() => openSettingsTab("agent")} /></Suspense>}
        onCommands={openCommandCenter} commandShortcut={`${primaryKey} K`}
        changes={workbench && reviewChangesAvailable && !pageChrome ? changes : null} onChanges={() => openInspectorTab("changes")}
        inspector={workbench && !pageChrome ? inspectorVisible : undefined} onToggleInspector={toggleInspector}
        overflow={chrome.overflow} />

      <div className="app-body wb-body" data-max-pane={maxPane ?? undefined} data-inspector-side={workbenchLayout.inspectorSide}
        style={{ "--wb-navigation-width": `${workbenchLayout.navigationWidth}px`, "--wb-inspector-width": `${workbenchLayout.inspectorWidth}px` } as CSSProperties}
        onDragOver={(event) => { if (!workbench || !event.dataTransfer.types.includes(WORKBENCH_PANE_DRAG)) return; event.preventDefault(); event.dataTransfer.dropEffect = "move"; }}
        onDrop={(event) => {
          if (!workbench || event.dataTransfer.getData(WORKBENCH_PANE_DRAG) !== "inspector") return;
          event.preventDefault();
          const { left, width } = event.currentTarget.getBoundingClientRect();
          updateWorkbenchLayout((layout) => ({ ...layout, inspectorSide: event.clientX < left + width / 2 ? "start" : "end" }));
        }}
      >
        <WorkbenchNavigation text={wb} shell={shell} locale={locale} cwd={config.cwd} visible={navigationVisible}
          sessions={workbench ? sidebarSessions : chrome.chatSessions} sessionId={sessionStats?.sessionId} query={sessionSearch}
          loading={workbench ? navigationData.loading : false} error={workbench ? navigationData.error : ""}
          archived={workbench && workbenchArchived} canArchive={workbench && Boolean(window.beichen.listWorkbenchSessions && chrome.updateSession)}
          busy={busy} onQuery={setSessionSearch} onArchive={() => setWorkbenchArchived((value) => !value)}
          onNew={() => void newSession()} onNewManaged={canCreateManaged ? requestManagedSession : undefined}
          onNewWindow={() => void window.beichen.newWindow()} onWorkspace={() => void pickDirectory()}
          onOpen={(session) => { setView(chrome.chatSurface ? "code" : workbenchView === "customize" ? "code" : workbenchView); void selectSession(session); }}
          onOptions={workbench && chrome.updateSession ? setWorkbenchSessionEditor : undefined}
          onPatch={workbench ? chrome.patchSession : undefined} revision={workbenchRevision}
          onOpenHit={workbench && window.beichen.searchWorkbenchHistory ? openHistoryHit : undefined}
          onRestoreHit={workbench && chrome.updateSession ? (target) => void restoreHistorySession(target) : undefined}
          statusFor={workbench ? sessionAttention.statusFor : undefined}
          excludeSessionIds={workbench ? sessionAttention.displayedIds : undefined}
          views={chrome.navigationViews} newShortcut={shortcutText("new-session", macKeys, shortcuts)}
          onSettings={() => openSettingsTab("general")} onSettingsWarm={prefetchSettings} settingsShortcut={`${primaryKey} ,`}
          onCustomize={() => customizeVisible ? exitCustomize() : setView("customize")} customizeActive={customizeVisible}
          page={settingsOpen ? "settings" : customizeVisible ? "customize" : missionVisible || workflowVisible || automationVisible ? "agents" : undefined}
          connection={chrome.connectionDot}
          attention={workbench && sessionAttention.items.length ? <Suspense fallback={null}>
            <DeferredAttention items={sessionAttention.items} locale={locale} nextShortcut={shortcutText("attention-next", macKeys, shortcuts)}
              markShortcut={shortcutText("mark-all-read", macKeys, shortcuts)} onOpen={jumpToAttention} onNext={() => jumpToAttention()} onMarkAllRead={markAllSessionsRead} />
          </Suspense> : null}
        />
        {navigationVisible && !maxPane ? (
          <WorkbenchSeparator pane="navigation" label={wb.narrowNavigation} controls="wb-navigation" width={workbenchLayout.navigationWidth}
            onChange={(navigationWidth) => updateWorkbenchLayout((layout) => ({ ...layout, navigationWidth }))} />
        ) : null}

        {missionVisible || automationVisible || workflowVisible || mountCustomize ? (
          <Suspense fallback={null}>
            <DeferredSecondaryViews
              locale={locale} wb={wb} shell={shell} config={config} maxPane={maxPane} indexScope={indexScope}
              indexScopeRef={indexScopeRef} rulesScope={rulesScope} missionVisible={missionVisible}
              automationVisible={automationVisible} workflowVisible={workflowVisible} customizeVisible={customizeVisible}
              mountCustomize={mountCustomize} customizeTab={customizeTab} setCustomizeTab={setCustomizeTab}
              agentTabs={chrome.agentTabs} setView={setView} taskData={taskData} openMissionTask={openMissionTask}
              workflowApi={workflowApi} automationApi={automationApi} missionPlansAvailable={missionPlansAvailable}
              engineModels={engineModels} thinkingOptions={thinkingOptions} currentModelSelection={chrome.currentModelSelection}
              workflowPlans={workflowPlans} workflowIntent={workflowIntent} workflowFocus={workflowFocus}
              setWorkflowFocus={setWorkflowFocus} commands={commands} setInput={setInput} focusComposer={focusComposer}
              workbenchRules={workbenchRules} skillLibraryApi={skillLibraryApi} ecosystemApi={ecosystemApi}
              memoryApi={memoryApi} agentStudioApi={agentStudioApi} busy={busy} restartWith={restartWith}
            />
          </Suspense>
        ) : null}

        <FailedTurnActions.Provider value={failedTurnActions}>
          <main className="workspace wb-pane wb-conversation" data-empty={empty ? "true" : undefined}
            data-workbench-pane="conversation" aria-label={wb.conversation} hidden={!conversationVisible}>
            <WorkbenchErrorBoundary scope="transcript" variant="pane" resetKeys={[transcriptScope]}>
              <Suspense fallback={<div className="transcript" aria-busy="true">{chrome.welcome}</div>}>
                <DeferredTranscriptHost
                  transcriptScope={transcriptScope} messages={messages} toolRuns={toolRuns} workbench={workbench}
                  silentProfileActive={silentProfileActive} isStreaming={isStreaming} treeInView={treeInView}
                  liveShape={liveShape} liveStore={liveStore} showLive={showLive}
                  contextProfile={config.surface === "codex" ? config.profile : undefined}
                  silentWorking={t("silentWorking")} rewindSummaryLabel={paneTitles[locale].branchSummary}
                  canForkMessage={canForkMessage} canShowFork={canShowFork} historyHighlight={historyHighlight}
                  historyJump={historyJump} onHistoryJumpResolved={onHistoryJumpResolved} indexScope={indexScope}
                  composerAssistApi={composerAssistApi} projectionTag={composerAssistView?.projectionTag}
                  addTranscriptQuote={addTranscriptQuote} requestWorkbenchFork={requestWorkbenchFork}
                  setMessageMenu={setMessageMenu} wb={wb} locale={locale} welcome={chrome.welcome}
                  transcriptViewport={transcriptViewport} transcriptState={transcriptState}
                  saveTranscriptPosition={saveTranscriptPosition} onRowsSnapshot={setTranscriptSnapshot}
                />
              </Suspense>
            </WorkbenchErrorBoundary>
            {find.open ? <Suspense fallback={null}><DeferredFindBarHost locale={locale} rows={transcriptSnapshot.messages} reveal={revealFindRow} onClose={closeFind} focusToken={find.token} /></Suspense> : null}
            {workbench && workbenchTurns.length >= 6 ? <nav className="wb-turn-rail" aria-label={shell.turns}>
              {workbenchTurns.map((turn, index) => <button key={turn.id} type="button" onClick={() => jumpToTurn(turn.id)}
                aria-label={`${index + 1}. ${turn.label}`} data-tooltip={turn.label}><i aria-hidden="true" /></button>)}
            </nav> : null}

            <WorkbenchComposer
              locale={locale} t={t} wb={wb} shell={shell} config={config} bootstrap={bootstrap} prefs={prefs}
              workbench={workbench} chatSurface={chrome.chatSurface} fullCode={fullCode} empty={empty}
              modelReady={chrome.modelReady} macKeys={macKeys} shortcuts={shortcuts} indexScope={indexScope}
              input={input} setInput={setInput} composerDraft={composerDraft} composerRef={composerRef}
              fileInputRef={fileInputRef} composerComposingRef={composerComposingRef} attachments={attachments}
              attachmentsRef={attachmentsRef} replaceAttachments={replaceAttachments}
              universalAttachments={universalAttachments} universalAttachmentsRef={universalAttachmentsRef}
              replaceUniversalAttachments={replaceUniversalAttachments}
              appendUniversalAttachments={appendUniversalAttachments} pendingAttachmentCount={pendingAttachmentCount}
              pendingAttachmentCountRef={pendingAttachmentCountRef} pendingQuotes={pendingQuotes}
              removeTranscriptQuote={removeTranscriptQuote} undoNotice={undoNotice} backendStatus={backendStatus}
              switching={switching} stopping={stopping} rewinding={rewinding} routeRestoring={routeRestoring}
              isStreaming={isStreaming} isCompacting={isCompacting} dockedApproval={dockedApproval}
              planDialog={planDialog} permissionStatus={permissionStatus} setExtensionDialog={setExtensionDialog}
              respondToExtension={respondToExtension} decidePlan={decidePlan} operatorApi={operatorApi}
              operatorInspectorVisible={operatorInspectorVisible} outsideApprovalApi={outsideApprovalApi}
              workspaceIndex={workspaceIndex} slashCodeSurface={slashCodeSurface} documentsApi={documentsApi}
              composerAssistApi={composerAssistApi} runContextApi={runContextApi} runContext={runContext}
              projectRefs={projectRefs} steeringQueue={steeringQueue}
              onEditQueuedItem={(index) => void takeQueuedMessage(index, "edit")}
              onRemoveItem={(index) => void takeQueuedMessage(index, "remove")}
              onEditQueuedAll={() => void editQueuedMessages()}
              slash={slash} mentions={mentions} composerGhost={composerGhost}
              composerSuggestion={composerSuggestion} onComposerKeyDown={onComposerKeyDown}
              receiveComposerFiles={receiveComposerFiles} addAttachments={addAttachments}
              openIndexTarget={openIndexTarget} openInspectorTab={openInspectorTab}
              openSettingsTab={openSettingsTab} changePermissionMode={changePermissionMode}
              restartWith={restartWith} engineModels={engineModels} activeModel={activeModel}
              thinkingOptions={thinkingOptions} thinkingLevel={thinkingLevel}
              onModel={(provider, modelId) => void modelAccess.changeRuntimeModel(provider, modelId)}
              onThinking={(level) => void modelAccess.changeRuntimeThinking(level)}
              tokenRate={tokenRate} contextPercent={contextPercent} contextTokens={contextTokens}
              contextWindow={contextWindow} contextMeter={chrome.contextMeter} contextReport={contextReport}
              sessionStats={sessionStats} latestUsage={latestUsage} runTokens={runTokens} runElapsed={runElapsed}
              rateHistory={rateHistory} usageSource={usageSource} autoCompactionEnabled={autoCompactionEnabled}
              usagePin={usagePin} sendPrompt={sendPrompt} stopRun={stopRun} focusComposer={focusComposer} setToast={setToast}
            />
          </main>
        </FailedTurnActions.Provider>

        {workbench ? <>
          {inspectorVisible && !maxPane ? (
            <WorkbenchSeparator pane="inspector" label={wb.narrowInspector} controls="wb-inspector" width={workbenchLayout.inspectorWidth}
              direction={workbenchLayout.inspectorSide === "end" ? -1 : 1}
              onChange={(inspectorWidth) => updateWorkbenchLayout((layout) => ({ ...layout, inspectorWidth }))} />
          ) : null}
          {mountInspectorHost ? <Suspense fallback={null}>
            <DeferredInspectorHost
              wb={wb} locale={locale} config={config} messages={messages} sessionStats={sessionStats}
              workbenchTurns={workbenchTurns} workbenchLayout={workbenchLayout} updateWorkbenchLayout={updateWorkbenchLayout}
              maxPane={maxPane} setMaxPane={setMaxPane} inspectorToggleMaxRef={inspectorToggleMaxRef}
              onOperatorInspectorVisible={setOperatorInspectorVisible} onTerminalVisible={setTerminalVisible}
              workbenchRevision={workbenchRevision} workbenchTone={workbenchTone} inspectorVisible={inspectorVisible}
              onClosePane={(pane, label) => {
                if (pane === "side-chat") { dismissSideChat(); return; }
                const closedMsg = locale === "zh" ? `已关闭“${label}”。` : `Closed “${label}”.`;
                paneUndoRef.current = undoNotice.show(closedMsg, () => {
                  if (closedPanelsRef.current.at(-1) === pane) restorePanel();
                });
              }}
              onTab={selectInspectorTab}
              onDock={() => updateWorkbenchLayout((layout) => ({ ...layout, inspectorSide: layout.inspectorSide === "end" ? "start" : "end" }))}
              onClose={toggleInspector} onJump={jumpToTurn} onUsage={openUsage} sessionTitle={sessionTitle}
              activeModelName={activeModel?.name} chooseModelLabel={t("chooseModel")} thinkingLevel={thinkingLevel}
              statusLabel={isStreaming ? wb.running : backendStatus.state === "ready" ? wb.idle : isTerminalBackendStatus(backendStatus.state) ? wb.failed : wb.starting}
              permissionMode={permissionStatus?.mode ?? config.permissionMode ?? "manual"} changes={changes}
              busy={busy} switching={switching} isStreaming={isStreaming} indexScope={indexScope} treeInView={treeInView}
              engineModels={engineModels} thinkingOptions={thinkingOptions} currentModelSelection={chrome.currentModelSelection}
              reviewFilesAvailable={reviewFilesAvailable} reviewChangesAvailable={reviewChangesAvailable}
              documentsApi={documentsApi} nextDocument={nextDocument} setDocumentTarget={setDocumentTarget}
              workspaceIndex={workspaceIndex} indexBranch={indexBranch} worktreeArchiveApi={worktreeArchiveApi}
              rewindAvailable={rewindAvailable} browserAvailable={browserAvailable} browserVerification={browserVerification}
              operatorApi={operatorApi} artifactsAvailable={artifactsAvailable} gitPublishApi={gitPublishApi}
              sideChatPaneApi={sideChatPaneApi} sideChatOpen={sideChatOpen} sideScope={sideScope}
              sideChatQuestion={sideChatContext?.question} dismissSideChat={dismissSideChat}
              runContextApi={runContextApi} outsideApprovalApi={outsideApprovalApi} runContext={runContext}
              projectEnvRevision={projectEnvRevision} projectRefsAttach={projectRefs.attach}
              terminalApi={terminalApi} terminalFocusRequest={terminalFocusRequest} memoryApi={memoryApi}
              workbenchRules={workbenchRules} skillLibraryApi={skillLibraryApi} ecosystemApi={ecosystemApi}
              webSettings={webSettings} lifecycleApi={lifecycleApi} worktreesAvailable={worktreesAvailable}
              checkoutRequest={checkoutRequest} sourceRequest={sourceRequest} setSourceRequest={setSourceRequest}
              codeReviewIntent={codeReviewIntent} setCodeReviewIntent={setCodeReviewIntent}
              setWorkflowFocus={setWorkflowFocus} setViewWorkflow={() => setView("workflow")}
              openInspectorTab={openInspectorTab} openIndexSource={openIndexSource} insertReviewText={insertReviewText}
              refreshWorkbenchViews={refreshWorkbenchViews} refreshAfterRewind={refreshAfterRewind}
              completeManagedSession={completeManagedSession} selectSession={selectSession} setRewinding={setRewinding}
              showRewind={showRewind} showSideChat={showSideChat} focusTerminal={focusTerminal} setToast={setToast}
              attachmentLimitMessage={t("attachmentLimit")} attachmentsRef={attachmentsRef}
              pendingAttachmentCountRef={pendingAttachmentCountRef} replaceAttachments={replaceAttachments}
              coveredBrowser={Boolean(settingsOpen || authPrompt || extensionDialog || commandCenterOpen || workbenchFork || workbenchSessionEditor || !securityNoticeAccepted)}
              onTerminalHide={() => updateWorkbenchLayout((layout) => layout.inspector === "terminal" ? setWorkbenchInspector(layout, "details") : layout)}
              webToolsLabel={shell.webTools} ecosystemTitle={surfaceLabels(locale).ecosystem}
            />
          </Suspense> : null}
        </> : null}
      </div>

      {workbench && commandCenterOpen ? (
        <Suspense fallback={null}>
          <DeferredCommandCenterHost
            open={commandCenterOpen} close={() => setCommandCenterOpen(false)} locale={locale} wb={wb} shell={shell}
            config={config} workbench={workbench} workbenchLayout={workbenchLayout} workbenchRevision={workbenchRevision}
            workbenchTone={workbenchTone} workbenchTree={workbenchTree} sessionTitle={sessionTitle} sessions={sessions}
            profiles={profiles} busy={busy} isStreaming={isStreaming} messagesCount={messages.length} macKeys={macKeys}
            shortcuts={shortcuts} commandQuery={commandQuery} setCommandQuery={setCommandQuery} indexScope={indexScope}
            maxPane={maxPane} focusedPaneRef={focusedPaneRef} compactDensity={prefs["appearance.density"] === "compact"}
            canCreateManaged={canCreateManaged} lifecycleApi={lifecycleApi} worktreesAvailable={worktreesAvailable}
            reviewFilesAvailable={reviewFilesAvailable} reviewChangesAvailable={reviewChangesAvailable}
            documentsApi={documentsApi} workspaceIndex={workspaceIndex} workbenchRules={workbenchRules}
            skillLibraryApi={skillLibraryApi} ecosystemApi={ecosystemApi} ecosystemTitle={surfaceLabels(locale).ecosystem}
            worktreeArchiveApi={worktreeArchiveApi} rewindAvailable={rewindAvailable} browserAvailable={browserAvailable}
            browserVerification={browserVerification} webSettings={webSettings} operatorApi={operatorApi}
            artifactsAvailable={artifactsAvailable} gitPublishApi={gitPublishApi} sideChatApi={sideChatApi}
            terminalApi={terminalApi} missionAvailable={missionAvailable} missionVisible={missionVisible}
            automationLabel={automationLabel} workflowLabel={workflowLabel} attentionCount={sessionAttention.items.length}
            pluginRuntime={pluginRuntime} pluginCommands={pluginSnapshot.commands} insertPluginCommand={insertPluginCommand}
            focusComposer={focusComposer} newSession={newSession} requestManagedSession={requestManagedSession}
            setSettingsOpen={setSettingsOpen} openSettingsTab={openSettingsTab} setLocale={setLocale}
            setCustomizeTab={setCustomizeTab} setView={setView} toggleNavigation={toggleNavigation}
            toggleInspector={toggleInspector} openInspectorTab={openInspectorTab} setCodeReviewIntent={setCodeReviewIntent}
            showRewind={showRewind} showSideChat={showSideChat} focusTerminal={focusTerminal} toggleMaxPane={toggleMaxPane}
            restorePanel={restorePanel} requestWorkbenchFork={requestWorkbenchFork} compactSession={compactSession}
            jumpToAttention={() => jumpToAttention()} markAllSessionsRead={markAllSessionsRead} openUsage={openUsage}
            applyProfile={applyProfile} toggleWorkbenchTone={toggleWorkbenchTone} toggleDensity={toggleDensity}
            stopRun={stopRun} setShortcutSheetOpen={setShortcutSheetOpen} selectSession={selectSession}
            setCheckoutRequest={setCheckoutRequest} openIndexSource={openIndexSource}
          />
        </Suspense>
      ) : null}

      {anyModalOpen ? (
        <Suspense fallback={null}>
          <DeferredModalsHost
            workbench={workbench} locale={locale} t={t} wb={wb} macKeys={macKeys}
            shortcutSheetOpen={shortcutSheetOpen} setShortcutSheetOpen={setShortcutSheetOpen}
            messageMenu={messageMenu} canShowFork={canShowFork} requestWorkbenchFork={requestWorkbenchFork}
            copyMessageText={copyMessageText} closeMessageMenu={closeMessageMenu}
            workbenchSessionEditor={workbenchSessionEditor} setWorkbenchSessionEditor={setWorkbenchSessionEditor}
            bumpWorkbenchRevision={() => setWorkbenchRevision((value) => value + 1)}
            workbenchFork={workbenchFork} setWorkbenchFork={setWorkbenchFork} forkFromNode={forkFromNode}
            clearForkCommand={clearForkCommand} managedDialogOpen={managedDialogOpen} setManagedDialogOpen={setManagedDialogOpen}
            lifecycleApi={lifecycleApi} newManagedSession={newManagedSession} authPrompt={authPrompt}
            setAuthPrompt={setAuthPrompt} securityNoticeAccepted={securityNoticeAccepted}
            setSecurityNoticeAccepted={setSecurityNoticeAccepted} setLocale={setLocale}
            extensionDialog={extensionDialog} dockedApproval={dockedApproval} planDialog={planDialog}
            respondToExtension={respondToExtension}
          />
        </Suspense>
      ) : null}

      {settingsOpen ? <Suspense fallback={<SettingsLoading locale={locale} onClose={() => setSettingsOpen(false)} />}><DeferredSettingsPanel
        {...chrome.settingsProps} open={settingsOpen} onClose={() => setSettingsOpen(false)}
        onRunSetup={() => { setSettingsOpen(false); setFirstRunOpen(true); }}
      /></Suspense> : null}
      {firstRunOpen && securityNoticeAccepted && !settingsOpen ? <Suspense fallback={null}><DeferredFirstRun
        {...chrome.settingsProps} open onClose={() => setFirstRunOpen(false)} onDone={() => setFirstRunOpen(false)} modelReady={chrome.modelReady}
        onScratch={() => void (async () => {
          const folder = await window.beichen.firstRun?.scratchFolder();
          if (folder && folder !== config.cwd) await restartWith({ cwd: folder, routeTier: "full" });
        })()}
      /></Suspense> : null}
      {workbench ? <Suspense fallback={null}><DeferredWave4Overlays
        locale={locale}
        onPrompt={handleWave4Prompt}
        onRefresh={refreshWorkbenchViews}
        onOpenSettings={openSettingsTab}
      /></Suspense> : null}

      {pluginRuntime ? <pluginRuntime.PluginKeybindings snapshot={pluginSnapshot} run={(pluginCmd) => insertPluginCommand(pluginCmd)}
        enabled={securityNoticeAccepted && !settingsOpen && !commandCenterOpen && !customizeVisible} /> : null}

      {switching ? <div className="switching-overlay"><div className="switching-orb"><span /><span /><span /></div></div> : null}
      <div className="toast-region" role="status" aria-live="polite" aria-atomic="true"
        onPointerEnter={() => setToastHeld(true)} onPointerLeave={() => setToastHeld(false)}
        onFocus={() => setToastHeld(true)} onBlur={() => setToastHeld(false)}>
        {toast ? <div className="toast"><Sparkles size={15} aria-hidden="true" />{toast}</div> : null}
      </div>
    </div>
  );
}
