import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  memo,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  createContext,
  useContext,
  type ComponentType,
} from "react";
import {
  AppWindow,
  ArrowUp,
  BrainCircuit,
  Check,
  ChevronDown,
  ChevronRight,
  Command,
  CornerDownLeft,
  FileCode2,
  GitCommitHorizontal,
  GitFork,
  MessageSquare,
  Paperclip,
  Plus,
  Search,
  Settings,
  Sparkles,
  Square,
  SquareTerminal,
  X,
  Radar,
  FileText,
  AtSign,
  SquareSlash,
  Plug,
} from "lucide-react";
import { shouldUseLightRoute } from "./autoRouter";
import { eagerLazy } from "./app/eagerLazy.ts";
// r3-ux streaming render pipeline: deltas reach the live row once per animation frame.
import { createLiveMessageStore, type LiveMessageShape, type LiveMessageStore } from "./streaming/liveMessageStore";
import { createToolUpdateBatcher } from "./streaming/toolUpdateBatcher";
import { textFromContent } from "./messageUtils";
import { buildConversationEntries, reasoningDispositionForMessage, thinkingBlocksFromContent } from "./reasoningView";
import { useWorkbenchLayout, WorkbenchSeparator, type WorkbenchCommand } from "./WorkbenchControls";
import { switchThemeAtomically } from "./themeSwitch";
import { WorkbenchNavigation, type NavigationView } from "./WorkbenchNavigation";
const WorkbenchSessionEditor = lazy(() => import("./WorkbenchSessionEditor").then((module) => ({ default: module.WorkbenchSessionEditor })));
import { formatContextShare } from "./contextFormat";
import { TitleBar } from "./shell/TitleBar";
import { BrandMark } from "./shell/BrandMark";
import { plainMessageText } from "./shell/findText";
import { ContextRing } from "./shell/ContextRing";
import { ShellMenuButton, type ShellMenuItem } from "./shell/ShellMenu";
import { shellCopy } from "./shell/shellCopy";
import type { CustomizeTab } from "./customize/CustomizePage";
import type { LauncherEntry } from "./WorkbenchPanels";
// Round 4 entry budget: the inspector (closed by default) and the tool-activity rows load in parallel with the shell.
const WorkbenchInspector = eagerLazy(() => import("./WorkbenchPanels").then((module) => module.WorkbenchInspector));
const WorkbenchToolActivity = eagerLazy(() => import("./WorkbenchToolActivity").then((module) => module.WorkbenchToolActivity));
import { createConversationRows, type ConversationRow } from "./transcript/conversationRows";
import { useTranscriptDisclosure, type TranscriptDisclosures } from "./transcript/TranscriptDisclosure";
import { TranscriptMarkdown } from "./transcript/TranscriptMarkdown";
import { TranscriptReasoningViewport } from "./transcript/TranscriptReasoningViewport";
import type { TranscriptPosition, TranscriptRow, TranscriptViewportHandle } from "./transcript/WorkbenchTranscriptViewport";
import type { LifecycleCreateResult, SnapshotSelection } from "./workspaceLifecycleTypes";
import type { WorkspaceSourceRequest } from "./WorkbenchFileEditor";
import { useWorkbenchMentions } from "./WorkbenchMentions";
import { useWorkbenchSlashMenu, WorkbenchSlashMenu } from "./WorkbenchSlashMenu";
import { builtinSlashCommands, piSlashCommands } from "./slashCommands";
import type { PluginCommandContribution } from "./plugins/pluginTypes";
import { useCommandWorktrees, type CheckoutRequest } from "./workbenchCommandWorktrees";
import { reconcileReferences, verifiedReferences, type WorkbenchMentionDraft } from "./workbenchMentionState";
import { workspaceIndexTitle, workspaceReferenceError, workspaceReferenceTarget } from "./workspaceIndexApi";
import type { IndexHit } from "../electron/indexing/contracts";
import type { CodeReviewPanelIntent } from "./workbenchCodeReviewTypes";
import { surfaceLabels } from "./workbenchSurfaceLabels";
import type { WorkflowCommand } from "../electron/workflows/contracts";
import type { ArtifactMetadata } from "../electron/artifacts/contracts";
import { paneTitles } from "./shell/paneTitles";
const loadApprovalDock = () => import("./WorkbenchApprovalDock");
const WorkbenchApprovalDock = lazy(() => loadApprovalDock().then((module) => ({ default: module.WorkbenchApprovalDock })));
if (typeof window !== "undefined") window.setTimeout(() => { void loadApprovalDock().catch(() => undefined); }, 600);
// r3-safety: the in-session Plan loop card and live permission-mode messages.
import type { PlanDecision } from "./WorkbenchPlanApproval";
import { parsePlanCard, parseSettledApproval } from "./permissionParse";
import { WorkbenchErrorBoundary } from "./WorkbenchErrorBoundary";
// project-env: composer run context, reference-folder excerpts and outside-Worktree approvals.
import { useProjectReferences, useRunContext } from "./WorkbenchRunContext";
const ProjectReferenceChips = lazy(() => import("./ProjectReferenceChips").then((module) => ({ default: module.ProjectReferenceChips })));
const WorkbenchRunContextBar = lazy(() => import("./WorkbenchRunContextBar").then((module) => ({ default: module.WorkbenchRunContextBar })));
import { shellReasonText } from "./shellReasons";
import type { WorkbenchPermissionMode, WorkbenchPermissionStatus } from "./permissionTypes";
import { rewindEscapeTap } from "./rewindState";
import { reviewLabels } from "./reviewLabels.ts";
import { workbenchText } from "./workbenchCopy";
import { useWorkbenchSessions, useWorkbenchTasks } from "./workbenchData";
import { useSessionAttention } from "./useSessionAttention";
import { useDraftRecovery } from "./draftRecovery";
import { blockedLocalCommand } from "./localCommandGuard";
import { adjacentTurn, turnKey } from "./turnNavigation";
// r3-ux: one keymap for the window handler, command center hints, terminal routing and the Ctrl+/ sheet.
import { matchShortcuts, shortcutText, type ShortcutId } from "./keyboard/workbenchKeymap.ts";
import { runLoadedShortcut, useEffectiveShortcuts } from "./keyboard/useEffectiveShortcuts.ts";
import type { SettingsPanelProps } from "./settings/pageTypes.ts";
import { setShellLocale, setShellTheme, useShellPreferences } from "./settings/useShellPreferences.ts";
import { getPreferences, setPreference } from "./settings/usePreferences.ts";
import { withSendKeyHint } from "./settings/sendKey.ts";
// r3-ux composer: prompt history, per-message queue edits and undo notices.
import { usePromptHistory } from "./composer/usePromptHistory.ts";
import { UndoNotice, useUndoNotice } from "./composer/UndoNotice";
import { useComposerClearance } from "./composer/useComposerClearance";
import { composerCopy } from "./composer/composerCopy.ts";
import { planQueueEdit, requeueCommand } from "./composer/steeringQueueEdit.ts";
import { sessionTelemetry } from "./sessionDetails/sessionTelemetry.ts";
import { WorkbenchAttention } from "./WorkbenchAttention";
import { attentionCopy } from "./sessionAttentionCopy";
import { resolveSessionTitle, type AttentionItem } from "./sessionAttention";
// Session, conversation and checkpoint controls (S06 S07 S09 S10 S14 S16 S27).
import type { MessageMenuRequest } from "./WorkbenchMessageMenu";
const WorkbenchMessageMenu = lazy(() => import("./WorkbenchMessageMenu").then((module) => ({ default: module.WorkbenchMessageMenu })));
function messageMenuRequest(event: { clientX: number; clientY: number; currentTarget: HTMLElement; target: EventTarget | null },
  entryId: string | undefined, text: string): MessageMenuRequest {
  const keyboard = event.clientX === 0 && event.clientY === 0;
  const box = event.currentTarget.getBoundingClientRect();
  return { x: keyboard ? box.right - 196 : event.clientX, y: keyboard ? box.top + 8 : event.clientY, entryId, text,
    returnFocus: (event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("button, [tabindex]") : null) ?? event.currentTarget };
}
const WorkbenchSteeringQueue = lazy(() => import("./WorkbenchSteeringQueue").then((module) => ({ default: module.WorkbenchSteeringQueue })));
const WorkbenchCompactionMarker = lazy(() => import("./WorkbenchCompactionMarker").then((module) => ({ default: module.WorkbenchCompactionMarker })));
import { sessionControlsCopy } from "./sessionControlsCopy";
import { describeRunError, EMPTY_STEERING_QUEUE, formatCharacterCount, formatTokens, isStoppedMessage, mergeQueuedIntoDraft, parseCompactCommand,
  queuedCount, steeringQueueFromEvent, transcriptRowForEntry } from "./sessionControlsState";
import type { HistorySearchHit, HistorySearchSession, SteeringQueue } from "./sessionControlsTypes";
import { useInspectorDock } from "./workbench-dock/useInspectorDock";
import { DEFAULT_WORKBENCH_LAYOUT, isConfigureTab, matchWorkbenchSessionNodes, openWorkbenchInspector, organizeWorkbenchToolRuns, restoreWorkbenchPanel, setWorkbenchInspector, toggleWorkbenchNavigation, WORKBENCH_PANE_DRAG, workbenchTurnLabel, type ConfigureTab, type InspectorTab, type WorkbenchPane, type WorkbenchView } from "./workbenchState";
// Skill library and composer assist (E22/E23/W16/W19).
import { useComposerAssistView, useComposerSuggestion, WorkbenchComposerSuggestion } from "./WorkbenchComposerSuggestion";
// Quote UI loads in parallel with the shell (entry budget); a quoteable message renders plain until it arrives.
const WorkbenchTranscriptQuote = eagerLazy(() => import("./WorkbenchTranscriptQuote").then((module) => module.WorkbenchTranscriptQuote));
const WorkbenchQuoteChips = eagerLazy(() => import("./WorkbenchTranscriptQuote").then((module) => module.WorkbenchQuoteChips));
const WorkbenchSentQuotes = eagerLazy(() => import("./WorkbenchTranscriptQuote").then((module) => module.WorkbenchSentQuotes));
import { collapsePlanPromptForDisplay, projectedMessageText, quotedPromptPreview, splitQuotedPrompt } from "./composerAssistProjection";
import type { ComposerAssistApi, TranscriptQuote } from "./composerAssistTypes";
import { accumulateReportedTokens, isSilentProfileActive, isTerminalBackendStatus, shouldResetBackendBeforeNewSession, shouldRestoreFullRouteBeforePrompt, shouldSubmitComposer, surfaceSwitchRestartPatch, workspaceLabel } from "./uiUtils";
import type {
  AgentMessage,
  Attachment,
  AuthPromptRequest,
  BootstrapData,
  ContentBlock,
  ContextReport,
  CustomApiInfo,
  CustomApiInput,
  ExtensionDialog,
  ModelInfo,
  PerformanceProfile,
  PiCommandInfo,
  ProfileId,
  ProviderInfo,
  SessionInfo,
  SurfaceMode,
  ToolRun,
  VisualTheme,
  Locale,
  MessageUsage,
  SessionStats,
  WindowConfig,
  WorkbenchSession,
  WorkbenchSessionPatch,
  WorkbenchSessionTree,
} from "./types";

const THINKING_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
type TranscriptMemory = { position?: TranscriptPosition; disclosures: TranscriptDisclosures };

// A pane that is a named export of its own module, loaded on demand.
const lazyExport = <M, K extends keyof M>(load: () => Promise<M>, key: K) =>
  lazy(() => load().then((module) => ({ default: module[key] as Extract<M[K], ComponentType<any>> })));
const DeferredTranscript = lazy(() => import("./transcript/WorkbenchTranscriptViewport").then(({ WorkbenchTranscriptViewport }) =>
  ({ default: WorkbenchTranscriptViewport<ConversationRow> })));
const DeferredTerminalPanel = lazyExport(() => import("./WorkbenchTerminalPanel"), "WorkbenchTerminalPanel");
const DeferredAutomationPanel = lazyExport(() => import("./AutomationPanel"), "AutomationPanel");
const DeferredWorkflowPanel = lazyExport(() => import("./WorkbenchWorkflowPanel"), "WorkbenchWorkflowPanel");
const DeferredEcosystemPanel = lazyExport(() => import("./EcosystemPanel"), "EcosystemPanel");
const DeferredDocumentPreview = lazyExport(() => import("./WorkbenchDocumentPreview"), "WorkbenchDocumentPreview");
const DeferredIndexPanel = lazyExport(() => import("./WorkbenchIndexPanel"), "WorkbenchIndexPanel");
const DeferredRulesPanel = lazyExport(() => import("./WorkbenchRulesPanel"), "WorkbenchRulesPanel");
const DeferredArchivePanel = lazyExport(() => import("./WorkbenchArchivePanel"), "WorkbenchArchivePanel");
const DeferredBrowserVerification = lazyExport(() => import("./WorkbenchBrowserVerification"), "WorkbenchBrowserVerification");
const DeferredBrowserPreview = lazyExport(() => import("./WorkbenchBrowser"), "WorkbenchBrowser");
const DeferredOperatorPanel = lazyExport(() => import("./WorkbenchOperatorPanel"), "WorkbenchOperatorPanel");
// Mission plans load with Mission Control, not with the first Code render.
const DeferredMissions = lazyExport(() => import("./WorkbenchMissions"), "WorkbenchMissions");
const DeferredArtifactsPanel = lazyExport(() => import("./WorkbenchArtifacts"), "WorkbenchArtifacts");
const DeferredGitPublish = lazyExport(() => import("./WorkbenchGitPublishInspector"), "WorkbenchGitPublishInspector");
const DeferredSkillLibraryPanel = lazyExport(() => import("./WorkbenchSkillLibraryPanel"), "WorkbenchSkillLibraryPanel");
const DeferredProjectEnvironment = lazyExport(() => import("./WorkbenchProjectEnvironment"), "WorkbenchProjectEnvironmentPanel");
// ---- r3-ux entry budget: settings, dialogs and secondary views load on demand (src/app/deferredUi.tsx) ----
import { CommandCenterLoading, DeferredAgentStudioPanel, DeferredCommandCenter, DeferredFileEditor, DeferredForkDialog, DeferredLifecycle, DeferredManagedSessionDialog, DeferredMemoryPanel, DeferredMissionControl, DeferredOutsideApprovalDock, DeferredReviewWorkspace, DeferredRewind,
  DeferredAuthPromptModal, DeferredConnectionCard, DeferredCustomizePage, DeferredEnvironmentPopover, DeferredExtensionModal, DeferredFindBar, DeferredFirstRun, DeferredMentions, DeferredReferenceChips, DeferredPermissions, DeferredShellRestriction, DeferredPlanApproval, DeferredSecurityNoticeModal, DeferredSettingsPanel, DeferredShortcutSheet, DeferredSideChat, DeferredTokenDrawer, DeferredWorktrees, deferredUiCopy, DialogLoading, prefetchSettings, SettingsLoading, useDeferredUiPrefetch } from "./app/deferredUi";
import { useAmbientListeners } from "./ambient/useAmbientListeners";
import { recordFirstToken, recordTurnSettled, recordTurnStart } from "./sessionDetails/turnTelemetryStore";
import { formatPercent } from "./app/appFormat";
import { usePluginSnapshot } from "./plugins/usePlugins.ts";
// ---- end r3-ux entry budget ----

function useVisitedInspector(visible: boolean, scope: string) {
  const [visitedScope, setVisitedScope] = useState<string>();
  useEffect(() => {
    if (visible) setVisitedScope(scope);
  }, [visible, scope]);
  return visible || visitedScope === scope;
}
const emptyIndexSearch = async () => ({ hits: [], generation: 0, truncated: false });
const MAX_ATTACHMENTS = 4;
// Same words as keyboardCopy(locale).title (that table loads with the cheat sheet).
const SHORTCUTS_TITLE = { zh: "键盘快捷键", en: "Keyboard shortcuts" } as const;
const MAX_TRANSCRIPT_QUOTES = 6;
const MAX_TRANSCRIPT_QUOTE_BYTES = 16 * 1024;
const NO_TRANSCRIPT_QUOTES: TranscriptQuote[] = [];


export type UIKey = import("./app/appCopy").UIKey;
export type Translate = (key: UIKey) => string;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function retry<T>(work: () => Promise<T>, attempts = 5): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      lastError = error;
      await sleep(350 + attempt * 250);
    }
  }
  throw lastError;
}

function thinkingFromContent(content: AgentMessage["content"]): string {
  return thinkingBlocksFromContent(content).join("\n\n");
}


function sortThinkingLevels(levels: string[]) {
  return [...new Set(levels)].sort((left, right) => {
    const leftIndex = THINKING_ORDER.indexOf(left);
    const rightIndex = THINKING_ORDER.indexOf(right);
    return (leftIndex < 0 ? THINKING_ORDER.length : leftIndex) - (rightIndex < 0 ? THINKING_ORDER.length : rightIndex);
  });
}

/** Pi calls the model it falls back to when none is connected "unknown"; that is never a model name. */
function realModelId(id: string | undefined) {
  return id && id.toLowerCase() !== "unknown" ? id : undefined;
}

function thinkingLabel(level: string, locale: Locale) {
  const labels: Record<string, [string, string]> = {
    off: ["关闭", "Off"],
    minimal: ["极低", "Minimal"],
    low: ["低", "Low"],
    medium: ["中", "Medium"],
    high: ["高", "High"],
    xhigh: ["超高", "Extra high"],
    max: ["极高", "Max"],
  };
  return labels[level]?.[locale === "zh" ? 0 : 1] || level;
}

function modelOptionValue(model: Pick<ModelInfo, "provider" | "id">) {
  return `${encodeURIComponent(model.provider)}::${encodeURIComponent(model.id)}`;
}

function estimateTokenCount(text: string) {
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const remaining = Math.max(0, text.length - cjk);
  return cjk * 0.95 + remaining / 4;
}

