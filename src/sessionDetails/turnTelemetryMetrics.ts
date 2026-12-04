import type { Locale } from "../types.ts";
import { isLocalModelEndpoint } from "../computeHud/localEndpoint.ts";
import type {
  LocalCostEstimate,
  ModelPriceRate,
  TokenCategoryBreakdown,
  TurnTelemetrySnapshot,
  TurnTelemetrySummary,
  TurnUsageBreakdown,
} from "./turnTelemetryStore.ts";

// Transparent per-1M token reference rates (USD) for local estimation when providers omit cost.
const KNOWN_RATES: ReadonlyArray<[RegExp, ModelPriceRate]> = [
  [/claude.*opus/i, { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 }],
  [/claude.*sonnet/i, { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }],
  [/claude.*haiku/i, { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1 }],
  [/gpt-4\.1-mini|gpt-4o-mini/i, { input: 0.4, output: 1.6, cacheRead: 0.1, cacheWrite: 0.4 }],
  [/gpt-4\.1|gpt-4o|gpt-5/i, { input: 2.5, output: 10, cacheRead: 0.625, cacheWrite: 2.5 }],
  [/\bo3\b|\bo4-mini/i, { input: 1.1, output: 4.4, cacheRead: 0.275, cacheWrite: 1.1 }],
  [/gemini.*2\.5.*flash|gemini.*flash/i, { input: 0.15, output: 0.6, cacheRead: 0.0375, cacheWrite: 0.15 }],
  [/gemini.*2\.5.*pro|gemini.*pro/i, { input: 1.25, output: 10, cacheRead: 0.3125, cacheWrite: 1.25 }],
  [/deepseek.*reasoner|deepseek.*r1/i, { input: 0.55, output: 2.19, cacheRead: 0.14, cacheWrite: 0.55 }],
  [/deepseek/i, { input: 0.27, output: 1.1, cacheRead: 0.07, cacheWrite: 0.27 }],
  [/qwen/i, { input: 0.4, output: 1.2, cacheRead: 0.1, cacheWrite: 0.4 }],
];

const LOCAL_PROVIDERS = new Set([
  "ollama",
  "lmstudio",
  "lm-studio",
  "vllm",
  "llamacpp",
  "llama.cpp",
  "llama-cpp",
  "llama-server",
  "sglang",
  "local",
]);

export function isLocalModelHost(input?: { provider?: string; modelId?: string; baseUrl?: string }): boolean {
  if (!input) return false;
  const provider = (input.provider ?? "").trim().toLowerCase();
  if (provider && (LOCAL_PROVIDERS.has(provider) || provider.startsWith("ollama") || provider.includes("local"))) {
    return true;
  }
  return isLocalModelEndpoint(input.baseUrl);
}

export function resolveCustomApiBaseUrl(
  customApis: ReadonlyArray<{ providerId?: string; modelId?: string; modelName?: string; name?: string; baseUrl?: string }> | null | undefined,
  input?: { provider?: string; modelId?: string },
): string | undefined {
  if (!Array.isArray(customApis) || !customApis.length || !input) return undefined;
  const provider = (input.provider ?? "").trim();
  const modelId = (input.modelId ?? "").trim();
  if (provider) {
    const byProvider = customApis.find((api) => api?.providerId === provider && typeof api.baseUrl === "string" && api.baseUrl.trim());
    if (byProvider?.baseUrl) return byProvider.baseUrl.trim();
  }
  if (modelId) {
    const byModel = customApis.find(
      (api) => (api?.modelId === modelId || api?.modelName === modelId || api?.name === modelId)
        && typeof api.baseUrl === "string"
        && api.baseUrl.trim(),
    );
    if (byModel?.baseUrl) return byModel.baseUrl.trim();
  }
  return undefined;
}

export function lookupModelRate(
  modelId?: string,
  provider?: string,
  customRates?: Record<string, ModelPriceRate>,
): ModelPriceRate | null {
  if (customRates && modelId) {
    const exact = customRates[`${provider ?? ""}/${modelId}`] ?? customRates[modelId];
    if (exact && Number.isFinite(exact.input) && Number.isFinite(exact.output)) return exact;
  }
  const haystack = `${provider ?? ""} ${modelId ?? ""}`.trim();
  if (!haystack) return null;
  for (const [pattern, rate] of KNOWN_RATES) {
    if (pattern.test(haystack)) return rate;
  }
  return null;
}

