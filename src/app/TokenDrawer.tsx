import { memo, useEffect, useState } from "react";
import { Bot, Check, MessageSquare, SquareTerminal, User } from "lucide-react";
import type { Translate } from "../App";
import { withDeferredCopy, type DeferredTranslate } from "./deferredCopy";
import { formatPercent, formatTokenCount } from "./appFormat";
import { tokenSegmentWidth } from "../uiUtils";
import type { ContextReport, CustomApiInfo, Locale, MessageUsage, ModelInfo, SessionStats } from "../types";
import { useTurnTelemetry } from "../sessionDetails/turnTelemetryStore";
import {
  estimateLocalCost,
  estimateTokenCategoryBreakdown,
  formatLocalCostDisplay,
  formatTtft,
  resolveCustomApiBaseUrl,
  summarizeTurnTelemetry,
} from "../sessionDetails/turnTelemetryMetrics";

const TURN_COPY = {
  zh: {
    heading: "响应速度与缓存",
    turns: (n: number) => `${n} 个回合`,
    messages: (n: number) => `${n} 条消息`,
    ttft: "首字延迟",
    speed: "输出速率",
    cacheHit: "缓存命中率",
    localCost: "费用估算",
    avgTtft: "平均首字延迟",
    avgSpeed: "平均速率",
    breakdown: "Token 分类构成",
    system: "系统",
    memory: "记忆",
    tools: "工具",
    transcript: "对话",
    output: "输出",
    reasoning: "思考强度",
    openXray: "上下文透视",
    localFree: "本地免费 · $0",
  },
  en: {
    heading: "Speed & cache",
    turns: (n: number) => `${n} ${n === 1 ? "turn" : "turns"}`,
    messages: (n: number) => `${n} ${n === 1 ? "message" : "messages"}`,
    ttft: "TTFT",
    speed: "Throughput",
    cacheHit: "Cache hit",
    localCost: "Est. cost",
    avgTtft: "Avg TTFT",
    avgSpeed: "Avg speed",
    breakdown: "Token breakdown",
    system: "System",
    memory: "Memory",
    tools: "Tools",
    transcript: "Transcript",
    output: "Output",
    reasoning: "Reasoning",
    openXray: "Context X-Ray",
    localFree: "Free local · $0",
  },
} as const;

const THINKING_LABELS: Record<Locale, Record<string, string>> = {
  zh: {
    off: "关闭",
    minimal: "极简",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "极高",
  },
  en: {
    off: "Off",
    minimal: "Minimal",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Extra high",
  },
};

function formatThinkingLabel(level: string, locale: Locale): string {
  const key = String(level || "").trim().toLowerCase();
  if (!key) return "—";
  const mapped = THINKING_LABELS[locale][key];
  if (mapped) return mapped;
  return `${key.slice(0, 1).toUpperCase()}${key.slice(1)}`;
}

// The token dashboard drawer opens on demand, so its body is not part of the entry bundle (P0 entry budget).
function formatUsd(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value === 0) return "$0.0000";
  return `$${value < 0.01 ? value.toFixed(5) : value.toFixed(4)}`;
}

function TokenStack({
  values,
}: {
  values: Array<{ value: number; color: string; label: string }>;
}) {
  const total = values.reduce((sum, entry) => sum + Math.max(0, entry.value), 0);
  return (
    <div className="token-stack" aria-label={values.map((entry) => `${entry.label}: ${formatTokenCount(entry.value)}`).join(", ")}>
      {values.map((entry) => (
        <span
          key={entry.label}
          title={`${entry.label}: ${formatTokenCount(entry.value)}`}
          style={{
            width: `${tokenSegmentWidth(entry.value, total)}%`,
            background: entry.color,
          }}
        />
      ))}
    </div>
  );
}

