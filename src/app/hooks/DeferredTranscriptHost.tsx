import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import { BrainCircuit, ChevronRight, GitFork } from "lucide-react";
import { eagerLazy } from "../eagerLazy.ts";

const DeferredPrefillHairline = lazy(() => import("../../streaming/PrefillHairline"));
import type { LiveMessageShape, LiveMessageStore } from "../../streaming/liveMessageStore";
import { textFromContent } from "../../messageUtils";
import { buildConversationEntries, reasoningDispositionForMessage, thinkingBlocksFromContent } from "../../reasoningView";
import { createConversationRows, type ConversationRow } from "../../transcript/conversationRows";
import { useTranscriptDisclosure } from "../../transcript/TranscriptDisclosure";
import { TranscriptMarkdown } from "../../transcript/TranscriptMarkdown";
import { TranscriptReasoningViewport } from "../../transcript/TranscriptReasoningViewport";
import { WorkbenchTranscriptViewport, type TranscriptPosition, type TranscriptRow, type TranscriptViewportHandle } from "../../transcript/WorkbenchTranscriptViewport";
import { sessionControlsCopy } from "../../sessionControlsCopy";
import { formatCharacterCount, isStoppedMessage, transcriptRowForEntry } from "../../sessionControlsState";
import { matchWorkbenchSessionNodes, organizeWorkbenchToolRuns } from "../../workbenchState";
import { collapsePlanPromptForDisplay, projectedMessageText, splitQuotedPrompt, typedPromptText } from "../../composerAssistProjection";
import type { ComposerAssistApi, TranscriptQuote } from "../../composerAssistTypes";
import type { MessageMenuRequest } from "../../WorkbenchMessageMenu";
import type { WorkbenchText } from "../../workbenchCopy";
import type { AgentMessage, Locale, ProfileId, ToolRun, WorkbenchSessionTree } from "../../types";
import { FailedTurnActions, friendlyModelError, messageMenuRequest, type TranscriptMemory } from "./appHelpers";

const WorkbenchToolActivity = eagerLazy(() => import("../../WorkbenchToolActivity").then((module) => module.WorkbenchToolActivity));
const WorkbenchCompactionMarker = lazy(() => import("../../WorkbenchCompactionMarker").then((module) => ({ default: module.WorkbenchCompactionMarker })));
const WorkbenchTranscriptQuote = eagerLazy(() => import("../../WorkbenchTranscriptQuote").then((module) => module.WorkbenchTranscriptQuote));
const WorkbenchSentQuotes = eagerLazy(() => import("../../WorkbenchTranscriptQuote").then((module) => module.WorkbenchSentQuotes));

function thinkingFromContent(content: AgentMessage["content"]): string {
  return thinkingBlocksFromContent(content).join("\n\n");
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
        {showStopped ? <p className="wb-stopped-note" role="status"><strong>{controls.stoppedBadge}</strong> {controls.stopped}</p> : null}
      </div>
    </article>
  );
});

const NO_LIVE_SUBSCRIPTION = () => () => undefined;
const NO_LIVE_SNAPSHOT = () => null;

const TranscriptMessage = memo(function TranscriptMessage({ store, message, live = false, ...props }:
  ComponentProps<typeof MessageBody> & { store?: LiveMessageStore }) {
  const streamed = useSyncExternalStore(live && store ? store.subscribe : NO_LIVE_SUBSCRIPTION, live && store ? store.getSnapshot : NO_LIVE_SNAPSHOT);
  const shown = live && store ? streamed : message;
  return shown ? <MessageBody {...props} message={shown} live={live} /> : null;
});

export interface TranscriptRowsSnapshot {
  rowIds: string[];
  turns: Array<{ id: string; label: string; timestamp?: number }>;
  messages: Array<{ id: string; message: AgentMessage }>;
}

