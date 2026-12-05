import type { Dispatch, RefObject, SetStateAction } from "react";
import { shouldUseLightRoute } from "../../autoRouter";
import { blockedLocalCommand } from "../../localCommandGuard";
import { getPreferences } from "../../settings/usePreferences.ts";
import { describeRunError, parseCompactCommand } from "../../sessionControlsState";
import { shouldRestoreFullRouteBeforePrompt } from "../../uiUtils";
import { verifiedReferences, type WorkbenchMentionDraft } from "../../workbenchMentionState";
import { workspaceReferenceError, workspaceReferenceTarget } from "../../workspaceIndexApi";
import { surfaceLabels } from "../../workbenchSurfaceLabels";
import type { ComposerAssistApi, TranscriptQuote } from "../../composerAssistTypes";
import type { TranscriptViewportHandle } from "../../transcript/WorkbenchTranscriptViewport";
import type { PluginCommandContribution } from "../../plugins/pluginTypes";
import type { WorkflowCommand } from "../../../electron/workflows/contracts";
import type { CodeReviewPanelIntent } from "../../workbenchCodeReviewTypes";
import type { WorkbenchPermissionMode, WorkbenchPermissionStatus } from "../../permissionTypes";
import type { ConfigureTab, InspectorTab, WorkbenchPane, WorkbenchView } from "../../workbenchState";
import type { AgentMessage, Attachment, Locale, SessionStats, WindowConfig, WorkbenchSessionTree } from "../../types";
import { NO_TRANSCRIPT_QUOTES } from "./appHelpers";

export interface ComposerSubmitParams {
  locale: Locale;
  input: string;
  setInput: (next: string | ((input: string) => string)) => void;
  composerDraft: WorkbenchMentionDraft;
  setComposerDraft: Dispatch<SetStateAction<WorkbenchMentionDraft>>;
  attachments: Attachment[];
  attachmentsRef: RefObject<Attachment[]>;
  replaceAttachments: (next: Attachment[]) => void;
  universalAttachmentsRef: RefObject<UniversalAttachment[]>;
  replaceUniversalAttachments: (next: UniversalAttachment[]) => void;
  pendingAttachmentCount: number;
  switching: boolean;
  stopping: boolean;
  rewinding: boolean;
  routeRestoring: boolean;
  isStreaming: boolean;
  isCompacting: boolean;
  messagesLength: number;
  configRef: RefObject<WindowConfig | null>;
  indexScope: string;
  indexScopeRef: RefObject<string>;
  restoreFullAfterLightRef: RefObject<boolean>;
  restoreRouteRef: RefObject<() => Promise<boolean>>;
  pluginRuntimeRef: RefObject<typeof import("../../plugins/pluginRuntime") | null>;
  pluginCommandsRef: RefObject<{ commands: readonly PluginCommandContribution[]; reserved: string[] }>;
  promptHistory: { record: (text: string) => void };
  permissionStatus: WorkbenchPermissionStatus | null;
  changePermissionModeRef: RefObject<(mode: WorkbenchPermissionMode) => Promise<void>>;
  workflowApi?: typeof window.beichen.workflows;
  setWorkflowIntent: Dispatch<SetStateAction<{ scope: string; request: WorkflowCommand & { requestId: string } } | undefined>>;
  setWorkbenchView: Dispatch<SetStateAction<WorkbenchView>>;
  setMaxPane: Dispatch<SetStateAction<WorkbenchPane | null>>;
  setCodeReviewIntent: Dispatch<SetStateAction<{ scope: string; request: CodeReviewPanelIntent } | undefined>>;
  openInspectorTab: (tab: InspectorTab | ConfigureTab) => void;
  operatorApi?: typeof window.beichen.operator;
  sideChatApi?: typeof window.beichen.sideChat;
  showSideChat: (question?: string, autoSubmit?: boolean) => void;
  rewindAvailable: boolean;
  showRewind: () => void;
  compactSession: (customInstructions?: string) => Promise<boolean>;
  readWorkbenchTree: () => Promise<WorkbenchSessionTree | null>;
  sessionStats: SessionStats | null;
  setWorkbenchTree: Dispatch<SetStateAction<WorkbenchSessionTree | null>>;
  requestWorkbenchFork: (entryId: string, clearInput?: boolean | string) => Promise<void>;
  noForkPointLabel: string;
  composerAssistApi?: ComposerAssistApi;
  quoteDraftRef: RefObject<{ scope: string; quotes: TranscriptQuote[] } | undefined>;
  replaceQuoteDraft: (next: { scope: string; quotes: TranscriptQuote[] } | undefined) => void;
  workspaceIndex?: typeof window.beichen.workspaceIndex;
  runContextApi?: typeof window.beichen.runContext;
  projectRefs: { scopeKey: string; references: any[]; replace: (scope: string, next: any[]) => void };
  restartWith: (patch: Partial<WindowConfig>, options?: { background?: boolean }) => Promise<boolean>;
  transcriptViewport: RefObject<TranscriptViewportHandle | null>;
  setMessages: Dispatch<SetStateAction<AgentMessage[]>>;
  sendPromptCommand: (payload: Record<string, unknown>) => Promise<unknown>;
  setToast: Dispatch<SetStateAction<string | null>>;
}

