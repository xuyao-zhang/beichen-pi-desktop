import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { textFromContent } from "../../messageUtils";
import type { TranscriptPosition, TranscriptViewportHandle } from "../../transcript/WorkbenchTranscriptViewport";
import type { WorkspaceSourceRequest } from "../../WorkbenchFileEditor";
import type { IndexHit } from "../../../electron/indexing/contracts";
import type { AttentionItem } from "../../sessionAttention";
import {
  isConfigureTab, openWorkbenchInspector, restoreWorkbenchPanel, setWorkbenchInspector,
  toggleWorkbenchNavigation, type ConfigureTab, type InspectorTab, type WorkbenchLayout,
  type WorkbenchPane, type WorkbenchView,
} from "./workbenchLayoutLite";
import type { AgentMessage, Locale, SessionInfo, WindowConfig, WorkbenchSessionTree } from "../../types";
import type { TranscriptMemory } from "./appHelpers";
import { reportRunError } from "./steeringHelpers";

export function useWorkbenchActions({
  locale,
  config,
  sessionId,
  messages,
  workbench,
  navigationVisible,
  inspectorQuiet,
  workbenchLayout,
  updateWorkbenchLayout,
  maxPane,
  setMaxPane,
  setEmptyInspectorPin,
  inspectorToggleMaxRef,
  undoNotice,
  paneUndoRef,
  sessionAttention,
  attentionText,
  openMissionTask,
  reviewFilesAvailable,
  setSourceRequest,
  openInspectorTab,
  workspaceIndex,
  indexScopeRef,
  setIndexBranch,
  selectSession,
  showSideChat,
  focusTerminal,
  setInput,
  focusComposer,
  setWorkbenchRevision,
  transcriptViewport,
  setHistoryJump,
  historyHighlight,
  setHistoryHighlight,
  setCommandQuery,
  setCommandCenterOpen,
  setFind,
  findReturnFocus,
  composerRef,
  openSettingsTab,
  setRetryPending,
  setToast,
  busy,
  workbenchTree,
  newSession,
  requestWorkbenchFork,
  rewindAvailable,
  showRewind,
  compactSession,
  sideChatApi,
  operatorApi,
  artifactsAvailable,
  workflowApi,
  missionAvailable,
  missionVisible,
  setView,
  reviewChangesAvailable,
  terminalApi,
  openUsage,
}: {
  locale: Locale;
  config: WindowConfig | null;
  sessionId?: string;
  messages: AgentMessage[];
  workbench: boolean;
  navigationVisible: boolean;
  inspectorQuiet: boolean;
  workbenchLayout: WorkbenchLayout;
  updateWorkbenchLayout: (updater: (layout: WorkbenchLayout) => WorkbenchLayout) => void;
  maxPane: WorkbenchPane | null;
  setMaxPane: Dispatch<SetStateAction<WorkbenchPane | null>>;
  setEmptyInspectorPin: Dispatch<SetStateAction<boolean>>;
  inspectorToggleMaxRef: RefObject<() => void>;
  undoNotice: { dismissIf: (id?: number) => void };
  paneUndoRef: RefObject<number | undefined>;
  sessionAttention: { next: () => AttentionItem | undefined; markAllRead: () => void };
  attentionText: { none: string; allRead: string };
  openMissionTask: (taskId: string) => Promise<void>;
  reviewFilesAvailable: boolean;
  setSourceRequest: Dispatch<SetStateAction<WorkspaceSourceRequest | undefined>>;
  openInspectorTab: (tab: InspectorTab | ConfigureTab) => void;
  workspaceIndex?: typeof window.beichen.workspaceIndex;
  indexScopeRef: RefObject<string>;
  setIndexBranch: Dispatch<SetStateAction<{ scope: string; hit: Extract<IndexHit, { kind: "branch" }> } | undefined>>;
  selectSession: (session: SessionInfo) => Promise<void>;
  showSideChat: (question?: string, autoSubmit?: boolean) => void;
  focusTerminal: () => void;
  setInput: (next: string | ((input: string) => string)) => void;
  focusComposer: () => void;
  setWorkbenchRevision: Dispatch<SetStateAction<number>>;
  transcriptViewport: RefObject<TranscriptViewportHandle | null>;
  setHistoryJump: Dispatch<SetStateAction<{ sessionId: string; entryId: string } | null>>;
  historyHighlight: string | null;
  setHistoryHighlight: Dispatch<SetStateAction<string | null>>;
  setCommandQuery: Dispatch<SetStateAction<string>>;
  setCommandCenterOpen: Dispatch<SetStateAction<boolean>>;
  setFind: Dispatch<SetStateAction<{ open: boolean; token: number }>>;
  findReturnFocus: RefObject<HTMLElement | null>;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  openSettingsTab: (tab: string) => void;
  setRetryPending: Dispatch<SetStateAction<boolean>>;
  setToast: Dispatch<SetStateAction<string | null>>;
  busy: boolean;
  workbenchTree: WorkbenchSessionTree | null;
  newSession: () => Promise<void>;
  requestWorkbenchFork: (entryId: string, clearInput?: boolean | string) => Promise<void>;
  rewindAvailable: boolean;
  showRewind: () => void;
  compactSession: (customInstructions?: string) => Promise<boolean>;
  sideChatApi?: typeof window.beichen.sideChat;
  operatorApi?: typeof window.beichen.operator;
  artifactsAvailable: boolean;
  workflowApi?: typeof window.beichen.workflows;
  missionAvailable: boolean;
  missionVisible: boolean;
  setView: (view: WorkbenchView) => void;
  reviewChangesAvailable: boolean;
  terminalApi?: typeof window.beichen.terminal;
  openUsage: () => void;
}) {
  const transcriptScopeRef = useRef("");
  const transcriptJumpFrame = useRef(0);
  const transcriptPositions = useRef(new Map<string, TranscriptMemory>());

  const transcriptScope = JSON.stringify([config?.surface, config?.cwd, sessionId]);
  useLayoutEffect(() => {
    transcriptScopeRef.current = transcriptScope;
    return () => { window.cancelAnimationFrame(transcriptJumpFrame.current); transcriptJumpFrame.current = 0; };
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

  const toggleMaxPane = (pane: WorkbenchPane) => {
    const visible = pane === "navigation" ? workbenchLayout.navigation : pane === "inspector" ? workbenchLayout.inspector : true;
    const target = visible ? pane : "conversation";
    if (target === "inspector") inspectorToggleMaxRef.current();
    else setMaxPane((current) => current === target ? null : target);
  };
  const restorePanel = () => { setMaxPane(null); updateWorkbenchLayout(restoreWorkbenchPanel); undoNotice.dismissIf(paneUndoRef.current); };
  const toggleNavigation = () => { setMaxPane(null); if (maxPane && maxPane !== "navigation" && workbenchLayout.navigation) return; updateWorkbenchLayout(toggleWorkbenchNavigation); };
  const toggleInspector = () => {
    setMaxPane(null);
    if (inspectorQuiet) { setEmptyInspectorPin(true); if (!workbenchLayout.inspector) updateWorkbenchLayout(openWorkbenchInspector); return; }
    if (maxPane && maxPane !== "inspector" && workbenchLayout.inspector) return;
    updateWorkbenchLayout((layout) => layout.inspector ? setWorkbenchInspector(layout, null) : openWorkbenchInspector(layout));
  };
  const jumpToAttention = (item: AttentionItem | undefined = sessionAttention.next()) => {
    if (!item) { setToast(attentionText.none); return; }
    void openMissionTask(item.sessionId).catch((error: unknown) => reportRunError(error, locale, setToast));
  };
  const markAllSessionsRead = () => { sessionAttention.markAllRead(); setToast(attentionText.allRead); };

  const openIndexSource = useCallback((location: { path: string; line?: number; column?: number; length?: number; directory?: boolean; expectedText?: string }) => {
    if (!config?.cwd || !reviewFilesAvailable) return;
    setSourceRequest({ cwd: config.cwd, source: { path: location.path, line: location.line },
      column: location.column, length: location.length, directory: location.directory, expectedText: location.expectedText });
    openInspectorTab("files");
  }, [config?.cwd, openInspectorTab, reviewFilesAvailable, setSourceRequest]);

  const openIndexTarget = async (target: IndexHit, scope: string) => {
    if (!workspaceIndex || indexScopeRef.current !== scope) return;
    const { workspaceReferenceError, workspaceReferenceTarget } = await import("../../workspaceIndexApi");
    try {
      const [current] = await workspaceIndex.resolveReferences({ targets: [workspaceReferenceTarget(target)] });
      if (!current || indexScopeRef.current !== scope) return;
      if (current.kind === "branch") { setIndexBranch({ scope, hit: current }); openInspectorTab("index"); }
      else if (current.kind === "session") {
        const listed = await window.beichen.listWorkbenchSessions?.();
        const session = listed?.find((row) => row.id === current.sessionId);
        if (session && indexScopeRef.current === scope) await selectSession(session);
      } else if (current.kind === "symbol") openIndexSource({ ...current, length: current.label.length, expectedText: current.label });
      else openIndexSource({ path: current.path, directory: current.kind === "directory" });
    } catch (error) {
      if (indexScopeRef.current === scope) setToast(workspaceReferenceError(locale, error));
    }
  };

  const selectInspectorTab = (tab: InspectorTab) => {
    if (isConfigureTab(tab)) { openInspectorTab(tab); return; }
    if (tab === "side-chat") showSideChat();
    else if (tab === "terminal") focusTerminal();
    else updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, tab));
  };
  const insertReviewText = (value: string) => { setInput((current) => [current.trimEnd(), value].filter(Boolean).join("\n\n")); focusComposer(); };
  const refreshWorkbenchViews = () => setWorkbenchRevision((value) => value + 1);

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
  }, [setMaxPane, transcriptViewport]);

  const onHistoryJumpResolved = useCallback((rowId: string | undefined, missingMessage: string) => {
    setHistoryJump(null);
    if (!rowId) { setToast(missingMessage); return; }
    jumpToTurn(rowId);
    setHistoryHighlight(rowId);
  }, [jumpToTurn, setHistoryHighlight, setHistoryJump, setToast]);
  useEffect(() => {
    if (!historyHighlight) return;
    const timer = window.setTimeout(() => setHistoryHighlight(null), 2_400);
    return () => window.clearTimeout(timer);
  }, [historyHighlight, setHistoryHighlight]);

  const openCommandCenter = () => {
    if (!workbench) {
      const focusSearch = () => document.querySelector<HTMLInputElement>(".wb-session-search input")?.focus();
      if (!navigationVisible) { toggleNavigation(); window.requestAnimationFrame(() => window.requestAnimationFrame(focusSearch)); } else focusSearch();
      return;
    }
    setCommandQuery("");
    setCommandCenterOpen(true);
  };
  const openPermissionModeMenu = () => {
    const trigger = document.querySelector<HTMLButtonElement>(".wb-permission-control .wb-permission-trigger:not(:disabled)");
    if (!trigger) return false;
    trigger.focus();
    if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
    return true;
  };
  const openFind = () => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !active.closest(".wb-find-bar")) findReturnFocus.current = active;
    setFind((current) => ({ open: true, token: current.token + 1 }));
  };
  const closeFind = useCallback(() => {
    setFind((current) => ({ ...current, open: false }));
    const target = findReturnFocus.current?.isConnected ? findReturnFocus.current : composerRef.current;
    window.requestAnimationFrame(() => target?.focus());
  }, [composerRef, findReturnFocus, setFind]);
  const revealFindRow = useCallback((id: string) => { transcriptViewport.current?.reveal(id, { align: "center" }); }, [transcriptViewport]);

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
  }), [messages, openSettingsTab, setInput, setRetryPending]);

  const slashActions = useMemo(() => ({
    new: !busy ? () => void newSession() : undefined,
    fork: !busy && workbenchTree?.leafId && window.beichen.forkWorkbenchSession
      ? () => { if (workbenchTree.leafId) void requestWorkbenchFork(workbenchTree.leafId); } : undefined,
    rewind: rewindAvailable ? showRewind : undefined,
    compact: !busy && messages.length ? () => void compactSession() : undefined,
    btw: Boolean(sideChatApi),
    "grill-me": Boolean(operatorApi),
    generative_ui: artifactsAvailable,
    arena: () => window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "arena", open: true } })),
    plan: Boolean(workflowApi), swarm: Boolean(workflowApi), "run-workflow": Boolean(workflowApi),
    mission: missionAvailable ? () => setView(missionVisible ? "code" : "mission") : undefined,
    changes: reviewChangesAvailable ? () => openInspectorTab("changes") : undefined,
    terminal: terminalApi ? focusTerminal : undefined,
    usage: () => { setView("code"); openUsage(); },
    model: () => openSettingsTab("models"),
    settings: () => openSettingsTab("general"),
  }), [artifactsAvailable, busy, compactSession, focusTerminal, messages.length, missionAvailable, missionVisible, newSession, openInspectorTab, openSettingsTab, openUsage, operatorApi, requestWorkbenchFork, reviewChangesAvailable, rewindAvailable, setView, showRewind, sideChatApi, terminalApi, workbenchTree?.leafId, workflowApi]);

  return {
    transcriptScope, transcriptState, saveTranscriptPosition, toggleMaxPane, restorePanel,
    toggleNavigation, toggleInspector, jumpToAttention, markAllSessionsRead, openIndexSource,
    openIndexTarget, selectInspectorTab, insertReviewText, refreshWorkbenchViews, jumpToTurn,
    onHistoryJumpResolved, openCommandCenter, openPermissionModeMenu, openFind, closeFind,
    revealFindRow, failedTurnActions, slashActions,
  };
}
