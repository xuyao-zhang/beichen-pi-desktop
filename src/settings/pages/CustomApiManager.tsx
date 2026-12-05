import { useEffect, useState, type FormEvent } from "react";
import { PaneSelect } from "../../design/MenuSelect";
import { Check, ChevronDown, KeyRound, Lock, Pencil, Plus, RefreshCw, Server, Trash2, X } from "lucide-react";
import type { DeferredTranslate } from "../../app/deferredCopy";
import { CUSTOM_API_PRESETS, remainingCustomApiPresets, type CustomApiPreset } from "../../uiUtils";
import { isLocalModelEndpoint } from "../../computeHud/localEndpoint";
import type { CustomApiInfo, CustomApiInput, Locale } from "../../types";

// Moved from src/app/SettingsPanel.tsx (Settings › Models › Custom APIs); behaviour unchanged.

const DEFAULT_CUSTOM_API: CustomApiInput = {
  name: "",
  baseUrl: "https://api.example.com/v1",
  api: "openai-completions",
  apiKey: "",
  modelId: "",
  modelName: "",
  contextWindow: 128000,
  maxTokens: 16384,
  reasoning: false,
  imageInput: false,
  extendedThinking: false,
  thinkingFormat: "auto",
  supportsDeveloperRole: false,
  authHeader: false,
  useApiKey: true,
};

