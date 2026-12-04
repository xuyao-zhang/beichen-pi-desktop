import { useCallback, useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { LiveMessageStore } from "../../streaming/liveMessageStore";
import type { HistorySearchHit, HistorySearchSession, SteeringQueue } from "../../sessionControlsTypes";
import { surfaceSwitchRestartPatch } from "../../uiUtils";
import type { PlanDecision } from "../../WorkbenchPlanApproval";
import type { LifecycleCreateResult, SnapshotSelection } from "../../workspaceLifecycleTypes";
import type { WorkbenchPermissionMode, WorkbenchPermissionStatus } from "../../permissionTypes";
import type { WorkbenchPane, WorkbenchView } from "../../workbenchState";
import type { Attachment, ExtensionDialog, Locale, ProfileId, SessionInfo, SessionStats, SurfaceMode, WindowConfig, WorkbenchSession, WorkbenchSessionTree } from "../../types";
import type { SessionLifecycleContext } from "./sessionLifecycleActions";
import { reportRunError } from "./steeringHelpers";

export function useSessionLifecycle({
  locale,
  attachmentLimitText,
  attachmentReadErrorText,
  noForkPointText,
  configRef,
  setConfig,
  switching,
  setSwitching,
  stopping,
  setStopping,
  isStreaming,
  setIsStreaming,
  isCompacting,
  setIsCompacting,
  routeRestoring,
  setRouteRestoring,
  busy,
  canCreateManaged,
  lifecycleApi,
  documentsApi,
  indexScope,
  permissionStatus,
  planDialog,
  extensionDialog,
  setExtensionDialog,
  workbenchTree,
  sessionStats,
  navigationSessions,
  steeringQueue,
  setSteeringQueue,
  streamingNow,
  composerRef,
  liveStore,
  resetLiveOutput,
  loadEngineState,
  refreshAfterRun,
  readWorkbenchTree,
  setSessions,
  setWorkbenchView,
  setMaxPane,
  setWorkbenchRevision,
  setWorkbenchFork,
  setManagedDialogOpen,
  setHistoryJump,
  setCompactionEstimate,
  setDocumentTarget,
  openInspectorTab,
  setInput,
  setTokenRate,
  setRunTokens,
  setRunElapsed,
  setRateHistory,
  setToast,
  settleRef,
  restoreFullAfterLightRef,
  restoreRouteRef,
  routeRestorePromiseRef,
  lastAgentsTab,
  lastNonCustomizeView,
  attachmentsRef,
  pendingAttachmentCountRef,
  setPendingAttachmentCount,
  replaceAttachments,
  undoNotice,
  abortCommand,
  newSessionCommand,
  clearQueueCommand,
  requeueRawCommand,
  compactCommand,
}: {
  locale: Locale;
  attachmentLimitText: string;
  attachmentReadErrorText: string;
  noForkPointText: string;
  configRef: RefObject<WindowConfig | null>;
  setConfig: Dispatch<SetStateAction<WindowConfig | null>>;
  switching: boolean;
  setSwitching: Dispatch<SetStateAction<boolean>>;
  stopping: boolean;
  setStopping: Dispatch<SetStateAction<boolean>>;
  isStreaming: boolean;
  setIsStreaming: Dispatch<SetStateAction<boolean>>;
  isCompacting: boolean;
  setIsCompacting: Dispatch<SetStateAction<boolean>>;
  routeRestoring: boolean;
  setRouteRestoring: Dispatch<SetStateAction<boolean>>;
  busy: boolean;
  canCreateManaged: boolean;
  lifecycleApi?: typeof window.beichen.workspaceLifecycle;
  documentsApi?: typeof window.beichen.documents;
  indexScope: string;
  permissionStatus: WorkbenchPermissionStatus | null;
  planDialog: ExtensionDialog | null;
  extensionDialog: ExtensionDialog | null;
  setExtensionDialog: Dispatch<SetStateAction<ExtensionDialog | null>>;
  workbenchTree: WorkbenchSessionTree | null;
  sessionStats: SessionStats | null;
  navigationSessions: WorkbenchSession[];
  steeringQueue: SteeringQueue;
  setSteeringQueue: Dispatch<SetStateAction<SteeringQueue>>;
  streamingNow: RefObject<boolean>;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  liveStore: LiveMessageStore;
  resetLiveOutput: () => void;
  loadEngineState: () => Promise<void>;
  refreshAfterRun: () => Promise<void>;
  readWorkbenchTree: () => Promise<WorkbenchSessionTree | null>;
  setSessions: Dispatch<SetStateAction<SessionInfo[]>>;
  setWorkbenchView: Dispatch<SetStateAction<WorkbenchView>>;
  setMaxPane: Dispatch<SetStateAction<WorkbenchPane | null>>;
  setWorkbenchRevision: Dispatch<SetStateAction<number>>;
  setWorkbenchFork: Dispatch<SetStateAction<{ entryId: string; clearInput: boolean | string } | null>>;
  setManagedDialogOpen: Dispatch<SetStateAction<boolean>>;
  setHistoryJump: Dispatch<SetStateAction<{ sessionId: string; entryId: string } | null>>;
  setCompactionEstimate: Dispatch<SetStateAction<number | null>>;
  setDocumentTarget: Dispatch<SetStateAction<{ scope: string; source?: { path: string }; attachment?: { file: File } } | undefined>>;
  openInspectorTab: (tab: "documents") => void;
  setInput: (next: string | ((input: string) => string)) => void;
  setTokenRate: Dispatch<SetStateAction<number>>;
  setRunTokens: Dispatch<SetStateAction<number>>;
  setRunElapsed: Dispatch<SetStateAction<number>>;
  setRateHistory: Dispatch<SetStateAction<number[]>>;
  setToast: Dispatch<SetStateAction<string | null>>;
  settleRef: RefObject<() => void>;
  restoreFullAfterLightRef: RefObject<boolean>;
  restoreRouteRef: RefObject<() => Promise<boolean>>;
  routeRestorePromiseRef: RefObject<Promise<boolean> | null>;
  lastAgentsTab: RefObject<"mission" | "workflow" | "automation">;
  lastNonCustomizeView: RefObject<WorkbenchView>;
  attachmentsRef: RefObject<Attachment[]>;
  pendingAttachmentCountRef: RefObject<number>;
  setPendingAttachmentCount: Dispatch<SetStateAction<number>>;
  replaceAttachments: (next: Attachment[]) => void;
  undoNotice: { show: (message: string, undo: () => void | Promise<void>) => number };
  abortCommand: () => Promise<unknown>;
  newSessionCommand: () => Promise<any>;
  clearQueueCommand: () => Promise<unknown>;
  requeueRawCommand: (payload: Record<string, unknown>) => Promise<unknown>;
  compactCommand: (customInstructions?: string) => Promise<{ tokensBefore?: number; estimatedTokensAfter?: number } | undefined>;
}) {
  const restartWith = useCallback(async (patch: Partial<WindowConfig>, options: { background?: boolean } = {}) => {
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
  }, [configRef, loadEngineState, resetLiveOutput, setConfig, setExtensionDialog, setIsCompacting, setIsStreaming, setSwitching, setToast]);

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
  }, [configRef, restartWith, restoreFullAfterLightRef, restoreRouteRef, routeRestorePromiseRef, setRouteRestoring]);

  useEffect(() => {
    settleRef.current = () => {
      void (async () => {
        await refreshAfterRun();
        await restoreRouteRef.current();
      })();
    };
  }, [refreshAfterRun, restoreRouteRef, settleRef]);

  const ctxRef = useRef<SessionLifecycleContext>({} as SessionLifecycleContext);
  ctxRef.current = {
    locale, attachmentLimitText, attachmentReadErrorText, noForkPointText, configRef, setConfig,
    switching, setSwitching, isStreaming, setIsStreaming, isCompacting, routeRestoring, busy, canCreateManaged,
    documentsApi, indexScope, permissionStatus, planDialog, extensionDialog, setExtensionDialog, workbenchTree,
    sessionStats, navigationSessions, steeringQueue, setSteeringQueue, streamingNow, composerRef, liveStore,
    loadEngineState, readWorkbenchTree, setSessions, setWorkbenchView, setMaxPane, setWorkbenchRevision,
    setWorkbenchFork, setHistoryJump, setCompactionEstimate, setDocumentTarget, openInspectorTab, setInput,
    setTokenRate, setRunTokens, setRunElapsed, setRateHistory, setToast, restoreFullAfterLightRef, attachmentsRef,
    pendingAttachmentCountRef, setPendingAttachmentCount, replaceAttachments, undoNotice, restartWith,
    abortCommand, newSessionCommand, clearQueueCommand, requeueRawCommand, compactCommand,
  };

  const applyProfile = useCallback((profile: ProfileId) => {
    if (configRef.current?.surface !== "codex" || configRef.current.profile === profile) return;
    void restartWith({ profile, routeTier: "full" });
  }, [configRef, restartWith]);

  const switchSurface = useCallback((surface: SurfaceMode, nextView: WorkbenchView = "code") => {
    if (nextView === "mission" || nextView === "workflow" || nextView === "automation") lastAgentsTab.current = nextView;
    if (nextView !== "customize") lastNonCustomizeView.current = nextView;
    setWorkbenchView(nextView);
    setMaxPane(null);
    if (switching || isStreaming || routeRestoring || configRef.current?.surface === surface) return;
    void restartWith(surfaceSwitchRestartPatch(surface));
  }, [configRef, isStreaming, lastAgentsTab, lastNonCustomizeView, restartWith, routeRestoring, setMaxPane, setWorkbenchView, switching]);

  const clearForkCommand = useCallback((cmd: boolean | string) => {
    if (cmd) setInput((current) => typeof cmd === "string" && current.trim() !== cmd ? current : "");
  }, [setInput]);

  // Keep stopRun eager for 0ms Esc / Stop button latency!
  const stopRun = useCallback(async () => {
    if (stopping) return;
    setStopping(true);
    try {
      const stop = configRef.current?.surface === "codex" ? window.beichen.stopWorkbenchRun : undefined;
      if (!stop) { await abortCommand(); return; }
      const queue = await stop();
      const drafts = [...queue.steering, ...queue.followUp];
      if (drafts.length) setInput((current) => [...drafts, current].filter(Boolean).join("\n\n"));
    } catch (error) {
      reportRunError(error, locale, setToast);
    } finally {
      setStopping(false);
    }
  }, [abortCommand, configRef, locale, setInput, setStopping, setToast, stopping]);

  const forkFromNode = useCallback(async (entryId: string, useWorktree = false, snapshot?: SnapshotSelection) =>
    (await import("./sessionLifecycleActions")).forkFromNodeAction(ctxRef.current, entryId, useWorktree, snapshot), []);
  const requestWorkbenchFork = useCallback(async (entryId: string, clearInput: boolean | string = false) =>
    (await import("./sessionLifecycleActions")).requestWorkbenchForkAction(ctxRef.current, entryId, clearInput), []);
  const addAttachments = useCallback(async (files: File[] | null) =>
    (await import("./sessionLifecycleActions")).addAttachmentsAction(ctxRef.current, files), []);
  const receiveComposerFiles = useCallback((files: File[]) => {
    void import("./sessionLifecycleActions").then((m) => m.receiveComposerFilesAction(ctxRef.current, files));
  }, []);
  const newSession = useCallback(async () => (await import("./sessionLifecycleActions")).newSessionAction(ctxRef.current), []);
  const selectSession = useCallback(async (session: SessionInfo) =>
    (await import("./sessionLifecycleActions")).selectSessionAction(ctxRef.current, session), []);
  const openHistoryHit = useCallback((target: HistorySearchSession, hit: HistorySearchHit) => {
    void import("./sessionLifecycleActions").then((m) => m.openHistoryHitAction(ctxRef.current, target, hit));
  }, []);
  const restoreHistorySession = useCallback(async (target: HistorySearchSession) =>
    (await import("./sessionLifecycleActions")).restoreHistorySessionAction(ctxRef.current, target), []);
  const copyMessageText = useCallback((value: string) => {
    void import("./sessionLifecycleActions").then((m) => m.copyMessageTextAction(ctxRef.current, value));
  }, []);
  const editQueuedMessages = useCallback(async () =>
    (await import("./sessionLifecycleActions")).editQueuedMessagesAction(ctxRef.current), []);
  const takeQueuedMessage = useCallback(async (index: number, mode: "edit" | "remove") =>
    (await import("./sessionLifecycleActions")).takeQueuedMessageAction(ctxRef.current, index, mode), []);
  const pickDirectory = useCallback(async () => {
    const cwd = await window.beichen.pickDirectory();
    if (cwd) await restartWith({ cwd, routeTier: "full" });
  }, [restartWith]);
  const openMissionTask = useCallback(async (taskId: string) =>
    (await import("./sessionLifecycleActions")).openMissionTaskAction(ctxRef.current, taskId), []);
  const refreshAfterRewind = useCallback(async (session?: WorkbenchSession) =>
    (await import("./sessionLifecycleActions")).refreshAfterRewindAction(ctxRef.current, session), []);
  const changePermissionMode = useCallback(async (mode: WorkbenchPermissionMode) =>
    (await import("./sessionLifecycleActions")).changePermissionModeAction(ctxRef.current, mode), []);
  const decidePlan = useCallback(async (decision: PlanDecision, feedback: string) =>
    (await import("./sessionLifecycleActions")).decidePlanAction(ctxRef.current, decision, feedback), []);
  const completeManagedSession = useCallback(async (result: LifecycleCreateResult) =>
    (await import("./sessionLifecycleActions")).completeManagedSessionAction(ctxRef.current, result), []);
  const newManagedSession = useCallback(async (snapshot?: SnapshotSelection) =>
    (await import("./sessionLifecycleActions")).newManagedSessionAction(ctxRef.current, snapshot), []);
  const requestManagedSession = useCallback(() => {
    if (lifecycleApi) setManagedDialogOpen(true);
    else void newManagedSession();
  }, [lifecycleApi, newManagedSession, setManagedDialogOpen]);
  const respondToExtension = useCallback(async (response: Record<string, unknown>) => {
    const dialogId = extensionDialog?.id;
    if (!dialogId) return;
    try {
      await window.beichen.raw({ type: "extension_ui_response", id: dialogId, ...response });
      setExtensionDialog((current) => current?.id === dialogId ? null : current);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "插件响应失败");
    }
  }, [extensionDialog?.id, setExtensionDialog, setToast]);
  const compactSession = useCallback(async (customInstructions?: string) =>
    (await import("./sessionLifecycleActions")).compactSessionAction(ctxRef.current, customInstructions), []);

  return {
    restartWith, applyProfile, switchSurface, forkFromNode, clearForkCommand, requestWorkbenchFork, stopRun,
    addAttachments, receiveComposerFiles, newSession, selectSession, openHistoryHit, restoreHistorySession,
    copyMessageText, editQueuedMessages, takeQueuedMessage, pickDirectory, openMissionTask, refreshAfterRewind,
    changePermissionMode, decidePlan, completeManagedSession, newManagedSession, requestManagedSession,
    respondToExtension, compactSession,
  };
}
