import { lazy, Suspense, useEffect, useMemo, type ComponentType, type Dispatch, type RefObject, type SetStateAction } from "react";
import { WorkbenchInspector, type LauncherEntry } from "../../WorkbenchPanels";
import * as workbenchStateFull from "../../workbenchState";
import { registerWorkbenchStateModule } from "./workbenchLayoutLite";
import { useInspectorDock } from "../../workbench-dock/useInspectorDock";
registerWorkbenchStateModule(workbenchStateFull);
import {
  DeferredFileEditor, DeferredLifecycle, DeferredMemoryPanel, DeferredReviewWorkspace,
  DeferredRewind, DeferredSideChat, DeferredWorktrees,
} from "../deferredUi";
import { sessionTelemetry } from "../../sessionDetails/sessionTelemetry";
import { paneTitles } from "../../shell/paneTitles";
import { reviewLabels } from "../../reviewLabels.ts";
import { workspaceIndexTitle } from "../../workspaceIndexApi";
import type { IndexHit } from "../../../electron/indexing/contracts";
import type { CodeReviewPanelIntent } from "../../workbenchCodeReviewTypes";
import type { WorkspaceSourceRequest } from "../../WorkbenchFileEditor";
import type { CheckoutRequest } from "../../workbenchCommandWorktrees";
import type { LifecycleCreateResult } from "../../workspaceLifecycleTypes";
import type { ConfigureTab, InspectorTab, WorkbenchLayout, WorkbenchPane } from "../../workbenchState";
import type { WorkbenchPermissionMode } from "../../permissionTypes";
import type { WorkbenchText } from "../../workbenchCopy";
import type { AgentMessage, Attachment, Locale, ModelInfo, SessionInfo, SessionStats, WindowConfig, WorkbenchSession, WorkbenchSessionTree } from "../../types";
import { MAX_ATTACHMENTS, realModelId, thinkingLabel, useVisitedInspector } from "./appHelpers";

const lazyExport = <M, K extends keyof M>(load: () => Promise<M>, key: K) =>
  lazy(() => load().then((module) => ({ default: module[key] as Extract<M[K], ComponentType<any>> })));

const DeferredTerminalPanel = lazyExport(() => import("../../WorkbenchTerminalPanel"), "WorkbenchTerminalPanel");
const DeferredDocumentPreview = lazyExport(() => import("../../WorkbenchDocumentPreview"), "WorkbenchDocumentPreview");
const DeferredIndexPanel = lazyExport(() => import("../../WorkbenchIndexPanel"), "WorkbenchIndexPanel");
const DeferredArchivePanel = lazyExport(() => import("../../WorkbenchArchivePanel"), "WorkbenchArchivePanel");
const DeferredBrowserVerification = lazyExport(() => import("../../WorkbenchBrowserVerification"), "WorkbenchBrowserVerification");
const DeferredBrowserPreview = lazyExport(() => import("../../WorkbenchBrowser"), "WorkbenchBrowser");
const DeferredOperatorPanel = lazyExport(() => import("../../WorkbenchOperatorPanel"), "WorkbenchOperatorPanel");
const DeferredArtifactsPanel = lazyExport(() => import("../../WorkbenchArtifacts"), "WorkbenchArtifacts");
const DeferredGitPublish = lazyExport(() => import("../../WorkbenchGitPublishInspector"), "WorkbenchGitPublishInspector");
const DeferredProjectEnvironment = lazyExport(() => import("../../WorkbenchProjectEnvironment"), "WorkbenchProjectEnvironmentPanel");

