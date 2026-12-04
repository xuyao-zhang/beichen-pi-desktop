import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import type { Locale, ModelInfo, ProviderInfo } from "../types.ts";
import { isLocalModelEndpoint } from "../computeHud/localEndpoint";
import { Select, SettingBlock, SettingRow, SettingSection, Switch } from "./controls/index.ts";

export interface ModelRouterSectionProps {
  locale: Locale;
  providers: ProviderInfo[];
  models: ModelInfo[];
  activeProvider?: string;
  activeModelId?: string;
}

type RoutedPurpose = Exclude<ModelRoutePurpose, "main">;

const ROUTED_PURPOSES: readonly RoutedPurpose[] = ["side_chat", "title", "compaction", "fast_query"];
const TIMEOUT_OPTIONS = [5_000, 8_000, 12_000, 20_000, 30_000, 60_000] as const;

const COPY = {
  zh: {
    title: "智能模型路由",
    description: "为侧边问答、标题生成、上下文压缩与快速检索指定本地或轻量模型，并在超时、限流或服务端错误时按顺序自动回退。",
    enableLabel: "启用智能模型路由",
    enableDesc: "开启后，不同任务用途将优先使用下方指定的快速或本地模型。",
    inherit: "跟随主模型",
    localTag: "本地",
    purposes: {
      side_chat: { label: "侧边问答 (/btw)", desc: "边聊快问与只读查证时优先使用的模型" },
      title: { label: "会话标题生成", desc: "为新会话自动归纳简短标题" },
      compaction: { label: "上下文压缩", desc: "压缩长对话摘要时使用的模型" },
      fast_query: { label: "快速检索与辅助", desc: "轻量分类、提取与辅助查询任务" },
    },
    timeoutLabel: "单次尝试超时",
    timeoutDesc: "达到超时或返回 429/5xx 时，自动切换到下一个回退模型。",
    timeoutOption: (sec: number) => `${sec} 秒`,
    fallbackLabel: "自动回退链",
    fallbackDesc: "主路由不可用、超时或触发限流时，按以下顺序依次回退（最后自动兜底主模型）。",
    fallbackEmpty: "尚未添加回退模型；失败时将直接回退到当前主模型。",
    addFallbackPlaceholder: "选择要加入回退链的模型",
    addFallback: "添加回退",
    moveUp: "上移",
    moveDown: "下移",
    remove: "移除",
    saved: "路由配置已保存。",
    saveFailed: "保存路由配置失败。",
    noModels: "请先在上方连接至少一个模型服务商。",
  },
  en: {
    title: "Smart model router",
    description: "Route side chat, title generation, compaction, and fast queries to a fast or local model with automatic fallback on timeouts, rate limits, or 5xx errors.",
    enableLabel: "Enable smart routing",
    enableDesc: "When enabled, each task purpose uses its assigned fast or local model first.",
    inherit: "Inherit primary model",
    localTag: "Local",
    purposes: {
      side_chat: { label: "Side chat (/btw)", desc: "Used for quick side questions and read-only lookups" },
      title: { label: "Title generation", desc: "Generates concise titles for new sessions" },
      compaction: { label: "Context compaction", desc: "Summarizes long transcripts during compaction" },
      fast_query: { label: "Fast queries", desc: "Used for lightweight classification and helper queries" },
    },
    timeoutLabel: "Attempt timeout",
    timeoutDesc: "Automatically advances to the next fallback model on timeout, 429 rate limits, or 5xx errors.",
    timeoutOption: (sec: number) => `${sec} s`,
    fallbackLabel: "Ordered fallback chain",
    fallbackDesc: "Tried in order when the routed model fails or times out, before falling back to your primary model.",
    fallbackEmpty: "No fallback models configured; failures fall back directly to your primary model.",
    addFallbackPlaceholder: "Choose a model to add to fallback chain",
    addFallback: "Add fallback",
    moveUp: "Move up",
    moveDown: "Move down",
    remove: "Remove",
    saved: "Router configuration saved.",
    saveFailed: "Could not save router configuration.",
    noModels: "Connect at least one model provider above to configure routing.",
  },
} as const;

const DEFAULT_CONFIG: ModelRouterConfig = {
  enabled: false,
  routes: {},
  fallbacks: [],
  timeoutMs: 12_000,
};

function encodeTarget(target: ModelRouteTarget | null | undefined): string {
  if (!target?.provider || !target?.modelId) return "";
  return JSON.stringify([target.provider, target.modelId]);
}

function decodeTarget(value: string): ModelRouteTarget | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[1] === "string" && parsed[0] && parsed[1]) {
      return { provider: parsed[0], modelId: parsed[1] };
    }
  } catch {
    // Ignore malformed value.
  }
  return null;
}

