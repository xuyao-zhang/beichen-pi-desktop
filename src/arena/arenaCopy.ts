import type { Locale } from "../types";

export interface ArenaModelOption {
  key: string;
  provider: string;
  modelId: string;
  label: string;
  baseUrl?: string;
  runtimeKind: "local" | "cloud";
}

export interface ArenaMetricsView {
  ttftMs: number | null;
  elapsedMs: number;
  decodeTokPerSec: number | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  kvCacheHitPct: number | null;
  estimatedCostUsd: number;
}

export interface ArenaContenderView {
  side: "left" | "right";
  provider: string;
  modelId: string;
  label: string;
  baseUrl: string | null;
  runtimeKind: "local" | "cloud";
  state: "queued" | "streaming" | "completed" | "failed" | "cancelled";
  text: string;
  error: string | null;
  metrics: ArenaMetricsView;
}

export interface ArenaStateView {
  arenaId: string;
  prompt: string;
  state: "running" | "completed" | "failed" | "cancelled" | "promoted";
  isolationMode: "read-only-snapshot";
  writeToolsAllowed: false;
  compareDiff: boolean;
  winnerSide: "left" | "right" | null;
  winnerEntryId: string | null;
  runnerUpEntryId: string | null;
  createdAt: number;
  left: ArenaContenderView;
  right: ArenaContenderView;
}

const COPY = {
  zh: {
    title: "多模型对决对比",
    readOnlyBadge: "只读隔离快照",
    airGapBadge: "纯本地离线",
    airGapHint: "纯本地模式已启用：对决双方均已锁定为本机模型，云端模型不可用。",
    airGapBlocked: "当前处于纯本地模式，仅允许选择本机模型参与对决。",
    syncScroll: "同步滚动",
    highlightDiff: "标出差异",
    close: "关闭多模型对决",
    modelA: "模型 A",
    modelB: "模型 B",
    diffTab: "差异对比",
    promptPlaceholder: "输入要同时交给两个模型对比的问题…",
    startCompare: "开始对决",
    stopCompare: "停止生成",
    running: "生成中…",
    queued: "等待中",
    ready: "已完成",
    failed: "失败",
    cancelled: "已停止",
    localTag: "本地",
    cloudTag: "云端",
    freeLocal: "$0 本地免费",
    ttftLabel: "首字",
    speedLabel: "生成",
    kvLabel: "KV 命中",
    pickWinner: "采纳此回复继续",
    picking: "正在采纳…",
    picked: "已采纳",
    copyReply: "复制",
    copied: "已复制",
    winnerNote: "已从对比中选定 · 另一方案已保留在分支树中",
    emptyPromptHint: "选择两个模型并输入提示词，在只读隔离快照中并发对比回复质量与速度。",
    noModelsHint: "尚未检测到可用模型，请先在设置中配置本地或云端模型。",
    diffSummary: (changed: number) => (changed === 0 ? "两份回复内容一致" : `${changed} 处差异行`),
    thinkingLabel: "思考过程",
    thinkingStreaming: "正在思考…",
  },
  en: {
    title: "Multi-model Arena",
    readOnlyBadge: "Read-only snapshot",
    airGapBadge: "Air-gapped local",
    airGapHint: "Air-gapped privacy mode is active: both Arena slots are restricted to local models.",
    airGapBlocked: "Air-gapped mode is enabled. Choose local models for both Arena slots.",
    syncScroll: "Sync scroll",
    highlightDiff: "Highlight differences",
    close: "Close Arena",
    modelA: "Model A",
    modelB: "Model B",
    diffTab: "Diff",
    promptPlaceholder: "Ask both models to compare approaches side by side…",
    startCompare: "Compare models",
    stopCompare: "Stop",
    running: "Streaming…",
    queued: "Queued",
    ready: "Ready",
    failed: "Failed",
    cancelled: "Stopped",
    localTag: "Local",
    cloudTag: "Cloud",
    freeLocal: "$0 Free local",
    ttftLabel: "TTFT",
    speedLabel: "Decode",
    kvLabel: "KV hit",
    pickWinner: "Pick winner & continue",
    picking: "Promoting…",
    picked: "Winner picked",
    copyReply: "Copy",
    copied: "Copied",
    winnerNote: "Promoted to active conversation · runner-up preserved in branch tree",
    emptyPromptHint: "Choose two models and enter a prompt to compare responses concurrently in strict read-only snapshot mode.",
    noModelsHint: "No configured models detected yet. Add a local or cloud model in Settings.",
    diffSummary: (changed: number) => (changed === 0 ? "Responses match identically" : `${changed} differing lines`),
    thinkingLabel: "Reasoning",
    thinkingStreaming: "Thinking…",
  },
} as const;

export function arenaCopy(locale: Locale) {
  return COPY[locale];
}

export function formatTtft(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)} ms`;
}

export function formatSpeed(tokPerSec: number | null): string {
  if (tokPerSec == null || !Number.isFinite(tokPerSec) || tokPerSec <= 0) return "—";
  return `${tokPerSec.toFixed(1)} tok/s`;
}

export function formatKvHit(pct: number | null): string {
  if (pct == null || !Number.isFinite(pct)) return "—";
  return `${Math.round(pct)}%`;
}

export function formatCost(contender: ArenaContenderView, locale: Locale): string {
  if (contender.runtimeKind === "local") return COPY[locale].freeLocal;
  const usd = contender.metrics.estimatedCostUsd;
  if (!Number.isFinite(usd) || usd <= 0) return "$0.0000";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}