export function DeferredInspectorHost({
  wb,
  locale,
  config,
  messages,
  sessionStats,
  workbenchTurns,
  workbenchLayout,
  updateWorkbenchLayout,
  maxPane,
  setMaxPane,
  inspectorToggleMaxRef,
  onOperatorInspectorVisible,
  onTerminalVisible,
  workbenchRevision,
  workbenchTone,
  inspectorVisible,
  onClosePane,
  onTab,
  onDock,
  onClose,
  onJump,
  onUsage,
  sessionTitle,
  activeModelName,
  chooseModelLabel,
  thinkingLevel,
  statusLabel,
  permissionMode,
  changes,
  busy,
  switching,
  isStreaming,
  indexScope,
  treeInView,
  engineModels,
  thinkingOptions,
  currentModelSelection,
  reviewFilesAvailable,
  reviewChangesAvailable,
  documentsApi,
  nextDocument,
  setDocumentTarget,
  workspaceIndex,
  indexBranch,
  worktreeArchiveApi,
  rewindAvailable,
  browserAvailable,
  browserVerification,
  operatorApi,
  artifactsAvailable,
  gitPublishApi,
  sideChatPaneApi,
  sideChatOpen,
  sideScope,
  sideChatQuestion,
  dismissSideChat,
  runContextApi,
  outsideApprovalApi,
  runContext,
  projectEnvRevision,
  projectRefsAttach,
  terminalApi,
  terminalFocusRequest,
  memoryApi,
  workbenchRules,
  skillLibraryApi,
  ecosystemApi,
  webSettings,
  lifecycleApi,
  worktreesAvailable,
  checkoutRequest,
  sourceRequest,
  setSourceRequest,
  codeReviewIntent,
  setCodeReviewIntent,
  setWorkflowFocus,
  setViewWorkflow,
  openInspectorTab,
  openIndexSource,
  insertReviewText,
  refreshWorkbenchViews,
  refreshAfterRewind,
  completeManagedSession,
  selectSession,
  setRewinding,
  showRewind,
  showSideChat,
  focusTerminal,
  setToast,
  attachmentLimitMessage,
  attachmentsRef,
  pendingAttachmentCountRef,
  replaceAttachments,
  coveredBrowser,
  onTerminalHide,
  webToolsLabel,
  ecosystemTitle,
}: {
  wb: WorkbenchText;
  locale: Locale;
  config: WindowConfig;
  messages: AgentMessage[];
  sessionStats: SessionStats | null;
  workbenchTurns: Array<{ id: string; label: string; timestamp?: number }>;
  workbenchLayout: WorkbenchLayout;
  updateWorkbenchLayout: (updater: (layout: WorkbenchLayout) => WorkbenchLayout) => void;
  maxPane: WorkbenchPane | null;
  setMaxPane: Dispatch<SetStateAction<WorkbenchPane | null>>;
  inspectorToggleMaxRef: RefObject<() => void>;
  onOperatorInspectorVisible: (visible: boolean) => void;
  onTerminalVisible: (visible: boolean) => void;
  workbenchRevision: number;
  workbenchTone: "charcoal" | "parchment";
  inspectorVisible: boolean;
  onClosePane: (pane: InspectorTab, label: string) => void;
  onTab: (tab: InspectorTab) => void;
  onDock: () => void;
  onClose: () => void;
  onJump: (id: string) => void;
  onUsage: () => void;
  sessionTitle: string;
  activeModelName?: string;
  chooseModelLabel: string;
  thinkingLevel: string;
  statusLabel: string;
  permissionMode: WorkbenchPermissionMode;
  changes: { branch?: string; added: number; removed: number; files: number } | null;
  busy: boolean;
  switching: boolean;
  isStreaming: boolean;
  indexScope: string;
  treeInView: WorkbenchSessionTree | null;
  engineModels: ModelInfo[];
  thinkingOptions: string[];
  currentModelSelection?: { provider: string; modelId: string; thinkingLevel: string };
  reviewFilesAvailable: boolean;
  reviewChangesAvailable: boolean;
  documentsApi?: typeof window.beichen.documents;
  nextDocument?: { scope: string; source?: { path: string }; attachment?: { file: File } };
  setDocumentTarget: (next: { scope: string; source?: { path: string }; attachment?: { file: File } } | undefined) => void;
  workspaceIndex?: typeof window.beichen.workspaceIndex;
  indexBranch?: { scope: string; hit: Extract<IndexHit, { kind: "branch" }> };
  worktreeArchiveApi?: typeof window.beichen.worktreeArchives;
  rewindAvailable: boolean;
  browserAvailable: boolean;
  browserVerification?: typeof window.beichen.browserVerification;
  operatorApi?: typeof window.beichen.operator;
  artifactsAvailable: boolean;
  gitPublishApi?: typeof window.beichen.gitPublish;
  sideChatPaneApi?: typeof window.beichen.sideChat;
  sideChatOpen: boolean;
  sideScope: string;
  sideChatQuestion?: string;
  dismissSideChat: () => void;
  runContextApi?: typeof window.beichen.runContext;
  outsideApprovalApi?: typeof window.beichen.outsideApprovals;
  runContext: { context: any; failure: any; refresh: () => void };
  projectEnvRevision: string;
  projectRefsAttach: (ref: any) => boolean;
  terminalApi?: typeof window.beichen.terminal;
  terminalFocusRequest: number;
  memoryApi?: typeof window.beichen.memory;
  workbenchRules?: typeof window.beichen.rules;
  skillLibraryApi?: typeof window.beichen.skills;
  ecosystemApi?: typeof window.beichen.ecosystem;
  webSettings?: typeof window.beichen.webSettings;
  lifecycleApi?: typeof window.beichen.workspaceLifecycle;
  worktreesAvailable: boolean;
  checkoutRequest: CheckoutRequest | null;
  sourceRequest?: WorkspaceSourceRequest;
  setSourceRequest: (next: WorkspaceSourceRequest | undefined) => void;
  codeReviewIntent?: { scope: string; request: CodeReviewPanelIntent };
  setCodeReviewIntent: (next: { scope: string; request: CodeReviewPanelIntent } | undefined) => void;
  setWorkflowFocus: (next: { scope: string; request: { id: string; requestId: string } } | undefined) => void;
  setViewWorkflow: () => void;
  openInspectorTab: (tab: InspectorTab | ConfigureTab) => void;
  openIndexSource: (location: { path: string; line?: number; column?: number; length?: number; directory?: boolean; expectedText?: string }) => void;
  insertReviewText: (value: string) => void;
  refreshWorkbenchViews: () => void;
  refreshAfterRewind: (session?: WorkbenchSession) => Promise<void>;
  completeManagedSession: (result: LifecycleCreateResult) => Promise<void>;
  selectSession: (session: SessionInfo) => Promise<void>;
  setRewinding: (value: boolean) => void;
  showRewind: () => void;
  showSideChat: (question?: string, autoSubmit?: boolean) => void;
  focusTerminal: () => void;
  setToast: (message: string | null) => void;
  attachmentLimitMessage: string;
  attachmentsRef: RefObject<Attachment[]>;
  pendingAttachmentCountRef: RefObject<number>;
  replaceAttachments: (next: Attachment[]) => void;
  coveredBrowser: boolean;
  onTerminalHide: () => void;
  webToolsLabel: string;
  ecosystemTitle: string;
}) {
  const preferredInspectorTab = workbenchLayout.inspector ?? "details";
  const inspectorPaneAvailable = (tab: InspectorTab) => !((tab === "worktrees" && !worktreesAvailable && !lifecycleApi) ||
    (tab === "files" && !reviewFilesAvailable) || (tab === "changes" && !reviewChangesAvailable) ||
    (tab === "documents" && !documentsApi) || (tab === "rewind" && !rewindAvailable) ||
    (tab === "browser" && !browserAvailable) || (tab === "browser-verification" && !browserVerification) ||
    (tab === "operator" && !operatorApi) || (tab === "artifacts" && !artifactsAvailable) ||
    (tab === "side-chat" && !sideChatOpen) || (tab === "terminal" && !terminalApi) ||
    (tab === "index" && !workspaceIndex) || (tab === "archives" && !worktreeArchiveApi) ||
    (tab === "publish" && !gitPublishApi) || (tab === "project" && !runContextApi) || (tab === "memory" && !memoryApi));
  const inspectorTab = inspectorPaneAvailable(preferredInspectorTab) ? preferredInspectorTab : "details";
  const inspectorDock = useInspectorDock({
    layout: workbenchLayout, update: updateWorkbenchLayout, available: inspectorPaneAvailable,
    current: inspectorTab, maxPane, setMaxPane, activate: onTab,
  });
  inspectorToggleMaxRef.current = inspectorDock.toggleMaximized;
  const inspectorShows = (tab: InspectorTab) => inspectorVisible && inspectorDock.shows(tab);
  const inspectorOpen = (tab: InspectorTab) => inspectorVisible && inspectorDock.isOpen(tab);

  const detailsTelemetry = useMemo(() => sessionTelemetry(messages, sessionStats), [messages, sessionStats]);
  const review = reviewLabels(locale);
  const documentTitle = locale === "zh" ? "文档预览" : "Document preview";
  const archiveTitle = locale === "zh" ? "工作树归档" : "Worktree archives";
  const operatorLabel = locale === "zh" ? "问答与任务" : "Questions and tasks";
  const gitPublishLabel = locale === "zh" ? "Git 发布" : "Git publication";
  const terminalLabel = locale === "zh" ? "终端" : "Terminal";
  const rulesTitle = locale === "zh" ? "规则" : "Instructions";
  const skillsTitle = locale === "zh" ? "技能" : "Skills";
  const codeReviewTitle = locale === "zh" ? "代码审查" : "Code review";
  const titles = paneTitles[locale];

  const browserVerificationVisible = Boolean(browserVerification && inspectorShows("browser-verification"));
  const browserVisible = browserAvailable && inspectorShows("browser");
  const artifactsVisible = artifactsAvailable && inspectorShows("artifacts");
  const terminalVisible = Boolean(terminalApi && inspectorShows("terminal"));
  const operatorVisible = inspectorShows("operator");
  useEffect(() => { onOperatorInspectorVisible(operatorVisible); }, [onOperatorInspectorVisible, operatorVisible]);
  useEffect(() => { onTerminalVisible(terminalVisible); }, [onTerminalVisible, terminalVisible]);
  const mountBrowserVerification = useVisitedInspector(browserVerificationVisible, indexScope);
  const mountBrowserPreview = useVisitedInspector(browserVisible, "window");
  const mountArtifacts = useVisitedInspector(artifactsVisible, indexScope);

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
              setToast(attachmentLimitMessage);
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
      tab: "rewind" as const, label: titles.rewind,
      panel: <Suspense fallback={null}><DeferredRewind sessionId={sessionStats?.sessionId} tree={treeInView} locale={locale}
        active={inspectorShows("rewind")} busy={busy} revision={workbenchRevision}
        onRestoring={setRewinding} onRestored={(result) => refreshAfterRewind(result.conversationRestored ? result.session : undefined)}
        onSummarized={refreshAfterRewind} /></Suspense>,
    }] : []),
    ...(browserAvailable ? [{
      tab: "browser" as const, label: titles.browser,
      panel: mountBrowserPreview ? <Suspense fallback={null}>
        <DeferredBrowserPreview cwd={config.cwd} sessionId={sessionStats?.sessionId} locale={locale} active={browserVisible}
          covered={coveredBrowser} />
      </Suspense> : null,
    }] : []),
    ...(browserVerification ? [{
      tab: "browser-verification" as const, label: titles.browserVerification,
      panel: mountBrowserVerification ? <Suspense fallback={null}>
        <DeferredBrowserVerification api={browserVerification} locale={locale} scopeKey={indexScope} />
      </Suspense> : null,
    }] : []),
    ...(operatorApi ? [{
      tab: "operator" as const, label: operatorLabel,
      panel: inspectorShows("operator") ? <Suspense fallback={null}>
        <DeferredOperatorPanel key={indexScope} api={operatorApi} locale={locale} scopeKey={indexScope} placement="inspector" />
      </Suspense> : null,
    }] : []),
    ...(artifactsAvailable ? [{
      tab: "artifacts" as const, label: titles.artifacts,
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
          onOpenWorkflow={window.beichen.workflows ? (id) => {
            setWorkflowFocus({ scope: indexScope, request: { id, requestId: crypto.randomUUID() } });
            setViewWorkflow();
          } : undefined} />
      </Suspense> : null,
    }] : []),
    ...(sideChatPaneApi ? [{
      tab: "side-chat" as const, label: titles.sideChat, offered: sideChatOpen,
      panel: <Suspense fallback={null}><DeferredSideChat api={sideChatPaneApi} open={sideChatOpen} visible={inspectorShows("side-chat")}
        scope={sideScope} locale={locale} initialQuestion={sideChatQuestion} dismiss={dismissSideChat} /></Suspense>,
    }] : []),
    ...(runContextApi ? [{
      tab: "project" as const, label: titles.projectEnvironment,
      panel: inspectorShows("project") ? <Suspense fallback={null}>
        <DeferredProjectEnvironment runContext={runContextApi} projectSet={window.beichen.projectSet} environments={window.beichen.environments}
          outsideApprovals={outsideApprovalApi} context={runContext.context} failure={runContext.failure} locale={locale}
          scopeKey={indexScope} revision={projectEnvRevision} onRefresh={runContext.refresh} onAttach={projectRefsAttach} />
      </Suspense> : null,
    }] : []),
    ...(terminalApi ? [{
      tab: "terminal" as const, label: terminalLabel,
      panel: terminalFocusRequest || terminalVisible ? <Suspense fallback={null}>
        <DeferredTerminalPanel api={terminalApi} cwd={config.cwd} sessionId={sessionStats?.sessionId} locale={locale}
          tone={workbenchTone === "parchment" ? "parchment" : "charcoal"} visible={terminalVisible}
          focusRequest={terminalFocusRequest} onVisibilityChange={(visible) => { if (!visible) onTerminalHide(); }} />
      </Suspense> : null,
    }] : []),
    ...(memoryApi ? [{
      tab: "memory" as const, label: titles.memory,
      panel: inspectorShows("memory") ? <Suspense fallback={null}>
        <DeferredMemoryPanel key={indexScope} locale={locale} cwd={config.cwd} placement="inspector" />
      </Suspense> : null,
    }] : []),
  ];

  const launcher: LauncherEntry[] = [
    ...(reviewChangesAvailable ? [{ id: "changes", label: review.changes, group: "review" as const, open: inspectorOpen("changes"), onSelect: () => openInspectorTab("changes") }] : []),
    ...(reviewFilesAvailable ? [{ id: "files", label: review.files, group: "review" as const, open: inspectorOpen("files"), onSelect: () => openInspectorTab("files") }] : []),
    ...(reviewChangesAvailable && window.beichen.codeReview ? [{
      id: "code-review", label: codeReviewTitle, group: "review" as const,
      onSelect: () => {
        setCodeReviewIntent({ scope: indexScope, request: { mode: "all", instruction: "", requestId: crypto.randomUUID() } });
        openInspectorTab("changes");
      },
    }] : []),
    ...(rewindAvailable ? [{ id: "rewind", label: titles.rewind, group: "review" as const, open: inspectorOpen("rewind"), onSelect: showRewind }] : []),
    ...(terminalApi ? [{ id: "terminal", label: terminalLabel, group: "run" as const, open: inspectorOpen("terminal"), onSelect: focusTerminal }] : []),
    ...(browserAvailable ? [{ id: "browser", label: titles.browser, group: "run" as const, open: inspectorOpen("browser"), onSelect: () => openInspectorTab("browser") }] : []),
    ...(browserVerification ? [{ id: "browser-verification", label: titles.browserVerification, group: "run" as const, open: inspectorOpen("browser-verification"), onSelect: () => openInspectorTab("browser-verification") }] : []),
    ...(documentsApi ? [{ id: "documents", label: documentTitle, group: "run" as const, open: inspectorOpen("documents"), onSelect: () => openInspectorTab("documents") }] : []),
    { id: "details", label: wb.details, group: "session" as const, open: inspectorOpen("details"), onSelect: () => openInspectorTab("details") },
    ...(artifactsAvailable ? [{ id: "artifacts", label: titles.artifacts, group: "session" as const, open: inspectorOpen("artifacts"), onSelect: () => openInspectorTab("artifacts") }] : []),
    ...(sideChatPaneApi ? [{ id: "side-chat", label: titles.sideChat, group: "session" as const, open: inspectorOpen("side-chat"), onSelect: () => showSideChat() }] : []),
    ...(worktreesAvailable || lifecycleApi ? [{ id: "worktrees", label: wb.worktrees, group: "session" as const, open: inspectorOpen("worktrees"), onSelect: () => openInspectorTab("worktrees") }] : []),
    ...(gitPublishApi ? [{ id: "publish", label: gitPublishLabel, group: "session" as const, open: inspectorOpen("publish"), onSelect: () => openInspectorTab("publish") }] : []),
    ...(worktreeArchiveApi ? [{ id: "archives", label: archiveTitle, group: "session" as const, open: inspectorOpen("archives"), onSelect: () => openInspectorTab("archives") }] : []),
    ...(operatorApi ? [{ id: "operator", label: operatorLabel, group: "agent" as const, open: inspectorOpen("operator"), onSelect: () => openInspectorTab("operator") }] : []),
    ...(runContextApi ? [{ id: "project", label: titles.projectEnvironment, group: "agent" as const, open: inspectorOpen("project"), onSelect: () => openInspectorTab("project") }] : []),
    ...(workspaceIndex ? [{ id: "index", label: workspaceIndexTitle(locale), group: "agent" as const, open: inspectorOpen("index"), onSelect: () => openInspectorTab("index") }] : []),
    ...(memoryApi ? [{ id: "memory", label: titles.memory, group: "agent" as const, open: inspectorOpen("memory"), onSelect: () => openInspectorTab("memory") }] : []),
    ...(workbenchRules ? [{ id: "rules", label: rulesTitle, group: "configure" as const, onSelect: () => openInspectorTab("rules") }] : []),
    ...(skillLibraryApi ? [{ id: "skills", label: skillsTitle, group: "configure" as const, onSelect: () => openInspectorTab("skills") }] : []),
    ...(ecosystemApi ? [{ id: "ecosystem", label: ecosystemTitle, group: "configure" as const, onSelect: () => openInspectorTab("ecosystem") }] : []),
    ...(webSettings ? [{ id: "web", label: webToolsLabel, group: "configure" as const, onSelect: () => openInspectorTab("web") }] : []),
  ];

  return (
    <WorkbenchInspector
      text={wb}
      locale={locale}
      turns={workbenchTurns}
      stats={sessionStats}
      telemetry={detailsTelemetry}
      cwd={config.cwd}
      summary={{ mode: permissionMode, worktree: runContext.context?.worktree?.branch || undefined, changes }}
      title={sessionTitle}
      model={activeModelName ?? realModelId(config.modelId) ?? chooseModelLabel}
      thinking={thinkingLabel(thinkingLevel, locale)}
      status={statusLabel}
      visible={inspectorVisible}
      side={workbenchLayout.inspectorSide}
      launcher={launcher}
      dock={{
        ...inspectorDock.controls,
        onClose: (pane: InspectorTab, snapshot: any) => {
          inspectorDock.controls.onClose(pane, snapshot);
          const label = reviewPanels.find((entry) => entry.tab === pane)?.label
            ?? (pane === "details" ? wb.details : pane === "worktrees" ? wb.worktrees : pane);
          onClosePane(pane, label);
        },
      }}
      worktrees={lifecycleApi ? <Suspense fallback={null}><DeferredLifecycle api={lifecycleApi} cwd={config.cwd} locale={locale} busy={busy}
        revision={workbenchRevision} active={inspectorShows("worktrees")}
        onCreated={completeManagedSession} onChanged={refreshWorkbenchViews} onError={setToast}
        checkoutRequest={checkoutRequest?.scope === indexScope ? checkoutRequest : undefined} /></Suspense> :
        worktreesAvailable ? <Suspense fallback={null}><DeferredWorktrees text={wb} cwd={config.cwd}
          revision={workbenchRevision} active={inspectorShows("worktrees")} /></Suspense> : undefined}
      review={reviewPanels}
      onTab={onTab}
      onDock={onDock}
      onClose={onClose}
      onJump={onJump}
      onUsage={onUsage}
    />
  );
}
