import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ExternalLink, LogOut, RefreshCw } from "lucide-react";
import { thinkingLevelLabel } from "../../projectEnvironmentCopy";
import { formatContextWindow } from "../../app/appFormat";
import type { ProviderInfo } from "../../types.ts";
import { Segmented, Select, SettingBlock, SettingRow, SettingSection } from "../controls/index.ts";
import { PROFILE_ORDER, profileCopy } from "../profileCopy.ts";
import { isUsableProvider, partitionProviders } from "../providerFilter.ts";
import { ProviderMark, providerDisplayName, providerLetters } from "../providerMark.tsx";
import type { SettingsPageProps } from "../pageTypes.ts";
import { CustomApiManager } from "./CustomApiManager.tsx";

const DeferredModelRouterSection = lazy(() => import("../ModelRouterSection"));
const DeferredLocalRadarSection = lazy(() => import("../LocalRadarSection"));

export { isUsableProvider, partitionProviders };

const POPULAR = ["anthropic", "openai", "google", "deepseek"];

/** Model access: subscription or API key, providers with their status, sign in. Also the first-run model step. */
export function ModelAccess(props: SettingsPageProps & { firstRun?: boolean }) {
  const { locale, tt: t } = props;
  const zh = locale === "zh";
  // A connected provider is always a row with its tick, whichever tab is open; the other providers follow the tab.
  const [query, setQuery] = useState("");
  const tabProviders = props.providers.filter((provider) => provider.ready
    || (props.authMode === "subscription" ? provider.oauth?.isSubscription : Boolean(provider.apiKey)));
  const { active: available, empty: emptyProviders } = partitionProviders(tabProviders);
  // Connected providers first, then the well-known ones, then the rest in their given order.
  const rank = (provider: (typeof available)[number]) => provider.ready ? 0 : POPULAR.indexOf(provider.id) >= 0 ? 1 : 2;
  const needle = query.trim().toLowerCase();
  const matchesQuery = (provider: Pick<ProviderInfo, "id" | "name">) =>
    !needle || provider.id.toLowerCase().includes(needle) || providerDisplayName(provider.name, locale).toLowerCase().includes(needle);
  const providers = [...available].sort((one, two) => rank(one) - rank(two) || (rank(one) === 1 ? POPULAR.indexOf(one.id) - POPULAR.indexOf(two.id) : 0))
    .filter(matchesQuery);
  const hiddenEmpty = emptyProviders.filter(matchesQuery);
  // The connection block always describes a row the person can see: the first visible provider is selected when the current one is not listed.
  // With nothing connected, no row is ticked until the person picks one: the app's own default would tick whichever row
  // sorts first, which can sit below the fold, and "Add an API key" would then act on a provider nobody chose.
  const [pickedHere, setPickedHere] = useState(false);
  // The choice lives in the app (when it provides it) so it survives leaving the Models page and coming back.
  const picked = props.providerPicked ?? pickedHere;
  const markPicked = () => { setPickedHere(true); props.onPickProvider?.(); };
  const noPick = !picked && !props.providers.some((provider) => provider.ready);
  const active = noPick ? undefined : providers.find((provider) => provider.id === props.selectedProvider);
  // Something is connected and nobody has picked: the connected provider is the one the block describes, not the app's own default.
  const firstReady = providers.find((provider) => provider.ready)?.id;
  const firstVisible = !picked && firstReady ? firstReady : providers[0]?.id;
  const { selectedProvider, setSelectedProvider } = props;
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (needle || !firstVisible || noPick) return;
    const current = providers.find((provider) => provider.id === selectedProvider);
    if (!current || (!picked && firstReady && !current.ready)) setSelectedProvider(firstVisible);
  }, [needle, firstVisible, firstReady, picked, noPick, selectedProvider, setSelectedProvider, providers]);
  // The ticked row is always inside the list's own viewport.
  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    row?.scrollIntoView?.({ block: "nearest" });
  }, [selectedProvider, noPick, props.authMode]);
  const letters = providerLetters(available);
  return (
      <SettingSection title={zh ? "模型接入" : "Model access"} id="model-access">
        <SettingRow id="models.access" locale={locale} description={props.firstRun ? "" : undefined}>
          <Segmented value={props.authMode} onChange={props.setAuthMode} options={[
            { value: "subscription", label: zh ? "会员订阅" : "Subscription" }, { value: "api", label: zh ? "API 密钥" : "API key" }]} />
        </SettingRow>
        <SettingBlock id="models.providers">
          {available.length > 8 ? (
            <input type="search" className="wb-input wb-provider-search" value={query} onChange={(event) => setQuery(event.target.value)}
              placeholder={zh ? "搜索服务商" : "Search providers"} aria-label={zh ? "搜索服务商" : "Search providers"} />
          ) : null}
          {providers.length ? (
            <div ref={listRef} className="wb-provider-list" role="radiogroup" aria-label={zh ? "服务商" : "Provider"}>
              {providers.map((provider) => {
                const checked = !noPick && provider.id === props.selectedProvider;
                return (
                  <button key={provider.id} type="button" role="radio" aria-checked={checked} className={`wb-provider${checked ? " is-checked" : ""}`}
                    onClick={() => { markPicked(); props.setSelectedProvider(provider.id); }}>
                    <ProviderMark letters={letters.get(provider.id) ?? ""} />
                    <span className="wb-provider-text">
                      <strong>{providerDisplayName(provider.name, locale)}</strong>
                      <small>{provider.modelCount} {zh ? "个模型" : provider.modelCount === 1 ? "model" : "models"}</small>
                    </span>
                    {provider.ready ? <span className="wb-setting-status is-good">{zh ? "已连接" : "Connected"}</span> : null}
                    <span className="wb-provider-selected" aria-hidden="true">{checked ? <Check size={16} strokeWidth={2} /> : null}</span>
                  </button>
                );
              })}
            </div>
          ) : <p className="wb-setting-empty">{available.length ? (zh ? "没有匹配的服务商。" : "No matching providers.") : t("noProvider")}</p>}
          {!props.firstRun && hiddenEmpty.length > 0 ? (
            <details className="wb-empty-providers">
              <summary>
                <span>{zh ? `无可用模型的服务商 · ${hiddenEmpty.length}` : `Providers with no models · ${hiddenEmpty.length}`}</span>
                <ChevronDown size={12} aria-hidden="true" />
              </summary>
              <ul className="wb-empty-provider-list">
                {hiddenEmpty.map((provider) => (
                  <li key={provider.id}>
                    <span>{providerDisplayName(provider.name, locale)}</span>
                    <small>{zh ? "0 个模型" : "0 models"}</small>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </SettingBlock>
        {/* Pi names its key sources in English only ("AWS credentials or bearer token"); Chinese shows the provider name. */}
        {active ? (
          <SettingRow id="models.connection" locale={locale}
            description={`${(props.authMode === "subscription" ? active.oauth?.name : zh ? undefined : active.apiKey?.name) ?? providerDisplayName(active.name, locale)} · ${(/env/i.test(active.authSource ?? "") ? (zh ? "来自环境变量" : "From an environment variable") : (zh ? "保存在这台电脑上" : "Stored on this computer"))}`}>
            {active.ready ? (
              <button type="button" className="wb-btn wb-btn--danger" onClick={props.onLogout}><LogOut size={14} strokeWidth={1.75} aria-hidden="true" />{zh ? "断开" : "Disconnect"}</button>
            ) : (
              <button type="button" className={`wb-btn${props.firstRun && props.providers.some((item) => item.ready) ? "" : " wb-btn--primary"}`} disabled={props.busy} onClick={props.onConnect}>
                {props.authMode === "subscription" ? (zh ? "用会员订阅登录" : "Sign in with your subscription") : (zh ? "填写 API 密钥" : "Add an API key")}
                <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
              </button>
            )}
          </SettingRow>
        ) : providers.length ? (
          <SettingRow id="models.connection" locale={locale} description={zh ? "请先在上方选择一个服务商" : "Pick a provider above to continue"}>
            <button type="button" className="wb-btn" disabled>{props.authMode === "subscription" ? (zh ? "用会员订阅登录" : "Sign in with your subscription") : (zh ? "填写 API 密钥" : "Add an API key")}</button>
          </SettingRow>
        ) : null}
      </SettingSection>

  );
}

export default function ModelsPage(props: SettingsPageProps) {
  const { locale, tt: t } = props;
  const zh = locale === "zh";
  // Nothing is connected: no provider is ready and no custom API exists, so catalog models would belong to an unconnected provider.
  // Until the provider list has loaded nothing is claimed either way (the catalog models list is not a sign of a connection).
  const nothingConnected = !props.providers.some((provider) => provider.ready) && props.customApis.length === 0 && props.providers.length > 0;
  // Nobody has chosen a provider yet, so this takes the person to the list instead of signing in to a hidden default.
  const chooseProvider = () => {
    const section = document.querySelector('[data-section="model-access"]');
    section?.scrollIntoView?.({ block: "start" });
    section?.querySelector<HTMLElement>(".wb-provider")?.focus();
  };
  const profiles = [...props.profiles].sort((one, two) => PROFILE_ORDER.indexOf(one.id) - PROFILE_ORDER.indexOf(two.id));
  return (
    <>
      <ModelAccess {...props} />

      <SettingSection title={zh ? "默认模型" : "Default model"}>
        <SettingRow id="models.windowModel" locale={locale}>
          {nothingConnected ? (
            <div className="wb-inline-controls" data-no-model="true">
              <span className="wb-no-model-note">{zh ? "尚未连接模型" : "No model connected"}</span>
              <button type="button" className="wb-btn" data-action="connect-model" disabled={props.busy} onClick={chooseProvider}>
                {zh ? "连接模型" : "Connect a model"}
              </button>
            </div>
          ) : (
            <div className="wb-inline-controls">
              <Select value={props.selectedModel} onChange={props.setSelectedModel} options={[
                { value: "", label: zh ? "选择模型" : "Choose a model" },
                ...props.models.map((model) => ({ value: model.id, label: `${model.name} · ${formatContextWindow(model.contextWindow)}` })),
              ]} />
              <button type="button" className="wb-btn" disabled={!props.selectedModel || props.busy} onClick={props.onApplyModel}>
                {props.busy ? <RefreshCw className="spin" size={14} aria-hidden="true" /> : null}{zh ? "设为默认" : "Set as default"}
              </button>
            </div>
          )}
        </SettingRow>
        {!nothingConnected && props.onThinking && props.thinkingOptions?.length ? (
          <SettingRow id="models.effort" locale={locale}>
            <Select value={props.thinkingLevel ?? props.thinkingOptions[0]} onChange={props.onThinking}
              options={props.thinkingOptions.map((level) => ({ value: level, label: thinkingLevelLabel(locale, level) }))} />
          </SettingRow>
        ) : null}
        <SettingBlock id="models.customApi">
          <CustomApiManager entries={props.customApis} busy={props.busy} locale={locale} t={t}
            onSave={props.onSaveCustomApi} onDelete={props.onDeleteCustomApi} initiallyOpen={props.customApiFormOpen} />
        </SettingBlock>
      </SettingSection>

      <div data-setting="models.privacyMode">
        <div data-setting="models.localRadar">
          <Suspense fallback={null}>
            <DeferredLocalRadarSection locale={locale} busy={props.busy} />
          </Suspense>
        </div>
      </div>

      <div data-setting="models.router">
        <Suspense fallback={null}>
          <DeferredModelRouterSection
            locale={locale}
            providers={props.providers}
            models={props.models}
            activeProvider={props.config.provider}
            activeModelId={props.config.modelId}
          />
        </Suspense>
      </div>

      <SettingSection title={zh ? "回复风格" : "Response profile"}
        description={zh ? "决定智能体怎样汇报进度，以及回合结束后保留多少思考。" : "How the agent reports progress, and how much reasoning it keeps after a turn."}>
        <SettingBlock id="models.profile">
          <div className="wb-profile-list" role="radiogroup" aria-label={zh ? "回复风格" : "Response profile"}>
            {profiles.map((profile) => {
              const copy = profileCopy(profile.id, locale);
              const checked = props.config.profile === profile.id;
              return (
                <div key={profile.id} className={`wb-profile${checked ? " is-checked" : ""}`} data-profile={profile.id}>
                  <button type="button" role="radio" aria-checked={checked} className="wb-profile-choice" onClick={() => props.onProfile(profile.id)}>
                    <span className="wb-radio-dot" aria-hidden="true" />
                    <span className="wb-profile-text"><strong>{copy.name}</strong><small>{copy.effect}</small></span>
                  </button>
                  <details className="wb-profile-advanced">
                    <summary>{zh ? "高级" : "Advanced"}<ChevronDown size={12} aria-hidden="true" /></summary>
                    <p>{copy.advanced}</p>
                  </details>
                </div>
              );
            })}
          </div>
        </SettingBlock>
      </SettingSection>
    </>
  );
}