export function estimateLocalCost(input: {
  usage?: Partial<TurnUsageBreakdown> | null;
  provider?: string;
  modelId?: string;
  baseUrl?: string;
  customRates?: Record<string, ModelPriceRate>;
}): LocalCostEstimate {
  if (isLocalModelHost(input)) {
    return { usd: 0, isLocal: true, source: "local" };
  }
  const usage = input.usage;
  const reported = typeof usage?.costUsd === "number" && Number.isFinite(usage.costUsd)
    ? usage.costUsd
    : typeof usage?.cost?.total === "number" && Number.isFinite(usage.cost.total)
      ? usage.cost.total
      : undefined;
  if (reported !== undefined && reported > 0) {
    return { usd: reported, isLocal: false, source: "reported" };
  }
  const rate = lookupModelRate(input.modelId, input.provider, input.customRates);
  if (!rate) {
    if (reported === 0) return { usd: 0, isLocal: false, source: "reported" };
    return { usd: null, isLocal: false, source: "unknown" };
  }
  const inTok = Math.max(0, usage?.input ?? 0);
  const outTok = Math.max(0, usage?.output ?? 0);
  const cacheReadTok = Math.max(0, usage?.cacheRead ?? 0);
  const cacheWriteTok = Math.max(0, usage?.cacheWrite ?? 0);
  const cacheReadRate = rate.cacheRead ?? rate.input * 0.1;
  const cacheWriteRate = rate.cacheWrite ?? rate.input * 1.25;
  const usd = (inTok * rate.input + outTok * rate.output + cacheReadTok * cacheReadRate + cacheWriteTok * cacheWriteRate) / 1_000_000;
  return { usd: Number(usd.toFixed(6)), isLocal: false, source: "estimated" };
}

export function estimateTokenCategoryBreakdown(input: {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  systemTokens?: number;
  memoryTokens?: number;
  toolTokens?: number;
  toolCalls?: number;
  toolResults?: number;
  explicit?: Partial<TokenCategoryBreakdown>;
}): TokenCategoryBreakdown {
  const promptTokens = Math.max(0, Math.round((input.input ?? 0) + (input.cacheRead ?? 0) + (input.cacheWrite ?? 0)));
  const output = Math.max(0, Math.round(input.explicit?.output ?? input.output ?? 0));
  if (promptTokens === 0) {
    return { system: 0, memory: 0, tools: 0, transcript: 0, output, total: output };
  }

  let remaining = promptTokens;
  const take = (want: number) => {
    const clamped = Math.max(0, Math.min(remaining, Math.round(want)));
    remaining -= clamped;
    return clamped;
  };

  const memory = take(input.explicit?.memory ?? input.memoryTokens ?? 0);
  const rawSystem = input.explicit?.system ?? input.systemTokens
    ?? Math.min(Math.round(promptTokens * 0.2), Math.max(Math.round((input.cacheRead ?? 0) * 0.35), Math.min(900, Math.round(promptTokens * 0.12))));
  const system = take(rawSystem);

  let rawTools = input.explicit?.tools ?? input.toolTokens;
  if (rawTools === undefined) {
    const toolEvents = Math.max(0, (input.toolCalls ?? 0) + (input.toolResults ?? 0));
    rawTools = toolEvents > 0 ? Math.min(remaining, toolEvents * 260) : 0;
  }
  const tools = take(rawTools);
  const transcript = remaining;
  const total = system + memory + tools + transcript + output;
  return { system, memory, tools, transcript, output, total };
}

export function formatTtft(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatLocalCost(estimate: LocalCostEstimate | null | undefined, locale: Locale): string {
  if (!estimate) return "—";
  if (estimate.isLocal) return locale === "zh" ? "本地 · $0" : "Local · $0";
  if (estimate.usd == null || !Number.isFinite(estimate.usd)) return "—";
  if (estimate.usd === 0) return "$0.0000";
  return `$${estimate.usd < 0.01 ? estimate.usd.toFixed(5) : estimate.usd.toFixed(4)}`;
}

export function formatLocalCostDisplay(estimate: LocalCostEstimate | null | undefined, locale: Locale): string {
  if (!estimate) return "—";
  if (estimate.isLocal) return locale === "zh" ? "本地免费 · $0" : "Free local · $0";
  return formatLocalCost(estimate, locale);
}

export function summarizeTurnTelemetry(snap: TurnTelemetrySnapshot): TurnTelemetrySummary {
  const entries = snap.history;
  const totalTurns = entries.length;
  if (!totalTurns) {
    return {
      totalTurns: 0,
      avgTtftMs: null,
      avgTokensPerSecond: null,
      avgCacheHitRate: null,
      totalOutputTokens: 0,
      totalCostUsd: null,
    };
  }
  const ttfts = entries.map((e) => e.ttftMs).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const speeds = entries.map((e) => e.tokensPerSecond).filter((v): v is number => typeof v === "number" && v > 0);
  const caches = entries.map((e) => e.cacheHitRate).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const costs = entries
    .map((e) => (
      isLocalModelHost({ provider: e.provider, modelId: e.modelId, baseUrl: e.baseUrl })
        ? 0
        : (e.usage?.costUsd ?? estimateLocalCost({ usage: e.usage, provider: e.provider, modelId: e.modelId, baseUrl: e.baseUrl }).usd)
    ))
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const avg = (list: number[]) => (list.length ? Number((list.reduce((a, b) => a + b, 0) / list.length).toFixed(1)) : null);
  return {
    totalTurns,
    avgTtftMs: ttfts.length ? Math.round(ttfts.reduce((a, b) => a + b, 0) / ttfts.length) : null,
    avgTokensPerSecond: avg(speeds),
    avgCacheHitRate: avg(caches),
    totalOutputTokens: entries.reduce((sum, e) => sum + e.outputTokens, 0),
    totalCostUsd: costs.length ? Number(costs.reduce((a, b) => a + b, 0).toFixed(6)) : null,
  };
}