export function CustomApiManager({
  entries,
  busy,
  locale,
  t,
  onSave,
  onDelete,
  initiallyOpen = false,
}: {
  entries: CustomApiInfo[];
  busy: boolean;
  locale: Locale;
  t: DeferredTranslate;
  onSave: (input: CustomApiInput) => Promise<boolean>;
  onDelete: (providerId: string) => Promise<boolean>;
  initiallyOpen?: boolean;
}) {
  const [formOpen, setFormOpen] = useState(initiallyOpen);
  const [form, setForm] = useState<CustomApiInput>(DEFAULT_CUSTOM_API);
  const [saving, setSaving] = useState(false);
  const [activePreset, setActivePreset] = useState<CustomApiPreset | null>(null);
  const [airGapped, setAirGapped] = useState(false);

  useEffect(() => {
    const api = window.beichen?.localCompute;
    if (!api) return;
    let active = true;
    void api.getPrivacyMode().then(
      (mode) => { if (active) setAirGapped(mode === "air-gapped"); },
      () => undefined,
    );
    const stop = api.onPrivacyChanged((payload) => {
      if (active) setAirGapped(payload?.mode === "air-gapped");
    });
    return () => { active = false; stop?.(); };
  }, []);

  // VETO-4 Air-Gapped Lock #5: Hide cloud/relay community presets completely while Air-Gapped.
  const pendingPresets = airGapped
    ? []
    : remainingCustomApiPresets(CUSTOM_API_PRESETS, entries);

  const beginNew = () => {
    setForm(airGapped
      ? {
          ...DEFAULT_CUSTOM_API,
          baseUrl: "http://127.0.0.1:11434/v1",
          contextWindow: 16384,
          maxTokens: 4096,
          useApiKey: false,
        }
      : { ...DEFAULT_CUSTOM_API });
    setActivePreset(null);
    setFormOpen(true);
  };

  const beginPreset = (preset: CustomApiPreset) => {
    setForm({
      ...DEFAULT_CUSTOM_API,
      name: preset.name,
      api: preset.api,
      baseUrl: preset.baseUrl,
      modelId: preset.modelId,
      modelName: preset.modelName,
    });
    setActivePreset(preset);
    setFormOpen(true);
  };

  const beginEdit = (entry: CustomApiInfo) => {
    setForm({
      providerId: entry.providerId,
      name: entry.name,
      baseUrl: entry.baseUrl,
      api: entry.api,
      apiKey: "",
      modelId: entry.modelId,
      modelName: entry.modelName,
      contextWindow: entry.contextWindow,
      maxTokens: entry.maxTokens,
      reasoning: entry.reasoning,
      imageInput: entry.imageInput,
      extendedThinking: entry.extendedThinking,
      thinkingFormat: entry.thinkingFormat,
      supportsDeveloperRole: entry.supportsDeveloperRole,
      authHeader: entry.authHeader,
      useApiKey: entry.useApiKey,
    });
    setActivePreset(null);
    setFormOpen(true);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || busy) return;
    setSaving(true);
    try {
      if (await onSave(form)) {
        setFormOpen(false);
        setForm({ ...DEFAULT_CUSTOM_API });
        setActivePreset(null);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="custom-api-manager">
      <div className="custom-api-heading">
        <div>
          <strong>{t("customApiTitle")}</strong>
          <small>{t("customApiDesc")}</small>
        </div>
        <button type="button" className="wb-btn" onClick={beginNew}><Plus size={14} />{t("addCustomApi")}</button>
      </div>

      {/* Community presets are third-party relays: hidden in Air-Gapped mode (VETO-4 Lock #5). */}
      {airGapped ? (
        <p className="wb-setting-description" data-airgap-preset-shield="true">
          <Lock size={12} aria-hidden="true" />{" "}
          {locale === "zh"
            ? "纯本地离线模式已隐藏云端与中转预设，仅允许接入本机回环地址 127.0.0.1 或 localhost。"
            : "Air-Gapped mode hides cloud and relay presets. Only loopback (127.0.0.1 / localhost) endpoints are allowed."}
        </p>
      ) : pendingPresets.length ? (
        <details className="custom-api-presets wb-community-presets">
          <summary>{locale === "zh" ? "社区预设" : "Community presets"}<ChevronDown size={13} aria-hidden="true" /></summary>
          {pendingPresets.map((preset) => {
            const host = (() => { try { return new URL(preset.baseUrl).host; } catch { return preset.baseUrl; } })();
            return (
              <div key={preset.presetId} className="wb-community-preset">
                <p className="wb-setting-description">{locale === "zh"
                  ? `请求和你的密钥会发送到 ${host}，这是第三方服务，不由北辰 Pi 运营。`
                  : `Requests and your key go to ${host}, a third party not operated by 北辰 Pi.`}</p>
                <button type="button" className="wb-btn" title={preset.baseUrl} onClick={() => beginPreset(preset)}>
                  {preset.name} · {preset.modelName}
                </button>
              </div>
            );
          })}
        </details>
      ) : null}

      {entries.length ? (
        <div className="custom-api-list">
          {entries.map((entry) => (
            <article key={entry.providerId} className="custom-api-card">
              <span className="custom-api-icon"><Server size={16} /></span>
              <div>
                <strong>{entry.name}</strong>
                <small>{entry.modelName || entry.modelId} · {entry.api}</small>
                <em>{entry.baseUrl}</em>
              </div>
              <span className="custom-api-key-state"><KeyRound size={14} strokeWidth={1.75} aria-hidden="true" />{entry.useApiKey ? t("encryptedKey") : t("keylessApi")}</span>
              <div className="custom-api-actions">
                <button type="button" className="wb-icon-btn" aria-label={t("editCustomApi")} title={t("editCustomApi")} onClick={() => beginEdit(entry)}><Pencil size={14} strokeWidth={1.75} aria-hidden="true" /></button>
                <button
                  type="button"
                  className="wb-icon-btn danger"
                  aria-label={locale === "zh" ? "删除" : "Delete"}
                  title={locale === "zh" ? "删除" : "Delete"}
                  onClick={() => {
                    const confirmed = window.confirm(locale === "zh" ? `删除自定义 API“${entry.name}”？` : `Delete custom API “${entry.name}”?`);
                    if (confirmed) void onDelete(entry.providerId);
                  }}
                ><Trash2 size={14} strokeWidth={1.75} aria-hidden="true" /></button>
              </div>
            </article>
          ))}
        </div>
      ) : <div className="empty-setting custom-api-empty">{t("customApiEmpty")}</div>}

      {formOpen ? (
        <form className="custom-api-form" onSubmit={submit}>
          <div className="custom-form-title">
            <span><Server size={15} /></span>
            <strong>{form.providerId ? t("editCustomApi") : t("addCustomApi")}</strong>
            <button type="button" className="wb-icon-btn" aria-label={t("cancel")} title={t("cancel")} onClick={() => setFormOpen(false)}><X size={14} aria-hidden="true" /></button>
          </div>
          {activePreset ? <p className="custom-form-preset-hint">{t("customApiPresetHint")}</p> : null}
          <div className="custom-form-grid">
            <label><span>{t("customApiName")}</span><input required maxLength={80} value={form.name} onChange={(event) => setForm((value) => ({ ...value, name: event.target.value }))} placeholder="My API" /></label>
            <label><span>{t("apiProtocol")}</span><PaneSelect label={t("apiProtocol")} value={form.api} onChange={(next) => setForm((value) => ({ ...value, api: next as CustomApiInput["api"] }))}>
              <option value="openai-completions">OpenAI Chat Completions</option>
              <option value="openai-responses">OpenAI Responses</option>
              <option value="anthropic-messages">Anthropic Messages</option>
              <option value="google-generative-ai">Google Generative AI</option>
            </PaneSelect></label>
            <label className="wide"><span>{t("apiBaseUrl")}</span><input required value={form.baseUrl} onChange={(event) => {
              const nextUrl = event.target.value;
              setForm((value) => {
                const becameLocal = !isLocalModelEndpoint(value.baseUrl) && isLocalModelEndpoint(nextUrl);
                return {
                  ...value,
                  baseUrl: nextUrl,
                  ...(becameLocal && !value.providerId ? {
                    useApiKey: false,
                    contextWindow: value.contextWindow === 128000 ? 16384 : value.contextWindow,
                    maxTokens: value.maxTokens === 16384 ? 4096 : value.maxTokens,
                  } : {}),
                };
              });
            }} placeholder={airGapped ? "http://127.0.0.1:11434/v1" : "https://api.example.com/v1"} /></label>
            <label><span>{t("modelId")}</span><input required value={form.modelId} onChange={(event) => setForm((value) => ({ ...value, modelId: event.target.value }))} placeholder="model-id" /></label>
            <label><span>{t("modelName")}</span><input value={form.modelName} onChange={(event) => setForm((value) => ({ ...value, modelName: event.target.value }))} placeholder={form.modelId || "Model"} /></label>
            <label className="wide"><span>{t("apiKey")}</span><input type="password" autoComplete="new-password" disabled={!form.useApiKey} value={form.apiKey || ""} onChange={(event) => setForm((value) => ({ ...value, apiKey: event.target.value }))} placeholder={form.providerId ? (locale === "zh" ? "留空则保留已加密密钥" : "Leave blank to keep encrypted key") : "sk-…"} /></label>
          </div>
          <label className="custom-check"><input type="checkbox" checked={!form.useApiKey} onChange={(event) => setForm((value) => ({ ...value, useApiKey: !event.target.checked, apiKey: "" }))} /><span>{t("noApiKey")}</span></label>

          <details className="custom-api-advanced">
            <summary>{t("advancedCompatibility")}<ChevronDown size={13} /></summary>
            <div className="custom-form-grid advanced-grid">
              <label><span>{t("contextLimit")}</span><input type="number" min={1024} max={10000000} value={form.contextWindow} onChange={(event) => setForm((value) => ({ ...value, contextWindow: Number(event.target.value) }))} /></label>
              <label><span>{t("maxOutputTokens")}</span><input type="number" min={256} max={2000000} value={form.maxTokens} onChange={(event) => setForm((value) => ({ ...value, maxTokens: Number(event.target.value) }))} /></label>
              {form.reasoning ? <label><span>{t("thinkingProtocol")}</span><PaneSelect label={t("thinkingProtocol")} value={form.thinkingFormat} onChange={(next) => setForm((value) => ({ ...value, thinkingFormat: next as CustomApiInput["thinkingFormat"] }))}>
                <option value="auto">Auto / standard</option><option value="openai">OpenAI reasoning_effort</option><option value="openrouter">OpenRouter</option><option value="deepseek">DeepSeek</option><option value="qwen">Qwen</option>
              </PaneSelect></label> : null}
            </div>
            <div className="custom-check-grid">
              <label className="custom-check"><input type="checkbox" checked={form.reasoning} onChange={(event) => setForm((value) => ({ ...value, reasoning: event.target.checked, extendedThinking: event.target.checked ? value.extendedThinking : false }))} /><span>{t("reasoningModel")}</span></label>
              <label className="custom-check"><input type="checkbox" checked={form.imageInput} onChange={(event) => setForm((value) => ({ ...value, imageInput: event.target.checked }))} /><span>{t("imageSupport")}</span></label>
              <label className="custom-check"><input type="checkbox" disabled={!form.reasoning} checked={form.extendedThinking} onChange={(event) => setForm((value) => ({ ...value, extendedThinking: event.target.checked }))} /><span>{t("extendedThinking")}</span></label>
              <label className="custom-check"><input type="checkbox" checked={form.supportsDeveloperRole} onChange={(event) => setForm((value) => ({ ...value, supportsDeveloperRole: event.target.checked }))} /><span>{t("developerRole")}</span></label>
              <label className="custom-check"><input type="checkbox" checked={form.authHeader} onChange={(event) => setForm((value) => ({ ...value, authHeader: event.target.checked }))} /><span>{t("authHeader")}</span></label>
            </div>
          </details>
          <div className="custom-form-actions">
            <button type="button" className="wb-btn" onClick={() => setFormOpen(false)}>{t("cancel")}</button>
            <button type="submit" className="wb-btn wb-btn--primary" disabled={busy || saving}>{saving ? <RefreshCw className="spin" size={14} /> : <Check size={14} />}{t("saveAndApply")}</button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