function isLikelyLocal(provider: string, baseUrl?: string): boolean {
  const lower = provider.toLowerCase();
  if (
    lower.includes("ollama")
    || lower.includes("local")
    || lower.includes("lmstudio")
    || lower.includes("vllm")
    || lower.includes("llamacpp")
    || lower.includes("sglang")
  ) {
    return true;
  }
  return isLocalModelEndpoint(baseUrl);
}

export default function ModelRouterSection({ locale, providers, models }: ModelRouterSectionProps) {
  const api = window.beichen?.modelRouter;
  const copy = COPY[locale];
  const [config, setConfig] = useState<ModelRouterConfig>(DEFAULT_CONFIG);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [draftFallback, setDraftFallback] = useState("");

  useEffect(() => {
    if (!api) return;
    let active = true;
    const load = () => {
      void api.getConfig().then(
        (next) => { if (active) { setConfig(next); setLoaded(true); } },
        () => { if (active) setLoaded(true); },
      );
    };
    load();
    const off = api.onChanged?.(load);
    return () => { active = false; off?.(); };
  }, [api]);

  const [customBaseUrls, setCustomBaseUrls] = useState<Map<string, string>>(() => new Map());

  useEffect(() => {
    let active = true;
    void window.beichen?.listCustomApis?.().then(
      (entries) => {
        if (!active || !Array.isArray(entries)) return;
        const map = new Map<string, string>();
        for (const entry of entries) {
          if (entry?.providerId && entry?.baseUrl) map.set(entry.providerId, entry.baseUrl);
        }
        setCustomBaseUrls(map);
      },
      () => undefined,
    );
    return () => { active = false; };
  }, [providers]);

  const modelOptions = useMemo(() => {
    const readyProviders = new Set(providers.filter((p) => p.ready).map((p) => p.id));
    const list = models.filter((m) => readyProviders.size === 0 || readyProviders.has(m.provider));
    const resolveBaseUrl = (model: ModelInfo) =>
      (model as ModelInfo & { baseUrl?: string }).baseUrl || customBaseUrls.get(model.provider);
    const sorted = [...list].sort((a, b) => {
      const aLocal = isLikelyLocal(a.provider, resolveBaseUrl(a)) ? 0 : 1;
      const bLocal = isLikelyLocal(b.provider, resolveBaseUrl(b)) ? 0 : 1;
      return aLocal - bLocal || a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name);
    });
    return sorted.map((model) => {
      const localBadge = isLikelyLocal(model.provider, resolveBaseUrl(model)) ? ` · ${copy.localTag}` : "";
      return {
        value: encodeTarget({ provider: model.provider, modelId: model.id }),
        label: `${model.name} (${model.provider}${localBadge})`,
      };
    });
  }, [models, providers, customBaseUrls, copy.localTag]);

  if (!api) return null;

  const persist = async (next: ModelRouterConfig) => {
    setBusy(true);
    setError("");
    setNotice("");
    setConfig(next);
    try {
      const saved = await api.saveConfig(next);
      setConfig(saved);
      setNotice(copy.saved);
    } catch {
      setError(copy.saveFailed);
    } finally {
      setBusy(false);
    }
  };

  const setPurposeRoute = (purpose: RoutedPurpose, encoded: string) => {
    const target = decodeTarget(encoded);
    const nextRoutes: ModelRouterConfig["routes"] = { ...config.routes, [purpose]: target };
    void persist({ ...config, routes: nextRoutes });
  };

  const addFallback = () => {
    const target = decodeTarget(draftFallback);
    if (!target) return;
    const key = encodeTarget(target);
    if (config.fallbacks.some((item) => encodeTarget(item) === key)) {
      setDraftFallback("");
      return;
    }
    setDraftFallback("");
    void persist({ ...config, fallbacks: [...config.fallbacks, target] });
  };

  const moveFallback = (index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= config.fallbacks.length) return;
    const next = [...config.fallbacks];
    const [entry] = next.splice(index, 1);
    next.splice(nextIndex, 0, entry);
    void persist({ ...config, fallbacks: next });
  };

  const removeFallback = (index: number) => {
    void persist({ ...config, fallbacks: config.fallbacks.filter((_, i) => i !== index) });
  };

  const labelForTarget = (target: ModelRouteTarget) => {
    const match = models.find((m) => m.provider === target.provider && m.id === target.modelId);
    const baseUrl = (match as (ModelInfo & { baseUrl?: string }) | undefined)?.baseUrl || customBaseUrls.get(target.provider);
    const localBadge = isLikelyLocal(target.provider, baseUrl) ? ` · ${copy.localTag}` : "";
    return `${match?.name ?? target.modelId} (${target.provider}${localBadge})`;
  };

  const hasModels = modelOptions.length > 0;
  const timeoutValue = String(config.timeoutMs ?? 12_000);

  return (
    <SettingSection title={copy.title} description={copy.description} id="model-router">
      <SettingRow id="models.router.enabled" locale={locale} label={copy.enableLabel} description={copy.enableDesc}>
        <Switch
          checked={config.enabled}
          disabled={!loaded || busy}
          label={copy.enableLabel}
          onChange={(enabled) => void persist({ ...config, enabled })}
        />
      </SettingRow>

      {!hasModels ? (
        <SettingBlock id="models.router.empty">
          <p className="wb-setting-empty">{copy.noModels}</p>
        </SettingBlock>
      ) : null}

      {ROUTED_PURPOSES.map((purpose) => {
        const current = config.routes[purpose];
        const encoded = encodeTarget(current);
        const options = [
          { value: "", label: copy.inherit },
          ...(current && !modelOptions.some((o) => o.value === encoded)
            ? [{ value: encoded, label: labelForTarget(current) }]
            : []),
          ...modelOptions,
        ];
        return (
          <SettingRow
            key={purpose}
            id={`models.router.${purpose}`}
            locale={locale}
            label={copy.purposes[purpose].label}
            description={copy.purposes[purpose].desc}
            disabled={!config.enabled}
          >
            <Select
              value={encoded}
              disabled={!loaded || busy || !config.enabled}
              options={options}
              onChange={(value) => setPurposeRoute(purpose, value)}
            />
          </SettingRow>
        );
      })}

      <SettingRow
        id="models.router.timeout"
        locale={locale}
        label={copy.timeoutLabel}
        description={copy.timeoutDesc}
        disabled={!config.enabled}
      >
        <Select
          value={timeoutValue}
          disabled={!loaded || busy || !config.enabled}
          options={TIMEOUT_OPTIONS.map((ms) => ({ value: String(ms), label: copy.timeoutOption(ms / 1000) }))}
          onChange={(value) => void persist({ ...config, timeoutMs: Number(value) })}
        />
      </SettingRow>

      <SettingRow
        id="models.router.fallbacks"
        locale={locale}
        label={copy.fallbackLabel}
        description={copy.fallbackDesc}
        stack
        disabled={!config.enabled}
      >
        <div style={{ display: "grid", gap: "8px", width: "100%" }}>
          {config.fallbacks.length ? (
            <ol style={{ display: "grid", gap: "6px", margin: 0, padding: 0, listStyle: "none" }}>
              {config.fallbacks.map((target, index) => (
                <li
                  key={`${target.provider}:${target.modelId}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                    padding: "6px 8px",
                    borderRadius: "6px",
                    border: "1px solid var(--wb-border)",
                    fontSize: "13px",
                  }}
                >
                  <span>{index + 1}. {labelForTarget(target)}</span>
                  <div className="wb-inline-controls">
                    <button
                      type="button"
                      className="wb-icon-btn"
                      aria-label={copy.moveUp}
                      title={copy.moveUp}
                      disabled={busy || !config.enabled || index === 0}
                      onClick={() => moveFallback(index, -1)}
                    >
                      <ArrowUp size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="wb-icon-btn"
                      aria-label={copy.moveDown}
                      title={copy.moveDown}
                      disabled={busy || !config.enabled || index === config.fallbacks.length - 1}
                      onClick={() => moveFallback(index, 1)}
                    >
                      <ArrowDown size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="wb-icon-btn"
                      aria-label={copy.remove}
                      title={copy.remove}
                      disabled={busy || !config.enabled}
                      onClick={() => removeFallback(index)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="wb-setting-empty" style={{ margin: 0 }}>{copy.fallbackEmpty}</p>
          )}
          <div className="wb-inline-controls">
            <Select
              value={draftFallback}
              disabled={!loaded || busy || !config.enabled || !hasModels}
              options={[{ value: "", label: copy.addFallbackPlaceholder }, ...modelOptions]}
              onChange={setDraftFallback}
            />
            <button
              type="button"
              className="wb-btn"
              disabled={!loaded || busy || !config.enabled || !draftFallback}
              onClick={addFallback}
            >
              <Plus size={14} aria-hidden="true" />
              {copy.addFallback}
            </button>
          </div>
          {notice ? <p className="wb-setting-empty" role="status" style={{ margin: 0 }}>{notice}</p> : null}
          {error ? <p className="wb-error" role="alert" style={{ margin: 0 }}>{error}</p> : null}
        </div>
      </SettingRow>
    </SettingSection>
  );
}