export async function executeComposerSubmit(params: ComposerSubmitParams) {
  const {
    locale, input, setInput, composerDraft, setComposerDraft, attachments, attachmentsRef, replaceAttachments,
    universalAttachmentsRef, replaceUniversalAttachments, pendingAttachmentCount, switching, stopping, rewinding,
    routeRestoring, isStreaming, isCompacting, messagesLength, configRef, indexScope, indexScopeRef,
    restoreFullAfterLightRef, restoreRouteRef, pluginRuntimeRef, pluginCommandsRef, promptHistory, permissionStatus,
    changePermissionModeRef, workflowApi, setWorkflowIntent, setWorkbenchView, setMaxPane, setCodeReviewIntent,
    openInspectorTab, operatorApi, sideChatApi, showSideChat, rewindAvailable, showRewind, compactSession,
    readWorkbenchTree, sessionStats, setWorkbenchTree, requestWorkbenchFork, noForkPointLabel, composerAssistApi,
    quoteDraftRef, replaceQuoteDraft, workspaceIndex, runContextApi, projectRefs, restartWith, transcriptViewport,
    setMessages, sendPromptCommand, setToast,
  } = params;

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

  const plugins = pluginRuntimeRef.current;
  const pluginCommand = plugins && !attachments.length && !outgoingUniversal.length
    ? plugins.matchPluginCommand(message, pluginCommandsRef.current.commands, pluginCommandsRef.current.reserved)
    : undefined;
  if (plugins && pluginCommand) {
    setInput(plugins.expandPluginCommand(pluginCommand.command.body, pluginCommand.args));
    return;
  }
  if (message) promptHistory.record(message);
  const codeSurface = configRef.current?.surface === "codex";

  if (codeSurface && /^\/arena(?:\s|$)/i.test(message)) {
    setInput("");
    window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "arena", open: true } }));
    return;
  }

  // Bare `/plan` toggles live read-only Plan permission mode; `/plan <goal>` routes to Workflow Planner when available.
  if (codeSurface && (/^\/plan$/i.test(message) || (!workflowApi && /^\/plan\s+\S/i.test(message)))) {
    const { handlePlanSlashCommand } = await import("../../workbench/planCommand");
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
    const { resolveAgentPromptPrefix } = await import("../../agents/agentMentionCommand");
    const resolved = await resolveAgentPromptPrefix(message, { locale, cwd: configRef.current?.cwd, setToast });
    if (resolved?.message) message = resolved.message.trim();
  }

  if (codeSurface && /^\/(?:plan|swarm|run-workflow)(?:\s|$)/i.test(message)) {
    if (!workflowApi || attachments.length) {
      setToast(attachments.length ? (locale === "zh" ? "请先移除附件。" : "Remove attachments first.") : surfaceLabels(locale).workflowFailure);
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
      if (indexScopeRef.current === indexScope) void import("../../workbenchCodeReviewCopy").then(({ codeReviewIssue, codeReviewCopy }) => setToast(codeReviewIssue(codeReviewCopy(locale), error)));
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
      setToast(locale === "zh" ? "无法打开决策访谈，请重试。" : "Could not open the interview. Try again.");
    }
    return;
  }

  const blockedCommand = blockedLocalCommand(message, {
    attachments: attachments.length > 0, sideChat: Boolean(sideChatApi),
    rewind: rewindAvailable, fork: codeSurface && Boolean(window.beichen.forkWorkbenchSession),
  });
  if (blockedCommand) {
    const { sessionControlsCopy } = await import("../../sessionControlsCopy");
    const controls = sessionControlsCopy(locale);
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
    const { sessionControlsCopy } = await import("../../sessionControlsCopy");
    const controls = sessionControlsCopy(locale);
    if (attachments.length) setToast(controls.compactAttachments);
    else if (isStreaming || isCompacting) setToast(controls.compactBusy);
    else if (!messagesLength) setToast(controls.compactEmpty);
    else {
      setInput("");
      if (!await compactSession(compactRequest.instructions)) setInput((draft) => draft || message);
    }
    return;
  }

  const forkCommand = codeSurface && window.beichen.forkWorkbenchSession && !attachments.length
    ? /^\/(?:fork|branch)(?:\s+([a-z0-9-]+))?$/i.exec(message) : null;
  if (forkCommand) {
    if (!forkCommand[1] && (isStreaming || isCompacting)) {
      const { sessionControlsCopy } = await import("../../sessionControlsCopy");
      setToast(sessionControlsCopy(locale).forkBusy);
      return;
    }
    const tree = await readWorkbenchTree();
    const entryId = forkCommand[1] ?? tree?.leafId;
    if (!tree || tree.sessionId !== sessionStats?.sessionId || !entryId || !tree.nodes.some((node) => node.id === entryId)) {
      setToast(noForkPointLabel);
      return;
    }
    setWorkbenchTree(tree);
    await requestWorkbenchFork(entryId, message);
    return;
  }

  const generative = codeSurface && /^\/generative_ui(?:\s|$)/i.test(message)
    ? await import("../../generativeUi").then(({ generativeUiCommand, generativeUiIssue }) => {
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
  const outgoingQuotes = composerAssistApi && quoteDraftRef.current?.scope === indexScope ? quoteDraftRef.current.quotes : NO_TRANSCRIPT_QUOTES;
  if (outgoingQuotes.length && (!message || indexScopeRef.current !== indexScope)) return;
  const selectedRefs = workspaceIndex ? verifiedReferences(composerDraft, indexScope) : [];
  const projectExcerpts = runContextApi && projectRefs.scopeKey === indexScope ? projectRefs.references : [];
  const useLightRoute = shouldUseLightRoute({
    surface: configRef.current?.surface || "codex",
    currentRoute: configRef.current?.routeTier || "full",
    message,
    messageCount: messagesLength,
    hasAttachments: outgoingAttachments.length > 0 || outgoingUniversal.length > 0 || selectedRefs.length > 0 || outgoingQuotes.length > 0 || projectExcerpts.length > 0,
    isStreaming,
  });
  let lightRouteActive = false;

  if (useLightRoute) {
    lightRouteActive = await restartWith({ routeTier: "light" }, { background: false });
    restoreFullAfterLightRef.current = lightRouteActive;
    if (!lightRouteActive) {
      restoreFullAfterLightRef.current = true;
      if (!await restoreRouteRef.current()) return;
    }
  }

  const universalPrefix = outgoingUniversal.length
    ? (await import("../../composer/universalAttachments")).formatUniversalAttachmentsPrompt(outgoingUniversal)
    : "";
  const promptBody = universalPrefix ? (message ? `${universalPrefix}\n\n${message}` : universalPrefix) : (message || "请查看附件");
  const localContent = outgoingQuotes.length
    ? (await import("../../composerAssistProjection")).quotedPromptPreview(message, outgoingQuotes)
    : message || (outgoingUniversal.length ? outgoingUniversal.map((item) => item.name).join(", ") : "请查看附件");
  const localMessage: AgentMessage = {
    role: "user",
    content: localContent,
    timestamp: Date.now(),
    local: true,
  };

  const steering = isStreaming && codeSurface && getPreferences()["general.followUp"] !== "queue";
  if (!steering) transcriptViewport.current?.setFollowing(true);
  if (!steering) setMessages((current) => [...current, localMessage]);
  setInput("");
  replaceAttachments([]);
  if (outgoingUniversal.length) replaceUniversalAttachments([]);
  if (outgoingQuotes.length) replaceQuoteDraft(undefined);
  if (projectExcerpts.length) projectRefs.replace(indexScope, []);

  try {
    await sendPromptCommand({
      message: promptBody,
      ...(projectExcerpts.length ? { projectReferences: { sessionId: sessionStats?.sessionId, references: projectExcerpts } } : {}),
      ...(selectedRefs.length ? { workspaceReferences: {
        sessionId: sessionStats?.sessionId, targets: selectedRefs.map(({ target }) => workspaceReferenceTarget(target)),
      } } : {}),
      ...(pdfPages.length ? { pdfEvidence: { sessionId: sessionStats?.sessionId, pages: pdfPages } } : {}),
      ...(outgoingQuotes.length ? { transcriptQuotes: { sessionId: sessionStats?.sessionId, quotes: outgoingQuotes } } : {}),
      ...(images.length ? { images: images.map((attachment) => ({ type: "image", data: attachment.data, mimeType: attachment.mimeType })) } : {}),
      ...(isStreaming ? { streamingBehavior: steering ? "steer" : "followUp" } : {}),
    });
  } catch (error) {
    const quoteFailure = outgoingQuotes.length ? (await import("../../transcriptQuoteCopy")).transcriptQuoteError(locale, error) : undefined;
    setToast(quoteFailure?.message ?? (selectedRefs.length ? workspaceReferenceError(locale, error) :
      projectExcerpts.length ? (await import("../../projectEnvironmentCopy")).friendlyIssue(locale, error, locale === "zh" ? "引用片段未能发送。" : "The reference excerpts could not be sent.").message :
        describeRunError(error, locale)));
    if (codeSurface) {
      setMessages((current) => current.filter((entry) => entry !== localMessage));
      if ((!selectedRefs.length && !pdfPages.length && !outgoingQuotes.length && !projectExcerpts.length) || indexScopeRef.current === indexScope) {
        setComposerDraft((draft) => draft.text ? draft : composerDraft);
        if (!attachmentsRef.current.length) replaceAttachments(outgoingAttachments);
        if (outgoingUniversal.length && !universalAttachmentsRef.current.length) replaceUniversalAttachments(outgoingUniversal);
        if (outgoingQuotes.length && !quoteFailure?.stale && !quoteDraftRef.current) replaceQuoteDraft({ scope: indexScope, quotes: outgoingQuotes });
        if (projectExcerpts.length && indexScopeRef.current === indexScope) projectRefs.replace(indexScope, projectExcerpts);
      }
    }
    if (lightRouteActive) await restoreRouteRef.current();
  }
}
