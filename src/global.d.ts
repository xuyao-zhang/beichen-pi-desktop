import type {
  AuthPromptRequest,
  BootstrapData,
  ContextReport,
  CustomApiInfo,
  CustomApiInput,
  ModelInfo,
  ProviderInfo,
  SessionInfo,
  WindowConfig,
  WorkbenchSession,
  WorkbenchSessionPatch,
  WorkbenchSessionTree,
  WorkbenchTask,
  WorkbenchWorktree,
  WorkbenchWorktreeStatus,
} from "./types";
import type {
  WorkspaceChanges, WorkspaceDiff, WorkspaceDiffInput, WorkspaceFileList, WorkspaceIndexUpdate,
  WorkspaceReviewComment, WorkspaceReviewCommentInput, WorkspaceTextFile,
} from "./reviewTypes";
import type { RewindMode, WorkbenchCheckpoint, WorkbenchCheckpointPreview, WorkbenchCheckpointRestore, WorkbenchCheckpointSummary } from "./rewindTypes";
import type { BrowserArtifactDetails, BrowserPreviewState, BrowserVerificationArtifact, PreviewBounds, PreviewViewport } from "./browserTypes";
import type { BrowserVerificationDesktopApi } from "./browserVerificationTypes";
import type { WebToolsSettingsApi } from "./webToolsSettingsTypes";
import type { WorkbenchOperatorApi } from "./operatorTypes";
import type { GitPublishPanelApi } from "./workbenchGitPublishTypes";
import type { MissionApproval, MissionApprovalReply, MissionControlApi, MissionTaskDraft, WorkbenchMission } from "./missionTypes";
import type { LifecycleCheckout, LifecycleCheckoutStatus, SnapshotSelection, WorkspaceLifecycleApi } from "./workspaceLifecycleTypes";
import type { AutomationPanelActions } from "./AutomationPanel";
import type { EcosystemPanelActions } from "./EcosystemPanel";
import type { WorkbenchDocumentActions } from "./WorkbenchDocumentPreview";
import type { WorkflowPanelActions } from "./workbenchWorkflowTypes";
import type { WorkflowCommand } from "../electron/workflows/contracts";
import type { WorkbenchDevDiscoveryApi } from "../electron/browser-discovery/contracts";
import type { SideChatApi } from "./SideChatPane";
import type { TerminalApi, TerminalCapability } from "./terminalTypes";
import type { WorkspaceIndexApi } from "./workspaceIndexApi";
import type { WorkbenchRulesApi } from "./workbenchRulesTypes";
import type { WorktreeArchiveApi } from "./worktreeArchiveTypes";
import type { SkillLibraryApi } from "./skillLibraryTypes";
import type { ComposerAssistApi } from "./composerAssistTypes";
import type { WorkbenchPermissionMode, WorkbenchPermissionStatus } from "./permissionTypes";
import type { WorkspaceDiffPoll, WorkspaceDiffPollInput, WorkspaceDiscardInput, WorkspaceReviewFollowUp, WorkspaceTurnChanges, WorkspaceTurnDiff, WorkspaceTurnDiffUnchanged,
  WorkspaceBranchChanges, WorkspaceBranchDiff, WorkspaceBranchDiffUnchanged } from "./reviewTypes";
import type { CodeReviewDesktopApi } from "./workbenchCodeReviewTypes";
import type { ProjectSetApi } from "./projectSetTypes";
import type { WorkbenchEnvironmentApi } from "./environmentTypes";
import type { OutsideApprovalApi } from "./outsideApprovalTypes";
import type { WorkbenchRunContextApi } from "./runContextTypes";
import type {
  ArtifactAnchor, ArtifactComment, ArtifactFeedback, ArtifactMetadata, ArtifactRecord, Cell, EvaluatedArtifact,
} from "../electron/artifacts/contracts";