export function DeferredTranscriptHost({
  transcriptScope,
  messages,
  toolRuns,
  workbench,
  silentProfileActive,
  isStreaming,
  treeInView,
  liveShape,
  liveStore,
  showLive,
  contextProfile,
  silentWorking,
  rewindSummaryLabel,
  canForkMessage,
  canShowFork,
  historyHighlight,
  historyJump,
  onHistoryJumpResolved,
  indexScope,
  composerAssistApi,
  projectionTag,
  addTranscriptQuote,
  requestWorkbenchFork,
  setMessageMenu,
  wb,
  locale,
  welcome,
  transcriptViewport,
  transcriptState,
  saveTranscriptPosition,
  onRowsSnapshot,
}: {
  transcriptScope: string;
  messages: AgentMessage[];
  toolRuns: ToolRun[];
  workbench: boolean;
  silentProfileActive: boolean;
  isStreaming: boolean;
  treeInView: WorkbenchSessionTree | null;
  liveShape: LiveMessageShape | null;
  liveStore: LiveMessageStore;
  showLive: boolean;
  contextProfile?: ProfileId;
  silentWorking: string;
  rewindSummaryLabel: string;
  canForkMessage: boolean;
  canShowFork: boolean;
  historyHighlight: string | null;
  historyJump: { sessionId: string; entryId: string } | null;
  onHistoryJumpResolved: (rowId: string | undefined, missingMessage: string) => void;
  indexScope: string;
  composerAssistApi?: ComposerAssistApi;
  projectionTag?: string;
  addTranscriptQuote: (quote: TranscriptQuote) => boolean | void;
  requestWorkbenchFork: (entryId: string) => Promise<void>;
  setMessageMenu: (request: MessageMenuRequest | null) => void;
  wb: WorkbenchText;
  locale: Locale;
  welcome: ReactNode;
  transcriptViewport: RefObject<TranscriptViewportHandle | null>;
  transcriptState: TranscriptMemory;
  saveTranscriptPosition: (value: TranscriptPosition) => void;
  onRowsSnapshot: (snapshot: TranscriptRowsSnapshot) => void;
}) {
  const conversationEntries = useMemo(
    () => buildConversationEntries(messages, silentProfileActive, isStreaming, true),
    [isStreaming, messages, silentProfileActive],
  );
  const messageNodes = useMemo(() => matchWorkbenchSessionNodes(messages, treeInView), [messages, treeInView]);
  const workbenchTools = useMemo(
    () => workbench && !silentProfileActive ? organizeWorkbenchToolRuns(messages, toolRuns) : null,
    [messages, silentProfileActive, toolRuns, workbench],
  );
  const conversationRows = useMemo(() => createConversationRows(conversationEntries), [conversationEntries]);
  const liveRow = useMemo(
    () => (showLive && liveShape ? conversationRows.live({
      message: liveShape.message,
      thinkingOnly: silentProfileActive,
      contextSettled: false,
    }) : undefined),
    [conversationRows, liveShape, showLive, silentProfileActive],
  );
  const detachedToolActivity = Boolean(workbenchTools?.detached.length);
  const silentRunning = isStreaming && silentProfileActive;
  const trailingRows = useMemo(() => {
    const rows: TranscriptRow<ConversationRow>[] = [];
    if (detachedToolActivity) rows.push({ id: "tool-activity", estimatedHeight: 48, value: { kind: "tool-activity" } });
    if (silentRunning) rows.push({ id: "silent-run", estimatedHeight: 42, value: { kind: "silent-run" } });
    return rows;
  }, [detachedToolActivity, silentRunning]);

  useEffect(() => {
    const allRows = [...conversationRows.rows, ...(liveRow ? [liveRow] : [])];
    const rowIds = conversationRows.rows.map((row) => row.id);
    const turns = conversationRows.rows.flatMap(({ id, value }) =>
      value.kind === "message" && value.entry.message.role === "user" ? [{
        id,
        label: collapsePlanPromptForDisplay(typedPromptText(textFromContent(value.entry.message.content)), locale).trim().replace(/\s+/g, " ").slice(0, 80) || wb.attachmentTurn,
        timestamp: value.entry.message.timestamp,
      }] : [],
    );
    const rowMessages = allRows.flatMap((row) =>
      row.value.kind === "message" ? [{ id: row.id, message: row.value.entry.message }] : [],
    );
    onRowsSnapshot({ rowIds, turns, messages: rowMessages });
  }, [conversationRows, liveRow, locale, onRowsSnapshot, wb.attachmentTurn]);

  useEffect(() => {
    if (!historyJump || treeInView?.sessionId !== historyJump.sessionId) return;
    const rowId = transcriptRowForEntry(
      historyJump.entryId,
      treeInView,
      conversationRows.rows.map((row) => ({ id: row.id, message: row.value.kind === "message" ? row.value.entry.message : undefined })),
      messageNodes,
    );
    onHistoryJumpResolved(rowId, sessionControlsCopy(locale).historyJumpMissing);
  }, [conversationRows, historyJump, locale, messageNodes, onHistoryJumpResolved, treeInView]);

  const renderTranscriptRow = useCallback(({ id: rowId, value }: TranscriptRow<ConversationRow>) => {
    if (value.kind === "tool-activity") {
      return workbenchTools?.detached.length ? <Suspense fallback={null}><WorkbenchToolActivity runs={workbenchTools.detached} text={wb} locale={locale} /></Suspense> : null;
    }
    if (value.kind === "silent-run") {
      return <div className={`silent-run silent-${contextProfile}`} aria-label={silentWorking}>
        <span className="silent-orbit"><i /><i /><i /></span>
      </div>;
    }
    const { entry, live } = value;
    const { message } = entry;
    if (message.role === "branchSummary" && typeof message.summary === "string") {
      return <BranchSummary label={rewindSummaryLabel} summary={message.summary} />;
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
        projectionTag={projectionTag} quoteApi={composerAssistApi} quoteScope={indexScope}
        quoteEntryId={composerAssistApi && !live ? messageNodes.get(message) : undefined} onQuote={addTranscriptQuote} />
      {runs?.length ? <Suspense fallback={null}><WorkbenchToolActivity runs={runs} text={wb} locale={locale} /></Suspense> : null}
    </div>;
  }, [addTranscriptQuote, canForkMessage, canShowFork, composerAssistApi, contextProfile, historyHighlight, indexScope, liveStore, locale, messageNodes, projectionTag, requestWorkbenchFork, rewindSummaryLabel, setMessageMenu, silentWorking, wb, workbenchTools]);

  return <>
    <Suspense fallback={null}>
      <DeferredPrefillHairline active={isStreaming && !showLive} locale={locale} />
    </Suspense>
    <WorkbenchTranscriptViewport
      key={transcriptScope}
      rows={conversationRows.rows}
      live={liveRow}
      trailing={trailingRows}
      renderRow={renderTranscriptRow}
      className="transcript"
      contentClassName="transcript-inner"
      empty={welcome}
      label={locale === "zh" ? "会话记录" : "Transcript"}
      apiRef={transcriptViewport}
      initialPosition={transcriptState.position}
      disclosures={transcriptState.disclosures}
      onPositionChange={saveTranscriptPosition}
    />
  </>;
}