function RateSparkline({ values }: { values: number[] }) {
  const points = values.length > 1 ? values : [0, ...(values || [0])];
  const max = Math.max(1, ...points);
  const polyline = points
    .map((value, index) => `${(index / Math.max(1, points.length - 1)) * 220},${48 - (value / max) * 42}`)
    .join(" ");
  return (
    <svg className="rate-sparkline" viewBox="0 0 220 52" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="rate-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.28" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,52 ${polyline} 220,52`} fill="url(#rate-fill)" />
      <polyline points={polyline} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function ContextReportCard({ report, t }: { report: ContextReport; t: DeferredTranslate }) {
  const remaining = report.targetTokens - report.estimatedAfter;
  return (
    <div className="token-panel-section context-report">
      <div className="token-section-heading">
        <strong>{t("contextEngineEstimate")}</strong><span>{t("contextLastRequest")}</span>
      </div>
      <dl className="context-report-metrics">
        <div><dt>{t("contextBefore")}</dt><dd>{formatTokenCount(report.estimatedBefore)}</dd></div>
        <div><dt>{t("contextAfter")}</dt><dd>{formatTokenCount(report.estimatedAfter)}</dd></div>
        <div><dt>{t("contextTarget")}</dt><dd>{formatTokenCount(report.targetTokens)}</dd></div>
        <div className={report.overBudget ? "over-target" : undefined}>
          <dt>{t(report.overBudget ? "contextTargetExceeded" : "contextTargetRemaining")}</dt>
          <dd>{formatTokenCount(Math.abs(remaining))}</dd>
        </div>
      </dl>
      <progress
        className={report.overBudget ? "over-target" : undefined}
        aria-label={t("contextTarget")}
        max={report.targetTokens}
        value={Math.min(report.estimatedAfter, report.targetTokens)}
      />
      <div className="context-report-counts">
        <span>{t("contextCompactedResults")} <strong>{formatTokenCount(report.compactedResults)}</strong></span>
        <span>{t("contextOmittedThinking")} <strong>{formatTokenCount(report.omittedThinkingBlocks)}</strong></span>
      </div>
    </div>
  );
}

function TokenDrawerBody({
  stats,
  contextReport,
  latestUsage,
  model,
  locale,
  tokenRate,
  runTokens,
  runElapsed,
  rateHistory,
  usageSource,
  thinkingLevel,
  isStreaming,
  isCompacting,
  autoCompactionEnabled,
  t: base,
  open,
}: {
  stats: SessionStats | null;
  contextReport: ContextReport | null;
  latestUsage?: MessageUsage;
  model?: ModelInfo & { baseUrl?: string };
  locale: Locale;
  tokenRate: number;
  runTokens: number;
  runElapsed: number;
  rateHistory: number[];
  usageSource: "reported" | "estimated";
  thinkingLevel: string;
  isStreaming: boolean;
  isCompacting: boolean;
  autoCompactionEnabled: boolean;
  t: Translate;
  /** Updates are skipped while the drawer is closed (see the memo below). */
  open: boolean;
}) {
  const t = withDeferredCopy(locale, base);
  const turnCopy = TURN_COPY[locale];
  const turnSnap = useTurnTelemetry();
  const turnSummary = summarizeTurnTelemetry(turnSnap);
  const currentTurn = turnSnap.active ?? turnSnap.last;
  const [customApis, setCustomApis] = useState<CustomApiInfo[]>([]);

  useEffect(() => {
    if (!open || !window.beichen?.listCustomApis) return;
    let active = true;
    void window.beichen.listCustomApis().then((list) => {
      if (active && Array.isArray(list)) setCustomApis(list);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [open, model?.provider, model?.id]);

  const effectiveBaseUrl = model?.baseUrl
    ?? currentTurn?.baseUrl
    ?? resolveCustomApiBaseUrl(customApis, { provider: model?.provider, modelId: model?.id });

  const contextWindow = stats?.contextUsage?.contextWindow ?? model?.contextWindow ?? contextReport?.contextWindow ?? null;
  const contextUsed = stats?.contextUsage?.tokens ?? null;
  const contextPercent = stats?.contextUsage?.percent ?? (contextUsed != null && contextWindow ? (contextUsed / contextWindow) * 100 : null);
  const contextRemaining = contextUsed != null && contextWindow != null ? Math.max(0, contextWindow - contextUsed) : null;
  const percent = Math.max(0, Math.min(100, contextPercent ?? 0));
  const largeCircumference = 2 * Math.PI * 42;
  const sessionTokens = stats?.tokens ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  const cacheBase = sessionTokens.input + sessionTokens.cacheRead;
  const cacheHitRate = cacheBase > 0 ? (sessionTokens.cacheRead / cacheBase) * 100 : null;
  const latestCacheBase = (latestUsage?.input || 0) + (latestUsage?.cacheRead || 0);
  const latestCacheHitRate = latestCacheBase > 0 ? ((latestUsage?.cacheRead || 0) / latestCacheBase) * 100 : null;
  const localCostEstimate = estimateLocalCost({
    provider: model?.provider,
    modelId: model?.id,
    baseUrl: effectiveBaseUrl,
    usage: latestUsage
      ? {
          input: latestUsage.input,
          output: latestUsage.output,
          cacheRead: latestUsage.cacheRead,
          cacheWrite: latestUsage.cacheWrite,
          totalTokens: latestUsage.totalTokens,
          cost: latestUsage.cost,
        }
      : {
          input: sessionTokens.input,
          output: sessionTokens.output,
          cacheRead: sessionTokens.cacheRead,
          cacheWrite: sessionTokens.cacheWrite,
          totalTokens: sessionTokens.total,
          costUsd: stats?.cost,
        },
  });
  const isLocalModel = localCostEstimate.isLocal;
  const categoryBreakdown = estimateTokenCategoryBreakdown({
    input: currentTurn?.usage?.input ?? latestUsage?.input ?? sessionTokens.input,
    output: currentTurn?.usage?.output ?? latestUsage?.output ?? sessionTokens.output,
    cacheRead: currentTurn?.usage?.cacheRead ?? latestUsage?.cacheRead ?? sessionTokens.cacheRead,
    cacheWrite: currentTurn?.usage?.cacheWrite ?? latestUsage?.cacheWrite ?? sessionTokens.cacheWrite,
    toolCalls: stats?.toolCalls,
    toolResults: stats?.toolResults,
    explicit: currentTurn?.usage?.categories,
  });
  const categorySegments = [
    { value: categoryBreakdown.system, color: "var(--wb-accent)", label: turnCopy.system },
    { value: categoryBreakdown.memory, color: "var(--wb-good)", label: turnCopy.memory },
    { value: categoryBreakdown.tools, color: "var(--wb-wait)", label: turnCopy.tools },
    { value: categoryBreakdown.transcript, color: "var(--wb-meta)", label: turnCopy.transcript },
    { value: categoryBreakdown.output, color: "var(--wb-text)", label: turnCopy.output },
  ];
  const liveTtft = currentTurn?.ttftMs ?? turnSummary.avgTtftMs;
  const liveSpeed = currentTurn?.tokensPerSecond ?? (tokenRate > 0 ? tokenRate : turnSummary.avgTokensPerSecond);
  const liveCacheHit = currentTurn?.cacheHitRate ?? latestCacheHitRate ?? cacheHitRate;
  const sessionSegments = [
    { value: sessionTokens.input, color: "var(--wb-accent)", label: t("inputTokens") },
    { value: sessionTokens.output, color: "var(--wb-text)", label: t("outputTokens") },
    { value: sessionTokens.cacheRead, color: "var(--wb-good)", label: t("cacheReadTokens") },
    { value: sessionTokens.cacheWrite, color: "var(--wb-wait)", label: t("cacheWriteTokens") },
  ];

  return (
    <section className="token-popover" role="region" aria-label={t("tokenDashboard")}>
      <header className="token-popover-header">
        <div>
          <h3>{t("tokenDashboard")}</h3>
          <small className="token-model-meta">{model ? `${model.provider}/${model.id}` : "—"}</small>
        </div>
        <div className="token-header-actions" style={{ display: "flex", alignItems: "center", gap: "var(--wb-space-3, 6px)" }}>
          {window.beichen?.contextXray ? (
            <button
              type="button"
              className="wb-btn wb-btn--ghost wb-btn--sm"
              onClick={() => window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "context-xray", open: true } }))}
            >
              {turnCopy.openXray}
            </button>
          ) : null}
          <div className={`token-run-status ${isStreaming ? "active" : ""}`}><i />{isStreaming ? t("active") : t("idle")}</div>
        </div>
      </header>

      <div className="token-dashboard-grid">
        <div className="token-context-column">
          <div className="token-context-hero">
            <div className="token-hero-ring">
              <svg viewBox="0 0 100 100" aria-hidden="true">
                <circle className="token-hero-track" cx="50" cy="50" r="42" />
                <circle className="token-hero-value" cx="50" cy="50" r="42" strokeDasharray={largeCircumference} strokeDashoffset={largeCircumference * (1 - percent / 100)} />
              </svg>
              <strong>{contextPercent == null ? "—" : `${formatPercent(contextPercent)}%`}</strong>
              <small>{t("contextUsed")}</small>
            </div>
            <div className="context-number-grid">
              <div><span>{t("contextUsed")}</span><strong>{formatTokenCount(contextUsed)}</strong><small>{t("tokensShort")}</small></div>
              <div><span>{t("contextRemaining")}</span><strong>{formatTokenCount(contextRemaining)}</strong><small>{t("tokensShort")}</small></div>
              <div><span>{t("contextLimit")}</span><strong>{formatTokenCount(contextWindow)}</strong><small>{t("tokensShort")}</small></div>
              <div><span>{t("maxOutputTokens")}</span><strong>{formatTokenCount(model?.maxTokens)}</strong><small>{t("tokensShort")}</small></div>
            </div>
          </div>
          <div className="context-capacity-bar"><span style={{ width: `${percent}%` }} /><i style={{ left: `${percent}%` }} /></div>
          {contextReport ? <ContextReportCard report={contextReport} t={t} /> : null}
        </div>

        <div className="token-panel-section session-section">
          <div className="token-section-heading"><strong>{t("sessionTokens")}</strong><span>{formatTokenCount(sessionTokens.total)}</span></div>
          <TokenStack values={sessionSegments} />
          <div className="token-legend-grid">
            {sessionSegments.map((entry) => <div key={entry.label}><i style={{ background: entry.color }} /><span>{entry.label}</span><strong>{formatTokenCount(entry.value)}</strong></div>)}
          </div>
          <div className="token-summary-row">
            <span>{t("cacheHitRate")}<strong>{cacheHitRate == null ? "—" : `${cacheHitRate.toFixed(1)}%`}</strong></span>
            <span>{t("tokenCost")}<strong>{isLocalModel ? turnCopy.localFree : formatUsd(stats?.cost)}</strong></span>
          </div>
        </div>

        <div className="token-panel-section latest-usage-section">
          <div className="token-section-heading"><strong>{t("latestResponse")}</strong><span>{latestUsage ? formatTokenCount(latestUsage.totalTokens) : "—"}</span></div>
          <div className="latest-usage-grid">
            <div><span>{t("inputTokens")}</span><strong>{formatTokenCount(latestUsage?.input)}</strong></div>
            <div><span>{t("outputTokens")}</span><strong>{formatTokenCount(latestUsage?.output)}</strong></div>
            <div><span>{t("reasoningTokens")}</span><strong>{formatTokenCount(latestUsage?.reasoning)}</strong></div>
            <div><span>{t("cacheReadTokens")}</span><strong>{formatTokenCount(latestUsage?.cacheRead)}</strong></div>
            <div><span>{t("cacheWriteTokens")}</span><strong>{formatTokenCount(latestUsage?.cacheWrite)}</strong></div>
            <div><span>{t("cacheHitRate")}</span><strong>{latestCacheHitRate == null ? "—" : `${latestCacheHitRate.toFixed(1)}%`}</strong></div>
          </div>
          <TokenStack values={[
            { value: latestUsage?.input || 0, color: "var(--wb-accent)", label: t("inputTokens") },
            { value: latestUsage?.output || 0, color: "var(--wb-text)", label: t("outputTokens") },
            { value: latestUsage?.cacheRead || 0, color: "var(--wb-good)", label: t("cacheReadTokens") },
            { value: latestUsage?.cacheWrite || 0, color: "var(--wb-wait)", label: t("cacheWriteTokens") },
          ]} />
          <div className="token-summary-row latest-cost-row">
            <span>{t("latestCost")}<strong>{isLocalModel ? turnCopy.localFree : formatUsd(latestUsage?.cost?.total)}</strong></span>
            <span>{t("cacheWrite1hTokens")}<strong>{formatTokenCount(latestUsage?.cacheWrite1h)}</strong></span>
          </div>
          <div className="cost-breakdown-grid">
            <span>{t("inputTokens")}<strong>{isLocalModel ? "$0" : formatUsd(latestUsage?.cost?.input)}</strong></span>
            <span>{t("outputTokens")}<strong>{isLocalModel ? "$0" : formatUsd(latestUsage?.cost?.output)}</strong></span>
            <span>{t("cacheReadTokens")}<strong>{isLocalModel ? "$0" : formatUsd(latestUsage?.cost?.cacheRead)}</strong></span>
            <span>{t("cacheWriteTokens")}<strong>{isLocalModel ? "$0" : formatUsd(latestUsage?.cost?.cacheWrite)}</strong></span>
          </div>
        </div>

        <div className="token-panel-section run-section">
          <div className="run-chart-copy"><span>{t("currentRun")}</span><strong>{tokenRate.toFixed(1)} <small>tok/s</small></strong><em>{formatTokenCount(runTokens)} tokens · {runElapsed.toFixed(1)}s</em></div>
          <RateSparkline values={rateHistory} />
          <div className="run-meta-row">
            <span>{t("dataSource")}<strong>{usageSource === "reported" ? t("providerReported") : t("locallyEstimated")}</strong></span>
            <span>{t("compactionStatus")}<strong>{isCompacting ? t("active") : autoCompactionEnabled ? t("autoEnabled") : t("idle")}</strong></span>
            <span>{turnCopy.reasoning}<strong>{formatThinkingLabel(thinkingLevel, locale)}</strong></span>
          </div>
        </div>

        <div className="token-panel-section turn-performance-section" data-performance-turns={turnSummary.totalTurns}>
          <div className="token-section-heading">
            <strong>{turnCopy.heading}</strong>
            <span>{turnSummary.totalTurns > 0 ? turnCopy.turns(turnSummary.totalTurns) : "—"}</span>
          </div>
          <div className="latest-usage-grid">
            <div><span>{turnCopy.ttft}</span><strong>{formatTtft(liveTtft)}</strong></div>
            <div><span>{turnCopy.speed}</span><strong>{liveSpeed != null && liveSpeed > 0 ? `${liveSpeed.toFixed(1)} tok/s` : "—"}</strong></div>
            <div><span>{turnCopy.cacheHit}</span><strong>{liveCacheHit == null ? "—" : `${liveCacheHit.toFixed(1)}%`}</strong></div>
            <div><span>{turnCopy.localCost}</span><strong>{formatLocalCostDisplay(localCostEstimate, locale)}</strong></div>
            {turnSummary.totalTurns > 1 ? <div><span>{turnCopy.avgTtft}</span><strong>{formatTtft(turnSummary.avgTtftMs)}</strong></div> : null}
            {turnSummary.totalTurns > 1 ? <div><span>{turnCopy.avgSpeed}</span><strong>{turnSummary.avgTokensPerSecond != null ? `${turnSummary.avgTokensPerSecond.toFixed(1)} tok/s` : "—"}</strong></div> : null}
          </div>
          <div className="token-section-heading">
            <strong>{turnCopy.breakdown}</strong>
            <span>{formatTokenCount(categoryBreakdown.total)}</span>
          </div>
          <TokenStack values={categorySegments} />
          <div className="token-legend-grid">
            {categorySegments.map((entry) => (
              <div key={entry.label}><i style={{ background: entry.color }} /><span>{entry.label}</span><strong>{formatTokenCount(entry.value)}</strong></div>
            ))}
          </div>
        </div>

        <div className="token-panel-section activity-section">
          <div className="token-section-heading"><strong>{t("activity")}</strong><span>{turnCopy.messages(stats?.totalMessages ?? 0)}</span></div>
          <div className="activity-grid">
            <div><User size={13} /><span>{t("userMessages")}</span><strong>{stats?.userMessages ?? 0}</strong></div>
            <div><Bot size={13} /><span>{t("assistantMessages")}</span><strong>{stats?.assistantMessages ?? 0}</strong></div>
            <div><SquareTerminal size={13} /><span>{t("toolCalls")}</span><strong>{stats?.toolCalls ?? 0}</strong></div>
            <div><Check size={13} /><span>{t("toolResults")}</span><strong>{stats?.toolResults ?? 0}</strong></div>
            <div className="activity-total"><MessageSquare size={13} /><span>{t("totalMessages")}</span><strong>{stats?.totalMessages ?? 0}</strong></div>
          </div>
        </div>
      </div>

      <footer className="token-popover-notes"><p>{t("reportedReasoningNote")}</p><p>{t("contextEstimateNote")}</p><p>{t("costNote")}</p><p>{t("sessionTotalsNote")}</p></footer>
    </section>
  );
}

// A closed drawer is aria-hidden and collapsed, so it does not re-render on every streaming tick.
export const TokenDrawer = memo(TokenDrawerBody, (previous, next) => !previous.open && !next.open);