declare global {
  interface MemoryNode {
    id: string;
    scope: "global" | "project";
    cwd?: string;
    kind: string;
    title: string;
    content: string;
    tags: string[];
    pinned: boolean;
    confidence: number;
    createdAt: number;
    updatedAt: number;
  }
  interface MemoryNodeInput {
    scope?: "global" | "project";
    kind?: string;
    title: string;
    content: string;
    tags?: string[];
    pinned?: boolean;
    confidence?: number;
  }
  interface MemoryEdge {
    id: string;
    fromId: string;
    toId: string;
    relation: string;
    createdAt?: number;
  }
  interface MemoryStats {
    total: number;
    globalCount: number;
    projectCount: number;
    edgeCount: number;
    pinnedCount?: number;
  }
  interface PermissionRuleLists {
    deny: string[];
    ask: string[];
    allow: string[];
  }
  interface UniversalAttachment {
    id: string;
    path: string;
    name: string;
    kind: "code" | "text" | "folder" | "csv" | "json" | "docx" | "xlsx" | "pdf" | "image" | "binary";
    bytes: number;
    estimatedTokens: number;
    truncated?: boolean;
    content?: string;
    summary?: string;
    fileCount?: number;
  }
  interface ModelRouteTarget {
    provider: string;
    modelId: string;
    thinkingLevel?: string;
  }
  type ModelRoutePurpose = "main" | "side_chat" | "title" | "compaction" | "fast_query";
  interface ModelRouterConfig {
    enabled: boolean;
    routes: Partial<Record<ModelRoutePurpose, ModelRouteTarget | null>>;
    fallbacks: ModelRouteTarget[];
    timeoutMs?: number;
  }
  interface ResolvedModelRoute {
    purpose: ModelRoutePurpose;
    target: ModelRouteTarget | null;
    fallbacks: ModelRouteTarget[];
    source: "rule" | "fallback" | "primary";
  }
  interface ResumableMission {
    missionId: string;
    title: string;
    updatedAt: number;
    totalTasks: number;
    completedTasks: number;
    pendingTasks: number;
    status: string;
  }
  interface AgentProfile {
    id: string;
    scope: "user" | "project" | "builtin";
    name: string;
    nameZh?: string;
    description: string;
    descriptionZh?: string;
    systemPrompt: string;
    icon?: string;
    color?: string;
    model?: { provider: string; modelId: string; thinkingLevel?: string } | null;
    allowedTools?: string[];
    permissionCeiling?: "plan" | "manual" | "accept-edits" | "auto";
    memoryScope?: "all" | "project" | "global" | "none";
    tags?: string[];
    createdAt?: number;
    updatedAt?: number;
  }
  interface AgentProfileInput {
    id?: string;
    scope?: "user" | "project";
    name: string;
    nameZh?: string;
    description?: string;
    descriptionZh?: string;
    systemPrompt: string;
    icon?: string;
    color?: string;
    model?: { provider: string; modelId: string; thinkingLevel?: string } | null;
    allowedTools?: string[];
    permissionCeiling?: "plan" | "manual" | "accept-edits" | "auto";
    memoryScope?: "all" | "project" | "global" | "none";
    tags?: string[];
  }
  interface MissionTaskDiffFile {
    path: string;
    status: string;
    added: number;
    removed: number;
    diff: string;
  }
  interface MissionTelemetryTask {
    taskId: string;
    title: string;
    role: string;
    state: string;
    dependsOn: string[];
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    latencyMs: number;
    startedAt?: number;
    finishedAt?: number;
  }
  interface MissionTelemetrySnapshot {
    missionId: string;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalEstimatedCostUsd: number;
    elapsedMs: number;
    tasks: MissionTelemetryTask[];
  }
  interface ExternalEditorInfo {
    id: string;
    name: string;
    available: boolean;
    executable?: string;
    supportsLineColumn?: boolean;
  }
  interface QuickChatConfig {
    enabled: boolean;
    hotkey: string;
    alwaysOnTop: boolean;
    open: boolean;
    registered?: boolean;
    error?: string;
  }
  type BeichenDeepLink =
    | { kind: "session"; sessionId: string; raw?: string }
    | { kind: "settings"; tab?: string; raw?: string }
    | { kind: "plugin"; pluginId: string; raw?: string };
  interface PluginGalleryTemplate {
    id: string;
    kind: "theme" | "command" | "skill" | "mcp";
    name: string;
    nameZh?: string;
    description: string;
    descriptionZh?: string;
    manifestTemplate: string;
  }
  interface PluginScaffoldInput {
    id: string;
    name: string;
    description?: string;
    kind: "theme" | "command" | "skill" | "mcp";
    manifestJson?: string;
  }

  interface Window {
    beichen: {
      bootstrap(): Promise<BootstrapData>;
      command(payload: Record<string, unknown>): Promise<unknown>;
      raw(payload: Record<string, unknown>): Promise<boolean>;
      restartBackend(patch: Partial<WindowConfig>): Promise<WindowConfig>;
      setModel(provider: string, modelId: string): Promise<{ model: ModelInfo | null; thinkingLevel: string; levels: string[] }>;
      setThinking(level: string): Promise<{ level: string; levels: string[] }>;
      listCustomApis(): Promise<CustomApiInfo[]>;
      saveCustomApi(input: CustomApiInput): Promise<{ providerId: string; modelId: string; config: WindowConfig; customApis: CustomApiInfo[] }>;
      deleteCustomApi(providerId: string): Promise<{ config: WindowConfig; customApis: CustomApiInfo[] }>;
      listSessions(): Promise<SessionInfo[]>;
      switchSession(sessionPath: string): Promise<{ cancelled?: boolean }>;
      listWorkbenchSessions?(options?: { query?: string; includeArchived?: boolean }): Promise<WorkbenchSession[]>;
      searchWorkbenchHistory?(options: import("./sessionControlsTypes").HistorySearchOptions): Promise<import("./sessionControlsTypes").HistorySearchResult>;
      getWorkbenchSessionNodes?(): Promise<WorkbenchSessionTree>;
      switchWorkbenchSession?(id: string): Promise<{ cancelled: boolean; cwd?: string; sessionId?: string }>;
      forkWorkbenchSession?(input: { entryId: string; sessionId?: string; useWorktree?: boolean; snapshot?: SnapshotSelection }): Promise<{ cancelled: boolean; session?: WorkbenchSession }>;
      updateWorkbenchSession?(id: string, patch: WorkbenchSessionPatch): Promise<WorkbenchSession>;
      listWorkbenchTasks?(): Promise<WorkbenchTask[]>;
      onWorkbenchTasks?(callback: () => void): () => void;
      openWorkbenchTask?(id: string): Promise<void>;
      listWorkbenchMissions?(): Promise<WorkbenchMission[]>;
      automations?: AutomationPanelActions & {
        replan?(input: { reportId: string; feedback: string }): Promise<{ ok: boolean; runId?: string }>;
        escalate?(input: { reportId: string }): Promise<{ ok: boolean; prompt: string; cwd?: string }>;
      };
      ecosystem?: EcosystemPanelActions & {
        available(): Promise<boolean>;
        resolveProject(input: { id: string; revision: number }): Promise<{ projectRoot: string }>;
      };
      documents?: WorkbenchDocumentActions & {
        available(): Promise<boolean>;
        attachUniversal?(input: { paths: string[] }): Promise<{ items: UniversalAttachment[]; totalEstimatedTokens: number }>;
        pickFiles?(): Promise<string[]>;
        pickFolder?(): Promise<string | null>;
        estimateTokens?(input: { text?: string; bytes?: number; kind?: string }): Promise<{ tokens: number }>;
      };
      memory?: {
        list(input?: { scope?: "all" | "global" | "project"; kind?: string; query?: string; limit?: number }): Promise<{ nodes: MemoryNode[]; edges: MemoryEdge[]; stats: MemoryStats }>;
        search(input: { query: string; scope?: "all" | "global" | "project"; limit?: number }): Promise<MemoryNode[]>;
        save(input: MemoryNodeInput): Promise<MemoryNode>;
        update(input: { id: string; title?: string; content?: string; tags?: string[]; pinned?: boolean; confidence?: number }): Promise<MemoryNode>;
        remove(id: string): Promise<{ ok: boolean }>;
        link(input: { fromId: string; toId: string; relation: string }): Promise<MemoryEdge>;
        injectPreview(input?: { prompt?: string; tokenBudget?: number }): Promise<{ text: string; tokens: number; nodeIds: string[] }>;
        onChanged(cb: () => void): () => void;
      };
      permissionRules?: {
        projectInspect(): Promise<{ trusted: boolean; path: string; rules: PermissionRuleLists; merged: PermissionRuleLists }>;
        projectSave(rules: PermissionRuleLists): Promise<{ ok: boolean; rules: PermissionRuleLists }>;
        previewImport(): Promise<{ sources: Array<{ source: "claude" | "codex"; path: string; rules: PermissionRuleLists }> }>;
        importRules(input: { target: "user" | "project"; rules: PermissionRuleLists }): Promise<{ ok: boolean; added: number }>;
        planState(): Promise<{ active: boolean; approvedPlan?: { id: string; title: string; summary: string; updatedAt: number } }>;
      };
      modelRouter?: {
        getConfig(): Promise<ModelRouterConfig>;
        saveConfig(config: ModelRouterConfig): Promise<ModelRouterConfig>;
        resolveRoute(input: { purpose: ModelRoutePurpose; primary?: ModelRouteTarget }): Promise<ResolvedModelRoute>;
        onChanged(cb: () => void): () => void;
      };
      agentStudio?: {
        list(): Promise<AgentProfile[]>;
        get(id: string): Promise<AgentProfile | null>;
        save(profile: AgentProfileInput): Promise<AgentProfile>;
        remove(id: string): Promise<{ ok: boolean }>;
        duplicate(id: string): Promise<AgentProfile>;
        exportProfile(id: string): Promise<{ ok: boolean; path?: string }>;
        importProfile(): Promise<{ ok: boolean; profile?: AgentProfile; error?: string }>;
        onChanged(cb: () => void): () => void;
      };
      ambient?: {
        editors(): Promise<ExternalEditorInfo[]>;
        openInEditor(input: { editorId: string; path: string; line?: number; column?: number }): Promise<{ ok: boolean; error?: string }>;
        quickChatStatus(): Promise<QuickChatConfig>;
        configureQuickChat(patch: Partial<QuickChatConfig>): Promise<QuickChatConfig>;
        toggleQuickChat(): Promise<{ open: boolean }>;
        promoteQuickChat(input: { prompt: string; reply?: string }): Promise<{ ok: boolean }>;
        onQuickChatPromote(cb: (payload: { prompt: string; reply?: string }) => void): () => void;
        onDeepLink(cb: (link: BeichenDeepLink) => void): () => void;
      };
      workflows?: WorkflowPanelActions & { command(text: string): Promise<WorkflowCommand | undefined> };
      sideChat?: SideChatApi;
      terminal?: TerminalApi & {
        capabilities(): Promise<TerminalCapability & { reasonCode?: "worktree_required" | "sandbox_unavailable" | "unsupported" }>;
        bindWorktree?: () => Promise<{ ok: boolean; workspaceId?: string; sessionId?: string; error?: string }>;
      };
      workspaceIndex?: WorkspaceIndexApi;
      rules?: WorkbenchRulesApi;
      skills?: SkillLibraryApi;
      composerAssist?: ComposerAssistApi;
      worktreeArchives?: WorktreeArchiveApi;
      projectSet?: ProjectSetApi;
      environments?: WorkbenchEnvironmentApi;
      /** Which background session events raise an OS notification. */
      notifications?: {
        get(): Promise<{ finished: boolean; waiting: boolean; failed: boolean }>;
        set(input: Partial<{ finished: boolean; waiting: boolean; failed: boolean }>): Promise<{ finished: boolean; waiting: boolean; failed: boolean }>;
      };
      outsideApprovals?: OutsideApprovalApi;
      runContext?: WorkbenchRunContextApi;
      createWorkbenchMission?(input: { title: string; tasks: MissionTaskDraft[] }): Promise<WorkbenchMission>;
      startWorkbenchMission?(missionId: string): Promise<WorkbenchMission>;
      cancelWorkbenchMission?(missionId: string): Promise<WorkbenchMission>;
      cancelWorkbenchMissionTask?(taskId: string): Promise<boolean>;
      listWorkbenchMissionApprovals?(missionId: string): Promise<MissionApproval[]>;
      replyWorkbenchMissionApproval?(input: MissionApprovalReply): Promise<{ submitted: true }>;
      readWorkbenchMissionOutput?(taskId: string): Promise<import("./missionTypes").MissionLiveOutput>; // r3-missions
      messageWorkbenchMissionWorker?(input: { taskId: string; text: string }): Promise<{ queued: true }>; // r3-missions
      missionControl?: MissionControlApi & {
        resumable?(): Promise<ResumableMission[]>;
        resume?(missionId: string): Promise<{ ok: boolean; resumedTasks: number }>;
        taskDiff?(taskId: string): Promise<{ files: MissionTaskDiffFile[] }>;
        telemetry?(missionId: string): Promise<MissionTelemetrySnapshot>;
      };
      stopWorkbenchRun?(): Promise<{ steering: string[]; followUp: string[] }>;
      getWorkbenchPermissions?(): Promise<WorkbenchPermissionStatus>;
      setWorkbenchPermissionMode?(mode: WorkbenchPermissionMode): Promise<WindowConfig>;
      decideWorkbenchPlan?(input: { id: string; decision: "accept-edits" | "manual" | "keep-planning"; feedback?: string }): Promise<WindowConfig>;
      getWorkbenchEffectiveRules?(): Promise<import("./permissionTypes").WorkbenchEffectiveRules>;
      denyWorkbenchApproval?(input: { id: string; comment: string }): Promise<boolean>;
      createManagedWorkbenchSession?(input?: { title?: string; snapshot?: SnapshotSelection }): Promise<{
        cancelled: boolean; openedInNewWindow?: boolean; session: WorkbenchSession;
      }>;
      getWorkbenchCapabilities?(): Promise<{ worktreeFork: boolean; applyPatch: boolean; checkpointSummary?: boolean }>;
      listWorkbenchWorktrees?(): Promise<WorkbenchWorktree[]>;
      getWorkbenchWorktreeStatus?(id: string): Promise<WorkbenchWorktreeStatus>;
      removeWorkbenchWorktree?(id: string): Promise<{ workspaceId: string; removed: boolean; branchRemoved: boolean }>;
      workspaceLifecycle?: WorkspaceLifecycleApi & {
        listWorktrees(): Promise<Array<LifecycleCheckout & { frozen?: boolean; frozenReason?: string }>>;
        worktreeStatus(workspaceId: string): Promise<LifecycleCheckoutStatus & { frozen?: boolean; frozenReason?: string }>;
        repairWorktree?: (workspaceId: string) => Promise<{ ok: boolean; error?: string }>;
        openReview?(input: { mergeId: string; path?: string }): Promise<boolean>;
        openRecovery?(workspaceId: string): Promise<boolean>;
      };
      listWorkbenchFiles?(options?: { path?: string; limit?: number }): Promise<WorkspaceFileList>;
      readWorkbenchFile?(input: { path: string }): Promise<WorkspaceTextFile>;
      saveWorkbenchFile?(input: { path: string; revision: string; text: string }): Promise<WorkspaceTextFile>;
      listWorkbenchChanges?(): Promise<WorkspaceChanges>;
      readWorkbenchDiff?(input: WorkspaceDiffInput): Promise<WorkspaceDiff>;
      updateWorkbenchIndex?(input: WorkspaceIndexUpdate): Promise<WorkspaceDiff>;
      listWorkbenchReviewComments?(input: Pick<WorkspaceDiffInput, "path" | "staged">): Promise<WorkspaceReviewComment[]>;
      saveWorkbenchReviewComment?(input: WorkspaceReviewCommentInput): Promise<WorkspaceReviewComment>;
      removeWorkbenchReviewComment?(input: { id: string }): Promise<boolean>;
      // Code Review domain: live Diff refresh, discard, follow-ups and the Reviewer.
      pollWorkbenchDiff?(input: WorkspaceDiffPollInput): Promise<WorkspaceDiffPoll>;
      discardWorkbenchChange?(input: WorkspaceDiscardInput): Promise<WorkspaceDiff>;
      listAllWorkbenchReviewComments?(): Promise<WorkspaceReviewComment[]>;
      createWorkbenchReviewFollowUp?(input: { ids: string[]; locale: "zh" | "en" }): Promise<WorkspaceReviewFollowUp>;
      listWorkbenchTurnChanges?(): Promise<WorkspaceTurnChanges>;
      readWorkbenchTurnDiff?(input: { path: string; knownRevision?: string }): Promise<WorkspaceTurnDiff | WorkspaceTurnDiffUnchanged>;
      listWorkbenchBranchChanges?(input?: { base?: string }): Promise<WorkspaceBranchChanges>;
      readWorkbenchBranchDiff?(input: { path: string; base?: string; knownRevision?: string }): Promise<WorkspaceBranchDiff | WorkspaceBranchDiffUnchanged>;
      codeReview?: CodeReviewDesktopApi;
      listWorkbenchCheckpoints?(): Promise<WorkbenchCheckpoint[]>;
      previewWorkbenchCheckpoint?(id: string): Promise<WorkbenchCheckpointPreview>;
      restoreWorkbenchCheckpoint?(input: { id: string; mode: RewindMode; revision?: string }): Promise<WorkbenchCheckpointRestore>;
      summarizeWorkbenchCheckpoint?(id: string): Promise<WorkbenchCheckpointSummary>;
      cancelWorkbenchCheckpointSummary?(): Promise<boolean>;
      getWorkbenchPreview?(): Promise<BrowserPreviewState | null>;
      openWorkbenchPreview?(input: { url: string }): Promise<BrowserPreviewState>;
      navigateWorkbenchPreview?(input: { url: string }): Promise<BrowserPreviewState>;
      setWorkbenchPreviewBounds?(input: PreviewBounds): Promise<boolean>;
      setWorkbenchPreviewViewport?(input: PreviewViewport): Promise<BrowserPreviewState>;
      focusWorkbenchPreview?(): Promise<boolean>;
      startWorkbenchPreviewRecording?(): Promise<BrowserPreviewState>;
      stopWorkbenchPreviewRecording?(): Promise<BrowserVerificationArtifact>;
      captureWorkbenchPreview?(input: { assertOnReplay?: boolean }): Promise<BrowserVerificationArtifact>;
      replayWorkbenchPreview?(input: { artifactId: string }): Promise<BrowserVerificationArtifact>;
      cancelWorkbenchPreviewReplay?(): Promise<boolean>;
      listWorkbenchBrowserArtifacts?(): Promise<BrowserVerificationArtifact[]>;
      readWorkbenchBrowserArtifact?(input: { artifactId: string }): Promise<BrowserArtifactDetails>;
      closeWorkbenchPreview?(): Promise<boolean>;
      onWorkbenchPreviewChanged?(callback: () => void): () => void;
      devServerDiscovery?: WorkbenchDevDiscoveryApi;
      browserVerification?: BrowserVerificationDesktopApi;
      webSettings?: WebToolsSettingsApi;
      operator?: WorkbenchOperatorApi & { available(): Promise<boolean>; interview(command: string): Promise<void> };
      gitPublish?: GitPublishPanelApi;
      safety?: import("./safetyTypes").SafetyApi;
      listWorkbenchArtifacts?(): Promise<ArtifactMetadata[]>;
      readWorkbenchArtifact?(input: { id: string; revision?: number }): Promise<ArtifactRecord>;
      evaluateWorkbenchArtifact?(input: { id: string; revision: number; contentHash: string; controls: Record<string, Cell> }): Promise<EvaluatedArtifact>;
      listWorkbenchArtifactComments?(input: { artifactId: string; revision?: number }): Promise<ArtifactComment[]>;
      addWorkbenchArtifactComment?(input: { artifactId: string; revision: number; contentHash: string; anchor: ArtifactAnchor; body: string }): Promise<ArtifactComment>;
      resolveWorkbenchArtifactComment?(input: { artifactId: string; id: string; revision: number; contentHash: string; expectedVersion: number; resolution: string }): Promise<ArtifactComment>;
      listWorkbenchArtifactFeedback?(artifactId: string): Promise<ArtifactFeedback[]>;
      queueWorkbenchArtifactFeedback?(input: { artifactId: string; revision: number; contentHash: string; commentIds: string[] }): Promise<ArtifactFeedback>;
      deliverWorkbenchArtifactFeedback?(requestId: string): Promise<ArtifactFeedback>;
      captureVerificationArtifact?(input: { title: string; pngDataUrl?: string; domSummary: string; url?: string; checks?: Array<{ name: string; passed: boolean; detail?: string }> }): Promise<ArtifactRecord>;
      sendArtifactCanvasAction?(input: { artifactId: string; revision: number; actionId: string; payload?: Record<string, unknown> }): Promise<{ ok: boolean; delivered?: boolean; error?: string }>;
      readMcpUiResource?(input: { serverId: string; uri: string }): Promise<{ uri: string; mimeType: string; text: string }>;
      onWorkbenchArtifactsChanged?(callback: () => void): () => void;
      listProviders(): Promise<ProviderInfo[]>;
      listModels(providerId: string): Promise<ModelInfo[]>;
      login(providerId: string, type: "api_key" | "oauth"): Promise<{ providerId: string; type: string }>;
      logout(providerId: string): Promise<boolean>;
      replyAuth(id: string, value: string): Promise<boolean>;
      cancelAuth(id: string): Promise<boolean>;
      pickDirectory(): Promise<string | null>;
      openPluginRoot(): Promise<string>;
      /** Opens the diagnostic logs folder (Settings › About); resolves to an error message, or "" on success. */
      openLogs?(): Promise<string>;
      showItem(filePath: string): Promise<boolean>;
      markStarSeen(): Promise<boolean>;
      acceptSecurityNotice(): Promise<boolean>;
      newWindow(): Promise<number>;
      /** Tells the main process the interface language, for native menus. */
      setUiLocale?(locale: "zh" | "en"): Promise<boolean>;
      /** Persists whether launching the app should restore the last active session. */
      setRestoreLastSession?(enabled: boolean): Promise<boolean>;
      getRestoreLastSession?(): Promise<boolean>;
      app?: {
        setRestoreLastSession?(enabled: boolean): Promise<boolean>;
        restoreLastSession?: boolean;
      };
      minimize(): Promise<void>;
      setZoomLevel?(level: number): void;
      firstRun?: { scratchFolder(): Promise<string>; complete(): Promise<boolean> };
      setPreventSleep?(active: boolean): Promise<boolean>;
      toggleMaximize(): Promise<boolean>;
      /** Recolours the native caption-button overlay (Windows). */
      setTitleBarOverlay?(overlay: { color: string; symbolColor: string; height: number }): Promise<boolean>;
      /** True when the window uses native caption buttons over the renderer title bar. */
      titleBarOverlay?: boolean;
      close(): Promise<void>;
      onPiEvent(callback: (payload: Record<string, unknown>) => void): () => void;
      onContextReport(callback: (payload: ContextReport | null) => void): () => void;
      onBackendStatus(callback: (payload: { state: string; message?: string }) => void): () => void;
      onAuthPrompt(callback: (payload: AuthPromptRequest) => void): () => void;
      onAuthEvent(callback: (payload: Record<string, unknown>) => void): () => void;
      // Wave 4 ("Next-Era Supremacy") frozen IPC namespaces.
      localCompute?: {
        scanRadar(): Promise<Array<Record<string, unknown>>>;
        adoptModel(candidate: Record<string, unknown>): Promise<Record<string, unknown>>;
        gpuSnapshot(): Promise<Record<string, unknown> | null>;
        setGpuWatch(active: boolean): Promise<{ active: boolean }>;
        getPrivacyMode(): Promise<"air-gapped" | "hybrid" | "cloud">;
        setPrivacyMode(mode: "air-gapped" | "hybrid" | "cloud"): Promise<{ mode: "air-gapped" | "hybrid" | "cloud"; [key: string]: unknown }>;
        onGpuUpdate(callback: (snapshot: Record<string, unknown>) => void): () => void;
        onCliffAlert(callback: (alert: Record<string, unknown>) => void): () => void;
        onPrivacyChanged(callback: (payload: { mode: "air-gapped" | "hybrid" | "cloud"; [key: string]: unknown }) => void): () => void;
      };
      reliability?: {
        getConfig(): Promise<Record<string, unknown>>;
        saveConfig(patch: Record<string, unknown>): Promise<Record<string, unknown>>;
        getReceipts(sessionId?: string): Promise<Array<Record<string, unknown>>>;
        onLoopTripped(callback: (event: Record<string, unknown>) => void): () => void;
        onReceiptReady(callback: (receipt: Record<string, unknown>) => void): () => void;
      };
      contextXray?: {
        inspect(): Promise<Record<string, unknown>>;
        applyDirective(input: { entryId: string; action: "pin" | "mask" | "evict" | "restore" }): Promise<Record<string, unknown>>;
        maskOldOutputs(input?: { minTokens?: number; protectLastTurns?: number }): Promise<Record<string, unknown>>;
        restoreAll(): Promise<Record<string, unknown>>;
        hybridMemorySearch(input: { query: string; scope?: string; limit?: number }): Promise<Array<Record<string, unknown>>>;
        onChanged(callback: (payload?: Record<string, unknown>) => void): () => void;
      };
      branchDag?: {
        inspectTree(): Promise<Record<string, unknown>>;
        switchBranch(nodeId: string): Promise<Record<string, unknown>>;
        forkAtNode(nodeId: string): Promise<Record<string, unknown>>;
        compareBranches(input: { leftNodeId: string; rightNodeId: string }): Promise<Record<string, unknown>>;
        pruneBranch(nodeId: string): Promise<Record<string, unknown>>;
        onChanged(callback: (payload?: Record<string, unknown>) => void): () => void;
      };
      arena?: {
        start(input: { prompt: string; left: { provider: string; modelId: string; label?: string; baseUrl?: string }; right: { provider: string; modelId: string; label?: string; baseUrl?: string }; compareDiff?: boolean }): Promise<Record<string, unknown>>;
        cancel(arenaId: string): Promise<Record<string, unknown>>;
        pickWinner(input: { arenaId: string; side: "left" | "right" }): Promise<Record<string, unknown>>;
        status(): Promise<Record<string, unknown> | null>;
        onEvent(callback: (event: Record<string, unknown>) => void): () => void;
      };
      skillDistiller?: {
        checkEligible(): Promise<Record<string, unknown> | null>;
        distill(input?: { polish?: boolean }): Promise<Record<string, unknown>>;
        saveSkill(input: { slug: string; title: string; markdown: string; scope: "user" | "project" }): Promise<Record<string, unknown>>;
        dismiss(turnId: string): Promise<{ ok: boolean }>;
        onEligible(callback: (event: Record<string, unknown>) => void): () => void;
      };
    };
  }
}

export {};
