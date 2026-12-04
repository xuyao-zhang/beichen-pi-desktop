import { useEffect, useState } from "react";
import { Activity, ChevronRight, Copy } from "lucide-react";
import type { CustomApiInfo, Locale } from "../types.ts";
import { toolKindLabel } from "../toolActivitySummary.ts";
import { permissionModeCopy } from "../permissionModeCopy.ts";
import type { WorkbenchPermissionMode } from "../permissionTypes.ts";
import { formatCompactTokens, formatContextShare, formatContextUsage } from "../contextFormat.ts";
import { formatActiveTime, sessionDetailsCopy } from "./sessionDetailsCopy.ts";
import type { SessionTelemetry } from "./sessionTelemetry.ts";
import { useTurnTelemetry } from "./turnTelemetryStore.ts";
import {
  estimateLocalCost,
  estimateTokenCategoryBreakdown,
  formatLocalCostDisplay,
  formatTtft,
  resolveCustomApiBaseUrl,
  summarizeTurnTelemetry,
} from "./turnTelemetryMetrics.ts";
import "./sessionDetails.css";

const FILES_SHOWN = 12;

/** The Session Details pane (W08): status and identity, then the session's real activity and usage. */
export function SessionDetails({ locale, title, status, workspace, cwd, model, thinking, sessionId, telemetry, labels, summary, onUsage }: {
  locale: Locale;
  title: string;
  status: string;
  workspace: string;
  cwd: string;
  model?: string;
  thinking: string;
  sessionId?: string;
  telemetry: SessionTelemetry;
  labels: { status: string; workspace: string; model: string; thinking: string; sessionId: string; openUsage: string };
  /** The six summary lines that are not derived from the telemetry: permission mode, worktree and the change counts. */
  summary: { mode: WorkbenchPermissionMode; worktree?: string; changes?: { files: number; added: number; removed: number } | null };
  onUsage: () => void;
}) {
  const text = sessionDetailsCopy(locale);
  const numbers = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en");
  const clock = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { hour: "numeric", minute: "2-digit" });
  const money = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
  const { tokens, context } = telemetry;
  const turnSnap = useTurnTelemetry();
  const turnSummary = summarizeTurnTelemetry(turnSnap);
  const currentTurn = turnSnap.active ?? turnSnap.last;
  const [customApis, setCustomApis] = useState<CustomApiInfo[]>([]);
  useEffect(() => {
    if (!window.beichen?.listCustomApis) return;
    let active = true;
    void window.beichen.listCustomApis().then((list) => {
      if (active && Array.isArray(list)) setCustomApis(list);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [model]);
  const [modelProvider, modelId] = model && model.includes("/")
    ? [model.slice(0, model.indexOf("/")), model.slice(model.indexOf("/") + 1)]
    : [currentTurn?.provider, model ?? currentTurn?.modelId];
  const effectiveBaseUrl = currentTurn?.baseUrl
    ?? resolveCustomApiBaseUrl(customApis, { provider: modelProvider, modelId });
  const sessionCostEstimate = estimateLocalCost({
    provider: modelProvider,
    modelId,
    baseUrl: effectiveBaseUrl,
    usage: tokens
      ? {
          input: tokens.input,
          output: tokens.output,
          cacheRead: tokens.cacheRead,
          cacheWrite: tokens.cacheWrite,
          totalTokens: tokens.total,
          costUsd: telemetry.cost,
        }
      : undefined,
  });
  const cacheDenom = tokens ? tokens.input + tokens.cacheRead : 0;
  const sessionCacheHit = cacheDenom > 0 ? Number(((tokens!.cacheRead / cacheDenom) * 100).toFixed(1)) : null;
  const displayTtft = currentTurn?.ttftMs ?? turnSummary.avgTtftMs;
  const displaySpeed = currentTurn?.tokensPerSecond ?? turnSummary.avgTokensPerSecond;
  const displayCacheHit = currentTurn?.cacheHitRate ?? turnSummary.avgCacheHitRate ?? sessionCacheHit;
  const breakdown = currentTurn?.usage
    ? estimateTokenCategoryBreakdown({
        input: currentTurn.usage.input,
        output: currentTurn.usage.output,
        cacheRead: currentTurn.usage.cacheRead,
        cacheWrite: currentTurn.usage.cacheWrite,
        memoryTokens: telemetry.observedMemoryTokens,
        toolTokens: telemetry.observedToolTokens,
        toolCalls: telemetry.toolCalls,
        explicit: currentTurn.usage.categories,
      })
    : tokens
      ? estimateTokenCategoryBreakdown({
          input: tokens.input,
          output: tokens.output,
          cacheRead: tokens.cacheRead,
          cacheWrite: tokens.cacheWrite,
          memoryTokens: telemetry.observedMemoryTokens,
          toolTokens: telemetry.observedToolTokens,
          toolCalls: telemetry.toolCalls,
        })
      : undefined;
  const failures = telemetry.toolFailures ? ` · ${text.toolFailures(telemetry.toolFailures)}` : "";
  const [copied, setCopied] = useState(false);
  const copyId = () => {
    if (!sessionId) return;
    void navigator.clipboard?.writeText(sessionId).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1600); }, () => undefined);
  };
  const duration = telemetry.startedAt !== undefined && telemetry.lastActivityAt !== undefined
    ? formatActiveTime(text, telemetry.lastActivityAt - telemetry.startedAt) : "—";
  const contextLine = context ? `${formatCompactTokens(context.tokens)} / ${formatCompactTokens(context.window)} · ${formatContextShare(context.percent, locale)}` : "—";
  const changeLine = summary.changes && summary.changes.files > 0
    ? text.changesSummary(summary.changes.files, summary.changes.added, summary.changes.removed) : text.noChanges;
  return <>
    <h3 title={title}>{title}</h3>
    <dl data-details-section="summary">
      <div><dt>{labels.model}</dt><dd title={model}>{model || "—"}</dd></div>
      <div><dt>{text.mode}</dt><dd>{permissionModeCopy[locale][summary.mode]}</dd></div>
      <div><dt>{text.context}</dt><dd>{contextLine}</dd></div>
      <div><dt>{text.worktree}</dt><dd>{summary.worktree || text.noWorktree}</dd></div>
      <div><dt>{text.changes}</dt><dd>{changeLine}</dd></div>
      <div><dt>{text.duration}</dt><dd>{duration}</dd></div>
    </dl>
    <details className="wb-details-disclosure" data-details-section="more">
      <summary><ChevronRight size={14} aria-hidden="true" />{text.moreDetails}</summary>
    <dl>
      <div><dt>{labels.status}</dt><dd>{status}</dd></div>
      <div><dt>{labels.workspace}</dt><dd title={cwd}>{workspace}</dd></div>
      <div><dt>{labels.thinking}</dt><dd>{thinking}</dd></div>
      {sessionId ? <div><dt>{labels.sessionId}</dt><dd><button type="button" className="wb-btn wb-btn--ghost wb-btn--sm" onClick={copyId}
        title={sessionId}><Copy size={14} aria-hidden="true" />{copied ? text.copied : text.copyId}</button></dd></div> : null}
    </dl>

    <h4 className="wb-details-heading">{text.activity}</h4>
    <dl data-details-section="activity">
      <div><dt>{text.prompts}</dt><dd>{numbers.format(telemetry.prompts)}</dd></div>
      <div><dt>{text.replies}</dt><dd>{numbers.format(telemetry.replies)}</dd></div>
      <div><dt>{text.toolCalls}</dt><dd>{numbers.format(telemetry.toolCalls)}{failures}</dd></div>
    </dl>
    {telemetry.toolKinds.length ? <ul className="wb-details-kinds" aria-label={text.toolCalls}>
      {telemetry.toolKinds.map(({ kind, count }) => <li key={kind} data-kind={kind}><span>{toolKindLabel(locale, kind)}</span><strong>{numbers.format(count)}</strong></li>)}
    </ul> : null}
    <dl data-details-section="activity-more">
      {telemetry.stopped ? <div><dt>{text.stoppedTurns}</dt><dd>{numbers.format(telemetry.stopped)}</dd></div> : null}
      {telemetry.errors ? <div><dt>{text.failedReplies}</dt><dd>{numbers.format(telemetry.errors)}</dd></div> : null}
      {telemetry.startedAt !== undefined && telemetry.lastActivityAt !== undefined ? <>
        <div><dt>{text.active}</dt><dd>{formatActiveTime(text, telemetry.lastActivityAt - telemetry.startedAt)}</dd></div>
        <div><dt>{text.lastActivity}</dt><dd><time dateTime={new Date(telemetry.lastActivityAt).toISOString()}>{clock.format(telemetry.lastActivityAt)}</time></dd></div>
      </> : null}
    </dl>

    <h4 className="wb-details-heading">{text.usage}</h4>
    {tokens || context ? <dl data-details-section="usage">
      {context ? <div className="wb-details-context">
        <dt>{text.context}</dt>
        <dd>
          <span>{formatContextUsage(context.tokens, context.window, context.percent, locale)}</span>
          <meter min={0} max={100} value={Math.min(100, Math.max(0, context.percent))} aria-label={text.context} />
        </dd>
      </div> : null}
      {tokens ? <>
        <div><dt>{text.input}</dt><dd>{numbers.format(tokens.input)}</dd></div>
        <div><dt>{text.output}</dt><dd>{numbers.format(tokens.output)}</dd></div>
        <div><dt>{text.cacheRead}</dt><dd>{numbers.format(tokens.cacheRead)}</dd></div>
        <div><dt>{text.cacheWrite}</dt><dd>{numbers.format(tokens.cacheWrite)}</dd></div>
        <div><dt>{text.total}</dt><dd>{numbers.format(tokens.total)}</dd></div>
      </> : null}
      {telemetry.cost && !sessionCostEstimate.isLocal ? <div><dt>{text.cost}</dt><dd>{money.format(telemetry.cost)}</dd></div> : null}
      <div><dt>{text.localCost}</dt><dd>{formatLocalCostDisplay(sessionCostEstimate, locale)}</dd></div>
    </dl> : <p className="wb-empty">{text.noTelemetry}</p>}

    <h4 className="wb-details-heading">{text.performance}</h4>
    <dl data-details-section="performance">
      <div><dt>{text.ttft}</dt><dd>{formatTtft(displayTtft)}</dd></div>
      <div><dt>{text.throughput}</dt><dd>{displaySpeed != null && displaySpeed > 0 ? `${displaySpeed.toFixed(1)} tok/s` : "—"}</dd></div>
      <div><dt>{text.cacheHit}</dt><dd>{displayCacheHit != null ? `${displayCacheHit.toFixed(1)}%` : "—"}</dd></div>
      {turnSummary.totalTurns > 0 ? <div><dt>{text.turnCount}</dt><dd>{numbers.format(turnSummary.totalTurns)}</dd></div> : null}
    </dl>
    {breakdown && breakdown.total > 0 ? <>
      <h4 className="wb-details-heading">{text.breakdown}</h4>
      <dl data-details-section="breakdown">
        <div><dt>{text.catSystem}</dt><dd>{numbers.format(breakdown.system)}</dd></div>
        <div><dt>{text.catMemory}</dt><dd>{numbers.format(breakdown.memory)}</dd></div>
        <div><dt>{text.catTools}</dt><dd>{numbers.format(breakdown.tools)}</dd></div>
        <div><dt>{text.catTranscript}</dt><dd>{numbers.format(breakdown.transcript)}</dd></div>
        <div><dt>{text.catOutput}</dt><dd>{numbers.format(breakdown.output)}</dd></div>
      </dl>
    </> : null}

    <h4 className="wb-details-heading">{text.files}</h4>
    {telemetry.editedFiles.length ? <ul className="wb-details-files" data-details-section="files">
      {telemetry.editedFiles.slice(0, FILES_SHOWN).map((file) => <li key={file} title={file}><code>{file}</code></li>)}
      {telemetry.editedFiles.length > FILES_SHOWN ? <li className="wb-details-more">{text.moreFiles(telemetry.editedFiles.length - FILES_SHOWN)}</li> : null}
    </ul> : <p className="wb-empty">{text.noFiles}</p>}

    <button className="wb-btn wb-details-usage" type="button" onClick={onUsage}><Activity size={15} />{labels.openUsage}</button>
    </details>
  </>;
}