function friendlyModelError(raw: unknown, locale: Locale) {
  const value = String(raw || (locale === "zh" ? "模型请求失败" : "The model request failed")).trim();
  const status = /^\s*(?:HTTP(?:\/\d(?:\.\d)?)?\s+)?(4\d\d|5\d\d)\b|(?:status(?: code)?|HTTP|error)[^0-9]{0,16}(4\d\d|5\d\d)\b|\b(400|401|403|404|408|422|429|500|502|503|504|529)\b/i.exec(value);
  const code = status?.[1] ?? status?.[2] ?? status?.[3];
  const zh = locale === "zh";
  if (code === "429") return /quota|RESOURCE_EXHAUSTED/i.test(value)
    ? (zh ? "模型配额已用尽，错误码 429。请在“设置 → 模型”中切换 API、订阅或模型后重试。" : "The model quota is used up (429). Switch the API, subscription or model in Settings > Models, then retry.")
    : (zh ? "服务商限流了这次请求，错误码 429。稍后重试或换个模型。" : "The provider rate-limited this request (429). Retry later or use another model.");
  if (code === "401") return zh ? "模型认证失败，错误码 401。请重新连接 API 或订阅。" : "Model authentication failed (401). Reconnect the API or subscription.";
  if (code === "403") return zh ? "服务商拒绝了这次请求，错误码 403。请换用有权限的项目或服务商。" : "The provider denied the request (403). Use an authorized project or provider.";
  if (code === "404") return zh ? "所选模型已不可用，错误码 404。请换一个服务商当前支持的模型。" : "The selected model is unavailable (404). Choose a model the provider supports now.";
  if (code === "408") return zh ? "模型服务响应超时（HTTP 408），请重试或切换其他模型。" : "Model provider timed out (HTTP 408). Retry or switch to another model.";
  if (code && code.startsWith("5")) return zh
    ? `模型服务返回 ${code} 错误，请稍后重试或切换其他模型。`
    : `Model provider returned HTTP ${code}. Retry in a moment or switch to another model.`;
  if (code && code.startsWith("4")) return zh
    ? `模型服务拒绝了请求（HTTP ${code}），请检查输入或切换其他模型。`
    : `Model provider rejected the request (HTTP ${code}). Check your input or switch to another model.`;
  if (/^\s*[\[{<]/.test(value) || /"(?:error|message|type|status)"\s*:/.test(value)) {
    return zh ? "模型服务返回错误，请展开详情查看原始响应。" : "The model provider returned an error. Open Details to view the raw response.";
  }
  return value.length > 500 ? `${value.slice(0, 500)}…` : value;
}

/** Actions a failed turn offers inline (Retry, change model). */
const FailedTurnActions = createContext<{ retry?: () => void; changeModel?: () => void } | null>(null);

const CONNECT_MODEL = { zh: "连接模型", en: "Connect a model" } as const;

function ModelReasoningControl({
  models,
  activeModel,
  configuredModelId,
  thinkingOptions,
  thinkingLevel,
  locale,
  busy,
  onModel,
  onThinking,
  initialOpen = false,
  initialSubmenu,
  onConnect,
}: {
  models: ModelInfo[];
  activeModel?: ModelInfo;
  configuredModelId?: string;
  thinkingOptions: string[];
  thinkingLevel: string;
  locale: Locale;
  busy: boolean;
  onModel: (provider: string, modelId: string) => void;
  onThinking: (level: string) => void;
  initialOpen?: boolean;
  initialSubmenu?: "model" | "thinking";
  /** Opens Settings > Models; offered in the empty list when no model is connected. */
  onConnect?: () => void;
}) {
  // Pi names the model it falls back to when none is connected "unknown"; a person never sees that word.
  const namedModelId = realModelId(configuredModelId);
  const unset = !activeModel && !namedModelId;
  // With nothing to choose from, the popover is one row that leads to Settings > Models (no Model or Reasoning rows).
  const connectOnly = !models.length && Boolean(onConnect);
  const [open, setOpen] = useState(initialOpen);
  const [submenu, setSubmenu] = useState<"model" | "thinking" | null>(initialSubmenu || null);
  const hostRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const keyboardOpen = useRef(false);
  const modelName = activeModel?.name || namedModelId || (locale === "zh" ? "选择模型" : "Choose model");
  // Keyboard: the menu takes focus when opened by keyboard, arrows move within a column,
  // Right/Left enter and leave a submenu, and Escape steps back out to the pill.
  const focusIn = (selector: string) => requestAnimationFrame(() => {
    const items = [...(hostRef.current?.querySelectorAll<HTMLButtonElement>(selector) ?? [])].filter((item) => !item.disabled);
    (items.find((item) => item.getAttribute("aria-selected") === "true") ?? items[0])?.focus();
  });
  useEffect(() => {
    if (open && keyboardOpen.current) focusIn(".model-config-row, [data-action=connect-model]");
    keyboardOpen.current = false;
  }, [open]);
  // The submenu opens to the left of the menu (the pill sits at the window's right), so Left and Right both
  // step into and out of it: the test below is "one of the two horizontal arrows".
  const menuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const inSubmenu = Boolean(target.closest(".model-submenu"));
    const column = [...(target.closest(inSubmenu ? ".model-submenu" : ".model-reasoning-popover")
      ?.querySelectorAll<HTMLButtonElement>(inSubmenu ? "[role=option]:not(:disabled)" : ".model-config-row") ?? [])];
    const index = column.indexOf(target as HTMLButtonElement);
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && column.length) {
      event.preventDefault();
      column[(index + column.length + (event.key === "ArrowDown" ? 1 : -1)) % column.length]?.focus();
    } else if (event.key.startsWith("ArrowL") !== event.key.startsWith("ArrowR") && !inSubmenu && target.classList.contains("model-config-row")) {
      event.preventDefault();
      const next = index === 0 ? "model" : "thinking";
      setSubmenu(next);
      focusIn(next === "model" ? ".model-list-submenu [role=option]" : ".thinking-list-submenu [role=option]");
    } else if (event.key.startsWith("ArrowL") !== event.key.startsWith("ArrowR") && inSubmenu) {
      event.preventDefault();
      const row = submenu === "thinking" ? 1 : 0;
      setSubmenu(null);
      requestAnimationFrame(() => hostRef.current?.querySelectorAll<HTMLButtonElement>(".model-config-row")[row]?.focus());
    }
  };

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!hostRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setSubmenu(null);
      }
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      const inside = hostRef.current?.contains(document.activeElement);
      if (submenu) {
        const row = submenu === "thinking" ? 1 : 0;
        setSubmenu(null);
        if (inside) requestAnimationFrame(() => hostRef.current?.querySelectorAll<HTMLButtonElement>(".model-config-row")[row]?.focus());
      } else {
        setOpen(false);
        if (inside) pillRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open, submenu]);

  useEffect(() => {
    if (busy) {
      setOpen(false);
      setSubmenu(null);
    }
  }, [busy]);

  return (
    <div className={`model-reasoning-control ${open ? "open" : ""}`} ref={hostRef}>
      {open ? (
        <div className="model-reasoning-popover" onKeyDown={menuKey}>
          {connectOnly ? (
            <button type="button" className="model-connect-row" data-action="connect-model"
              onClick={() => { setOpen(false); setSubmenu(null); onConnect?.(); }}>
              <Plug size={16} aria-hidden="true" />{CONNECT_MODEL[locale]}
            </button>
          ) : null}
          {!connectOnly ? <button
            type="button"
            className={`model-config-row ${submenu === "model" ? "emphasized" : ""}`}
            aria-expanded={submenu === "model"}
            onPointerEnter={() => setSubmenu("model")}
            onClick={() => setSubmenu((value) => value === "model" ? null : "model")}
          >
            <span>{locale === "zh" ? "模型" : "Model"}</span>
            <strong>{modelName}</strong>
            <ChevronRight size={16} />
          </button> : null}
          {!connectOnly ? <button
            type="button"
            className={`model-config-row ${submenu === "thinking" ? "emphasized" : ""}`}
            aria-expanded={submenu === "thinking"}
            onPointerEnter={() => setSubmenu("thinking")}
            onClick={() => setSubmenu((value) => value === "thinking" ? null : "thinking")}
          >
            <span>{locale === "zh" ? "推理强度" : "Reasoning"}</span>
            <strong>{thinkingLabel(thinkingLevel, locale)}</strong>
            <ChevronRight size={16} />
          </button> : null}
          {!connectOnly && submenu === "model" ? (
            <div className="model-submenu model-list-submenu" role="listbox" aria-label={locale === "zh" ? "选择模型" : "Choose model"}>
              <header>{locale === "zh" ? "模型" : "Model"}</header>
              <div>
                {models.map((model) => {
                  const active = activeModel?.provider === model.provider && activeModel.id === model.id;
                  return (
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={active ? "active" : ""}
                      key={modelOptionValue(model)}
                      disabled={busy}
                      onClick={() => onModel(model.provider, model.id)}
                    >
                      <span><strong>{model.name}</strong><small>{model.provider}</small></span>
                      {active ? <Check size={17} /> : null}
                    </button>
                  );
                })}
                {!models.length ? <p>{locale === "zh" ? "没有可用模型" : "No available models"}</p> : null}
              </div>
            </div>
          ) : null}
          {!connectOnly && submenu === "thinking" ? (
            <div className="model-submenu thinking-list-submenu" role="listbox" aria-label={locale === "zh" ? "选择推理强度" : "Choose reasoning level"}>
              <header>{locale === "zh" ? "推理强度" : "Reasoning"}</header>
              <div>
                {thinkingOptions.map((level) => {
                  const active = level === thinkingLevel;
                  return (
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={active ? "active" : ""}
                      key={level}
                      disabled={busy}
                      onClick={() => onThinking(level)}
                    >
                      <span>
                        <strong>{thinkingLabel(level, locale)}</strong>
                        {level === "max" ? <small>{locale === "zh" ? "模型支持的最高档" : "Highest supported level"}</small> : null}
                      </span>
                      {active ? <Check size={17} /> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      <button
        ref={pillRef}
        type="button"
        className="model-summary-pill"
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={busy}
        title={unset ? undefined : `${modelName} · ${locale === "zh" ? "推理强度" : "Reasoning"}: ${thinkingLabel(thinkingLevel, locale)}`}
        onClick={(event) => {
          keyboardOpen.current = !open && event.detail === 0;
          setOpen((value) => !value);
          // With no model chosen, the picker itself opens: the list is the only useful thing to show.
          setSubmenu(open ? null : unset && !connectOnly ? "model" : null);
        }}
      >
        <strong>{modelName}</strong>
        {unset || thinkingLevel === "off" ? null : <span>{thinkingLabel(thinkingLevel, locale)}</span>}
        <ChevronDown size={15} />
      </button>
    </div>
  );
}

function BranchSummary({ label, summary }: { label: string; summary: string }) {
  const [open, setOpen] = useTranscriptDisclosure("branch-summary");
  return <details className="wb-branch-summary" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{label}</summary>
    {open ? <TranscriptMarkdown source={summary} /> : null}
  </details>;
}

const MessageBody = memo(function MessageBody({
  message,
  locale,
  live = false,
  profile,
  thinkingOnly = false,
  contextSettled = true,
  retryCount,
  projectionTag,
  quoteApi,
  quoteEntryId,
  quoteScope,
  onQuote,
}: {
  message: AgentMessage;
  locale: Locale;
  live?: boolean;
  profile?: ProfileId;
  thinkingOnly?: boolean;
  contextSettled?: boolean;
  retryCount?: number;
  projectionTag?: string;
  quoteApi?: Pick<ComposerAssistApi, "quote">;
  quoteEntryId?: string;
  quoteScope?: string;
  onQuote?: (quote: TranscriptQuote) => boolean | void;
}) {
  const stopped = isStoppedMessage(message);
  const showStopped = stopped && !thinkingOnly;
  const isError = !stopped && (message.stopReason === "error" || Boolean(message.errorMessage));
  const projected = projectedMessageText(message, projectionTag, live);
  const sentQuotes = message.role === "user" ? splitQuotedPrompt(projected) : undefined;
  const failedActions = useContext(FailedTurnActions);
  const rawBody = sentQuotes ? sentQuotes.body : projected;
  const visibleBody = message.role === "user" ? collapsePlanPromptForDisplay(rawBody, locale) : rawBody;
  const rawError = message.errorMessage ? String(message.errorMessage) : "";
  const text = isError
    ? (!visibleBody.trim() || visibleBody.trim() === rawError.trim() ? friendlyModelError(rawError || visibleBody, locale) : visibleBody)
    : visibleBody;
  const quoteable = Boolean(!live && !isError && (message.role === "user" || message.role === "assistant") &&
    quoteApi && quoteEntryId && quoteScope && onQuote);
  const thinking = thinkingFromContent(message.content);
  const isUser = message.role === "user";
  const [thinkingOpen, setThinkingOpen] = useTranscriptDisclosure("reasoning", true);
  const reasoningLabel = locale === "zh" ? "完整思考过程" : "Full reasoning";
  const disposition = !isUser
    ? reasoningDispositionForMessage(message.content, profile, !live && contextSettled)
    : null;

  if (!showStopped && ((!text && !sentQuotes) || thinkingOnly) && !thinking) return null;
  const controls = sessionControlsCopy(locale);

  return (
    <article className={`message-card ${isUser ? "user-message" : "assistant-message"} ${isError ? "error-message" : ""} ${live ? "live" : ""} ${thinkingOnly ? "thinking-only-message" : ""}${stopped ? " stopped-message" : ""}`}>
      <div className="message-content">
        {!isUser && thinking ? (
          <div className="reasoning-section">
            <button type="button" className="thinking-toggle" aria-expanded={thinkingOpen} onClick={() => setThinkingOpen(!thinkingOpen)}>
              <BrainCircuit size={14} />
              <strong>{reasoningLabel}</strong>
              <span className={live ? "reasoning-live-badge" : "reasoning-complete-badge"}>
                {live ? (locale === "zh" ? "实时" : "Live") : (locale === "zh" ? "已完成" : "Complete")}
              </span>
              {!thinkingOpen ? <span className={`reasoning-stream-size${live ? " live" : ""}`}>
                {live ? controls.reasoningLive(formatCharacterCount(thinking.length, locale)) : controls.reasoningSize(formatCharacterCount(thinking.length, locale))}
              </span> : null}
              <ChevronRight className={thinkingOpen ? "rotated" : ""} size={13} />
            </button>
            {thinkingOpen ? (
              <div className={`reasoning-context-visual ${disposition ? `has-${disposition.kind}` : ""}`}>
                <TranscriptReasoningViewport label={reasoningLabel} className="thinking-content" live={live}>
                  {thinking}
                </TranscriptReasoningViewport>
                {disposition ? (
                  <>
                    <svg className="reasoning-brace" viewBox="0 0 28 100" preserveAspectRatio="none" aria-hidden="true">
                      <path d="M2 1 C17 1 15 18 15 31 C15 42 20 48 26 50 C20 52 15 58 15 69 C15 82 17 99 2 99" />
                    </svg>
                    <div className={`reasoning-disposition disposition-${disposition.kind}`}>
                      <strong>
                        {disposition.kind === "compressed"
                          ? (locale === "zh" ? "已压缩" : "Compressed")
                          : (locale === "zh" ? "已删除" : "Deleted")}
                      </strong>
                      {disposition.kind === "compressed" ? (
                        <div>
                          <span>{locale === "zh" ? "模型后续实际看到" : "What the model sees next"}</span>
                          {disposition.digests.map((digest, index) => <pre key={`${index}-${digest.slice(0, 20)}`}>{digest}</pre>)}
                        </div>
                      ) : (
                        <p>{locale === "zh" ? "后续上下文不再带入这段思考" : "Left out of future context"}</p>
                      )}
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {!thinkingOnly && text ? quoteable && quoteApi && quoteEntryId && quoteScope && onQuote
          ? <Suspense fallback={<TranscriptMarkdown source={text} />}><WorkbenchTranscriptQuote api={quoteApi} entryId={quoteEntryId} scopeKey={quoteScope} locale={locale} onQuote={onQuote}>
            <TranscriptMarkdown source={text} />
          </WorkbenchTranscriptQuote></Suspense>
          : <TranscriptMarkdown source={text} streaming={live && !isUser} /> : null}
        {!thinkingOnly && sentQuotes ? <Suspense fallback={null}><WorkbenchSentQuotes quotes={sentQuotes.quotes} locale={locale} /></Suspense> : null}
        {isError && !live ? <div className="wb-failed-turn" role="group" aria-label={locale === "zh" ? "这一轮没有完成" : "This turn did not finish"}>
          {retryCount && retryCount > 1 ? <span className="wb-error-retry-count"
            aria-label={locale === "zh" ? `已连续重试 ${retryCount} 次` : `Retried ${retryCount} times`}>×{retryCount}</span> : null}
          {failedActions?.retry ? <button type="button" className="wb-btn" onClick={failedActions.retry}>{locale === "zh" ? "重试" : "Retry"}</button> : null}
          {failedActions?.changeModel ? <button type="button" className="wb-btn" onClick={failedActions.changeModel}>{locale === "zh" ? "换个模型重试" : "Retry with another model"}</button> : null}
          {message.errorMessage ? <details><summary className="wb-btn">{locale === "zh" ? "详情" : "Details"}</summary><pre>{String(message.errorMessage)}</pre></details> : null}
        </div> : null}
        {showStopped ? <p className="wb-stopped-note" role="status"><strong>{controls.stoppedBadge}</strong>{controls.stopped}</p> : null}
      </div>
    </article>
  );
});

const NO_LIVE_SUBSCRIPTION = () => () => undefined;
const NO_LIVE_SNAPSHOT = () => null;
/**
 * A transcript message. While live it re-renders once per published stream frame without re-rendering
 * the shell; live and final use the same component so the settled Markdown DOM survives the promotion.
 */
const TranscriptMessage = memo(function TranscriptMessage({ store, message, live = false, ...props }:
  ComponentProps<typeof MessageBody> & { store?: LiveMessageStore }) {
  const streamed = useSyncExternalStore(live && store ? store.subscribe : NO_LIVE_SUBSCRIPTION, live && store ? store.getSnapshot : NO_LIVE_SNAPSHOT);
  const shown = live && store ? streamed : message;
  return shown ? <MessageBody {...props} message={shown} live={live} /> : null;
});

export default function App() {
  // r4-settings: theme, locale, fonts, sizes, density and the keymap come from the preferences store (src/settings/).
  const pluginSnapshot = usePluginSnapshot();
  const { preferences, theme, locale, appearance, pluginTheme } = useShellPreferences(pluginSnapshot.themes);
  const prefs = preferences;
  const setTheme = setShellTheme;
  const setLocale = setShellLocale;
  const shortcuts = useEffectiveShortcuts();
  const zoomLevel = preferences["appearance.zoom"];
  useEffect(() => { window.beichen.setZoomLevel?.(zoomLevel); }, [zoomLevel]);
  // r3-safety: Pi event handlers are registered once; they read the current language here.
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(null);
  const [config, setConfig] = useState<WindowConfig | null>(null);
  const [workbenchLayout, updateWorkbenchLayout] = useWorkbenchLayout(config?.cwd ?? "");
  const [workbenchView, setWorkbenchView] = useState<WorkbenchView>("code");
  const [workflowIntent, setWorkflowIntent] = useState<{ scope: string; request: WorkflowCommand & { requestId: string } }>();
  const [workflowFocus, setWorkflowFocus] = useState<{ scope: string; request: { id: string; requestId: string } }>();
  const [codeReviewIntent, setCodeReviewIntent] = useState<{ scope: string; request: CodeReviewPanelIntent }>();
  const [workflowPlans, setWorkflowPlans] = useState<{ scope: string; items: ArtifactMetadata<"plan">[] }>();
  const [ecosystemReadyScope, setEcosystemReadyScope] = useState<string>();
  const [documentReadyScope, setDocumentReadyScope] = useState<string>();
  const [operatorReadyScope, setOperatorReadyScope] = useState<string>();
  const [documentTarget, setDocumentTarget] = useState<{ scope: string; source?: { path: string }; attachment?: { file: File } }>();
  const [maxPane, setMaxPane] = useState<WorkbenchPane | null>(null);
  const [workbenchTree, setWorkbenchTree] = useState<WorkbenchSessionTree | null>(null);
  const [workbenchRevision, setWorkbenchRevision] = useState(0);
  const [sourceRequest, setSourceRequest] = useState<WorkspaceSourceRequest>();
  const [indexBranch, setIndexBranch] = useState<{ scope: string; hit: Extract<IndexHit, { kind: "branch" }> }>();
  const [sideChatContext, setSideChatContext] = useState<{ scope: string; question?: string }>();
  const [terminalFocusRequest, setTerminalFocusRequest] = useState(0);
  const openedStartupReview = useRef(false);
  const [workbenchArchived, setWorkbenchArchived] = useState(false);
  const [workbenchSessionEditor, setWorkbenchSessionEditor] = useState<WorkbenchSession | null>(null);
  const [workbenchFork, setWorkbenchFork] = useState<{ entryId: string; clearInput: boolean | string } | null>(null);
  const [managedDialogOpen, setManagedDialogOpen] = useState(false);
  const [rewinding, setRewinding] = useState(false);
  const [permissions, setPermissions] = useState<{ scope: string; status: WorkbenchPermissionStatus } | null>(null);
  const [managedSessionScope, setManagedSessionScope] = useState("");
  const [commandCenterOpen, setCommandCenterOpen] = useState(false);
  const [shortcutSheetOpen, setShortcutSheetOpen] = useState(false); // r3-ux: Ctrl+/ cheat sheet
  const [commandQuery, setCommandQuery] = useState("");
  const [profiles, setProfiles] = useState<PerformanceProfile[]>([]);
  const [customApis, setCustomApis] = useState<CustomApiInfo[]>([]);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [toolRuns, setToolRuns] = useState<ToolRun[]>([]);
  // ---- r3-ux streaming render pipeline (src/streaming) ----
  // The live message lives in an external store published per animation frame; the shell only sees its
  // shape (started, has reasoning, ended). Tool partial results are coalesced to one update per 100 ms.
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
  // ---- end streaming render pipeline ----
  const [commands, setCommands] = useState<PiCommandInfo[]>([]);
  const pluginCommandsRef = useRef<{ commands: readonly PluginCommandContribution[]; reserved: string[] }>({ commands: [], reserved: [] });
  const [pluginRuntime, setPluginRuntime] = useState<typeof import("./plugins/pluginRuntime") | null>(null);
  const pluginRuntimeRef = useRef<typeof import("./plugins/pluginRuntime") | null>(null);
  pluginRuntimeRef.current = pluginRuntime;
  useEffect(() => { void import("./plugins/pluginRuntime").then(setPluginRuntime, () => undefined); }, []);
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
  // Session controls: queued steering, message menu, history jump and compaction estimate.
  const [steeringQueue, setSteeringQueue] = useState<SteeringQueue>(EMPTY_STEERING_QUEUE);
  const [messageMenu, setMessageMenu] = useState<MessageMenuRequest | null>(null);
  const [historyJump, setHistoryJump] = useState<{ sessionId: string; entryId: string } | null>(null);
  const [historyHighlight, setHistoryHighlight] = useState<string | null>(null);
  const [compactionEstimate, setCompactionEstimate] = useState<number | null>(null);
  const [switching, setSwitching] = useState(false);
  const [routeRestoring, setRouteRestoring] = useState(false);
  const [composerDraft, setComposerDraft] = useState<WorkbenchMentionDraft>({ text: "", references: [] });
  const input = composerDraft.text;
  const indexScopeRef = useRef("");
  const setInput = useCallback((next: string | ((input: string) => string)) => {
    setComposerDraft((current) => reconcileReferences(current, typeof next === "function" ? next(current.text) : next, indexScopeRef.current));
  }, []);
  // Unsent composer text survives a renderer reload or crash in this window (P0 crash recovery).
  useDraftRecovery(input, setInput, Boolean(config && bootstrap));
  useDeferredUiPrefetch(Boolean(config && bootstrap));
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [universalAttachments, setUniversalAttachments] = useState<UniversalAttachment[]>([]);
  const universalAttachmentsRef = useRef<UniversalAttachment[]>([]);
  const replaceUniversalAttachments = useCallback((next: UniversalAttachment[]) => {
    universalAttachmentsRef.current = next;
    setUniversalAttachments(next);
  }, []);
  const appendUniversalAttachments = useCallback((items: UniversalAttachment[]) => {
    if (!items.length) return;
    const seen = new Set(universalAttachmentsRef.current.map((item) => item.id));
    const merged = [...universalAttachmentsRef.current, ...items.filter((item) => !seen.has(item.id))];
    replaceUniversalAttachments(merged);
  }, [replaceUniversalAttachments]);
  const changePermissionModeRef = useRef<(mode: WorkbenchPermissionMode) => Promise<void>>(async () => undefined);
  const [pendingAttachmentCount, setPendingAttachmentCount] = useState(0);
  const [backendStatus, setBackendStatus] = useState<{ state: string; message?: string }>({ state: "starting" });
  const [toast, setToast] = useState<string | null>(null);
  const [sessionSearch, setSessionSearch] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [firstRunOpen, setFirstRunOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState("general");
  const [authMode, setAuthMode] = useState<"api" | "subscription">("subscription");
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [selectedProvider, setSelectedProvider] = useState("");
  const [pickedAuthModes, setPickedAuthModes] = useState<Record<"api" | "subscription", boolean>>({ api: false, subscription: false });
  const providerPicked = pickedAuthModes[authMode];
  const [providerModels, setProviderModels] = useState<ModelInfo[]>([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [authPrompt, setAuthPrompt] = useState<AuthPromptRequest | null>(null);
  const [extensionDialog, setExtensionDialog] = useState<ExtensionDialog | null>(null);
  const [securityNoticeAccepted, setSecurityNoticeAccepted] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const transcriptViewport = useRef<TranscriptViewportHandle>(null);
  const transcriptScopeRef = useRef("");
  const transcriptJumpFrame = useRef(0);
  const transcriptPositions = useRef(new Map<string, TranscriptMemory>());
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

  const command = useCallback(<T,>(payload: Record<string, unknown>) => window.beichen.command(payload) as Promise<T>, []);
  const replaceAttachments = useCallback((next: Attachment[]) => {
    attachmentsRef.current = next;
    setAttachments(next);
  }, []);
  // The copy table loads in parallel with the bootstrap call; the boot screen covers the gap.
  const [ui, setUi] = useState<import("./app/appCopy").UICopy | null>(null);
  useEffect(() => { void import("./app/appCopy").then((module) => setUi(module.UI)); }, []);
  const t = useCallback<Translate>((key) => ui?.[locale][key] ?? "", [locale, ui]);
  const workbench = config?.surface === "codex";
  const fullCode = workbench && config?.routeTier === "full";
  const workspaceIndex = fullCode ? window.beichen.workspaceIndex : undefined;
  const memoryApi = workbench ? window.beichen.memory : undefined;
  const workbenchRules = fullCode && sessionStats?.sessionId ? window.beichen.rules : undefined;
  const worktreeArchiveApi = fullCode && sessionStats?.sessionId ? window.beichen.worktreeArchives : undefined;
  const rulesTitle = locale === "zh" ? "规则" : "Instructions";
  const archiveTitle = locale === "zh" ? "工作树归档" : "Worktree archives";
  const rulesScope = JSON.stringify([config?.cwd, sessionStats?.sessionId, config?.provider, config?.modelId,
    config?.contextPolicy, config?.contextTargetTokens, config?.permissionMode]);
  const indexScope = JSON.stringify([config?.surface, config?.routeTier, config?.cwd, sessionStats?.sessionId]);
  // ---- r3-ux composer: Up/Down prompt history per workspace, undo notices ----
  const promptHistory = usePromptHistory(bootstrap?.platform === "win32" ? (config?.cwd ?? "").toLowerCase() : config?.cwd ?? "", setInput);
  const undoNotice = useUndoNotice();
  const composerText = composerCopy(locale);
  const streamingNow = useRef(false);
  streamingNow.current = isStreaming;
  // ---- end composer ----
  // r3-ux: Session Details telemetry (W08) from Pi's session statistics and the transcript.
  const detailsTelemetry = useMemo(() => sessionTelemetry(messages, sessionStats), [messages, sessionStats]);
  indexScopeRef.current = indexScope;
  const candidateEcosystem = fullCode ? window.beichen.ecosystem : undefined;
  const ecosystemApi = candidateEcosystem && ecosystemReadyScope === indexScope ? candidateEcosystem : undefined;
  const ecosystem = { title: surfaceLabels(locale).ecosystem };
  const candidateOperator = fullCode && sessionStats?.sessionId ? window.beichen.operator : undefined;
  const operatorApi = candidateOperator && operatorReadyScope === indexScope ? candidateOperator : undefined;
  const operatorLabel = locale === "zh" ? "问答与任务" : "Questions and tasks";
  const gitPublishApi = fullCode && sessionStats?.sessionId ? window.beichen.gitPublish : undefined;
  const gitPublishLabel = locale === "zh" ? "Git 发布" : "Git publication";
  const candidateDocuments = fullCode ? window.beichen.documents : undefined;
  const documentsApi = candidateDocuments && documentReadyScope === indexScope ? candidateDocuments : undefined;
  const nextDocument = documentTarget?.scope === indexScope ? documentTarget : undefined;
  const documentTitle = locale === "zh" ? "文档预览" : "Document preview";
  useEffect(() => {
    if (!candidateEcosystem) return;
    let active = true;
    void candidateEcosystem.available().then((ready) => {
      if (active) setEcosystemReadyScope(ready ? indexScope : undefined);
    }, () => { if (active) setEcosystemReadyScope(undefined); });
    return () => { active = false; };
  }, [candidateEcosystem, indexScope, switching]);
  useEffect(() => {
    if (!candidateOperator) return;
    let active = true;
    void candidateOperator.available().then((ready) => {
      if (active) setOperatorReadyScope(ready ? indexScope : undefined);
    }, () => { if (active) setOperatorReadyScope(undefined); });
    return () => { active = false; };
  }, [candidateOperator, indexScope, switching]);
  useEffect(() => {
    if (!candidateDocuments) return;
    let active = true;
    void candidateDocuments.available().then((ready) => {
      if (active) setDocumentReadyScope(ready ? indexScope : undefined);
    }, () => { if (active) setDocumentReadyScope(undefined); });
    return () => { active = false; };
  }, [candidateDocuments, indexScope, switching]);
  useEffect(() => {
    setComposerDraft((current) => current.references.every((reference) => reference.scopeKey === indexScope) ? current :
      { ...current, references: [] });
    setIndexBranch((current) => current?.scope === indexScope ? current : undefined);
    setDocumentTarget((current) => current?.scope === indexScope ? current : undefined);
    const actual = attachmentsRef.current.filter((item) => item.kind === "image" || item.scope === indexScope);
    if (actual.length !== attachmentsRef.current.length) replaceAttachments(actual);
  }, [indexScope, replaceAttachments]);
  const mentions = useWorkbenchMentions({ scopeKey: indexScope, draft: composerDraft, textareaRef: composerRef,
    search: workspaceIndex?.search ?? emptyIndexSearch, onDraftChange: setComposerDraft,
    disabled: !workspaceIndex || !sessionStats?.sessionId || switching || stopping || rewinding || routeRestoring });
  const permissionScope = JSON.stringify([config?.cwd, sessionStats?.sessionId, config?.permissionMode]);
  const permissionStatus = fullCode && permissions?.scope === permissionScope ? permissions.status : null;
  const canCreateManaged = fullCode && Boolean(window.beichen.createManagedWorkbenchSession) && managedSessionScope === config?.cwd;
  const lifecycleApi = canCreateManaged ? window.beichen.workspaceLifecycle : undefined;
  const wb = workbenchText(locale);
  const shell = shellCopy(locale);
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
  const webSettingsLabel = locale === "zh" ? "Web 来源" : "Web evidence";
  const artifactsAvailable = fullCode && Boolean(window.beichen.listWorkbenchArtifacts && window.beichen.readWorkbenchArtifact);
  const sideChatApi = fullCode ? window.beichen.sideChat : undefined;
  const terminalApi = fullCode ? window.beichen.terminal : undefined;
  const terminalLabel = locale === "zh" ? "终端" : "Terminal";
  // --- project-env: effective run context, project references and outside-file approvals ---
  const runContextApi = fullCode && sessionStats?.sessionId ? window.beichen.runContext : undefined;
  const outsideApprovalApi = fullCode && sessionStats?.sessionId ? window.beichen.outsideApprovals : undefined;
  const projectEnvRevision = JSON.stringify([config?.permissionMode, config?.provider, config?.modelId, config?.profile, thinkingLevel,
    workbenchRevision, isStreaming, toolRuns.length, backendStatus.state]);
  const runContext = useRunContext(runContextApi, indexScope, projectEnvRevision);
  const projectRefs = useProjectReferences(indexScope);
  const projectEnvLabel = paneTitles[locale].projectEnvironment;
  // --- end project-env ---
  const sideScope = JSON.stringify([config?.cwd, sessionStats?.sessionId, config?.provider, config?.modelId, config?.thinkingLevel]);
  const sideScopeRef = useRef(sideScope);
  sideScopeRef.current = sideScope;
  const pendingSideAskRef = useRef<{ scope: string; question: string } | undefined>(undefined);
  const sideChatOpen = Boolean(sideChatApi && sideChatContext?.scope === sideScope);
  const side = { title: paneTitles[locale].sideChat, open: paneTitles[locale].sideChatOpen };
  useEffect(() => {
    setSideChatContext((current) => current?.scope === sideScope ? current : undefined);
    if (pendingSideAskRef.current?.scope !== sideScope) pendingSideAskRef.current = undefined;
  }, [sideScope]);
  const sideChatPaneApi = useMemo(() => {
    if (!sideChatApi) return undefined;
    return {
      ...sideChatApi,
      open: async () => {
        const opened = await sideChatApi.open();
        const pending = pendingSideAskRef.current;
        if (pending && pending.scope === sideScopeRef.current && opened.state === "ready") {
          pendingSideAskRef.current = undefined;
          try {
            return await sideChatApi.ask({ id: opened.id, text: pending.question });
          } catch {
            setSideChatContext((current) => current?.scope === pending.scope ? { scope: current.scope, question: pending.question } : current);
            return opened;
          }
        }
        return opened;
      },
    };
  }, [sideChatApi]);
  // ---- Skill library and composer assist (E22/E23/W16/W19) ----
  const skillLibraryApi = fullCode && sessionStats?.sessionId ? window.beichen.skills : undefined;
  const skillsTitle = locale === "zh" ? "技能" : "Skills";
  const composerAssistApi = fullCode && sessionStats?.sessionId ? window.beichen.composerAssist : undefined;
  const composerAssistView = useComposerAssistView(composerAssistApi, indexScope);
  const [quoteDraft, setQuoteDraft] = useState<{ scope: string; quotes: TranscriptQuote[] }>();
  const quoteDraftRef = useRef<{ scope: string; quotes: TranscriptQuote[] }>(undefined);
  const replaceQuoteDraft = useCallback((next: { scope: string; quotes: TranscriptQuote[] } | undefined) => {
    quoteDraftRef.current = next;
    setQuoteDraft(next);
  }, []);
  const pendingQuotes = quoteDraft?.scope === indexScope ? quoteDraft.quotes : NO_TRANSCRIPT_QUOTES;
  useEffect(() => {
    if (quoteDraftRef.current && quoteDraftRef.current.scope !== indexScope) replaceQuoteDraft(undefined);
  }, [indexScope, replaceQuoteDraft]);
  const addTranscriptQuote = useCallback((quote: TranscriptQuote) => {
    const scope = indexScopeRef.current;
    const current = quoteDraftRef.current?.scope === scope ? quoteDraftRef.current.quotes : [];
    if (current.some((item) => item.entryId === quote.entryId && item.offset === quote.offset && item.text === quote.text)) return true;
    const bytes = [...current, quote].reduce((total, item) => total + new TextEncoder().encode(item.text).length, 0);
    if (current.length >= MAX_TRANSCRIPT_QUOTES || bytes > MAX_TRANSCRIPT_QUOTE_BYTES) {
      setToast(locale === "zh" ? `每条消息最多引用 ${MAX_TRANSCRIPT_QUOTES} 段、共 16 KB 文字。` :
        `Each message can carry up to ${MAX_TRANSCRIPT_QUOTES} quotes and 16 KB of text.`);
      return false;
    }
    replaceQuoteDraft({ scope, quotes: [...current, quote] });
    window.requestAnimationFrame(() => composerRef.current?.focus());
    return true;
  }, [locale, replaceQuoteDraft]);
  const removeTranscriptQuote = useCallback((quote: TranscriptQuote) => {
    const draft = quoteDraftRef.current;
    if (!draft) return;
    const quotes = draft.quotes.filter((item) => item !== quote);
    replaceQuoteDraft(quotes.length ? { ...draft, quotes } : undefined);
    composerRef.current?.focus();
  }, [replaceQuoteDraft]);
  const composerComposingRef = useRef(false);
  const composerSuggestion = useComposerSuggestion({
    suggestion: composerAssistView?.suggestion, scopeKey: indexScope, draft: input,
    blocked: switching || isStreaming || isCompacting || routeRestoring || rewinding || stopping || Boolean(extensionDialog),
    onAdopt: (text) => {
      // Adoption only fills the draft; sending stays an explicit user action.
      setInput(text);
      window.requestAnimationFrame(() => {
        const field = composerRef.current;
        if (field) field.setSelectionRange(field.value.length, field.value.length);
      });
    },
  });
  // ---- End skill library and composer assist ----
  const review = reviewLabels(locale);
  const rewind = { title: paneTitles[locale].rewind, summaryLabel: paneTitles[locale].branchSummary };
  const controls = sessionControlsCopy(locale);
  useEffect(() => {
    setSteeringQueue(EMPTY_STEERING_QUEUE);
    setCompactionEstimate(null);
    setMessageMenu(null);
  }, [sessionStats?.sessionId]);
  const browser = { title: paneTitles[locale].browser, verificationTitle: paneTitles[locale].browserVerification };
  const artifacts = { title: paneTitles[locale].artifacts };
  const codeReviewTitle = locale === "zh" ? "代码审查" : "Code review";
  const showRewind = useCallback(() => {
    setWorkbenchView("code");
    setMaxPane(null);
    updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, "rewind"));
  }, [updateWorkbenchLayout]);
  const showSideChat = useCallback((question?: string, autoSubmit = false) => {
    if (!sideChatApi) return;
    const trimmed = question?.trim();
    if (trimmed && autoSubmit) {
      if (sideChatOpen) {
        void sideChatApi.status().then((status) => {
          if (status?.state === "ready") {
            return sideChatApi.ask({ id: status.id, text: trimmed }).catch(() => {
              setSideChatContext((current) => current?.scope === sideScope ? { scope: sideScope, question: trimmed } : current);
            });
          }
          setSideChatContext({ scope: sideScope, question: trimmed });
          return undefined;
        }, () => {
          setSideChatContext({ scope: sideScope, question: trimmed });
        });
      } else {
        pendingSideAskRef.current = { scope: sideScope, question: trimmed };
        setSideChatContext({ scope: sideScope });
      }
    } else {
      pendingSideAskRef.current = undefined;
      setSideChatContext((previous) => previous?.scope === sideScope && !trimmed ? previous : { scope: sideScope, question: trimmed });
    }
    setWorkbenchView("code");
    setMaxPane(null);
    updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, "side-chat"));
  }, [sideChatApi, sideChatOpen, sideScope, updateWorkbenchLayout]);
  const dismissSideChat = () => {
    pendingSideAskRef.current = undefined;
    setSideChatContext(undefined);
    updateWorkbenchLayout((layout) => layout.inspector === "side-chat" ? setWorkbenchInspector(layout, "details") : layout);
  };
  const missionVisible = workbench && missionAvailable && workbenchView === "mission";
  const automationVisible = Boolean(automationApi && workbenchView === "automation");
  const workflowVisible = Boolean(workflowApi && workbenchView === "workflow");
  const customizeVisible = workbenchView === "customize";
  const [customizeTab, setCustomizeTab] = useState<CustomizeTab>("plugins");
  const lastAgentsTab = useRef<"mission" | "workflow" | "automation">("mission");
  const lastNonCustomizeView = useRef<WorkbenchView>("code");
  const secondaryViewVisible = missionVisible || automationVisible || workflowVisible || customizeVisible;
  // Settings, Agents and Customize are pages, not sessions: the title bar shows the page name and no session chrome.
  const pageChrome = secondaryViewVisible || settingsOpen;
  // Tasks feed Mission Control and the sidebar's per-session status, so they load whenever the workbench shows.
  const taskData = useWorkbenchTasks(workbench);
  // A session started in any window joins every sidebar as soon as its first task is listed.
  const taskSessions = useMemo(() => [...new Set(taskData.tasks.flatMap((task) => task.sessionId ? [task.sessionId] : []))].sort().join(","),
    [taskData.tasks]);
  const navigationData = useWorkbenchSessions(workbench, sessions, sessionSearch, workbenchArchived, `${workbenchRevision}:${taskSessions}`);
  const sessionTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const session of sessions) if (session.id && session.title?.trim()) map.set(session.id, session.title.trim());
    for (const session of navigationData.sessions) if (session.id && session.title?.trim()) map.set(session.id, session.title.trim());
    return map;
  }, [navigationData.sessions, sessions]);
  // ---- Session attention (O05/O06): status glyphs, needs-attention list, Ctrl+Alt+A and Shift+Esc ----
  const sessionAttention = useSessionAttention({
    tasks: taskData.tasks,
    loaded: taskData.loaded,
    currentSessionId: sessionStats?.sessionId,
    activeBusy: isStreaming,
    titlesBySession: sessionTitleMap,
  });
  const attentionText = attentionCopy(locale);
  // ---- end session attention ----
  const commandSessions = useWorkbenchSessions(workbench && commandCenterOpen, sessions, commandQuery, false, workbenchRevision);
  const primaryKey = bootstrap?.platform === "darwin" ? "⌘" : "Ctrl";

  useEffect(() => {
    if (workbenchView !== "workflow") setWorkflowIntent(undefined);
  }, [workbenchView]);
  useEffect(() => {
    if (workbenchView !== "workflow") setWorkflowFocus(undefined);
  }, [workbenchView]);

  useEffect(() => {
    const list = window.beichen.listWorkbenchArtifacts;
    if (!workflowVisible || !list) return;
    let active = true;
    let generation = 0;
    const refresh = () => {
      if (!active) return;
      const issued = ++generation;
      void list().then((items) => {
        if (active && generation === issued) setWorkflowPlans({ scope: indexScope,
          items: items.filter((item): item is ArtifactMetadata<"plan"> => item.kind === "plan") });
      }, () => { if (active && generation === issued) setWorkflowPlans(undefined); });
    };
    refresh();
    const remove = window.beichen.onWorkbenchArtifactsChanged?.(refresh);
    return () => { active = false; remove?.(); };
  }, [indexScope, workflowVisible]);

  useEffect(() => {
    const inspect = window.beichen.getWorkbenchPermissions;
    if (!fullCode || !inspect) return;
    let current = true;
    const load = () => void inspect().then((status) => { if (current) setPermissions({ scope: permissionScope, status }); },
      () => { if (current) setPermissions(null); });
    load();
    // r2-safety: the Bypass unlock in Settings → Safety changes which modes the picker offers.
    const stopSafety = window.beichen.safety?.onChanged(load);
    return () => { current = false; stopSafety?.(); };
  }, [fullCode, permissionScope, workbenchRevision]);

  useEffect(() => {
    const inspect = window.beichen.getWorkbenchCapabilities;
    const cwd = config?.cwd;
    if (!fullCode || !cwd || !inspect || !window.beichen.createManagedWorkbenchSession) return;
    let current = true;
    void inspect().then((capability) => { if (current) setManagedSessionScope(capability.worktreeFork ? cwd : ""); },
      () => { if (current) setManagedSessionScope(""); });
    return () => { current = false; };
  }, [config?.cwd, fullCode, workbenchRevision]);

  const readWorkbenchTree = useCallback(() => {
    if (configRef.current?.surface !== "codex") return Promise.resolve(null);
    return window.beichen.getWorkbenchSessionNodes?.().catch(() => null) ?? Promise.resolve(null);
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }, [locale]);

  const activeProfile = useMemo(
    () => profiles.find((profile) => profile.id === config?.profile) || profiles[0],
    [profiles, config?.profile],
  );

  const activeModel = useMemo(
    () => engineModels.find((model) => model.provider === config?.provider && model.id === config?.modelId),
    [engineModels, config?.provider, config?.modelId],
  );

  const thinkingOptions = useMemo(() => {
    const levels = thinkingLevel && thinkingLevel !== "—"
      ? [...availableThinkingLevels, thinkingLevel]
      : availableThinkingLevels;
    return sortThinkingLevels(levels.length ? levels : ["off"]);
  }, [availableThinkingLevels, thinkingLevel]);

  const historicalUsage = useMemo(() =>
    [...messages].reverse().find((message) => message.role === "assistant" && message.usage)?.usage, [messages]);
  const latestUsage = (liveShape ? liveUsage : undefined) ?? historicalUsage;

  const filteredSessions = useMemo(() => {
    const query = sessionSearch.trim().toLowerCase();
    return query
      ? sessions.filter((session) => `${session.title} ${session.cwd}`.toLowerCase().includes(query))
      : sessions;
  }, [sessions, sessionSearch]);

  const loadProviders = useCallback(async () => {
    const next = await window.beichen.listProviders();
    setProviders(next);
    const current = configRef.current?.provider;
    const subscriptionDefault = next.find((provider) => provider.id === "openai-codex") || next.find((provider) => provider.oauth?.isSubscription);
    const apiDefault = next.find((provider) => provider.id === current) || next.find((provider) => provider.apiKey);
    setSelectedProvider((value) => value || (authMode === "subscription" ? subscriptionDefault?.id : apiDefault?.id) || "");
  }, [authMode]);

  const loadEngineState = useCallback(async () => {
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

    const availableModels = (modelData?.models || []).map((model: any) => ({
      id: model.id,
      provider: model.provider,
      name: model.name || model.id,
      reasoning: Boolean(model.reasoning),
      input: model.input || [],
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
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
      const merged = {
        ...currentConfig,
        provider: stateData.model.provider,
        modelId: stateData.model.id,
        thinkingLevel: stateData?.thinkingLevel || "off",
      };
      configRef.current = merged;
      setConfig(merged);
    }
  }, [command, readWorkbenchTree]);

  const refreshAfterRun = useCallback(async () => {
    try {
      const [messageData, statsData, nextSessions, tree] = await Promise.all([
        command<any>({ type: "get_messages" }),
        command<any>({ type: "get_session_stats" }),
        window.beichen.listSessions(),
        readWorkbenchTree(),
      ]);
      setMessages(messageData?.messages || []);
      setContextPercent(statsData?.contextUsage?.percent ?? null);
      setContextTokens(statsData?.contextUsage?.tokens ?? null);
      setContextWindow(statsData?.contextUsage?.contextWindow ?? null);
      setSessionStats(statsData || null);
      setSessions(nextSessions);
      setWorkbenchTree(tree);
      setWorkbenchRevision((value) => value + 1);
      resetLiveOutput();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "刷新会话失败");
    }
  }, [command, readWorkbenchTree, resetLiveOutput]);

  useEffect(() => {
    const settleRunMetrics = () => {
      if (runMetricsRef.current.startedAt > 0) {
        const elapsed = Math.max(0.25, (performance.now() - runMetricsRef.current.startedAt) / 1000);
        const count = runMetricsRef.current.actualTokens || runMetricsRef.current.estimatedTokens;
        const rate = count / elapsed;
        setTokenRate(rate);
        setRunTokens(count);
        setRunElapsed(elapsed);
        setRateHistory((history) => [...history.slice(-39), rate]);
      }
      setIsStreaming(false);
      setSteeringQueue(EMPTY_STEERING_QUEUE);
      liveStore.clear();
      toolUpdates.cancel();
    };
    const isErrorAssistant = (message: any) =>
      message?.role === "assistant" && (message.stopReason === "error" || Boolean(message.errorMessage));
    const offPi = window.beichen.onPiEvent((payload) => {
      const event = payload as any;
      switch (event.type) {
        case "agent_start":
          runSettledRef.current = false;
          runMetricsRef.current = { startedAt: performance.now(), estimatedTokens: 0, actualTokens: 0 };
          recordTurnStart({ at: runMetricsRef.current.startedAt });
          setTokenRate(0);
          setRunTokens(0);
          setRunElapsed(0);
          setRateHistory([0]);
          setUsageSource("estimated");
          setIsStreaming(true);
          resetLiveOutput();
          break;
        case "message_start":
          if (event.message?.role === "assistant") {
            liveStore.start({
              ...event.message,
              content: Array.isArray(event.message.content)
                ? event.message.content.map((block: ContentBlock) => ({ ...block }))
                : event.message.content || [],
            });
          } else if (event.message?.role === "user" && configRef.current?.surface === "codex") {
            setMessages((current) => {
              const localIndex = current.reduce((last, message, index) => message.local &&
                textFromContent(message.content) === textFromContent(event.message.content) ? index : last, -1);
              return localIndex === -1 ? [...current, event.message] :
                current.map((message, index) => index === localIndex ? event.message : message);
            });
          }
          break;
        case "message_update":
          liveStore.push(event.assistantMessageEvent, event.usage);
          if (
            typeof event.assistantMessageEvent?.delta === "string" &&
            (event.assistantMessageEvent.type === "text_delta" || event.assistantMessageEvent.type === "thinking_delta")
          ) {
            recordFirstToken();
            runMetricsRef.current.estimatedTokens += estimateTokenCount(event.assistantMessageEvent.delta);
          }
          break;
        case "message_end":
          if (event.message?.role === "assistant") {
            setMessages((current) => {
              const responseId = event.message.responseId;
              if (responseId && current.some((message) => message.responseId === responseId)) return current;
              return [...current, event.message];
            });
            // Batched with the message append: the live row and the final message swap in one render.
            liveStore.clear();
            if (isErrorAssistant(event.message)) {
              recordTurnSettled({ outputTokens: event.message?.usage?.output ?? runMetricsRef.current.actualTokens, usage: event.message?.usage, error: true });
              settleRunMetrics();
            } else if (event.message?.usage) {
              recordTurnSettled({ outputTokens: event.message.usage.output ?? runMetricsRef.current.actualTokens, usage: event.message.usage });
            }
          }
          if (typeof event.message?.usage?.output === "number") {
            runMetricsRef.current.actualTokens = accumulateReportedTokens(
              runMetricsRef.current.actualTokens,
              event.message.usage.output,
            );
            setUsageSource("reported");
          }
          break;
        case "turn_end":
          if (isErrorAssistant(event.message)) {
            settleRunMetrics();
          }
          break;
        case "tool_execution_start":
          setToolRuns((runs) => [
            ...runs.filter((run) => run.id !== event.toolCallId),
            { id: event.toolCallId, name: event.toolName, args: event.args, status: "running", startedAt: Date.now() },
          ]);
          break;
        case "tool_execution_update":
          toolUpdates.push(event.toolCallId, event.partialResult);
          break;
        case "tool_execution_end":
          toolUpdates.drop(event.toolCallId);
          setToolRuns((runs) =>
            runs.map((run) =>
              run.id === event.toolCallId
                ? { ...run, result: event.result, status: event.isError ? "error" : "done", endedAt: Date.now() }
                : run,
            ),
          );
          break;
        case "agent_end":
          {
            const lastAssistant = Array.isArray(event.messages)
              ? [...event.messages].reverse().find((message: any) => message?.role === "assistant")
              : undefined;
            if (isErrorAssistant(lastAssistant)) {
              setMessages((current) => {
                const responseId = lastAssistant.responseId;
                if (responseId && current.some((message) => message.responseId === responseId)) return current;
                const tail = current[current.length - 1];
                if (tail?.role === "assistant" && tail.stopReason === lastAssistant.stopReason && tail.errorMessage === lastAssistant.errorMessage) return current;
                return [...current, lastAssistant];
              });
            }
            settleRunMetrics();
            if (isErrorAssistant(lastAssistant) && !runSettledRef.current) {
              runSettledRef.current = true;
              settleRef.current();
            }
          }
          break;
        case "auto_retry_end":
          if (event.success === false) {
            settleRunMetrics();
            if (!runSettledRef.current) {
              runSettledRef.current = true;
              settleRef.current();
            }
          }
          break;
        case "agent_settled":
          recordTurnSettled({ outputTokens: runMetricsRef.current.actualTokens || runMetricsRef.current.estimatedTokens });
          settleRunMetrics();
          if (!runSettledRef.current) {
            runSettledRef.current = true;
            settleRef.current();
          }
          break;
        case "queue_update":
          setSteeringQueue(steeringQueueFromEvent(event));
          break;
        case "compaction_start":
          setIsCompacting(true);
          break;
        case "compaction_end":
          setIsCompacting(false);
          if (typeof event.result?.estimatedTokensAfter === "number") setCompactionEstimate(event.result.estimatedTokensAfter);
          break;
        case "extension_error":
          setToast(event.error || `扩展错误：${event.extensionPath || "unknown"}`);
          break;
        case "extension_ui_request":
          if (event.method === "notify") setToast(event.message || "插件通知");
          // r3-safety: a mode change decided an open approval card; close that card and say what happened.
          else if (event.method === "setStatus" && event.statusKey === "beichen.approval") {
            const settled = parseSettledApproval(event.statusText);
            if (settled) {
              setExtensionDialog((current) => current?.method === "confirm" && current.message?.includes(`审批 · Approval: ${settled.approvalId}`) ? null : current);
              // The approval dictionaries load on demand (they are not needed before the first card).
              void import("./permissionCopy").then(({ permissionCopy }) => {
                const copy = permissionCopy[localeRef.current];
                setToast(copy.settled[settled.decision](copy[settled.mode] ?? settled.mode));
              });
            }
          }
          else if (event.method === "set_editor_text") setInput(event.text || "");
          else if (event.method === "setTitle" && event.title) document.title = event.title;
          else if (["select", "confirm", "input", "editor"].includes(event.method)) {
            setExtensionDialog(event);
            if (event.method === "confirm" && configRef.current?.surface === "codex" && window.beichen.getWorkbenchPermissions) {
              setWorkbenchView("code");
              setMaxPane(null);
            }
          }
          break;
        default:
          break;
      }
    });
    const offContextReport = window.beichen.onContextReport(setContextReport);
    const offStatus = window.beichen.onBackendStatus((status) => {
      setBackendStatus(status);
      if (!isTerminalBackendStatus(status.state)) return;

      setIsStreaming(false);
      setIsCompacting(false);
      setSteeringQueue(EMPTY_STEERING_QUEUE);
      liveStore.clear();
      toolUpdates.cancel();
      setExtensionDialog(null);
      setToolRuns((runs) => runs.map((run) => run.status === "running"
        ? { ...run, status: "error", result: status.message || "Pi 引擎意外停止" }
        : run));
      if (configRef.current?.routeTier !== "full") restoreFullAfterLightRef.current = true;
      if (restoreFullAfterLightRef.current) void restoreRouteRef.current();
    });
    const offAuthPrompt = window.beichen.onAuthPrompt((request) => setAuthPrompt(request));
    const offAuthEvent = window.beichen.onAuthEvent((payload) => {
      const event = (payload as any).event;
      if (event?.type === "progress" || event?.type === "info") setToast(event.message);
      if (event?.type === "device_code") setToast(`设备代码：${event.userCode}`);
    });

    void (async () => {
      try {
        const data = await window.beichen.bootstrap();
        if (data.visualThemeOverride) setTheme(data.visualThemeOverride);
        if (data.localeOverride) setLocale(data.localeOverride);
        // r2-safety: say once that the window recovered and the session kept running.
        if (data.rendererRecovered) setToast((data.localeOverride ?? window.localStorage.getItem("beichen-locale-v1.1")) === "en"
          ? "The window stopped unexpectedly and was reloaded. The session kept running." : "窗口意外退出后已重新加载，会话一直在运行。");
        if (data.settingsTabOverride) {
          setSettingsTab(data.settingsTabOverride);
          setSettingsOpen(true);
        }
        setBootstrap(data);
        setConfig(data.config);
        configRef.current = data.config;
        setProfiles(data.profiles);
        setCustomApis(data.customApis || []);
        setSecurityNoticeAccepted(data.securityNoticeAccepted);
        if (data.firstRunPending) setFirstRunOpen(true);
        await loadEngineState();
        setSessions(await window.beichen.listSessions());
      } catch (error) {
        setToast(error instanceof Error ? error.message : "北辰 Pi 启动失败");
      }
    })();

    return () => {
      offPi();
      offContextReport();
      offStatus();
      offAuthPrompt();
      offAuthEvent();
    };
  }, [loadEngineState]);

  useEffect(() => {
    if (!isStreaming) return;
    const timer = window.setInterval(() => {
      const elapsed = Math.max(0.25, (performance.now() - runMetricsRef.current.startedAt) / 1000);
      const count = runMetricsRef.current.actualTokens || runMetricsRef.current.estimatedTokens;
      const rate = count / elapsed;
      setTokenRate(rate);
      setRunTokens(count);
      setRunElapsed(elapsed);
      setRateHistory((history) => [...history.slice(-39), rate]);
      // The token dashboard samples the live usage with the other run metrics, not per delta.
      setLiveUsage(liveStore.getShape() ? liveStore.getSnapshot()?.usage : undefined);
    }, 400);
    return () => window.clearInterval(timer);
  }, [isStreaming, liveStore]);

  // Toasts: 4 s, paused while the pointer or focus is on them (P1-29).
  const [toastHeld, setToastHeld] = useState(false);
  useEffect(() => {
    if (!toast || toastHeld) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast, toastHeld]);


  useEffect(() => {
    if (!settingsOpen) {
      setPickedAuthModes({ api: false, subscription: false });
      return;
    }
    if (settingsTab === "models" || providers.length === 0) {
      void loadProviders();
    }
  }, [settingsOpen, settingsTab, providers.length, loadProviders]);

  useEffect(() => {
    if (!providers.length) return;
    const eligible = providers.filter((provider) =>
      provider.ready || (authMode === "subscription" ? provider.oauth?.isSubscription : Boolean(provider.apiKey)),
    );
    if (!eligible.some((provider) => provider.id === selectedProvider)) {
      const preferred =
        eligible.find((provider) => provider.id === configRef.current?.provider) ||
        eligible.find((provider) => provider.ready) ||
        eligible.find((provider) => provider.id === "openai-codex") ||
        eligible[0];
      setSelectedProvider(preferred?.id || "");
    }
  }, [authMode, providers, selectedProvider]);

  useEffect(() => {
    if (!selectedProvider) {
      setProviderModels([]);
      setSelectedModel("");
      return;
    }
    void window.beichen.listModels(selectedProvider).then((models) => {
      setProviderModels(models);
      const current = configRef.current;
      setSelectedModel((value) => {
        if (value && models.some((model) => model.id === value)) return value;
        if (current?.provider === selectedProvider && current.modelId && models.some((model) => model.id === current.modelId)) return current.modelId;
        return models[0]?.id || "";
      });
    });
  }, [selectedProvider]);

  const restartWith = useCallback(async (
    patch: Partial<WindowConfig>,
    options: { background?: boolean } = {},
  ) => {
    if (!options.background) setSwitching(true);
    setIsStreaming(false);
    setIsCompacting(false);
    resetLiveOutput();
    setExtensionDialog(null);
    try {
      const next = await window.beichen.restartBackend(patch);
      configRef.current = next;
      setConfig(next);
      await loadEngineState();
      return true;
    } catch (error) {
      setToast(error instanceof Error ? error.message : "切换失败");
      return false;
    } finally {
      if (!options.background) setSwitching(false);
    }
  }, [loadEngineState, resetLiveOutput]);

  useEffect(() => {
    restoreRouteRef.current = () => {
      if (routeRestorePromiseRef.current) return routeRestorePromiseRef.current;
      if (!restoreFullAfterLightRef.current && configRef.current?.routeTier === "full") return Promise.resolve(true);

      restoreFullAfterLightRef.current = false;
      setRouteRestoring(true);
      const restorePromise = (async () => {
        const restored = await restartWith({ routeTier: "full" }, { background: true });
        const fullRouteActive = restored && configRef.current?.routeTier === "full";
        restoreFullAfterLightRef.current = !fullRouteActive;
        return fullRouteActive;
      })().finally(() => {
        routeRestorePromiseRef.current = null;
        setRouteRestoring(false);
      });
      routeRestorePromiseRef.current = restorePromise;
      return restorePromise;
    };
  }, [restartWith]);

  useEffect(() => {
    settleRef.current = () => {
      void (async () => {
        await refreshAfterRun();
        await restoreRouteRef.current();
      })();
    };
  }, [refreshAfterRun]);

  const applyProfile = useCallback((profile: ProfileId) => {
    if (configRef.current?.surface !== "codex" || configRef.current.profile === profile) return;
    void restartWith({ profile, routeTier: "full" });
  }, [restartWith]);

  const switchSurface = useCallback((surface: SurfaceMode, nextView: WorkbenchView = "code") => {
    if (nextView === "mission" || nextView === "workflow" || nextView === "automation") lastAgentsTab.current = nextView;
    if (nextView !== "customize") lastNonCustomizeView.current = nextView;
    setWorkbenchView(nextView);
    setMaxPane(null);
    if (switching || isStreaming || routeRestoring || configRef.current?.surface === surface) return;
    void restartWith(surfaceSwitchRestartPatch(surface));
  }, [isStreaming, restartWith, routeRestoring, switching]);

  useEffect(() => {
    const initial = bootstrap?.initialWorkbenchReview;
    if (initial === undefined || !config?.cwd || openedStartupReview.current) return;
    openedStartupReview.current = true;
    if (initial.path) setSourceRequest({ cwd: config.cwd, source: { path: initial.path } });
    updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, initial.tab));
  }, [bootstrap?.initialWorkbenchReview, config?.cwd, updateWorkbenchLayout]);

  const forkFromNode = useCallback(async (entryId: string, useWorktree = false, snapshot?: SnapshotSelection) => {
    const fork = window.beichen.forkWorkbenchSession;
    if (!fork || switching || isStreaming || isCompacting || routeRestoring) return false;
    // The cached tree can trail a turn that just settled; confirm against Pi's current nodes.
    const listed = (tree: WorkbenchSessionTree | null): tree is WorkbenchSessionTree =>
      Boolean(tree && tree.sessionId === sessionStats?.sessionId && tree.nodes.some((node) => node.id === entryId));
    const tree = listed(workbenchTree) ? workbenchTree : await readWorkbenchTree();
    if (!listed(tree)) {
      setToast(wb.noForkPoint);
      return false;
    }
    setSwitching(true);
    try {
      const result = await fork({ entryId, sessionId: tree.sessionId, ...(useWorktree ? { useWorktree } : {}),
        ...(snapshot ? { snapshot } : {}) });
      if (result.cancelled) return false;
      if (result.session?.cwd && configRef.current) {
        const next = { ...configRef.current, cwd: result.session.cwd };
        configRef.current = next;
        setConfig(next);
      }
      setWorkbenchView("code");
      setMaxPane(null);
      await loadEngineState();
      setSessions(await window.beichen.listSessions());
      return true;
    } catch (error) {
      setToast(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setSwitching(false);
    }
  }, [isCompacting, isStreaming, loadEngineState, readWorkbenchTree, routeRestoring, sessionStats?.sessionId, switching, wb.noForkPoint, workbenchTree]);

  // A string clears the composer only while it still holds that command text.
  const clearForkCommand = useCallback((command: boolean | string) => {
    if (command) setInput((current) => typeof command === "string" && current.trim() !== command ? current : "");
  }, [setInput]);
  const requestWorkbenchFork = useCallback(async (entryId: string, clearInput: boolean | string = false) => {
    const capabilities = await window.beichen.getWorkbenchCapabilities?.().catch(() => null);
    if (capabilities?.worktreeFork) {
      setWorkbenchFork({ entryId, clearInput });
      return;
    }
    // A typed /fork or /branch leaves the composer at once, so a second Enter
    // cannot fork twice; the command returns to the composer if the fork fails.
    if (typeof clearInput === "string") clearForkCommand(clearInput);
    const forked = await forkFromNode(entryId);
    if (forked && clearInput === true) clearForkCommand(true);
    if (!forked && typeof clearInput === "string") setInput((current) => current || clearInput);
  }, [clearForkCommand, forkFromNode, setInput]);

  const stopRun = useCallback(async () => {
    if (stopping) return;
    setStopping(true);
    try {
      const stop = configRef.current?.surface === "codex" ? window.beichen.stopWorkbenchRun : undefined;
      if (!stop) {
        await command({ type: "abort" });
        return;
      }
      const queue = await stop();
      const drafts = [...queue.steering, ...queue.followUp];
      if (drafts.length) setInput((current) => [...drafts, current].filter(Boolean).join("\n\n"));
    } catch (error) {
      setToast(describeRunError(error, locale));
    } finally {
      setStopping(false);
    }
  }, [command, locale, stopping]);

  const changeContextSettings = (patch: Partial<Pick<WindowConfig, "contextPolicy" | "contextTargetTokens">>) => {
    if (switching || isStreaming || isCompacting || routeRestoring) return;
    void restartWith(patch);
  };

  const sendPrompt = useCallback(async () => {
    let message = input.trim();
    const outgoingUniversal = universalAttachmentsRef.current;
    if (
      (!message && attachments.length === 0 && outgoingUniversal.length === 0) ||
      pendingAttachmentCount > 0 ||
      switching ||
      stopping ||
      rewinding ||
      routeRestoring ||
      (isStreaming && restoreFullAfterLightRef.current)
    ) return;
    // r4-plugins: "/plugin:command args" puts the plugin's prompt in the composer to read first; it is never sent as typed.
    const plugins = pluginRuntimeRef.current;
    const pluginCommand = plugins && !attachments.length && !outgoingUniversal.length ? plugins.matchPluginCommand(message, pluginCommandsRef.current.commands, pluginCommandsRef.current.reserved) : undefined;
    if (plugins && pluginCommand) {
      setInput(plugins.expandPluginCommand(pluginCommand.command.body, pluginCommand.args));
      return;
    }
    if (message) promptHistory.record(message);
    const codeSurface = configRef.current?.surface === "codex";
    if (codeSurface && /^\/plan(?:\s|$)/i.test(message)) {
      const { handlePlanSlashCommand } = await import("./workbench/planCommand");
      const planResult = await handlePlanSlashCommand(message, {
        locale,
        cwd: configRef.current?.cwd,
        currentMode: permissionStatus?.mode ?? configRef.current?.permissionMode,
        setPermissionMode: window.beichen.setWorkbenchPermissionMode
          ? (mode) => changePermissionModeRef.current(mode)
          : undefined,
        setToast,
        setInput,
      });
      if (planResult.handled) {
        if (!planResult.forwardMessage) {
          setInput("");
          return;
        }
        message = planResult.forwardMessage.trim();
      }
    }
    if (/^@agent:[a-z0-9_-]+(?:\s|$)/i.test(message)) {
      const { resolveAgentPromptPrefix } = await import("./agents/agentMentionCommand");
      const resolved = await resolveAgentPromptPrefix(message, { locale, cwd: configRef.current?.cwd, setToast });
      if (resolved?.message) message = resolved.message.trim();
    }
    if (codeSurface && /^\/(?:plan|swarm|run-workflow)(?:\s|$)/i.test(message)) {
      if (!workflowApi || attachments.length) {
        setToast(attachments.length ? (locale === "zh" ? "请先移除附件。" : "Remove attachments first.") :
          surfaceLabels(locale).workflowFailure);
        return;
      }
      try {
        const intent = await workflowApi.command(message);
        if (!intent || indexScopeRef.current !== indexScope) return;
        setWorkflowIntent({ scope: indexScope, request: { ...intent, requestId: crypto.randomUUID() } });
        setInput("");
        setWorkbenchView("workflow");
        setMaxPane(null);
      } catch { setToast(surfaceLabels(locale).workflowFailure); }
      return;
    }
    if (codeSurface && /^\/code-review(?:\s|$)/i.test(message)) {
      const reviewApi = window.beichen.codeReview;
      const reviewReady = configRef.current?.routeTier === "full" && Boolean(window.beichen.listWorkbenchChanges && window.beichen.readWorkbenchDiff);
      if (!reviewApi || !reviewReady || attachments.length) {
        setToast(attachments.length ? (locale === "zh" ? "请先移除附件。" : "Remove attachments first.") :
          (locale === "zh" ? "请在 Git 工作区中运行 /code-review。" : "Run /code-review in a Git workspace."));
        return;
      }
      try {
        const intent = await reviewApi.command(message);
        if (!intent || indexScopeRef.current !== indexScope) return;
        setCodeReviewIntent({ scope: indexScope, request: { ...intent, capture: true, requestId: crypto.randomUUID() } });
        setInput("");
        openInspectorTab("changes");
      } catch (error) {
        if (indexScopeRef.current === indexScope) void import("./workbenchCodeReviewCopy").then(({ codeReviewIssue, codeReviewCopy }) => setToast(codeReviewIssue(codeReviewCopy(locale), error)));
      }
      return;
    }
    if (codeSurface && /^\/grill-me(?:\s|$)/i.test(message)) {
      if (!operatorApi || attachments.length || composerDraft.references.length || isStreaming) {
        setToast(locale === "zh" ? "请在空闲会话中运行，并移除附件和引用。" :
          "Run this in an idle session without attachments or references.");
        return;
      }
      setInput("");
      try { await operatorApi.interview(message); }
      catch {
        if (indexScopeRef.current !== indexScope) return;
        setInput((draft) => draft || message);
        setToast(locale === "zh" ? "无法打开决策访谈，请重试。" :
          "Could not open the interview. Try again.");
      }
      return;
    }
    // A local command that cannot run keeps the draft instead of reaching the model as a prompt.
    const blockedCommand = blockedLocalCommand(message, { attachments: attachments.length > 0, sideChat: Boolean(sideChatApi),
      rewind: rewindAvailable, fork: codeSurface && Boolean(window.beichen.forkWorkbenchSession) });
    if (blockedCommand) {
      setToast(blockedCommand.reason === "attachments" ? controls.commandAttachments(blockedCommand.command) : controls.commandUnavailable(blockedCommand.command));
      return;
    }
    const sideQuestion = sideChatApi && !attachments.length ? /^\/btw(?:\s+([\s\S]+))?$/i.exec(message) : null;
    if (sideQuestion) {
      setInput("");
      showSideChat(sideQuestion[1], Boolean(sideQuestion[1]?.trim()));
      return;
    }
    if (rewindAvailable && message.toLowerCase() === "/rewind" && !attachments.length) {
      setInput("");
      showRewind();
      return;
    }
    const compactRequest = codeSurface ? parseCompactCommand(message) : undefined;
    if (compactRequest) {
      if (attachments.length) setToast(controls.compactAttachments);
      else if (isStreaming || isCompacting) setToast(controls.compactBusy);
      else if (!messages.length) setToast(controls.compactEmpty);
      else {
        setInput("");
        if (!await compactSession(compactRequest.instructions)) setInput((draft) => draft || message);
      }
      return;
    }
    const forkCommand = codeSurface && window.beichen.forkWorkbenchSession && !attachments.length
      ? /^\/(?:fork|branch)(?:\s+([a-z0-9-]+))?$/i.exec(message) : null;
    if (forkCommand) {
      // The fork point is read from Pi when the command runs; the cached tree can
      // trail a turn that just settled. A bare /fork waits for the run to finish.
      if (!forkCommand[1] && (isStreaming || isCompacting)) {
        setToast(controls.forkBusy);
        return;
      }
      const tree = await readWorkbenchTree();
      const entryId = forkCommand[1] ?? tree?.leafId;
      if (!tree || tree.sessionId !== sessionStats?.sessionId || !entryId || !tree.nodes.some((node) => node.id === entryId)) {
        setToast(wb.noForkPoint);
        return;
      }
      setWorkbenchTree(tree);
      await requestWorkbenchFork(entryId, message);
      return;
    }
    // r3-missions: /generative_ui becomes one ordinary, tracked prompt for an interactive artifact.
    const generative = codeSurface && /^\/generative_ui(?:\s|$)/i.test(message)
      ? await import("./generativeUi").then(({ generativeUiCommand, generativeUiIssue }) => {
          const parsed = generativeUiCommand(message);
          return parsed ? { parsed, issue: parsed.kind !== "prompt" ? generativeUiIssue(locale, parsed.kind) : undefined } : undefined;
        })
      : undefined;
    if (generative?.issue) { setToast(generative.issue); return; }
    if (generative?.parsed.kind === "prompt") message = generative.parsed.text;
    if (shouldRestoreFullRouteBeforePrompt({
      routeTier: configRef.current?.routeTier,
      restorePending: restoreFullAfterLightRef.current,
      isStreaming,
    }) && !await restoreRouteRef.current()) return;

    const outgoingAttachments = attachments.filter((item) => item.kind === "image" || item.scope === indexScope);
    const images = outgoingAttachments.filter((item) => item.kind === "image");
    const pdfPages = outgoingAttachments.filter((item) => item.kind === "pdf").map((item) => item.evidence);
    if (pdfPages.length && indexScopeRef.current !== indexScope) return;
    // Verified transcript quotes travel with typed text; the host re-checks every receipt before the write.
    const outgoingQuotes = composerAssistApi && quoteDraftRef.current?.scope === indexScope ? quoteDraftRef.current.quotes : NO_TRANSCRIPT_QUOTES;
    if (outgoingQuotes.length && (!message || indexScopeRef.current !== indexScope)) return;
    const selectedRefs = workspaceIndex ? verifiedReferences(composerDraft, indexScope) : [];
    // project-env: reference-folder receipts minted for this exact scope.
    const projectExcerpts = runContextApi && projectRefs.scopeKey === indexScope ? projectRefs.references : [];
    const useLightRoute = shouldUseLightRoute({
      surface: configRef.current?.surface || "codex",
      currentRoute: configRef.current?.routeTier || "full",
      message,
      messageCount: messages.length,
      hasAttachments: outgoingAttachments.length > 0 || outgoingUniversal.length > 0 || selectedRefs.length > 0 || outgoingQuotes.length > 0 || projectExcerpts.length > 0,
      isStreaming,
    });
    let lightRouteActive = false;

    if (useLightRoute) {
      lightRouteActive = await restartWith(
        { routeTier: "light" },
        { background: false },
      );
      restoreFullAfterLightRef.current = lightRouteActive;
      if (!lightRouteActive) {
        restoreFullAfterLightRef.current = true;
        if (!await restoreRouteRef.current()) return;
      }
    }

    const universalPrefix = outgoingUniversal.length
      ? (await import("./composer/universalAttachments")).formatUniversalAttachmentsPrompt(outgoingUniversal)
      : "";
    const promptBody = universalPrefix ? (message ? `${universalPrefix}\n\n${message}` : universalPrefix) : (message || "请查看附件");
    const localMessage: AgentMessage = {
      role: "user",
      content: outgoingQuotes.length ? quotedPromptPreview(message, outgoingQuotes) : message || (outgoingUniversal.length ? outgoingUniversal.map((item) => item.name).join(", ") : "请查看附件"),
      timestamp: Date.now(),
      local: true,
    };
    // general.followUp: "queue" holds the message until the running turn ends instead of steering it.
    const steering = isStreaming && codeSurface && getPreferences()["general.followUp"] !== "queue";
    if (!steering) transcriptViewport.current?.setFollowing(true);
    if (!steering) setMessages((current) => [...current, localMessage]);
    setInput("");
    replaceAttachments([]);
    if (outgoingUniversal.length) replaceUniversalAttachments([]);
    if (outgoingQuotes.length) replaceQuoteDraft(undefined);
    if (projectExcerpts.length) projectRefs.replace(indexScope, []);

    try {
      await command({
        type: "prompt",
        message: promptBody,
        ...(projectExcerpts.length ? { projectReferences: { sessionId: sessionStats?.sessionId, references: projectExcerpts } } : {}),
        ...(selectedRefs.length ? { workspaceReferences: {
          sessionId: sessionStats?.sessionId, targets: selectedRefs.map(({ target }) => workspaceReferenceTarget(target)),
        } } : {}),
        ...(pdfPages.length ? { pdfEvidence: { sessionId: sessionStats?.sessionId, pages: pdfPages } } : {}),
        ...(outgoingQuotes.length ? { transcriptQuotes: { sessionId: sessionStats?.sessionId, quotes: outgoingQuotes } } : {}),
        ...(images.length
          ? {
              images: images.map((attachment) => ({
                type: "image",
                data: attachment.data,
                mimeType: attachment.mimeType,
              })),
            }
          : {}),
        ...(isStreaming ? { streamingBehavior: steering ? "steer" : "followUp" } : {}),
      });
    } catch (error) {
      const quoteFailure = outgoingQuotes.length ? (await import("./transcriptQuoteCopy")).transcriptQuoteError(locale, error) : undefined;
      setToast(quoteFailure?.message ?? (selectedRefs.length ? workspaceReferenceError(locale, error) :
        projectExcerpts.length ? (await import("./projectEnvironmentCopy")).friendlyIssue(locale, error, locale === "zh" ? "引用片段未能发送。" : "The reference excerpts could not be sent.").message :
          describeRunError(error, locale)));
      if (codeSurface) {
        setMessages((current) => current.filter((entry) => entry !== localMessage));
        if ((!selectedRefs.length && !pdfPages.length && !outgoingQuotes.length && !projectExcerpts.length) || indexScopeRef.current === indexScope) {
          setComposerDraft((draft) => draft.text ? draft : composerDraft);
          if (!attachmentsRef.current.length) replaceAttachments(outgoingAttachments);
          if (outgoingUniversal.length && !universalAttachmentsRef.current.length) replaceUniversalAttachments(outgoingUniversal);
          // Stale receipts are dropped so the user re-selects from the current saved branch.
          if (outgoingQuotes.length && !quoteFailure?.stale && !quoteDraftRef.current) replaceQuoteDraft({ scope: indexScope, quotes: outgoingQuotes });
          if (projectExcerpts.length && indexScopeRef.current === indexScope) projectRefs.replace(indexScope, projectExcerpts);
        }
      }
      if (lightRouteActive) await restoreRouteRef.current();
    }
  }, [attachments, command, composerAssistApi, composerDraft, controls, indexScope, input, isCompacting, isStreaming, locale, messages.length, operatorApi, pendingAttachmentCount, projectRefs.references, projectRefs.replace, projectRefs.scopeKey, promptHistory, readWorkbenchTree, replaceAttachments, replaceQuoteDraft, requestWorkbenchFork, restartWith, rewindAvailable, rewinding, routeRestoring, runContextApi, sessionStats?.sessionId, setInput, showRewind, showSideChat, sideChatApi, stopping, switching, wb.noForkPoint, workflowApi, workspaceIndex]);

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Between compositionstart and compositionend no composer control acts, even when the IME's own
    // confirming Enter is reported without isComposing.
    if (composerComposingRef.current) return;
    if (composerGhost && composerSuggestion.onKeyDown(event)) return;
    if (workspaceIndex && mentions.keyDown(event)) return;
    if (slash.keyDown(event)) return;
    if (workbench && promptHistory.keyDown(event)) return;
    if (shouldSubmitComposer({
      key: event.key,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      isComposing: event.nativeEvent.isComposing,
      keyCode: event.nativeEvent.keyCode,
      sendKey: preferences["general.sendKey"],
    })) {
      event.preventDefault();
      void sendPrompt();
    }
  };

  const addAttachments = async (files: File[] | null) => {
    if (!files) return;
    const imageFiles = files.filter((file) => file.type.startsWith("image/"));
    const remainingSlots = Math.max(0, MAX_ATTACHMENTS - attachmentsRef.current.length - pendingAttachmentCountRef.current);
    if (imageFiles.length > remainingSlots) setToast(t("attachmentLimit"));

    const selectedFiles = imageFiles.slice(0, remainingSlots);
    pendingAttachmentCountRef.current += selectedFiles.length;
    setPendingAttachmentCount(pendingAttachmentCountRef.current);
    const next: Attachment[] = [];
    let readFailed = false;
    try {
      for (const file of selectedFiles) {
        try {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error || new Error("Image read failed"));
            reader.readAsDataURL(file);
          });
          next.push({
            kind: "image",
            name: file.name,
            mimeType: file.type,
            data: dataUrl.split(",")[1] || "",
            previewUrl: dataUrl,
          });
        } catch {
          readFailed = true;
        }
      }
    } finally {
      pendingAttachmentCountRef.current = Math.max(0, pendingAttachmentCountRef.current - selectedFiles.length);
      setPendingAttachmentCount(pendingAttachmentCountRef.current);
    }
    if (readFailed) setToast(t("attachmentReadError"));
    if (next.length) replaceAttachments([...attachmentsRef.current, ...next].slice(0, MAX_ATTACHMENTS));
  };

  const receiveComposerFiles = (files: File[]) => {
    if (documentsApi) {
      const documents = files.filter((file) => !file.type.startsWith("image/"));
      if (documents.length === 1) {
        setDocumentTarget({ scope: indexScope, attachment: { file: documents[0] } });
        openInspectorTab("documents");
      } else if (documents.length > 1) {
        setToast(locale === "zh" ? "一次预览一个文档。" : "Preview one document at a time.");
      }
    }
    void addAttachments(files);
  };

  const newSession = async () => {
    setSwitching(true);
    try {
      const mustResetBackend = shouldResetBackendBeforeNewSession({
        routeTier: configRef.current?.routeTier,
        restorePending: restoreFullAfterLightRef.current,
        isStreaming,
      });
      if (isStreaming) {
        try {
          await command({ type: "abort" });
        } catch {
          // A full backend restart below is the authoritative recovery path.
        }
      }
      if (mustResetBackend) {
        restoreFullAfterLightRef.current = false;
        const restored = await restartWith({ routeTier: "full" }, { background: true });
        if (!restored) return;
      }
      // r2-safety: Plan belongs to one session; a new session starts in the folder's remembered mode.
      const leavePlan = configRef.current?.permissionMode === "plan" ? permissionStatus?.rememberedMode : undefined;
      if (leavePlan && leavePlan !== "plan" && window.beichen.setWorkbenchPermissionMode) {
        const next = await window.beichen.setWorkbenchPermissionMode(leavePlan);
        configRef.current = next;
        setConfig(next);
      }
      const result = await command<any>({ type: "new_session" });
      if (!result?.cancelled) {
        setWorkbenchView("code");
        setMaxPane(null);
        await loadEngineState();
        liveStore.clear();
        setIsStreaming(false);
        setTokenRate(0);
        setRunTokens(0);
        setRunElapsed(0);
        setRateHistory([0]);
        setSessions(await window.beichen.listSessions());
        setWorkbenchRevision((value) => value + 1);
      }
    } catch (error) {
      setToast(error instanceof Error ? error.message : locale === "zh" ? "新建会话失败" : "Could not start a new session");
    } finally {
      setSwitching(false);
    }
  };

  const selectSession = async (session: SessionInfo) => {
    if (!session.path && session.id === sessionStats?.sessionId) return; // the unsaved current session
    try {
      setSwitching(true);
      const switchWorkbenchSession = configRef.current?.surface === "codex" ? window.beichen.switchWorkbenchSession : undefined;
      const result = switchWorkbenchSession
        ? await switchWorkbenchSession(session.id)
        : await window.beichen.switchSession(session.path);
      if (result?.cancelled) return;
      if (configRef.current && "cwd" in result && typeof result.cwd === "string") {
        const next = { ...configRef.current, cwd: result.cwd };
        configRef.current = next;
        setConfig(next);
      }
      setWorkbenchView("code");
      setMaxPane(null);
      await loadEngineState();
    } catch (error) {
      setToast(error instanceof Error ? error.message : "会话切换失败");
    } finally {
      setSwitching(false);
    }
  };

  // History search hits (S16): open the matching session, then reveal the native entry once its transcript loads.
  const openHistoryHit = (target: HistorySearchSession, hit: HistorySearchHit) => {
    if (!hit.active) setToast(controls.historyOtherBranchHint);
    setHistoryJump(hit.active ? { sessionId: target.sessionId, entryId: hit.entryId } : null);
    setWorkbenchView("code");
    setMaxPane(null);
    if (target.sessionId === sessionStats?.sessionId) return;
    const listed = navigationData.sessions.find((item) => item.id === target.sessionId);
    void selectSession(listed ?? { id: target.sessionId, path: "", title: target.title, cwd: target.cwd, updatedAt: target.updatedAt });
  };
  const restoreHistorySession = async (target: HistorySearchSession) => {
    const update = window.beichen.updateWorkbenchSession;
    if (!update) return;
    try {
      await update(target.sessionId, { archived: false });
      setWorkbenchRevision((value) => value + 1);
      setToast(controls.historyRestored);
    } catch (error) {
      setToast(error instanceof Error ? error.message : String(error));
    }
  };
  const closeMessageMenu = useCallback(() => setMessageMenu(null), []);
  const copyMessageText = (value: string) => {
    void navigator.clipboard.writeText(value).then(() => setToast(controls.copied), () => setToast(controls.copyFailed));
  };
  // Queued steering (S09): take the queued drafts back from Pi without stopping the run.
  const editQueuedMessages = async () => {
    try {
      const drafts = steeringQueueFromEvent(await command({ type: "clear_queue" }));
      setSteeringQueue(EMPTY_STEERING_QUEUE);
      if (queuedCount(drafts)) setInput((current) => mergeQueuedIntoDraft(drafts, current));
      setToast(controls.queueEditDone);
      window.requestAnimationFrame(() => composerRef.current?.focus());
    } catch {
      setToast(controls.queueEditFailed);
    }
  };

  const takeQueuedMessage = async (index: number, mode: "edit" | "remove") => {
    const shown = steeringQueue;
    try {
      const plan = planQueueEdit(shown, index, steeringQueueFromEvent(await command({ type: "clear_queue" })));
      // Pi has handed the whole queue back: whatever cannot be queued again goes to the composer, never lost.
      const kept: typeof plan.requeue = [];
      const returned: string[] = [];
      for (const message of plan.requeue) {
        try {
          await command(requeueCommand(message));
          kept.push(message);
        } catch {
          returned.push(message.text);
        }
      }
      setSteeringQueue({ steering: kept.filter((item) => item.kind === "steer").map((item) => item.text),
        followUp: kept.filter((item) => item.kind === "followUp").map((item) => item.text) });
      if (returned.length) {
        setInput((current) => [...returned, current].filter((part) => part.trim()).join("\n\n"));
        setToast(composerText.requeueFailed);
      }
      const taken = plan.taken;
      if (!taken) {
        setToast(composerText.queueMoved);
        return;
      }
      if (mode === "edit") {
        setInput((current) => [taken.text, current].filter((part) => part.trim()).join("\n\n"));
        setToast(composerText.queuedTaken);
        window.requestAnimationFrame(() => composerRef.current?.focus());
        return;
      }
      undoNotice.show(composerText.queuedRemoved, async () => {
        if (streamingNow.current) {
          await command(requeueCommand(taken)).catch(() => setInput((current) => [taken.text, current].filter((part) => part.trim()).join("\n\n")));
        } else {
          // The run ended meanwhile: the message comes back as a draft rather than starting a turn on its own.
          setInput((current) => [taken.text, current].filter((part) => part.trim()).join("\n\n"));
          setToast(composerText.queueRestoredToComposer);
        }
      });
    } catch {
      setToast(controls.queueEditFailed);
    }
  };

  const pickDirectory = async () => {
    const cwd = await window.beichen.pickDirectory();
    if (cwd) await restartWith({ cwd, routeTier: "full" });
  };

  const connectProvider = async () => {
    if (!selectedProvider) return;
    setSwitching(true);
    try {
      await window.beichen.login(selectedProvider, authMode === "subscription" ? "oauth" : "api_key");
      await loadProviders();
      setToast("接入已完成");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "接入失败");
    } finally {
      setSwitching(false);
    }
  };

  const logoutProvider = async () => {
    if (!selectedProvider) return;
    await window.beichen.logout(selectedProvider);
    await loadProviders();
    setToast("已断开此服务商");
  };

  const changeRuntimeModel = async (provider: string, modelId: string) => {
    if (!provider || !modelId || switching || isStreaming) return false;
    if (provider === configRef.current?.provider && modelId === configRef.current?.modelId) return true;
    setSwitching(true);
    try {
      const result = await window.beichen.setModel(provider, modelId);
      const nextModel = result.model;
      const merged: WindowConfig = {
        ...configRef.current!,
        provider: nextModel?.provider || provider,
        modelId: nextModel?.id || modelId,
        thinkingLevel: result.thinkingLevel,
      };
      configRef.current = merged;
      setConfig(merged);
      setThinkingLevel(result.thinkingLevel);
      setAvailableThinkingLevels(sortThinkingLevels(result.levels || ["off"]));
      setSelectedProvider(merged.provider || "");
      setSelectedModel(merged.modelId || "");
      await loadEngineState();
      return true;
    } catch (error) {
      setToast(friendlyModelError(describeRunError(error, locale), locale));
      return false;
    } finally {
      setSwitching(false);
    }
  };

  const changeRuntimeThinking = async (level: string) => {
    if (!level || level === thinkingLevel || switching || isStreaming) return;
    setSwitching(true);
    try {
      const result = await window.beichen.setThinking(level);
      setThinkingLevel(result.level);
      setAvailableThinkingLevels(sortThinkingLevels(result.levels || ["off"]));
      if (configRef.current) {
        const merged = { ...configRef.current, thinkingLevel: result.level };
        configRef.current = merged;
        setConfig(merged);
      }
    } catch (error) {
      setToast(friendlyModelError(describeRunError(error, locale), locale));
    } finally {
      setSwitching(false);
    }
  };

  const applySelectedModel = async () => {
    if (!selectedProvider || !selectedModel) return;
    if (await changeRuntimeModel(selectedProvider, selectedModel)) setSettingsOpen(false);
  };

  const saveCustomApi = async (input: CustomApiInput) => {
    if (switching || isStreaming) return false;
    setSwitching(true);
    try {
      const result = await window.beichen.saveCustomApi(input);
      configRef.current = result.config;
      setConfig(result.config);
      setCustomApis(result.customApis);
      setAuthMode("api");
      setSelectedProvider(result.providerId);
      setSelectedModel(result.modelId);
      await loadEngineState();
      await loadProviders();
      setSelectedProvider(result.providerId);
      setSelectedModel(result.modelId);
      setToast(t("customApiSaved"));
      return true;
    } catch (error) {
      setToast(error instanceof Error ? error.message : "自定义 API 保存失败");
      return false;
    } finally {
      setSwitching(false);
    }
  };

  const removeCustomApi = async (providerId: string) => {
    if (switching || isStreaming) return false;
    setSwitching(true);
    try {
      const result = await window.beichen.deleteCustomApi(providerId);
      configRef.current = result.config;
      setConfig(result.config);
      setCustomApis(result.customApis);
      await loadEngineState();
      await loadProviders();
      setSelectedProvider(result.config.provider || "");
      setSelectedModel(result.config.modelId || "");
      setToast(t("customApiDeleted"));
      return true;
    } catch (error) {
      setToast(error instanceof Error ? error.message : "自定义 API 删除失败");
      return false;
    } finally {
      setSwitching(false);
    }
  };

  const insertCommand = (entry: PiCommandInfo) => {
    setInput(`/${entry.name} `);
    setSettingsOpen(false);
  };

  const toggleWorkbenchTone = () => switchThemeAtomically(() => setTheme(() => workbenchTone === "parchment" ? "codex" : "paper"));

  const silentProfileActive = isSilentProfileActive(config?.surface || "codex", Boolean(activeProfile?.silent));
  const conversationEntries = useMemo(
    () => buildConversationEntries(messages, silentProfileActive, isStreaming, true),
    [isStreaming, messages, silentProfileActive],
  );
  const treeInView = sessionStats?.sessionId === workbenchTree?.sessionId ? workbenchTree : null;
  const messageNodes = useMemo(() => matchWorkbenchSessionNodes(messages, treeInView), [messages, treeInView]);
  const workbenchTools = useMemo(() => workbench && !silentProfileActive ? organizeWorkbenchToolRuns(messages, toolRuns) : null,
    [messages, silentProfileActive, toolRuns, workbench]);
  const transcriptScope = JSON.stringify([config?.surface, config?.cwd, sessionStats?.sessionId]);
  useLayoutEffect(() => {
    transcriptScopeRef.current = transcriptScope;
    return () => {
      window.cancelAnimationFrame(transcriptJumpFrame.current);
      transcriptJumpFrame.current = 0;
    };
  }, [transcriptScope]);
  const transcriptState = useMemo<TranscriptMemory>(() => {
    const stored = transcriptPositions.current.get(transcriptScope);
    const state = stored ?? { disclosures: new Map() };
    transcriptPositions.current.delete(transcriptScope);
    transcriptPositions.current.set(transcriptScope, state);
    if (transcriptPositions.current.size > 24) {
      const oldest = transcriptPositions.current.keys().next().value;
      if (oldest !== undefined) transcriptPositions.current.delete(oldest);
    }
    return state;
  }, [transcriptScope]);
  const saveTranscriptPosition = useCallback((value: TranscriptPosition) => { transcriptState.position = value; }, [transcriptState]);
  const conversationRows = useMemo(() => createConversationRows(conversationEntries), [conversationEntries]);
  const workbenchTurns = useMemo(() => conversationRows.rows.flatMap(({ id, value }) =>
    value.kind === "message" && value.entry.message.role === "user" ?
      [{ id, label: workbenchTurnLabel(value.entry.message, wb.attachmentTurn), timestamp: value.entry.message.timestamp }] : [],
  ), [conversationRows, wb.attachmentTurn]);
  const liveHasThinking = Boolean(liveShape?.hasThinking);
  const showLive = Boolean(liveShape && (!silentProfileActive || liveHasThinking));
  const contextProfile = config?.surface === "codex" ? config.profile : undefined;
  const empty = conversationEntries.length === 0 && !showLive;
  const removeAttachmentText = locale === "zh" ? "移除附件" : "Remove attachment";
  const sendText = locale === "zh" ? "发送" : "Send";
  const busy = switching || isStreaming || isCompacting || routeRestoring || rewinding;
  const canForkMessage = Boolean(window.beichen.forkWorkbenchSession);
  const canShowFork = canForkMessage && !busy;
  const liveRow = showLive && liveShape ? conversationRows.live({ message: liveShape.message,
    thinkingOnly: silentProfileActive, contextSettled: false }) : undefined;
  const detachedToolActivity = Boolean(workbenchTools?.detached.length);
  const silentRunning = isStreaming && silentProfileActive;
  const trailingRows = useMemo(() => {
    const rows: TranscriptRow<ConversationRow>[] = [];
    if (detachedToolActivity) rows.push({ id: "tool-activity", estimatedHeight: 48, value: { kind: "tool-activity" } });
    if (silentRunning) rows.push({ id: "silent-run", estimatedHeight: 42, value: { kind: "silent-run" } });
    return rows;
  }, [detachedToolActivity, silentRunning]);
  const silentWorking = t("silentWorking");
  const renderTranscriptRow = useCallback(({ id: rowId, value }: TranscriptRow<ConversationRow>) => {
    if (value.kind === "tool-activity") {
      return workbenchTools?.detached.length ? <Suspense fallback={null}><WorkbenchToolActivity runs={workbenchTools.detached} text={wb} locale={locale} /></Suspense> : null;
    }
    if (value.kind === "silent-run") return <div className={`silent-run silent-${contextProfile}`} aria-label={silentWorking}>
      <span className="silent-orbit"><i /><i /><i /></span>
    </div>;
    const { entry, live } = value;
    const { message } = entry;
    if (message.role === "branchSummary" && typeof message.summary === "string") {
      return <BranchSummary label={rewind.summaryLabel} summary={message.summary} />;
    }
    if (message.role === "compactionSummary" && typeof message.summary === "string") {
      return <Suspense fallback={null}><WorkbenchCompactionMarker summary={message.summary} tokensBefore={message.tokensBefore} locale={locale} /></Suspense>;
    }
    const savedId = live ? undefined : messageNodes.get(message);
    const id = canShowFork ? savedId : undefined;
    const runs = workbenchTools?.groups.get(message);
    return <div className={`wb-message${canForkMessage ? " wb-message-fork-slot" : ""}`} data-entry-id={savedId}
      data-history-target={rowId === historyHighlight ? "true" : undefined}
      onContextMenu={(event) => {
        const menuText = textFromContent((live ? liveStore.getSnapshot() ?? message : message).content);
        const menuEntry = canForkMessage ? savedId : undefined;
        if ((!menuEntry && !menuText) || window.getSelection()?.toString()) return;
        event.preventDefault();
        setMessageMenu(messageMenuRequest(event, menuEntry, menuText));
      }}>
      {id ? <button type="button" className="wb-fork-message" aria-label={wb.fork} title={wb.fork}
        onClick={() => void requestWorkbenchFork(id)}><GitFork size={14} /></button> : null}
      <TranscriptMessage store={live ? liveStore : undefined} message={message} locale={locale} profile={contextProfile} live={live}
        thinkingOnly={entry.thinkingOnly} contextSettled={entry.contextSettled} retryCount={entry.retryCount}
        projectionTag={composerAssistView?.projectionTag} quoteApi={composerAssistApi} quoteScope={indexScope}
        quoteEntryId={composerAssistApi && !live ? messageNodes.get(message) : undefined} onQuote={addTranscriptQuote} />
      {runs?.length ? <Suspense fallback={null}><WorkbenchToolActivity runs={runs} text={wb} locale={locale} /></Suspense> : null}
    </div>;
  }, [addTranscriptQuote, canForkMessage, canShowFork, composerAssistApi, composerAssistView?.projectionTag, contextProfile, historyHighlight, indexScope, liveStore, locale, messageNodes, requestWorkbenchFork, rewind.summaryLabel, silentWorking, wb, workbenchTools]);
  const dockedApproval = fullCode && window.beichen.getWorkbenchPermissions && extensionDialog?.method === "confirm"
    ? extensionDialog : null;
  // r3-safety: a beichen_submit_plan card is answered only through decideWorkbenchPlan.
  const planDialog = fullCode && window.beichen.decideWorkbenchPlan && extensionDialog?.method === "editor" &&
    parsePlanCard(extensionDialog.title) ? extensionDialog : null;
  const navigationVisible = workbenchLayout.navigation && (!maxPane || maxPane === "navigation");
  // An empty session stays calm: the inspector opens with the first message, or when the user asks for it (A-P1-4).
  const [emptyInspectorPin, setEmptyInspectorPin] = useState(false);
  // The pin outlives a refused send (the optimistic message disappears again); it ends when another session is shown.
  const pinSession = useRef(sessionStats?.sessionId);
  useEffect(() => {
    const id = sessionStats?.sessionId;
    if (pinSession.current && id && id !== pinSession.current) setEmptyInspectorPin(false);
    if (id) pinSession.current = id;
  }, [sessionStats?.sessionId]);
  const inspectorQuiet = empty && !emptyInspectorPin;
  const inspectorVisible = !secondaryViewVisible && !!workbenchLayout.inspector && !inspectorQuiet && (!maxPane || maxPane === "inspector");
  const preferredInspectorTab = workbenchLayout.inspector ?? "details";
  const inspectorPaneAvailable = (tab: InspectorTab) => !((tab === "worktrees" && !worktreesAvailable && !lifecycleApi) ||
    (tab === "files" && !reviewFilesAvailable) || (tab === "changes" && !reviewChangesAvailable) ||
    (tab === "documents" && !documentsApi) ||
    (tab === "rewind" && !rewindAvailable) || (tab === "browser" && !browserAvailable) ||
    (tab === "browser-verification" && !browserVerification) ||
    (tab === "operator" && !operatorApi) ||
    (tab === "artifacts" && !artifactsAvailable) || (tab === "side-chat" && !sideChatOpen) ||
    (tab === "terminal" && !terminalApi) || (tab === "index" && !workspaceIndex) ||
    (tab === "archives" && !worktreeArchiveApi) || (tab === "publish" && !gitPublishApi) || (tab === "project" && !runContextApi) ||
    (tab === "memory" && !memoryApi));
  const inspectorTab = inspectorPaneAvailable(preferredInspectorTab) ? preferredInspectorTab : "details";
  // ---- Inspector dock (W11–W13): arrangement, per-pane visibility and pane maximize ----
  const selectInspectorTabRef = useRef<(tab: InspectorTab) => void>(() => undefined);
  const inspectorDock = useInspectorDock({ layout: workbenchLayout, update: updateWorkbenchLayout, available: inspectorPaneAvailable,
    current: inspectorTab, maxPane, setMaxPane, activate: (tab) => selectInspectorTabRef.current(tab) });
  const inspectorShows = (tab: InspectorTab) => inspectorVisible && inspectorDock.shows(tab);
  // The launcher marks every pane that has a tab in the strip, not only the ones on screen right now.
  const inspectorOpen = (tab: InspectorTab) => inspectorVisible && inspectorDock.isOpen(tab);
  // ---- end inspector dock ----
  const conversationVisible = !secondaryViewVisible && (!maxPane || maxPane === "conversation");
  // Toasts sit above the composer and above a pending approval or plan card, never over their buttons.
  useComposerClearance(workbench && conversationVisible && !settingsOpen);
  const browserVerificationVisible = Boolean(browserVerification && inspectorShows("browser-verification"));
  const browserVisible = browserAvailable && inspectorShows("browser");
  const artifactsVisible = artifactsAvailable && inspectorShows("artifacts");
  const mountBrowserVerification = useVisitedInspector(browserVerificationVisible, indexScope);
  const mountBrowserPreview = useVisitedInspector(browserVisible, "window");
  const operatorInspectorVisible = inspectorShows("operator");
  const mountArtifacts = useVisitedInspector(artifactsVisible, indexScope);
  // A started skill role keeps its panel (and Stop control) while another tab is shown.
  const skillLibraryVisible = Boolean(skillLibraryApi && customizeVisible && customizeTab === "skills");
  const mountSkillLibrary = useVisitedInspector(skillLibraryVisible, indexScope);
  // Rules and MCP subscribe only while shown (as their inspector tabs did); a started skill role keeps its panel.
  const mountRules = Boolean(workbenchRules && customizeVisible && (customizeTab === "rules" || customizeTab === "instructions"));
  const mountEcosystem = Boolean(ecosystemApi && customizeVisible && customizeTab === "mcp");
  const mountMemory = Boolean(memoryApi && customizeVisible && customizeTab === "memory");
  const agentStudioApi = window.beichen.agentStudio;
  const mountAgents = Boolean(agentStudioApi && customizeVisible && customizeTab === "agents");
  const mountCustomize = useVisitedInspector(customizeVisible, "window");
  const terminalVisible = Boolean(terminalApi && inspectorShows("terminal"));
  useEffect(() => {
    if (terminalVisible) setTerminalFocusRequest((current) => current || 1);
  }, [terminalVisible]);
  const sessionTitle = resolveSessionTitle(
    sessionStats?.sessionId,
    [navigationData.sessions, sessions],
    workbenchTurns[0]?.label ?? wb.newSession,
  );
  // A new session is listed in the sidebar as soon as it exists, before Pi has saved it (R5-P1-11).
  const liveSessionRow = workbench && !workbenchArchived && !sessionSearch.trim() && sessionStats?.sessionId
    && !navigationData.sessions.some((session) => session.id === sessionStats.sessionId)
    ? { id: sessionStats.sessionId, path: "", title: sessionTitle, cwd: config?.cwd ?? "", updatedAt: Date.now(), pinned: false, archived: false } : undefined;
  const sidebarSessions = liveSessionRow && !navigationData.loading ? [liveSessionRow, ...navigationData.sessions] : navigationData.sessions;
  // The resolved mode decides the tone, so a dark builder theme gets the dark status and syntax colors.
  const workbenchTone = appearance["data-theme-dark"] === "true" ? "charcoal" : "parchment";

  const toggleMaxPane = (pane: WorkbenchPane) => {
    const visible = pane === "navigation" ? workbenchLayout.navigation : pane === "inspector" ? workbenchLayout.inspector : true;
    const target = visible ? pane : "conversation";
    if (target === "inspector") inspectorDock.toggleMaximized();
    else setMaxPane((current) => current === target ? null : target);
  };
  const openSettingsTab = (tab: string) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };
  const focusComposer = () => {
    setWorkbenchView("code");
    setMaxPane(null);
    window.requestAnimationFrame(() => composerRef.current?.focus());
  };
  // r4-plugins: a plugin command inserts its prompt into the composer (never sends it).
  const insertPluginCommand = (command: PluginCommandContribution, args = "") => {
    setInput(pluginRuntimeRef.current?.expandPluginCommand(command.body, args) ?? command.body);
    focusComposer();
  };
  const paneUndoRef = useRef<number | undefined>(undefined);
  const restorePanel = () => {
    setMaxPane(null);
    updateWorkbenchLayout(restoreWorkbenchPanel);
    // Reopened some other way (Ctrl+Shift+T, the command center): the pane's Undo no longer applies.
    undoNotice.dismissIf(paneUndoRef.current);
  };
  const closedPanelsRef = useRef(workbenchLayout.closed);
  closedPanelsRef.current = workbenchLayout.closed;
  const toggleNavigation = () => {
    setMaxPane(null);
    if (maxPane && maxPane !== "navigation" && workbenchLayout.navigation) return;
    updateWorkbenchLayout(toggleWorkbenchNavigation);
  };
  const toggleInspector = () => {
    setMaxPane(null);
    if (inspectorQuiet) {
      setEmptyInspectorPin(true);
      if (!workbenchLayout.inspector) updateWorkbenchLayout(openWorkbenchInspector);
      return;
    }
    if (maxPane && maxPane !== "inspector" && workbenchLayout.inspector) return;
    updateWorkbenchLayout((layout) => layout.inspector ? setWorkbenchInspector(layout, null) : openWorkbenchInspector(layout));
  };
  const setView = (view: WorkbenchView) => {
    if (view === "mission" || view === "workflow" || view === "automation") lastAgentsTab.current = view;
    if (view !== "customize") lastNonCustomizeView.current = view;
    setWorkbenchView(view);
    setMaxPane(null);
  };
  const exitCustomize = () => setView(workbench ? lastNonCustomizeView.current : "code");
  const openMissionTask = async (taskId: string) => {
    const open = window.beichen.openWorkbenchTask;
    if (!open) return;
    await open(taskId);
    const current = await window.beichen.bootstrap();
    configRef.current = current.config;
    setConfig(current.config);
    setView("code");
    await loadEngineState();
  };
  const jumpToAttention = (item: AttentionItem | undefined = sessionAttention.next()) => {
    if (!item) {
      setToast(attentionText.none);
      return;
    }
    void openMissionTask(item.sessionId).catch((error: unknown) => setToast(describeRunError(error, locale)));
  };
  const markAllSessionsRead = () => {
    sessionAttention.markAllRead();
    setToast(attentionText.allRead);
  };
  const openInspectorTab = (tab: InspectorTab | ConfigureTab) => {
    if (isConfigureTab(tab)) {
      // Configuration left the inspector: Rules, Skills and MCP open Customize; Web tools open Settings › Agent.
      if (tab === "web") { openSettingsTab("web"); return; }
      setCustomizeTab(tab === "ecosystem" ? "mcp" : tab);
      setView("customize");
      return;
    }
    setView("code");
    if (empty) setEmptyInspectorPin(true);
    updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, tab));
  };
  const openIndexSource = (location: { path: string; line?: number; column?: number; length?: number; directory?: boolean; expectedText?: string }) => {
    if (!config?.cwd || !reviewFilesAvailable) return;
    setSourceRequest({ cwd: config.cwd, source: { path: location.path, line: location.line },
      column: location.column, length: location.length, directory: location.directory, expectedText: location.expectedText });
    openInspectorTab("files");
  };
  const openFileReferenceRef = useRef<(ref: { path: string; line?: number; column?: number }) => boolean>(() => false);
  openFileReferenceRef.current = (ref) => {
    if (!ref?.path || !config?.cwd || !reviewFilesAvailable) return false;
    const raw = ref.path.trim();
    if (!raw) return false;
    const normalizedCwd = config.cwd.replace(/\\/g, "/").replace(/\/+$/, "");
    let normalized = raw.replace(/\\/g, "/");
    if (normalizedCwd && normalized.toLowerCase().startsWith(`${normalizedCwd.toLowerCase()}/`)) {
      normalized = normalized.slice(normalizedCwd.length + 1);
    } else if (/^[A-Za-z]:\//.test(normalized) || normalized.startsWith("/")) {
      return false;
    }
    normalized = normalized.replace(/^\.\//, "");
    if (!normalized) return false;
    openIndexSource({ path: normalized, line: ref.line, column: ref.column });
    return true;
  };
  useEffect(() => {
    const onOpenFileRef = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; line?: number; column?: number }>).detail;
      if (detail?.path && openFileReferenceRef.current({ path: detail.path, line: detail.line, column: detail.column })) {
        event.preventDefault();
      }
    };
    window.addEventListener("beichen:open-file-reference", onOpenFileRef);
    return () => window.removeEventListener("beichen:open-file-reference", onOpenFileRef);
  }, []);
  useAmbientListeners({
    onOpenSession: (sessionId) => { void openMissionTask(sessionId).catch(() => undefined); },
    onOpenSettings: (tab) => { openSettingsTab(tab || "general"); },
    onOpenPlugin: () => { setCustomizeTab("plugins"); setView("customize"); },
    onQuickChatPromote: (payload) => {
      setView("code");
      setInput(payload.prompt);
      focusComposer();
    },
  });
  const openIndexTarget = async (target: IndexHit, scope: string) => {
    if (!workspaceIndex || indexScopeRef.current !== scope) return;
    try {
      const [current] = await workspaceIndex.resolveReferences({ targets: [workspaceReferenceTarget(target)] });
      if (!current || indexScopeRef.current !== scope) return;
      if (current.kind === "branch") {
        setIndexBranch({ scope, hit: current });
        openInspectorTab("index");
      } else if (current.kind === "session") {
        const sessions = await window.beichen.listWorkbenchSessions?.();
        const session = sessions?.find((row) => row.id === current.sessionId);
        if (session && indexScopeRef.current === scope) await selectSession(session);
      } else if (current.kind === "symbol") {
        openIndexSource({ ...current, length: current.label.length, expectedText: current.label });
      } else {
        openIndexSource({ path: current.path, directory: current.kind === "directory" });
      }
    } catch (error) {
      if (indexScopeRef.current === scope) setToast(workspaceReferenceError(locale, error));
    }
  };
  const focusTerminal = () => {
    setWorkbenchView("code");
    setMaxPane((current) => current === "inspector" ? current : null);
    updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, "terminal"));
    setTerminalFocusRequest((value) => value + 1);
  };
  const selectInspectorTab = (tab: InspectorTab) => {
    if (isConfigureTab(tab)) { openInspectorTab(tab); return; }
    if (tab === "side-chat") showSideChat();
    else if (tab === "terminal") focusTerminal();
    else updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, tab));
  };
  selectInspectorTabRef.current = selectInspectorTab;
  const insertReviewText = (value: string) => {
    setInput((current) => [current.trimEnd(), value].filter(Boolean).join("\n\n"));
    focusComposer();
  };
  const refreshWorkbenchViews = () => setWorkbenchRevision((value) => value + 1);
  const refreshAfterRewind = async (session?: WorkbenchSession) => {
    if (session?.cwd && configRef.current) {
      const next = { ...configRef.current, cwd: session.cwd };
      configRef.current = next;
      setConfig(next);
    }
    await loadEngineState();
    setSessions(await window.beichen.listSessions());
  };
  // r3-safety: a running workbench Pi switches modes in place, also mid-turn and with an approval card open
  // (the card is decided again under the new mode). Only a plan card waits for its own answer.
  const changePermissionMode = async (mode: WorkbenchPermissionMode) => {
    const change = window.beichen.setWorkbenchPermissionMode;
    if (!change || switching || planDialog || mode === permissionStatus?.mode) return;
    try {
      const next = await change(mode);
      configRef.current = next;
      setConfig(next);
      // A new config object resets the session view; read the engine state again (the Pi process is the same).
      await loadEngineState();
    } catch (error) {
      setToast((await import("./permissionCopy")).describePermissionError(error, locale));
    }
  };
  changePermissionModeRef.current = changePermissionMode;
  const decidePlan = async (decision: PlanDecision, feedback: string) => {
    const dialogId = planDialog?.id;
    const decide = window.beichen.decideWorkbenchPlan;
    if (!dialogId || !decide) return;
    const next = await decide({ id: dialogId, decision, ...(feedback.trim() ? { feedback } : {}) });
    configRef.current = next;
    setConfig(next);
    setExtensionDialog((current) => current?.id === dialogId ? null : current);
    await loadEngineState();
  };
  const completeManagedSession = async (result: LifecycleCreateResult) => {
    if ("session" in result && !result.cancelled && !result.openedInNewWindow) {
      setView("code");
      await refreshAfterRewind(result.session);
    }
  };
  const newManagedSession = async (snapshot?: SnapshotSelection) => {
    const create = window.beichen.createManagedWorkbenchSession;
    if (!create || !canCreateManaged || busy) return false;
    setSwitching(true);
    try {
      const result = await create(snapshot ? { snapshot } : undefined);
      await completeManagedSession(result);
      return !result.cancelled;
    } catch (error) {
      setToast(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setSwitching(false);
    }
  };
  const requestManagedSession = () => {
    if (lifecycleApi) setManagedDialogOpen(true);
    else void newManagedSession();
  };
  const respondToExtension = async (response: Record<string, unknown>) => {
    const dialogId = extensionDialog?.id;
    if (!dialogId) return;
    try {
      await window.beichen.raw({ type: "extension_ui_response", id: dialogId, ...response });
      setExtensionDialog((current) => current?.id === dialogId ? null : current);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "插件响应失败");
    }
  };
  const jumpToTurn = useCallback((id: string) => {
    const viewportId = transcriptViewport.current?.viewportId;
    const scope = transcriptScopeRef.current;
    setMaxPane(null);
    if (!viewportId) return;
    window.cancelAnimationFrame(transcriptJumpFrame.current);
    const frame = window.requestAnimationFrame(() => {
      if (transcriptJumpFrame.current !== frame) return;
      transcriptJumpFrame.current = 0;
      const viewport = transcriptViewport.current;
      if (scope === transcriptScopeRef.current && viewport?.viewportId === viewportId) viewport.reveal(id, { focus: true });
    });
    transcriptJumpFrame.current = frame;
  }, []);
  useEffect(() => {
    if (!historyJump || treeInView?.sessionId !== historyJump.sessionId) return;
    const rowId = transcriptRowForEntry(historyJump.entryId, treeInView, conversationRows.rows.map((row) => ({ id: row.id,
      message: row.value.kind === "message" ? row.value.entry.message : undefined })), messageNodes);
    setHistoryJump(null);
    if (!rowId) {
      setToast(controls.historyJumpMissing);
      return;
    }
    jumpToTurn(rowId);
    setHistoryHighlight(rowId);
  }, [controls, conversationRows, historyJump, jumpToTurn, messageNodes, treeInView]);
  useEffect(() => {
    if (!historyHighlight) return;
    const timer = window.setTimeout(() => setHistoryHighlight(null), 2_400);
    return () => window.clearTimeout(timer);
  }, [historyHighlight]);
  const openCommandCenter = () => {
    if (!workbench) {
      // Chat has no command center: the same shortcut and button take the person to the sidebar's search field.
      const focusSearch = () => document.querySelector<HTMLInputElement>(".wb-session-search input")?.focus();
      if (!navigationVisible) { toggleNavigation(); window.requestAnimationFrame(() => window.requestAnimationFrame(focusSearch)); } else focusSearch();
      return;
    }
    setCommandQuery("");
    setCommandCenterOpen(true);
  };
  // Ctrl/Cmd+Shift+M opens the permission-mode picker in the composer toolbar (Claude Desktop's binding).
  const openPermissionModeMenu = () => {
    // The picker is a menu button (WorkbenchPermissionPicker); opening it moves focus to the checked mode.
    const trigger = document.querySelector<HTMLButtonElement>(".wb-permission-control .wb-permission-trigger:not(:disabled)");
    if (!trigger) return false;
    trigger.focus();
    if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
    return true;
  };
  const macKeys = bootstrap?.platform === "darwin";
  const openUsage = () => {
    setMaxPane(null);
    setUsagePin((value) => value + 1);
  };
  const compactSession = async (customInstructions?: string) => {
    try {
      const result = await command<{ tokensBefore?: number; estimatedTokensAfter?: number } | undefined>({ type: "compact",
        ...(customInstructions ? { customInstructions } : {}) });
      await loadEngineState();
      if (typeof result?.estimatedTokensAfter === "number") setCompactionEstimate(result.estimatedTokensAfter);
      const before = formatTokens(result?.tokensBefore, locale);
      const after = formatTokens(result?.estimatedTokensAfter, locale);
      setToast(before && after ? controls.compactDone(before, after) : controls.compactDoneUnknown);
      return true;
    } catch (error) {
      setToast(describeRunError(error, locale));
      return false;
    }
  };
  const commandActions: WorkbenchCommand[] = [
    { id: "composer", label: wb.focusComposer, action: focusComposer },
    ...(busy ? [] : [{ id: "new-session", label: wb.newSession, shortcut: shortcutText("new-session", macKeys, shortcuts), action: () => void newSession() }]),
    ...(!busy && canCreateManaged ? [{ id: "new-managed", label: wb.newManagedSession, action: requestManagedSession }] : []),
    { id: "new-window", label: wb.newWindow, action: () => void window.beichen.newWindow() },
    { id: "settings", label: wb.settings, shortcut: shortcutText("settings", macKeys, shortcuts), action: () => setSettingsOpen(true) },
    { id: "settings-appearance", label: locale === "zh" ? "外观设置：主题、字体" : "Appearance: theme and fonts", action: () => openSettingsTab("appearance") },
    { id: "settings-keyboard", label: locale === "zh" ? "自定义键盘快捷键" : "Customize keyboard shortcuts", action: () => openSettingsTab("keyboard") },
    { id: "language", label: locale === "zh" ? "切换界面语言为 English" : "Switch the language to 中文", action: () => setLocale(locale === "zh" ? "en" : "zh") },
    { id: "model", label: wb.chooseModel, action: () => openSettingsTab("models") },
    { id: "plugins", label: wb.extensions, action: () => openSettingsTab("plugins") },
    ...(pluginRuntime?.pluginCommandActions(pluginSnapshot.commands, locale, insertPluginCommand, () => { setCustomizeTab("plugins"); setView("customize"); }) ?? []),
    { id: "navigation", label: workbenchLayout.navigation ? wb.hideNavigation : wb.showNavigation, action: toggleNavigation },
    { id: "inspector", label: workbenchLayout.inspector ? wb.hideInspector : wb.showInspector, action: () => { setView("code"); toggleInspector(); } },
    ...(worktreesAvailable ? [{ id: "worktrees", label: wb.worktrees, action: () => openInspectorTab("worktrees") }] : []),
    ...(reviewFilesAvailable ? [{ id: "files", label: review.files, action: () => openInspectorTab("files") }] : []),
    ...(documentsApi ? [{ id: "documents", label: documentTitle, action: () => openInspectorTab("documents") }] : []),
    ...(reviewChangesAvailable ? [{ id: "changes", label: review.changes, action: () => openInspectorTab("changes") }] : []),
    ...(reviewChangesAvailable && window.beichen.codeReview ? [{ id: "code-review", label: codeReviewTitle, detail: "/code-review",
      action: () => {
        setCodeReviewIntent({ scope: indexScope, request: { mode: "all", instruction: "", requestId: crypto.randomUUID() } });
        openInspectorTab("changes");
      } }] : []),
    ...(workspaceIndex ? [{ id: "index", label: workspaceIndexTitle(locale), action: () => openInspectorTab("index") }] : []),
    ...(workbenchRules ? [{ id: "rules", label: rulesTitle, action: () => openInspectorTab("rules") }] : []),
    ...(skillLibraryApi ? [{ id: "skills", label: skillsTitle, action: () => openInspectorTab("skills") }] : []),
    ...(ecosystemApi ? [{ id: "ecosystem", label: ecosystem.title, action: () => openInspectorTab("ecosystem") }] : []),
    ...(worktreeArchiveApi ? [{ id: "archives", label: archiveTitle, action: () => openInspectorTab("archives") }] : []),
    ...(rewindAvailable ? [{ id: "rewind", label: rewind.title, detail: "/rewind", shortcut: "Esc Esc", action: showRewind }] : []),
    ...(browserAvailable ? [{ id: "browser", label: browser.title, action: () => openInspectorTab("browser") }] : []),
    ...(browserVerification ? [{ id: "browser-verification", label: browser.verificationTitle,
      action: () => openInspectorTab("browser-verification") }] : []),
    ...(webSettings ? [{ id: "web", label: webSettingsLabel, detail: wb.settings, action: () => openSettingsTab("web") }] : []),
    { id: "customize", label: shell.customize, action: () => setView("customize") },
    ...(operatorApi ? [{ id: "operator", label: operatorLabel, detail: "/grill-me", action: () => openInspectorTab("operator") }] : []),
    ...(artifactsAvailable ? [{ id: "artifacts", label: artifacts.title, action: () => openInspectorTab("artifacts") }] : []),
    ...(gitPublishApi ? [{ id: "publish", label: gitPublishLabel, detail: "commit · push · PR · CI", action: () => openInspectorTab("publish") }] : []),
    ...(sideChatApi ? [{ id: "side-chat", label: side.open, detail: "/btw", shortcut: shortcutText("side-chat", macKeys, shortcuts), action: () => showSideChat() }] : []),
    ...(terminalApi ? [{ id: "terminal", label: terminalLabel, shortcut: shortcutText("terminal", macKeys, shortcuts), action: focusTerminal }] : []),
    { id: "maximize", label: maxPane ? wb.restore : wb.expand, shortcut: shortcutText("maximize", macKeys, shortcuts), action: () => toggleMaxPane(focusedPaneRef.current) },
    ...(workbenchLayout.closed.length ? [{ id: "restore-pane", label: wb.restoreClosed, shortcut: shortcutText("restore-pane", macKeys, shortcuts), action: restorePanel }] : []),
    ...(missionAvailable ? [{ id: "view", label: missionVisible ? wb.switchToCode : wb.switchToMission, shortcut: shortcutText("toggle-view", macKeys, shortcuts),
      action: () => setView(missionVisible ? "code" : "mission") }] : []),
    ...(automationLabel ? [{ id: "automation", label: automationLabel, action: () => setView("automation") }] : []),
    ...(workflowLabel ? [{ id: "workflows", label: workflowLabel, detail: "/plan · /swarm · /run-workflow", action: () => setView("workflow") }] : []),
    ...(!busy && workbenchTree?.leafId && window.beichen.forkWorkbenchSession ? [{
      id: "fork", label: wb.fork, detail: sessionTitle, action: () => { if (workbenchTree.leafId) void requestWorkbenchFork(workbenchTree.leafId); },
    }] : []),
    ...(!busy && messages.length ? [{ id: "compact", label: wb.compactContext, action: () => void compactSession() }] : []),
    ...(sessionAttention.items.length ? [
      { id: "attention-next", label: attentionText.next, shortcut: shortcutText("attention-next", macKeys, shortcuts), action: () => jumpToAttention() },
      { id: "attention-read", label: attentionText.markAll, shortcut: shortcutText("mark-all-read", macKeys, shortcuts), action: markAllSessionsRead },
    ] : []),
    { id: "usage", label: wb.openUsage, action: () => { setView("code"); openUsage(); } },
    ...(workbench && !busy ? profiles.filter((profile) => profile.id !== config?.profile).map((profile) => ({ id: `profile-${profile.id}`,
      label: `${shell.responseProfile}: ${profile.labels?.[locale] ?? profile.label}`, detail: profile.subtitles?.[locale], action: () => applyProfile(profile.id) })) : []),
    { id: "theme", label: workbenchTone === "parchment" ? wb.charcoal : wb.parchment, action: toggleWorkbenchTone },
    { id: "locale", label: locale === "zh" ? "Switch to English" : "切换到中文", action: () => setLocale(locale === "zh" ? "en" : "zh") },
    { id: "density", label: prefs["appearance.density"] === "compact" ? wb.comfortable : wb.compact, action: toggleDensity },
    ...(isStreaming ? [{ id: "stop", label: wb.stop, shortcut: shortcutText("stop", macKeys, shortcuts), action: () => void stopRun() }] : []),
    { id: "shortcuts", label: SHORTCUTS_TITLE[locale], shortcut: shortcutText("shortcuts", macKeys, shortcuts), action: () => setShortcutSheetOpen(true) },
  ];
  const commandResults = busy ? [] : commandSessions.sessions.slice(0, 30).map((session) => ({
    id: `session-${session.id}`, label: session.title, detail: session.cwd, action: () => void selectSession(session),
  }));
  // Command center: Worktree checkout opens the lifecycle confirmation for that Worktree, keyboard first.
  const commandWorktrees = useCommandWorktrees(lifecycleApi, commandCenterOpen, indexScope);
  const [checkoutRequest, setCheckoutRequest] = useState<CheckoutRequest | null>(null);
  const worktreeCommands = busy ? [] : commandWorktrees.map((item) => ({
    id: `worktree-${item.workspaceId}`, group: wb.worktrees, scope: "worktrees" as const, label: `${wb.checkoutWorktree} · ${item.title}`, detail: item.branch,
    action: () => { setCheckoutRequest({ scope: indexScope, workspaceId: item.workspaceId, nonce: Date.now() }); openInspectorTab("worktrees"); },
  }));
  // Slash menu: composer commands grouped by function; Pi runtime commands are inserted and sent as typed.
  const slashCodeSurface = workbench && config?.surface === "codex";
  const slashCommands = [
    ...builtinSlashCommands(locale, {
      new: !busy ? () => void newSession() : undefined,
      fork: !busy && workbenchTree?.leafId && window.beichen.forkWorkbenchSession
        ? () => { if (workbenchTree.leafId) void requestWorkbenchFork(workbenchTree.leafId); } : undefined,
      rewind: rewindAvailable ? showRewind : undefined,
      compact: !busy && messages.length ? () => void compactSession() : undefined,
      btw: Boolean(sideChatApi),
      "grill-me": Boolean(operatorApi),
      generative_ui: artifactsAvailable, // r3-missions
      plan: Boolean(workflowApi), swarm: Boolean(workflowApi), "run-workflow": Boolean(workflowApi),
      mission: missionAvailable ? () => setView(missionVisible ? "code" : "mission") : undefined,
      changes: reviewChangesAvailable ? () => openInspectorTab("changes") : undefined,
      terminal: terminalApi ? focusTerminal : undefined,
      usage: () => { setView("code"); openUsage(); },
      model: () => openSettingsTab("models"),
      settings: () => openSettingsTab("general"),
    }),
    ...piSlashCommands(commands),
  ];
  // r4-plugins: plugin commands are namespaced; the bare name also works when it is unambiguous.
  pluginCommandsRef.current = { commands: pluginSnapshot.commands, reserved: slashCommands.flatMap((command) => [command.name, ...(command.aliases ?? [])]) };
  if (pluginRuntime) slashCommands.push(...pluginRuntime.pluginSlashCommands(pluginSnapshot.commands, (command) => insertPluginCommand(command), pluginCommandsRef.current.reserved));
  const slash = useWorkbenchSlashMenu({ draft: input, commands: slashCommands, textareaRef: composerRef, setDraft: setInput,
    disabled: !slashCodeSurface || !securityNoticeAccepted });
  // The ghost suggestion and the slash or @ menus never show together.
  const composerGhost = slash.open || (workspaceIndex && mentions.open) ? undefined : composerSuggestion.visible;
  // general.preventSleep: the main process holds a power-save blocker while a turn runs in this window.
  const keepAwake = Boolean(isStreaming && preferences["general.preventSleep"]);
  useEffect(() => { void window.beichen.setPreventSleep?.(keepAwake); }, [keepAwake]);
  workbenchKeyHandler.current = (event) => {
    const modal = Boolean(settingsOpen || firstRunOpen || authPrompt || extensionDialog || workbenchSessionEditor || commandCenterOpen ||
      shortcutSheetOpen || workbenchFork || document.querySelector("dialog[open]"));
    const tap = rewindEscapeTap(lastRewindEscape.current, performance.now(), {
      key: event.key,
      composerFocused: document.activeElement === composerRef.current,
      draft: input,
      attachments: attachments.length,
      modal: modal || !rewindAvailable || !securityNoticeAccepted || event.defaultPrevented,
      busy,
      composing: event.isComposing || event.keyCode === 229,
      repeat: event.repeat,
      modified: event.ctrlKey || event.metaKey || event.altKey || event.shiftKey,
    });
    lastRewindEscape.current = tap.previous;
    if (tap.open) {
      event.preventDefault();
      showRewind();
      return;
    }
    // Esc exits Customize cleanly back to the previous surface/view (even when Customize was opened from Chat).
    if (customizeVisible && securityNoticeAccepted && !modal && !event.defaultPrevented && !event.isComposing && !event.repeat
      && event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      exitCustomize();
      return;
    }
    // Chat has no window shortcuts, except the one its title bar shows: Ctrl+K goes to the sidebar search.
    if (!workbench && securityNoticeAccepted && !modal && !event.defaultPrevented && !event.isComposing && !event.repeat
      && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
      event.preventDefault();
      openCommandCenter();
      return;
    }
    if (!workbench || !securityNoticeAccepted || event.defaultPrevented || event.isComposing || event.repeat) return;
    if (modal) return;
    // ---- r3-ux: window shortcuts come from src/keyboard/workbenchKeymap.ts (also shown by the Ctrl+/ cheat sheet) ----
    const jumpTurnBy = (direction: "previous" | "next") => {
      if (!turnKey({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
        altGraph: event.getModifierState("AltGraph") }, document.activeElement) || !conversationVisible || !workbenchTurns.length) return false;
      // "[" and "]" move between user turns while reading the transcript (W07).
      const rowIndex = new Map(conversationRows.rows.map((row, index) => [row.id, index]));
      const turnRows = workbenchTurns.map((turn) => rowIndex.get(turn.id)).filter((index): index is number => index !== undefined);
      // The reference is the focused transcript row, else the end when following new output, else the top visible row.
      const focusedRow = document.activeElement?.closest<HTMLElement>("[data-transcript-row]")?.dataset.transcriptRow;
      const position = transcriptViewport.current?.capture();
      const anchor = focusedRow && rowIndex.has(focusedRow) ? { index: rowIndex.get(focusedRow) as number, offset: 0 }
        : position?.following ? { index: conversationRows.rows.length, offset: 0 } : position?.anchor;
      const target = adjacentTurn(turnRows, anchor, direction);
      if (target === undefined) return false;
      jumpToTurn(conversationRows.rows[target].id);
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
          // Esc stops the run from the composer (work so far is kept); menus and dialogs consume Esc before this.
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
        // close-pane, sessions, model-menu, rename-session and zoom load with the keymap (src/keyboard/shortcutActions.ts).
        default: return runLoadedShortcut(id, { event, busy, sessions: navigationData.sessions, sessionId: sessionStats?.sessionId,
          select: (session) => void selectSession(session), rename: window.beichen.updateWorkbenchSession ? setWorkbenchSessionEditor : undefined,
          zoom: preferences["appearance.zoom"] });
      }
    };
    for (const id of matchShortcuts({ type: event.type, key: event.key, code: event.code, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
      shiftKey: event.shiftKey, altKey: event.altKey, altGraph: event.getModifierState("AltGraph") }, shortcuts)) {
      if (runShortcut(id)) {
        event.preventDefault();
        return;
      }
    }
    // ---- end window shortcuts ----
  };
  useEffect(() => {
    const handleKey = (event: globalThis.KeyboardEvent) => workbenchKeyHandler.current(event);
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  // ---- Round 4 shell state (hooks stay above the boot-screen return) ----
  const [usagePin, setUsagePin] = useState(0);
  const [environmentOpen, setEnvironmentOpen] = useState(false);
  // Ctrl+F: the find bar searches the transcript data (the list is virtualised); `token` re-focuses an open bar.
  const [find, setFind] = useState<{ open: boolean; token: number }>({ open: false, token: 0 });
  const findReturnFocus = useRef<HTMLElement | null>(null);
  const openFind = () => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !active.closest(".wb-find-bar")) findReturnFocus.current = active;
    setFind((current) => ({ open: true, token: current.token + 1 }));
  };
  const closeFind = useCallback(() => {
    setFind((current) => ({ ...current, open: false }));
    const target = findReturnFocus.current?.isConnected ? findReturnFocus.current : composerRef.current;
    window.requestAnimationFrame(() => target?.focus());
  }, []);
  const findRows = useMemo(() => !find.open ? [] : [...conversationRows.rows, ...(liveRow ? [liveRow] : [])].flatMap((row) =>
    row.value.kind === "message" ? [{ id: row.id, text: plainMessageText(row.value.entry.message) }] : []), [conversationRows, find.open, liveRow]);
  const revealFindRow = useCallback((id: string) => { transcriptViewport.current?.reveal(id, { align: "center" }); }, []);
  useEffect(() => { if (!conversationVisible || settingsOpen) setFind((current) => current.open ? { ...current, open: false } : current); }, [conversationVisible, settingsOpen]);
  const [changesSummary, setChangesSummary] = useState<{ scope: string; branch?: string; added: number; removed: number; files: number } | null>(null);
  const changesApi = reviewChangesAvailable && sessionStats?.sessionId ? window.beichen.listWorkbenchChanges : undefined;
  const runStartFiles = useRef<number | null>(null);
  const autoOpenChanges = useRef<() => void>(() => undefined);
  autoOpenChanges.current = () => {
    if (prefs["interface.inspectorAutoOpen"] && !workbenchLayout.inspector && workbenchView === "code" && !maxPane) {
      updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, "changes"));
    }
  };
  useEffect(() => {
    if (isStreaming) runStartFiles.current = changesSummary?.scope === indexScope ? changesSummary.files : 0;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStreaming]);
  useEffect(() => {
    if (!changesApi || isStreaming) return;
    let live = true;
    const scope = indexScope;
    const timer = window.setTimeout(() => {
      void changesApi().then((value) => {
        if (!live) return;
        const files = value.totals?.files ?? value.entries.length;
        setChangesSummary({ scope, branch: value.branch ?? undefined, files, added: value.totals?.added ?? 0, removed: value.totals?.removed ?? 0 });
        // Open the inspector on its own when the turn that just ended produced changes (interface.inspectorAutoOpen).
        const before = runStartFiles.current;
        runStartFiles.current = null;
        if (before !== null && files > before) autoOpenChanges.current();
      }, () => { if (live) setChangesSummary(null); });
    }, 250);
    return () => { live = false; window.clearTimeout(timer); };
  }, [changesApi, indexScope, isStreaming, workbenchRevision]);
  const changes = changesSummary?.scope === indexScope ? changesSummary : null;
  useEffect(() => { setEnvironmentOpen(false); }, [indexScope]);

  // Every theme change (Settings, command center, another window, a plugin theme) lands in one frame.
  const themeKey = `${theme}|${pluginTheme?.id ?? ""}|${prefs["appearance.accent"]}`;
  const lastThemeKey = useRef(themeKey);
  useLayoutEffect(() => {
    if (lastThemeKey.current === themeKey) return;
    lastThemeKey.current = themeKey;
    switchThemeAtomically(() => undefined);
  }, [themeKey]);
  // Native caption buttons take the colour of the surface under them and the muted text colour.
  useEffect(() => {
    const set = window.beichen.setTitleBarOverlay;
    if (!set) return;
    const frame = window.requestAnimationFrame(() => {
      const shellNode = document.querySelector<HTMLElement>(".app-shell");
      if (!shellNode) return;
      const probe = document.createElement("span");
      shellNode.append(probe);
      const resolve = (token: string) => {
        probe.style.color = `var(${token})`;
        const match = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g);
        return match ? "#" + match.slice(0, 3).map((part) => Math.round(Number(part)).toString(16).padStart(2, "0")).join("") : "";
      };
      const color = resolve("--wb-canvas");
      const symbolColor = resolve("--wb-muted");
      probe.remove();
      const height = prefs["appearance.density"] === "compact" ? 40 : prefs["appearance.density"] === "spacious" ? 48 : 44;
      if (color && symbolColor) void set({ color, symbolColor, height }).catch(() => undefined);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [theme, pluginTheme, prefs, bootstrap]);
  // "Open Customize at tab X" from Settings, plugins and the command center (beichen:open-customize).
  useEffect(() => {
    const open = (event: Event) => {
      const tab = (event as CustomEvent<{ tab?: string }>).detail?.tab;
      const known: CustomizeTab[] = ["plugins", "agents", "skills", "mcp", "rules", "memory", "commands"];
      const next = tab === "instructions" ? "rules" : known.find((item) => item === tab);
      if (next) setCustomizeTab(next);
      setWorkbenchView("customize");
      setMaxPane(null);
    };
    window.addEventListener("beichen:open-customize", open);
    return () => window.removeEventListener("beichen:open-customize", open);
  }, []);
  const [bootSlow, setBootSlow] = useState(false);
  // Failed-turn Retry: put the last prompt back and send it once the draft has rendered.
  const [retryPending, setRetryPending] = useState(false);
  const sendRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!retryPending) return;
    setRetryPending(false);
    sendRef.current();
  }, [retryPending]);
  const failedTurnActions = useMemo(() => ({
    retry: () => {
      const last = [...messages].reverse().find((message) => message.role === "user");
      const text = last ? textFromContent(last.content).trim() : "";
      if (!text) return;
      setInput(text);
      setRetryPending(true);
    },
    changeModel: () => {
      const pill = document.querySelector<HTMLButtonElement>(".model-summary-pill:not(:disabled)");
      if (pill) pill.click();
      else openSettingsTab("models");
    },
  }), [messages]);
  // A turn that ends in an error pins the transcript to its end, so the recovery row is in view (R5-P0-3).
  const lastMessage = messages[messages.length - 1];
  const failedTurnKey = lastMessage?.role === "assistant" && (lastMessage.stopReason === "error" || lastMessage.errorMessage)
    ? `${lastMessage.timestamp ?? messages.length}` : "";
  useEffect(() => {
    if (failedTurnKey) transcriptViewport.current?.setFollowing(true);
  }, [failedTurnKey]);
  sendRef.current = () => { void sendPrompt(); };
  useEffect(() => {
    if (config && bootstrap) return;
    const timer = window.setTimeout(() => setBootSlow(true), 10_000);
    return () => window.clearTimeout(timer);
  }, [config, bootstrap]);

  if (!config || !bootstrap || !ui) {
    const failed = isTerminalBackendStatus(backendStatus.state);
    const bootCopy = locale === "zh"
      ? { starting: "正在启动…", slow: "仍在启动，比平时慢一些。", failed: "启动失败", failedHint: "北辰 Pi 没能启动。请重试；如果问题还在，复制诊断信息再反馈。", details: "详细信息", retry: "重试", logs: "打开日志", models: "设置 › 模型", copy: "复制诊断信息" }
      : { starting: "Starting…", slow: "Still starting. This is taking longer than usual.", failed: "Could not start", failedHint: "北辰 Pi could not start. Try again, and copy the diagnostics if it keeps happening.", details: "Details", retry: "Retry", logs: "Open logs", models: "Settings › Models", copy: "Copy diagnostics" };
    return (
      <div className={`app-shell workbench-shell theme-${theme} locale-${locale}`} {...appearance}
        data-workbench-tone={appearance["data-theme-dark"] === "true" ? "charcoal" : "parchment"}>
        <div className="shell-boot boot-screen" role="status" aria-live="polite">
          <div className="shell-boot-drag" aria-hidden="true" />
          <BrandMark size={40} />
          <h1>{failed ? bootCopy.failed : "北辰 Pi"}</h1>
          <p>{failed ? bootCopy.failedHint : bootSlow ? bootCopy.slow : bootCopy.starting}</p>
          {failed && backendStatus.message ? <details className="shell-boot-details"><summary>{bootCopy.details}</summary><pre>{backendStatus.message}</pre></details> : null}
          {failed || bootSlow ? <div className="shell-boot-actions">
            <button type="button" className="wb-btn wb-btn--primary" onClick={() => window.location.reload()}>{bootCopy.retry}</button>
            <button type="button" className="wb-btn" onClick={() => void navigator.clipboard.writeText(`北辰 Pi\n${navigator.userAgent}\n${backendStatus.state}: ${backendStatus.message ?? ""}`)}>{bootCopy.copy}</button>
          </div> : null}
        </div>
      </div>
    );
  }

  // Round 4: Rules, Skills and MCP are configuration; they live on the Customize page (spec §4.5, §6.1).
  const customizePanels: Partial<Record<"agents" | "skills" | "mcp" | "rules" | "commands" | "memory", ReactNode>> = {
    ...(agentStudioApi ? { agents: mountAgents ? <Suspense fallback={null}>
      <DeferredAgentStudioPanel key={indexScope} locale={locale} cwd={config.cwd} />
    </Suspense> : null } : {}),
    ...(workbenchRules ? { rules: mountRules ? <Suspense fallback={null}>
      <DeferredRulesPanel key={rulesScope} api={workbenchRules} locale={locale} scopeKey={rulesScope} />
    </Suspense> : null } : {}),
    ...(skillLibraryApi ? { skills: mountSkillLibrary ? <Suspense fallback={null}>
      <DeferredSkillLibraryPanel key={indexScope} api={skillLibraryApi} locale={locale} scopeKey={indexScope} active={skillLibraryVisible} />
    </Suspense> : null } : {}),
    ...(ecosystemApi ? { mcp: mountEcosystem ? <Suspense fallback={null}>
      <DeferredEcosystemPanel api={ecosystemApi} locale={locale} projectRoot={config.cwd}
        onOpenProject={async (selected) => {
          if (busy) throw new Error("ecosystem_unavailable");
          const { projectRoot } = await ecosystemApi.resolveProject(selected);
          if (indexScopeRef.current !== indexScope || !await restartWith({ cwd: projectRoot })) throw new Error("ecosystem_unavailable");
        }} />
    </Suspense> : null } : {}),
    ...(memoryApi ? { memory: mountMemory ? <Suspense fallback={null}>
      <DeferredMemoryPanel key={indexScope} locale={locale} cwd={config.cwd} placement="customize" />
    </Suspense> : null } : {}),
  };
  // r4-settings: one props object for the Settings center and the first-run setup (which reuses the Models page).
  const settingsProps: Omit<SettingsPanelProps, "open" | "onClose"> = {
    activeTab: settingsTab,
    setActiveTab: setSettingsTab,
    config,
    profiles,
    providers,
    selectedProvider,
    setSelectedProvider,
    providerPicked,
    onPickProvider: () => setPickedAuthModes((current) => (current[authMode] ? current : { ...current, [authMode]: true })),
    authMode,
    setAuthMode,
    models: providerModels,
    selectedModel,
    setSelectedModel,
    customApis,
    customApiFormOpen: bootstrap.customApiFormOverride,
    commands,
    busy,
    onPickDirectory: () => void pickDirectory(),
    onNewWindow: () => window.beichen.newWindow(),
    onConnect: () => void connectProvider(),
    onLogout: () => void logoutProvider(),
    onApplyModel: () => void applySelectedModel(),
    onSaveCustomApi: saveCustomApi,
    onDeleteCustomApi: removeCustomApi,
    onProfile: applyProfile,
    onContextPolicy: (contextPolicy) => changeContextSettings({ contextPolicy }),
    onContextTarget: (contextTargetTokens) => changeContextSettings({ contextTargetTokens }),
    onInsertCommand: insertCommand,
    onOpenPluginRoot: () => void window.beichen.openPluginRoot(),
    locale,
    theme,
    t,
    onTheme: (next) => switchThemeAtomically(() => setTheme(next as VisualTheme)),
    appVersion: bootstrap.appVersion,
    platform: bootstrap.platform,
    thinkingLevel,
    thinkingOptions,
    onThinking: (level) => void changeRuntimeThinking(level),
    permissionMode: permissionStatus?.mode ?? config.permissionMode,
    onPermissionMode: permissionStatus && window.beichen.setWorkbenchPermissionMode ? (mode) => void changePermissionMode(mode) : undefined,
    composerSuggestions: config.composerSuggestions === true,
    onComposerSuggestions: composerAssistApi ? (enabled) => void restartWith({ composerSuggestions: enabled }) : undefined,
    webSettings,
    webScopeKey: indexScope,
    layout: workbench ? { navigation: workbenchLayout.navigation, inspector: Boolean(workbenchLayout.inspector), inspectorSide: workbenchLayout.inspectorSide } : undefined,
    onLayout: workbench ? (patch) => updateWorkbenchLayout((layout) => ({
          ...layout,
          ...(patch.navigation === undefined ? {} : { navigation: patch.navigation }),
          ...(patch.inspector === undefined ? {} : { inspector: patch.inspector ? layout.inspector ?? "details" : null }),
          ...(patch.inspectorSide === undefined ? {} : { inspectorSide: patch.inspectorSide }),
        })) : undefined,
    onResetLayout: workbench ? () => updateWorkbenchLayout(() => ({ ...DEFAULT_WORKBENCH_LAYOUT, inspector: null })) : undefined,
  };
  // A model is ready when a provider is connected or a custom API is configured (the first-run model step says so).
  const modelReady = providers.some((provider) => provider.ready) || customApis.length > 0 || engineModels.length > 0;
  const realConfiguredModel = realModelId(config.modelId);
  const currentModelSelection = config.provider && realConfiguredModel ? { provider: config.provider, modelId: realConfiguredModel, thinkingLevel } : undefined;
  // The dot says something only when something needs attention: no model, a failed engine, or a start in progress.
  const modelNameNow = activeModel?.name || realModelId(config.modelId);
  const connectionDot = backendStatus.state === "ready"
    ? (modelNameNow || modelReady ? undefined : { state: "none" as const, label: shell.connectionNone })
    : isTerminalBackendStatus(backendStatus.state)
      ? { state: "error" as const, label: shell.connection(`${modelNameNow || t("chooseModel")} · ${wb.failed}`) }
      : { state: "starting" as const, label: shell.connection(`${modelNameNow || t("chooseModel")} · ${wb.starting}`) };


  const reviewPanels = [
    ...(reviewFilesAvailable ? [{
      tab: "files" as const, label: review.files,
      panel: <Suspense fallback={null}><DeferredFileEditor cwd={config.cwd} active={inspectorShows("files")} busy={busy}
        revision={workbenchRevision} locale={locale} onSaved={refreshWorkbenchViews} onQuote={insertReviewText}
        sourceRequest={sourceRequest} onDocument={documentsApi ? (path) => {
          setDocumentTarget({ scope: indexScope, source: { path } });
          openInspectorTab("documents");
        } : undefined} /></Suspense>,
    }] : []),
    ...(documentsApi ? [{
      tab: "documents" as const, label: documentTitle,
      panel: inspectorShows("documents") ? <Suspense fallback={null}>
        <DeferredDocumentPreview scopeKey={indexScope} locale={locale} actions={documentsApi}
          source={nextDocument?.source} attachment={nextDocument?.attachment}
          onAttachPdfPage={sessionStats?.sessionId ? (evidence) => {
            if (attachmentsRef.current.length + pendingAttachmentCountRef.current >= MAX_ATTACHMENTS) {
              setToast(t("attachmentLimit"));
              return;
            }
            replaceAttachments([...attachmentsRef.current, { kind: "pdf", name: evidence.name, scope: indexScope, evidence }]);
          } : undefined} />
      </Suspense> : null,
    }] : []),
    ...(reviewChangesAvailable ? [{
      tab: "changes" as const, label: review.changes,
      panel: <Suspense fallback={null}><DeferredReviewWorkspace cwd={config.cwd} scopeKey={indexScope}
        active={inspectorShows("changes")} busy={busy}
        revision={workbenchRevision} locale={locale} onChanged={refreshWorkbenchViews} onReview={insertReviewText}
        codeReview={window.beichen.codeReview} models={engineModels} allowedThinkingLevels={thinkingOptions}
        currentModel={currentModelSelection}
        intent={codeReviewIntent?.scope === indexScope ? codeReviewIntent.request : undefined} /></Suspense>,
    }] : []),
    ...(workspaceIndex ? [{
      tab: "index" as const, label: workspaceIndexTitle(locale),
      panel: inspectorShows("index") ? <Suspense fallback={null}>
        <DeferredIndexPanel key={indexScope} api={workspaceIndex} locale={locale}
          branch={indexBranch?.scope === indexScope ? indexBranch.hit : undefined} onOpen={openIndexSource} />
      </Suspense> : null,
    }] : []),
    ...(worktreeArchiveApi && sessionStats?.sessionId ? [{
      tab: "archives" as const, label: archiveTitle,
      panel: inspectorShows("archives") ? <Suspense fallback={null}>
        <DeferredArchivePanel key={JSON.stringify([config.cwd, sessionStats.sessionId])} api={worktreeArchiveApi}
          locale={locale} sessionId={sessionStats.sessionId} onSaved={refreshWorkbenchViews} onRestored={selectSession} />
      </Suspense> : null,
    }] : []),
    ...(rewindAvailable ? [{
      tab: "rewind" as const, label: rewind.title,
      panel: <Suspense fallback={null}><DeferredRewind sessionId={sessionStats?.sessionId} tree={treeInView} locale={locale}
        active={inspectorShows("rewind")} busy={busy} revision={workbenchRevision}
        onRestoring={setRewinding} onRestored={(result) => refreshAfterRewind(result.conversationRestored ? result.session : undefined)}
        onSummarized={refreshAfterRewind} /></Suspense>,
    }] : []),
    ...(browserAvailable ? [{
      tab: "browser" as const, label: browser.title,
      panel: mountBrowserPreview ? <Suspense fallback={null}>
        <DeferredBrowserPreview cwd={config.cwd} sessionId={sessionStats?.sessionId} locale={locale} active={browserVisible}
          covered={Boolean(settingsOpen || authPrompt || extensionDialog || commandCenterOpen || workbenchFork ||
            workbenchSessionEditor || !securityNoticeAccepted)} />
      </Suspense> : null,
    }] : []),
    ...(browserVerification ? [{
      tab: "browser-verification" as const, label: browser.verificationTitle,
      panel: mountBrowserVerification ? <Suspense fallback={null}>
        <DeferredBrowserVerification api={browserVerification} locale={locale} scopeKey={indexScope} />
      </Suspense> : null,
    }] : []),
    ...(operatorApi ? [{
      tab: "operator" as const, label: operatorLabel,
      panel: operatorInspectorVisible ? <Suspense fallback={null}>
        <DeferredOperatorPanel key={indexScope} api={operatorApi} locale={locale} scopeKey={indexScope} placement="inspector" />
      </Suspense> : null,
    }] : []),
    ...(artifactsAvailable ? [{
      tab: "artifacts" as const, label: artifacts.title,
      panel: mountArtifacts ? <Suspense fallback={null}>
        <DeferredArtifactsPanel key={indexScope} locale={locale} active={artifactsVisible} canDeliver={!switching} streaming={isStreaming}
          onSource={reviewFilesAvailable ? (source) => {
            setSourceRequest({ cwd: config.cwd, source });
            openInspectorTab("files");
          } : undefined} />
      </Suspense> : null,
    }] : []),
    ...(gitPublishApi ? [{
      tab: "publish" as const, label: gitPublishLabel,
      panel: inspectorShows("publish") ? <Suspense fallback={null}>
        <DeferredGitPublish scopeKey={indexScope} locale={locale} api={gitPublishApi}
          currentModel={currentModelSelection}
          onOpenWorkflow={workflowApi ? (id) => {
            setWorkflowFocus({ scope: indexScope, request: { id, requestId: crypto.randomUUID() } });
            setView("workflow");
          } : undefined} />
      </Suspense> : null,
    }] : []),
    ...(sideChatPaneApi ? [{
      tab: "side-chat" as const, label: side.title, offered: sideChatOpen,
      panel: <Suspense fallback={null}><DeferredSideChat api={sideChatPaneApi} open={sideChatOpen} visible={inspectorShows("side-chat")}
        scope={sideScope} locale={locale} initialQuestion={sideChatContext?.question} dismiss={dismissSideChat} /></Suspense>,
    }] : []),
    ...(runContextApi ? [{
      tab: "project" as const, label: projectEnvLabel,
      panel: inspectorShows("project") ? <Suspense fallback={null}>
        <DeferredProjectEnvironment runContext={runContextApi} projectSet={window.beichen.projectSet} environments={window.beichen.environments}
          outsideApprovals={outsideApprovalApi} context={runContext.context} failure={runContext.failure} locale={locale}
          scopeKey={indexScope} revision={projectEnvRevision} onRefresh={runContext.refresh} onAttach={projectRefs.attach} />
      </Suspense> : null,
    }] : []),
    ...(terminalApi ? [{
      tab: "terminal" as const, label: terminalLabel,
      panel: terminalFocusRequest || terminalVisible ? <Suspense fallback={null}>
        <DeferredTerminalPanel api={terminalApi} cwd={config.cwd} sessionId={sessionStats?.sessionId} locale={locale}
          tone={workbenchTone === "parchment" ? "parchment" : "charcoal"} visible={terminalVisible}
          focusRequest={terminalFocusRequest} onVisibilityChange={(visible) => {
            if (!visible) updateWorkbenchLayout((layout) => layout.inspector === "terminal" ? setWorkbenchInspector(layout, "details") : layout);
          }} />
      </Suspense> : null,
    }] : []),
    ...(memoryApi ? [{
      tab: "memory" as const, label: paneTitles[locale].memory,
      panel: inspectorShows("memory") ? <Suspense fallback={null}>
        <DeferredMemoryPanel key={indexScope} locale={locale} cwd={config.cwd} placement="inspector" />
      </Suspense> : null,
    }] : []),
  ];

  // ---- Round 4 shell: title bar, sidebar, environment popover, composer controls, inspector launcher ----
  const chatSurface = !workbench;
  const runCtx = runContext.context;
  const runWarningLabel = runContextApi && runContext.failure ? (locale === "zh" ? "环境异常" : "Env error")
    : permissionStatus?.mode === "bypass" ? (locale === "zh" ? "已绕过审批" : "Bypass")
    : runCtx?.network.policy === "internet-client" ? (locale === "zh" ? "网络已开放" : "Network on")
    : undefined;
  const runWarning = runContextApi && runContext.failure ? (locale === "zh" ? "运行环境读取失败" : "Run context could not be read")
    : permissionStatus?.mode === "bypass" ? (locale === "zh" ? "已绕过权限审批" : "Bypass permissions is on")
    : runCtx?.network.policy === "internet-client" ? (locale === "zh" ? "本会话允许联网" : "Network access is allowed")
    : undefined;
  // The missing-worktree sentence is replaced inside the popover by its Worktree row and its action.
  // Not being in a worktree is the normal case: no badge. Any other reason commands cannot run is a quiet note in the popover.
  const noWorktreeReason = Boolean(permissionStatus && !permissionStatus.shell.available && !runCtx?.worktree && permissionStatus.shell.reason?.startsWith("当前会话尚未绑定"));
  const shellNote = permissionStatus && !permissionStatus.shell.available && !noWorktreeReason
    ? (shellReasonText(permissionStatus.shell.reason, locale) || (locale === "zh" ? "暂时无法运行命令" : "Commands cannot run right now")) : undefined;
  const breadcrumb = workbench && prefs["interface.breadcrumb"] ? {
    project: workspaceLabel(config.cwd), path: config.cwd,
    branch: runCtx?.worktree?.branch || changes?.branch || undefined,
    environment: runCtx ? paneTitles[locale].environment[runCtx.environment.kind] ?? runCtx.environment.kind : undefined,
    warning: runWarning,
    warningLabel: runWarningLabel,
  } : null;
  const currentSession = navigationData.sessions.find((session) => session.id === sessionStats?.sessionId);
  const updateSession = window.beichen.updateWorkbenchSession;
  const patchSession = updateSession ? (session: WorkbenchSession, patch: WorkbenchSessionPatch) => {
    void updateSession(session.id, patch).then(() => setWorkbenchRevision((value) => value + 1),
      (error: unknown) => setToast(describeRunError(error, locale)));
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
      // P2-1: the transcript as Markdown (prompts as quotes, replies as written), ready to paste anywhere.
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
  const waitingCount = sessionAttention.items.filter((item) => item.status === "waiting").length;
  const agentTabs: Array<{ id: "mission" | "workflow" | "automation"; label: string }> = [
    ...(workbench && missionAvailable ? [{ id: "mission" as const, label: shell.missions }] : []),
    ...(workflowLabel ? [{ id: "workflow" as const, label: shell.workflows }] : []),
    ...(automationLabel ? [{ id: "automation" as const, label: shell.automations }] : []),
  ];
  const agentsHeader = (current: "mission" | "workflow" | "automation") => <header className="shell-agents-tabs">
    <p>{shell.agentsDescription[current]}</p>
    <div className="wb-tabs" role="tablist" aria-label={shell.agents}>
      {agentTabs.map((tab) => <button key={tab.id} type="button" role="tab" className="wb-tab" aria-selected={tab.id === current}
        tabIndex={tab.id === current ? 0 : -1} data-agents-tab={tab.id} onClick={() => setView(tab.id)}
        onKeyDown={(event) => {
          const index = agentTabs.findIndex((item) => item.id === tab.id);
          const next = event.key === "ArrowRight" ? agentTabs[(index + 1) % agentTabs.length] : event.key === "ArrowLeft" ? agentTabs[(index + agentTabs.length - 1) % agentTabs.length] : undefined;
          if (!next) return;
          event.preventDefault();
          setView(next.id);
          window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-agents-tab="${next.id}"]`)?.focus());
        }}>{tab.label}</button>)}
    </div>
  </header>;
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
  const launcher: LauncherEntry[] = workbench ? [
    ...(reviewChangesAvailable ? [{ id: "changes", label: review.changes, group: "review" as const, open: inspectorOpen("changes"), onSelect: () => openInspectorTab("changes") }] : []),
    ...(reviewFilesAvailable ? [{ id: "files", label: review.files, group: "review" as const, open: inspectorOpen("files"), onSelect: () => openInspectorTab("files") }] : []),
    ...(reviewChangesAvailable && window.beichen.codeReview ? [{ id: "code-review", label: codeReviewTitle, group: "review" as const, onSelect: () => {
      setCodeReviewIntent({ scope: indexScope, request: { mode: "all", instruction: "", requestId: crypto.randomUUID() } });
      openInspectorTab("changes");
    } }] : []),
    ...(rewindAvailable ? [{ id: "rewind", label: rewind.title, group: "review" as const, open: inspectorOpen("rewind"), onSelect: showRewind }] : []),
    ...(terminalApi ? [{ id: "terminal", label: terminalLabel, group: "run" as const, open: inspectorOpen("terminal"), onSelect: focusTerminal }] : []),
    ...(browserAvailable ? [{ id: "browser", label: browser.title, group: "run" as const, open: inspectorOpen("browser"), onSelect: () => openInspectorTab("browser") }] : []),
    ...(browserVerification ? [{ id: "browser-verification", label: browser.verificationTitle, group: "run" as const, open: inspectorOpen("browser-verification"),
      onSelect: () => openInspectorTab("browser-verification") }] : []),
    ...(documentsApi ? [{ id: "documents", label: documentTitle, group: "run" as const, open: inspectorOpen("documents"), onSelect: () => openInspectorTab("documents") }] : []),
    { id: "details", label: wb.details, group: "session" as const, open: inspectorOpen("details"), onSelect: () => openInspectorTab("details") },
    ...(artifactsAvailable ? [{ id: "artifacts", label: artifacts.title, group: "session" as const, open: inspectorOpen("artifacts"), onSelect: () => openInspectorTab("artifacts") }] : []),
    ...(sideChatApi ? [{ id: "side-chat", label: side.title, group: "session" as const, open: inspectorOpen("side-chat"), onSelect: () => showSideChat() }] : []),
    ...(worktreesAvailable || lifecycleApi ? [{ id: "worktrees", label: wb.worktrees, group: "session" as const, open: inspectorOpen("worktrees"), onSelect: () => openInspectorTab("worktrees") }] : []),
    ...(gitPublishApi ? [{ id: "publish", label: gitPublishLabel, group: "session" as const, open: inspectorOpen("publish"), onSelect: () => openInspectorTab("publish") }] : []),
    ...(worktreeArchiveApi ? [{ id: "archives", label: archiveTitle, group: "session" as const, open: inspectorOpen("archives"), onSelect: () => openInspectorTab("archives") }] : []),
    ...(operatorApi ? [{ id: "operator", label: operatorLabel, group: "agent" as const, open: inspectorOpen("operator"), onSelect: () => openInspectorTab("operator") }] : []),
    ...(runContextApi ? [{ id: "project", label: projectEnvLabel, group: "agent" as const, open: inspectorOpen("project"), onSelect: () => openInspectorTab("project") }] : []),
    ...(workspaceIndex ? [{ id: "index", label: workspaceIndexTitle(locale), group: "agent" as const, open: inspectorOpen("index"), onSelect: () => openInspectorTab("index") }] : []),
    ...(memoryApi ? [{ id: "memory", label: paneTitles[locale].memory, group: "agent" as const, open: inspectorOpen("memory"), onSelect: () => openInspectorTab("memory") }] : []),
    ...(workbenchRules ? [{ id: "rules", label: rulesTitle, group: "configure" as const, onSelect: () => openInspectorTab("rules") }] : []),
    ...(skillLibraryApi ? [{ id: "skills", label: skillsTitle, group: "configure" as const, onSelect: () => openInspectorTab("skills") }] : []),
    ...(ecosystemApi ? [{ id: "ecosystem", label: ecosystem.title, group: "configure" as const, onSelect: () => openInspectorTab("ecosystem") }] : []),
    ...(webSettings ? [{ id: "web", label: shell.webTools, group: "configure" as const, onSelect: () => openInspectorTab("web") }] : []),
  ] : [];
  const contextMeter = isCompacting ? t("compacting") : contextPercent == null
    ? compactionEstimate != null && contextWindow ? `${t("context")} ≈${formatPercent(compactionEstimate / contextWindow * 100)}%` : t("contextReady")
    : `${t("context")} ${formatPercent(contextPercent)}%`;
  const insertComposerText = (value: string) => {
    const field = composerRef.current;
    if (!field) return;
    field.focus();
    // execCommand keeps the native undo stack and fires the input event the mention and slash menus read.
    if (!document.execCommand("insertText", false, value)) setInput((current) => current + value);
  };
  const showRunStrip = Boolean(runContextApi && prefs["interface.runContext"]);
  const suggestions = workbench ? [t("suggestionCode1"), t("suggestionCode2"), t("suggestionCode3")] : [t("suggestionChat1"), t("suggestionChat2"), t("suggestionChat3")];

  return (
    // Paper keeps the legacy light-theme rules of older panels through theme-cream; its own palette wins.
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
      <TitleBar locale={locale} navigation={navigationVisible} onToggleNavigation={toggleNavigation}
        title={settingsOpen ? (locale === "zh" ? "设置" : "Settings") : customizeVisible ? shell.customizeTitle : secondaryViewVisible ? shell.agents
          : chatSurface ? (sessions.find((session) => session.id === sessionStats?.sessionId)?.title ?? wb.chat) : sessionTitle}
        editable={workbench && !pageChrome} onRename={renameSession}
        sessionMenu={workbench && !pageChrome ? sessionMenu : undefined}
        breadcrumb={!pageChrome ? breadcrumb : null} environmentOpen={environmentOpen && !pageChrome}
        onBreadcrumb={() => setEnvironmentOpen((open) => !open)}
        environment={<Suspense fallback={null}><DeferredEnvironmentPopover locale={locale} path={config.cwd} warning={runWarning ?? shellNote}
          context={runCtx} failure={runContext.failure} onRetry={runContext.refresh}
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
        overflow={overflow} />
      <div className="app-body wb-body"
        data-max-pane={maxPane ?? undefined}
        data-inspector-side={workbenchLayout.inspectorSide}
        style={{
          "--wb-navigation-width": `${workbenchLayout.navigationWidth}px`,
          "--wb-inspector-width": `${workbenchLayout.inspectorWidth}px`,
        } as CSSProperties}
        onDragOver={(event) => {
          if (!workbench || !event.dataTransfer.types.includes(WORKBENCH_PANE_DRAG)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }}
        onDrop={(event) => {
          if (!workbench || event.dataTransfer.getData(WORKBENCH_PANE_DRAG) !== "inspector") return;
          event.preventDefault();
          const { left, width } = event.currentTarget.getBoundingClientRect();
          const inspectorSide = event.clientX < left + width / 2 ? "start" : "end";
          updateWorkbenchLayout((layout) => ({ ...layout, inspectorSide }));
        }}
      >
        <WorkbenchNavigation text={wb} locale={locale} cwd={config.cwd} visible={navigationVisible}
          sessions={workbench ? sidebarSessions : chatSessions} sessionId={sessionStats?.sessionId} query={sessionSearch}
          loading={workbench ? navigationData.loading : false} error={workbench ? navigationData.error : ""}
          archived={workbench && workbenchArchived} canArchive={workbench && Boolean(window.beichen.listWorkbenchSessions && updateSession)}
          busy={busy} onQuery={setSessionSearch}
          onArchive={() => setWorkbenchArchived((value) => !value)}
          onNew={() => void newSession()} onNewManaged={canCreateManaged ? requestManagedSession : undefined}
          onNewWindow={() => void window.beichen.newWindow()}
          onWorkspace={() => void pickDirectory()}
          onOpen={(session) => { setView(chatSurface ? "code" : workbenchView === "customize" ? "code" : workbenchView); void selectSession(session); }}
          onOptions={workbench && updateSession ? setWorkbenchSessionEditor : undefined}
          onPatch={workbench ? patchSession : undefined}
          revision={workbenchRevision}
          onOpenHit={workbench && window.beichen.searchWorkbenchHistory ? openHistoryHit : undefined}
          onRestoreHit={workbench && updateSession ? (target) => void restoreHistorySession(target) : undefined}
          statusFor={workbench ? sessionAttention.statusFor : undefined}
          excludeSessionIds={workbench ? sessionAttention.displayedIds : undefined}
          views={navigationViews} newShortcut={shortcutText("new-session", macKeys, shortcuts)}
          onSettings={() => openSettingsTab("general")} onSettingsWarm={prefetchSettings} settingsShortcut={`${primaryKey} ,`}
          onCustomize={() => customizeVisible ? exitCustomize() : setView("customize")} customizeActive={customizeVisible}
          page={settingsOpen ? "settings" : customizeVisible ? "customize" : missionVisible || workflowVisible || automationVisible ? "agents" : undefined}
          connection={connectionDot}
          attention={workbench ? <WorkbenchAttention items={sessionAttention.items} locale={locale} nextShortcut={shortcutText("attention-next", macKeys, shortcuts)}
            markShortcut={shortcutText("mark-all-read", macKeys, shortcuts)} onOpen={jumpToAttention} onNext={() => jumpToAttention()} onMarkAllRead={markAllSessionsRead} /> : null}
        />
        {navigationVisible && !maxPane ? (
          <WorkbenchSeparator pane="navigation" label={wb.narrowNavigation} controls="wb-navigation" width={workbenchLayout.navigationWidth}
            onChange={(navigationWidth) => updateWorkbenchLayout((layout) => ({ ...layout, navigationWidth }))} />
        ) : null}

        {missionVisible && (!maxPane || maxPane === "conversation") ? (
          <main className="wb-mission-shell wb-pane shell-page-host" data-workbench-pane="conversation" aria-label={shell.agents}>
            {agentsHeader("mission")}
            <Suspense fallback={<p className="wb-empty" role="status">{deferredUiCopy(locale).missionControl}</p>}>
            <DeferredMissionControl text={wb} locale={locale} tasks={taskData.tasks} loading={taskData.loading} error={taskData.error}
              onRetry={taskData.refresh}
              onOpen={openMissionTask} cwd={config.cwd}
              onOpenWorkflow={workflowApi ? (id) => { setWorkflowFocus({ scope: indexScope, request: { id, requestId: crypto.randomUUID() } }); setView("workflow"); } : undefined}
              onOpenAutomation={automationApi ? () => setView("automation") : undefined}
              planPanel={missionPlansAvailable ? <Suspense fallback={null}><DeferredMissions cwd={config.cwd} locale={locale} models={engineModels}
                allowedLevels={thinkingOptions} onOpenTask={openMissionTask}
                currentModel={currentModelSelection} /></Suspense> : undefined}
            />
            </Suspense>
          </main>
        ) : null}
        {automationVisible && automationApi && (!maxPane || maxPane === "conversation") ? (
          <main className="wb-mission-shell wb-pane shell-page-host" data-workbench-pane="conversation" aria-label={shell.agents}>
            {agentsHeader("automation")}
            <Suspense fallback={<p className="wb-empty" role="status">{locale === "zh" ? "正在读取自动化…" : "Loading automations…"}</p>}>
              <DeferredAutomationPanel api={automationApi} projectRoot={config.cwd} locale={locale} models={engineModels}
                allowedThinkingLevels={thinkingOptions}
                currentModel={currentModelSelection} />
            </Suspense>
          </main>
        ) : null}
        {workflowVisible && workflowApi && (!maxPane || maxPane === "conversation") ? (
          <main className="wb-mission-shell wb-pane shell-page-host" data-workbench-pane="conversation" aria-label={shell.agents}>
            {agentsHeader("workflow")}
            <Suspense fallback={<p className="wb-empty" role="status">{locale === "zh" ? "正在读取工作流…" : "Loading workflows…"}</p>}>
              <DeferredWorkflowPanel api={workflowApi} projectRoot={config.cwd} locale={locale} models={engineModels}
                allowedThinkingLevels={thinkingOptions}
                currentModel={currentModelSelection}
                planArtifacts={workflowPlans?.scope === indexScope ? workflowPlans.items : undefined}
                intent={workflowIntent?.scope === indexScope ? workflowIntent.request : undefined}
                focus={workflowFocus?.scope === indexScope ? workflowFocus.request : undefined} />
            </Suspense>
          </main>
        ) : null}
        {mountCustomize ? (
          <main className="wb-mission-shell wb-pane shell-page-host wb-customize-shell" data-workbench-pane="conversation" hidden={!customizeVisible}
            aria-label={shell.customizeTitle}>
            <Suspense fallback={<p className="wb-empty" role="status">{deferredUiCopy(locale).dialog}</p>}>
              <DeferredCustomizePage locale={locale} tab={customizeTab} onTab={setCustomizeTab} panels={customizePanels} commands={commands}
                onInsert={(text) => { setInput(text); focusComposer(); }}
                counts={{ commands: commands.length }} />
            </Suspense>
          </main>
        ) : null}

        <FailedTurnActions.Provider value={failedTurnActions}>
        <main className={`workspace wb-pane wb-conversation`} data-empty={empty ? "true" : undefined}
          data-workbench-pane="conversation" aria-label={wb.conversation}
          hidden={!conversationVisible}
        >
          {(() => {
            const welcome = empty ? (
                <div className="empty-state">
                  <div className="empty-logo"><BrandMark size={32} /></div>
                  <h1>{workbench ? shell.emptyTitle : shell.chatEmptyTitle}</h1>
                  {workbench ? <button type="button" className="shell-empty-meta" title={config.cwd} aria-haspopup="dialog" aria-expanded={environmentOpen}
                    onClick={() => setEnvironmentOpen((open) => !open)}>
                    {[workspaceLabel(config.cwd), breadcrumb?.branch, breadcrumb?.environment].filter(Boolean).join(" · ")}</button> : null}
                  {!modelReady ? <button type="button" className="shell-empty-primary" onClick={() => openSettingsTab("models")}>
                    {CONNECT_MODEL[locale]}</button> : null}
                </div>
            ) : null;
            // r2-safety: a transcript rendering failure is contained; the composer and the Agent keep working.
            return <WorkbenchErrorBoundary scope="transcript" variant="pane" resetKeys={[transcriptScope]}><Suspense fallback={<div className="transcript" aria-busy="true" />}>
              <DeferredTranscript key={transcriptScope} rows={conversationRows.rows} live={liveRow} trailing={trailingRows}
                renderRow={renderTranscriptRow} className="transcript" contentClassName="transcript-inner" empty={welcome}
                label={locale === "zh" ? "会话记录" : "Transcript"} apiRef={transcriptViewport}
                initialPosition={transcriptState.position} disclosures={transcriptState.disclosures} onPositionChange={saveTranscriptPosition} />
            </Suspense></WorkbenchErrorBoundary>;
          })()}
          {find.open ? <Suspense fallback={null}><DeferredFindBar locale={locale} rows={findRows} reveal={revealFindRow} onClose={closeFind} focusToken={find.token} /></Suspense> : null}
          {workbench && workbenchTurns.length >= 6 ? <nav className="wb-turn-rail" aria-label={shell.turns}>
            {workbenchTurns.map((turn, index) => <button key={turn.id} type="button" onClick={() => jumpToTurn(turn.id)}
              aria-label={`${index + 1}. ${turn.label}`} data-tooltip={turn.label}><i aria-hidden="true" /></button>)}
          </nav> : null}

          <div className="composer-zone">
            {/* The undo notice floats just above the composer zone, so it never covers the composer's controls. */}
            {workbench ? <UndoNotice offer={undoNotice.offer} locale={locale} shortcut={shortcutText("undo", macKeys, shortcuts)}
              onUndo={undoNotice.take} onDismiss={undoNotice.dismiss} /> : null}
            {isTerminalBackendStatus(backendStatus.state) && !switching ? <Suspense fallback={null}><DeferredConnectionCard locale={locale} message={backendStatus.message} onRestart={() => void restartWith({})} /></Suspense> : null}
            {dockedApproval ? <Suspense fallback={null}><WorkbenchApprovalDock key={dockedApproval.id} dialog={dockedApproval}
              locale={locale} mode={permissionStatus?.mode} onRespond={respondToExtension}
              onDenyWithNote={window.beichen.denyWorkbenchApproval ? async (note) => {
                // r3-safety: the note reaches the model with the refusal.
                await window.beichen.denyWorkbenchApproval!({ id: dockedApproval.id, comment: note });
                setExtensionDialog((current) => current?.id === dockedApproval.id ? null : current);
              } : undefined} /></Suspense> : null}
            {planDialog ? <Suspense fallback={null}><DeferredPlanApproval key={planDialog.id} dialog={planDialog} locale={locale} onDecide={decidePlan} /></Suspense> : null}
            {operatorApi && !operatorInspectorVisible ? <Suspense fallback={null}>
              <DeferredOperatorPanel key={indexScope} api={operatorApi} locale={locale} scopeKey={indexScope} />
            </Suspense> : null}
            {outsideApprovalApi ? <Suspense fallback={null}><DeferredOutsideApprovalDock key={indexScope} api={outsideApprovalApi} locale={locale}
              scopeKey={indexScope} placement="composer" /></Suspense> : null}
            <div className={`composer ${isStreaming ? "streaming" : ""} ${workspaceIndex || slashCodeSurface ? "wb-mention-anchor" : ""}`}
              onDragOver={(event) => {
                if (!workbench || !event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
              }}
              onDrop={(event) => {
                if (!workbench || !event.dataTransfer.files.length) return;
                event.preventDefault();
                const dropped = Array.from(event.dataTransfer.files);
                const nonImages = dropped.filter((file) => !file.type.startsWith("image/"));
                const nativePaths = nonImages.map((file) => (file as File & { path?: string }).path).filter((p): p is string => Boolean(p));
                if (documentsApi?.attachUniversal && nativePaths.length) {
                  void import("./composer/universalAttachments").then(({ attachDroppedPaths }) =>
                    attachDroppedPaths(nativePaths, {
                      locale, cwd: config.cwd,
                      onAttached: (items) => appendUniversalAttachments(items),
                      setToast,
                    }),
                  ).then((attached) => {
                    if (!attached.length) receiveComposerFiles(dropped);
                    else {
                      const images = dropped.filter((file) => file.type.startsWith("image/"));
                      if (images.length) void addAttachments(images);
                    }
                  }).catch(() => receiveComposerFiles(dropped));
                } else {
                  receiveComposerFiles(dropped);
                }
              }}
            >
              {workbench && queuedCount(steeringQueue) > 0 ? <Suspense fallback={null}><WorkbenchSteeringQueue queue={steeringQueue} locale={locale} busy={stopping}
                onEditItem={(index) => void takeQueuedMessage(index, "edit")} onRemoveItem={(index) => void takeQueuedMessage(index, "remove")}
                onEdit={() => void editQueuedMessages()} /></Suspense> : null}
              {showRunStrip ? <Suspense fallback={null}><WorkbenchRunContextBar context={runContext.context} failure={runContext.failure} locale={locale}
                onOpen={() => openInspectorTab("project")} onRetry={runContext.refresh} /></Suspense> : null}
              {projectRefs.references.length ? <Suspense fallback={null}><ProjectReferenceChips references={projectRefs.references} locale={locale} onRemove={projectRefs.remove} /></Suspense> : null}
              {attachments.length || universalAttachments.length ? (
                <div className="attachment-strip">
                  {attachments.map((attachment, index) => (
                    <div className={`attachment-preview${attachment.kind === "pdf" ? " wb-pdf-attachment" : ""}`} key={`${attachment.name}-${index}`}>
                      {attachment.kind === "image" ? <img src={attachment.previewUrl} alt={attachment.name} /> :
                        <span title={attachment.name}><FileCode2 size={16} aria-hidden="true" />
                          {attachment.name} · {locale === "zh" ? `第 ${attachment.evidence.page} 页` : `Page ${attachment.evidence.page}`}
                          {attachment.evidence.truncated ? (locale === "zh" ? " · 片段" : " · Excerpt") : ""}
                        </span>}
                      <button type="button" aria-label={`${removeAttachmentText} · ${attachment.name}`}
                        title={removeAttachmentText}
                        onClick={() => {
                          const removed = attachmentsRef.current[index];
                          replaceAttachments(attachmentsRef.current.filter((_, itemIndex) => itemIndex !== index));
                          composerRef.current?.focus({ preventScroll: true });
                          if (removed) undoNotice.show(composerText.attachmentRemoved(removed.name), () => {
                            const current = attachmentsRef.current;
                            if (current.length + pendingAttachmentCountRef.current >= MAX_ATTACHMENTS) return setToast(t("attachmentLimit"));
                            replaceAttachments([...current.slice(0, index), removed, ...current.slice(index)]);
                          });
                        }}><X size={12} aria-hidden="true" /></button>
                    </div>
                  ))}
                  {universalAttachments.map((item) => (
                    <div className="attachment-preview wb-pdf-attachment" key={item.id}>
                      <span title={item.path}><FileCode2 size={16} aria-hidden="true" />
                        {item.name} · ~{item.estimatedTokens} tok
                      </span>
                      <button type="button" aria-label={`${removeAttachmentText} · ${item.name}`}
                        title={removeAttachmentText}
                        onClick={() => replaceUniversalAttachments(universalAttachmentsRef.current.filter((entry) => entry.id !== item.id))}>
                        <X size={12} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              {pendingQuotes.length ? <Suspense fallback={null}><WorkbenchQuoteChips quotes={pendingQuotes} locale={locale} disabled={switching || routeRestoring} onRemove={removeTranscriptQuote} /></Suspense> : null}
              <textarea
                ref={composerRef}
                aria-label={workbench ? wb.focusComposer : t("ask")}
                {...(slash.open ? slash.aria : workspaceIndex ? mentions.aria : {})}
                value={input}
                onChange={(event) => workspaceIndex ? mentions.input(event.currentTarget) : setInput(event.currentTarget.value)}
                onSelect={workspaceIndex ? (event) => mentions.select(event.currentTarget) : undefined}
                onFocus={(event) => { slash.focus(); if (workspaceIndex) mentions.focus(event.currentTarget); }}
                onBlur={() => { composerComposingRef.current = false; slash.blur(); if (workspaceIndex) mentions.blur(); }}
                onCompositionStart={() => { composerComposingRef.current = true; slash.compositionStart(); composerSuggestion.onCompositionStart(); if (workspaceIndex) mentions.compositionStart(); }}
                onCompositionEnd={(event) => { composerComposingRef.current = false; slash.compositionEnd(); composerSuggestion.onCompositionEnd(); if (workspaceIndex) mentions.compositionEnd(event.currentTarget); }}
                onKeyDown={onComposerKeyDown}
                onPaste={(event) => {
                  if (!workbench) return;
                  const files = Array.from(event.clipboardData.files);
                  if (files.length) receiveComposerFiles(files);
                }}
                placeholder={withSendKeyHint(composerGhost ? undefined : pendingQuotes.length ? paneTitles[locale].quoteHint : chatSurface ? shell.chatPlaceholder
                  : isStreaming ? controls.steerPlaceholder : shell.placeholder,
                  locale, preferences["general.sendKey"], bootstrap.platform === "darwin")}
                rows={1}
              />
              <WorkbenchSlashMenu controller={slash} locale={locale} />
              <WorkbenchComposerSuggestion value={composerGhost} locale={locale} anchor={composerRef} />
              {workspaceIndex ? <Suspense fallback={null}>
                <DeferredMentions controller={mentions} locale={locale} />
                <DeferredReferenceChips draft={composerDraft} scopeKey={indexScope} locale={locale} onOpen={openIndexTarget} />
              </Suspense> : null}
              <div className="composer-actions">
                <div className="composer-left">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={workbench && documentsApi ? "image/*,application/pdf,.pdf" : "image/*"}
                    multiple
                    hidden
                    onChange={(event) => {
                      const files = event.currentTarget.files ? Array.from(event.currentTarget.files) : null;
                      event.currentTarget.value = "";
                      // Attach: images join the composer; a PDF opens the page preview, the same path as drop and paste.
                      if (workbench && files) receiveComposerFiles(files);
                      else void addAttachments(files);
                    }}
                  />
                  <ShellMenuButton label={shell.addMenu} className="wb-composer-add" side="above" items={() => [
                    { id: "attach", label: workbench && documentsApi ? shell.attach : t("attach"), icon: <Paperclip size={14} />, onSelect: () => fileInputRef.current?.click() },
                    ...(documentsApi?.attachUniversal && documentsApi?.pickFiles ? [{ id: "attach-files", label: locale === "zh" ? "附加代码或文档…" : "Attach files…", icon: <FileCode2 size={14} />, onSelect: () => {
                      void import("./composer/universalAttachments").then(({ pickUniversalAttachments }) =>
                        pickUniversalAttachments("files", { locale, cwd: config.cwd, onAttached: (items) => appendUniversalAttachments(items), setToast }),
                      );
                    } }] : []),
                    ...(documentsApi?.attachUniversal && documentsApi?.pickFolder ? [{ id: "attach-folder", label: locale === "zh" ? "附加文件夹…" : "Attach folder…", icon: <FileText size={14} />, onSelect: () => {
                      void import("./composer/universalAttachments").then(({ pickUniversalAttachments }) =>
                        pickUniversalAttachments("folder", { locale, cwd: config.cwd, onAttached: (items) => appendUniversalAttachments(items), setToast }),
                      );
                    } }] : []),
                    ...(documentsApi ? [{ id: "documents", label: shell.documentPreview, icon: <FileText size={14} />, onSelect: () => openInspectorTab("documents") }] : []),
                    ...(workspaceIndex ? [{ id: "reference", label: shell.reference, icon: <AtSign size={14} />, onSelect: () => insertComposerText("@") }] : []),
                    ...(slashCodeSurface ? [{ id: "commands", label: shell.commands, icon: <SquareSlash size={14} />, onSelect: () => insertComposerText(input ? " /" : "/") }] : []),
                    ...(composerAssistApi ? [{ id: "suggestions", label: shell.suggestions, icon: <Sparkles size={14} />, separatorBefore: true, checked: config.composerSuggestions === true,
                      disabled: switching || isStreaming || isCompacting || routeRestoring || rewinding,
                      onSelect: () => void restartWith({ composerSuggestions: config.composerSuggestions !== true }) }] : []),
                  ]}>
                    <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
                  </ShellMenuButton>
                  {permissionStatus && window.beichen.setWorkbenchPermissionMode && prefs["interface.composer.permission"] ? (
                    <Suspense fallback={null}><DeferredPermissions status={permissionStatus} locale={locale} busy={switching || Boolean(planDialog)}
                      onMode={(mode) => void changePermissionMode(mode)} loadRules={window.beichen.getWorkbenchEffectiveRules} /></Suspense>
                  ) : null}
                </div>
                <div className="composer-right">
                  {prefs["interface.composer.model"] ? <ModelReasoningControl
                    models={engineModels}
                    activeModel={activeModel}
                    configuredModelId={config.modelId}
                    thinkingOptions={thinkingOptions}
                    thinkingLevel={thinkingLevel}
                    locale={locale}
                    busy={switching || isStreaming || routeRestoring}
                    onModel={(provider, modelId) => void changeRuntimeModel(provider, modelId)}
                    onThinking={(level) => void changeRuntimeThinking(level)}
                    initialOpen={Boolean(bootstrap.modelControlOverride)}
                    initialSubmenu={bootstrap.modelControlSubmenuOverride}
                    onConnect={() => openSettingsTab("models")}
                  /> : null}
                  {prefs["interface.composer.tokenRate"] ? <span className="wb-composer-rate token-rate">{tokenRate.toFixed(1)} tok/s</span> : null}
                  {prefs["interface.composer.context"] ? <ContextRing locale={locale} percent={contextPercent} percentText={contextPercent == null ? undefined : formatContextShare(contextPercent, locale)} used={contextTokens} limit={contextWindow}
                    rate={tokenRate} meter={contextMeter} pinRequest={usagePin} alwaysShow={isCompacting}
                    onOpenDetails={fullCode ? () => openInspectorTab("details") : undefined}
                    details={<Suspense fallback={<p className="wb-empty" role="status">{t("tokenDashboard")}…</p>}>
                      <DeferredTokenDrawer stats={sessionStats} contextReport={contextReport} latestUsage={latestUsage} model={activeModel} locale={locale}
                        tokenRate={tokenRate} runTokens={runTokens} runElapsed={runElapsed} rateHistory={rateHistory} usageSource={usageSource}
                        thinkingLevel={thinkingLevel} isStreaming={isStreaming} isCompacting={isCompacting}
                        autoCompactionEnabled={autoCompactionEnabled} open t={t} />
                    </Suspense>} /> : <span className="wb-visually-hidden" data-context-meter="composer">{contextMeter}</span>}
                  {isStreaming ? (
                    <div className="wb-composer-run-controls">
                      {workbench && (input.trim() || attachments.length || universalAttachments.length) ? (
                        <button type="button" className="send-button wb-steer" aria-label={wb.steer} title={wb.steer}
                          disabled={stopping || pendingAttachmentCount > 0 || switching || routeRestoring} onClick={() => void sendPrompt()}>
                          <CornerDownLeft size={16} />
                        </button>
                      ) : null}
                      <button className="send-button stop" aria-label={t("stop")} title={`${t("stop")} (Esc)`} aria-keyshortcuts="Escape"
                        disabled={stopping} onClick={() => void stopRun()}>
                        <Square size={12} fill="currentColor" aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <button className="send-button" aria-label={sendText}
                      title={!modelReady ? (locale === "zh" ? "请先连接模型" : "Connect a model first")
                        : !input.trim() && !attachments.length && !universalAttachments.length ? (locale === "zh" ? "先输入内容" : "Type a message first") : sendText}
                      disabled={(!input.trim() && !attachments.length && !universalAttachments.length) || pendingAttachmentCount > 0 || switching || routeRestoring} onClick={() => void sendPrompt()}><ArrowUp size={17} aria-hidden="true" /></button>
                  )}
                </div>
              </div>
              {permissionStatus && window.beichen.setWorkbenchPermissionMode && !planDialog ? <Suspense fallback={null}><DeferredShellRestriction status={permissionStatus} locale={locale}
                busy={switching || Boolean(planDialog)} onMode={(mode) => void changePermissionMode(mode)} quietShell /></Suspense> : null}
            </div>
            {empty && modelReady && prefs["interface.welcomeSuggestions"] ? <div className="suggestion-grid">
              {suggestions.map((suggestion) => (
                <button key={suggestion} type="button" onClick={() => { setInput(suggestion); focusComposer(); }}>
                  {workbench ? <FileCode2 size={16} strokeWidth={1.75} aria-hidden="true" /> : <MessageSquare size={16} strokeWidth={1.75} aria-hidden="true" />}
                  <span>{suggestion}</span>
                </button>
              ))}
            </div> : null}
          </div>
        </main>
        </FailedTurnActions.Provider>
        {workbench ? <>
          {inspectorVisible && !maxPane ? (
            <WorkbenchSeparator pane="inspector" label={wb.narrowInspector} controls="wb-inspector" width={workbenchLayout.inspectorWidth}
              direction={workbenchLayout.inspectorSide === "end" ? -1 : 1}
              onChange={(inspectorWidth) => updateWorkbenchLayout((layout) => ({ ...layout, inspectorWidth }))} />
          ) : null}
          <Suspense fallback={null}><WorkbenchInspector text={wb} locale={locale} turns={workbenchTurns} stats={sessionStats} telemetry={detailsTelemetry} cwd={config.cwd}
            summary={{ mode: permissionStatus?.mode ?? config.permissionMode ?? "manual",
              worktree: runCtx?.worktree?.branch || undefined, changes }}
            title={sessionTitle} model={activeModel?.name ?? realModelId(config.modelId) ?? t("chooseModel")} thinking={thinkingLabel(thinkingLevel, locale)}
            status={isStreaming ? wb.running : backendStatus.state === "ready" ? wb.idle
              : isTerminalBackendStatus(backendStatus.state) ? wb.failed : wb.starting}
            visible={inspectorVisible} side={workbenchLayout.inspectorSide} launcher={launcher} dock={{ ...inspectorDock.controls,
              // r3-ux: closing a dock pane offers Undo (the same as Ctrl+Shift+T while it is the last one closed).
              onClose: (pane, snapshot) => {
                inspectorDock.controls.onClose(pane, snapshot);
                // The tab's × is the one close control of the side chat: it ends the side session (there is nothing to undo).
                if (pane === "side-chat") { dismissSideChat(); return; }
                const label = reviewPanels.find((entry) => entry.tab === pane)?.label
                  ?? (pane === "details" ? wb.details : pane === "worktrees" ? wb.worktrees : pane);
                paneUndoRef.current = undoNotice.show(composerText.paneClosed(label), () => {
                  if (closedPanelsRef.current.at(-1) === pane) restorePanel();
                });
              } }}
            worktrees={lifecycleApi ? <Suspense fallback={null}><DeferredLifecycle api={lifecycleApi} cwd={config.cwd} locale={locale} busy={busy}
              revision={workbenchRevision} active={inspectorShows("worktrees")}
              onCreated={completeManagedSession} onChanged={refreshWorkbenchViews} onError={setToast}
              checkoutRequest={checkoutRequest?.scope === indexScope ? checkoutRequest : undefined} /></Suspense> :
              worktreesAvailable ? <Suspense fallback={null}><DeferredWorktrees text={wb} cwd={config.cwd}
                revision={workbenchRevision} active={inspectorShows("worktrees")} /></Suspense> : undefined}
            review={reviewPanels}
            onTab={selectInspectorTab}
            onDock={() => updateWorkbenchLayout((layout) => ({ ...layout, inspectorSide: layout.inspectorSide === "end" ? "start" : "end" }))}
            onClose={toggleInspector} onJump={jumpToTurn} onUsage={openUsage} /></Suspense>
        </> : null}
      </div>

      {workbench && commandCenterOpen ? (
        <Suspense fallback={<CommandCenterLoading label={wb.commands} locale={locale} close={() => setCommandCenterOpen(false)} />}>
          <DeferredCommandCenter text={wb} locale={locale} actions={[...commandActions, ...worktreeCommands]} results={commandResults}
            query={commandQuery} busy={commandSessions.loading} onQuery={setCommandQuery} close={() => setCommandCenterOpen(false)}
            onSetting={(page) => openSettingsTab(page)}
            fileSearch={workspaceIndex ? (text) => workspaceIndex.search({ query: text, kinds: ["file"], limit: 12 })
              .then((result) => result.hits.flatMap((hit) => "path" in hit && hit.kind === "file" ? [hit.path] : [])) : undefined}
            onFile={reviewFilesAvailable ? (path) => openIndexSource({ path }) : undefined} />
        </Suspense>
      ) : null}
      {workbench && shortcutSheetOpen ? (
        <Suspense fallback={<CommandCenterLoading label={SHORTCUTS_TITLE[locale]} locale={locale} close={() => setShortcutSheetOpen(false)} />}>
          <DeferredShortcutSheet locale={locale} mac={macKeys} close={() => setShortcutSheetOpen(false)} />
        </Suspense>
      ) : null}
      {messageMenu ? <Suspense fallback={null}><WorkbenchMessageMenu request={messageMenu} locale={locale} canFork={canShowFork}
        onFork={(entryId) => void requestWorkbenchFork(entryId)} onCopy={copyMessageText} onClose={closeMessageMenu} /></Suspense> : null}
      {workbench && workbenchSessionEditor && window.beichen.updateWorkbenchSession ? (
        <Suspense fallback={null}><WorkbenchSessionEditor key={workbenchSessionEditor.id} session={workbenchSessionEditor} text={wb}
          close={() => setWorkbenchSessionEditor(null)}
          save={async (patch) => {
            await window.beichen.updateWorkbenchSession?.(workbenchSessionEditor.id, patch);
            setWorkbenchRevision((value) => value + 1);
          }} /></Suspense>
      ) : null}
      {workbench && workbenchFork ? (
        <Suspense fallback={<DialogLoading locale={locale} />}><DeferredForkDialog text={wb} locale={locale} snapshotPreview={lifecycleApi?.snapshotPreview}
          close={() => setWorkbenchFork(null)} fork={async (useWorktree, snapshot) => {
          const success = await forkFromNode(workbenchFork.entryId, useWorktree, snapshot);
          if (success) clearForkCommand(workbenchFork.clearInput);
          return success;
        }} /></Suspense>
      ) : null}
      {workbench && managedDialogOpen && lifecycleApi ? (
        <Suspense fallback={<DialogLoading locale={locale} />}><DeferredManagedSessionDialog text={wb} locale={locale} snapshotPreview={lifecycleApi.snapshotPreview}
          close={() => setManagedDialogOpen(false)} create={newManagedSession} /></Suspense>
      ) : null}

      {settingsOpen ? <Suspense fallback={<SettingsLoading locale={locale} onClose={() => setSettingsOpen(false)} />}><DeferredSettingsPanel
        {...settingsProps} open={settingsOpen} onClose={() => setSettingsOpen(false)}
        onRunSetup={() => { setSettingsOpen(false); setFirstRunOpen(true); }}
      /></Suspense> : null}
      {firstRunOpen && securityNoticeAccepted && !settingsOpen ? <Suspense fallback={null}><DeferredFirstRun
        {...settingsProps} open onClose={() => setFirstRunOpen(false)} onDone={() => setFirstRunOpen(false)} modelReady={modelReady}
        onScratch={() => void (async () => {
          const folder = await window.beichen.firstRun?.scratchFolder();
          if (folder && folder !== config.cwd) await restartWith({ cwd: folder, routeTier: "full" });
        })()}
      /></Suspense> : null}

      {authPrompt ? (
        <Suspense fallback={<DialogLoading locale={locale} />}><DeferredAuthPromptModal
          request={authPrompt}
          t={t}
          locale={locale}
          onSubmit={(value) => {
            void window.beichen.replyAuth(authPrompt.id, value);
            setAuthPrompt(null);
          }}
          onCancel={() => {
            void window.beichen.cancelAuth(authPrompt.id);
            setAuthPrompt(null);
          }}
        /></Suspense>
      ) : null}

      {!securityNoticeAccepted ? (
        <Suspense fallback={<DialogLoading locale={locale} />}><DeferredSecurityNoticeModal
          locale={locale}
          onLocale={setLocale}
          onAccept={() => {
            void window.beichen.acceptSecurityNotice().then(() => setSecurityNoticeAccepted(true));
          }}
        /></Suspense>
      ) : null}

      {extensionDialog && !dockedApproval && !planDialog ? (
        <Suspense fallback={<DialogLoading locale={locale} />}><DeferredExtensionModal
          key={extensionDialog.id}
          dialog={extensionDialog}
          t={t}
          locale={locale}
          onRespond={respondToExtension}
        /></Suspense>
      ) : null}

      {pluginRuntime ? <pluginRuntime.PluginKeybindings snapshot={pluginSnapshot} run={(command) => insertPluginCommand(command)}
        enabled={securityNoticeAccepted && !settingsOpen && !commandCenterOpen && !customizeVisible} /> : null}

      {switching ? (
        <div className="switching-overlay"><div className="switching-orb"><span /><span /><span /></div></div>
      ) : null}
      {/* A polite live region: screen readers hear each toast without losing their place. */}
      <div className="toast-region" role="status" aria-live="polite" aria-atomic="true"
        onPointerEnter={() => setToastHeld(true)} onPointerLeave={() => setToastHeld(false)}
        onFocus={() => setToastHeld(true)} onBlur={() => setToastHeld(false)}>
        {toast ? <div className="toast"><Sparkles size={15} aria-hidden="true" />{toast}</div> : null}
      </div>
    </div>
  );
}
