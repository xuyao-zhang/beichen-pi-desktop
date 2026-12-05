import { useState } from "react";
import { PathText } from "./PathText.tsx";
import { Check, FolderOpen, FolderPlus, KeyRound, Radar, UserRound } from "lucide-react";
import { withDeferredCopy } from "../app/deferredCopy";
import { holdDialogFocus, trapTabKey } from "../dialogFocus";
import { switchThemeAtomically } from "../themeSwitch";
import { setPreferences, useMediaQuery, usePreferences } from "./usePreferences.ts";
import { Segmented } from "./controls/index.ts";
import { BUILTIN_THEMES } from "./themes.ts";
import { safetyCopy } from "../safetyCopy.ts";
import { ModelAccess } from "./pages/ModelsPage.tsx";
import { ThemeMiniature } from "./pages/ThemeMiniature.tsx";
import type { SettingsPanelProps } from "./pageTypes.ts";
import "./settings.css";

const COPY = {
  zh: {
    title: "设置北辰 Pi", step: (n: number) => `第 ${n} 步，共 3 步`, later: "稍后设置", back: "上一步", next: "继续", finish: "开始使用",
    lookTitle: "语言和外观", lookBody: "随时可以在“设置 › 外观”中更改。", language: "界面语言", theme: "主题", system: "跟随系统",
    modelTitle: "连接模型", modelBody: "选择一种方式。也可以在“设置 › 模型”中添加自定义 API。",
    subscription: "会员订阅", subscriptionHint: "用你的会员账号登录。", apiKey: "API 密钥", apiKeyHint: "填写服务商给你的密钥。",
    localEngine: "连接本机引擎", localEngineHint: "扫描 Ollama、LM Studio、llama.cpp、vLLM 或 SGLang 回环服务，支持纯本地离线。",
    connected: (names: string) => `已连接：${names}`, customOnly: "已保存自定义 API，尚未测试。连接后才能发送消息。", notReady: "尚未连接模型",
    notReadyHint: "连接后才能发送消息。",
    folderTitle: "选择项目文件夹",
    choose: "选择文件夹…", scratch: "不选项目，直接开始", current: "当前文件夹",
  },
  en: {
    title: "Set up 北辰 Pi", step: (n: number) => `Step ${n} of 3`, later: "Set up later", back: "Back", next: "Continue", finish: "Start",
    lookTitle: "Language and look", lookBody: "You can change these any time in Settings › Appearance.", language: "Language", theme: "Theme", system: "Follow the system",
    modelTitle: "Connect a model", modelBody: "Choose one way. Custom APIs are in Settings › Models.",
    subscription: "Subscription", subscriptionHint: "Sign in with your account.", apiKey: "API key", apiKeyHint: "Paste the key your provider gave you.",
    localEngine: "Local engine", localEngineHint: "Scan Ollama, LM Studio, llama.cpp, vLLM, or SGLang on loopback for local offline inference.",
    connected: (names: string) => `Connected: ${names}`, customOnly: "A custom API is saved but has not been tested yet.", notReady: "No model connected yet",
    notReadyHint: "Connect one to send messages.",
    folderTitle: "Choose a project folder",
    choose: "Choose a folder…", scratch: "Start without a project", current: "Current folder",
  },
} as const;

/**
 * First-run setup, after the security notice: (1) language and theme, defaulted from the system; (2) connect a
 * model, reusing the Models page; (3) a project folder, or a scratch folder under the profile. Shown once; Settings ›
 * General › Run setup again opens it again.
 */
export default function FirstRun(props: SettingsPanelProps & { onDone: () => void; onScratch: () => void; modelReady: boolean }) {
  const text = COPY[props.locale];
  const [step, setStep] = useState(1);
  const [chose, setChose] = useState(false);
  const prefs = usePreferences();
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const tt = withDeferredCopy(props.locale, props.t);
  const lookChoice = prefs["appearance.followSystem"] ? "system" : prefs["appearance.theme"];
  const pickLook = (choice: string) => switchThemeAtomically(() => setPreferences(choice === "system"
    ? { "appearance.followSystem": true }
    : { "appearance.followSystem": false, "appearance.theme": choice as "codex" | "paper" }));
  const connected = props.providers.filter((provider) => provider.ready).map((provider) => provider.name);
  // A connected model is a row with a tick in the list itself; the status line speaks only when nothing is connected.
  const modelStatus = props.customApis.length ? text.customOnly : text.notReady;
  // Two big choices first; the provider rows follow once one is picked (or at once when a model is already connected).
  const choosing = step === 2 && !chose && connected.length === 0 && props.customApis.length === 0;
  const choices = [
    { id: "subscription" as const, title: text.subscription, hint: text.subscriptionHint, icon: <UserRound size={20} strokeWidth={1.5} aria-hidden="true" /> },
    { id: "api" as const, title: text.apiKey, hint: text.apiKeyHint, icon: <KeyRound size={20} strokeWidth={1.5} aria-hidden="true" /> },
  ];
  // Sign in is the one primary action until a model is connected; Continue is secondary until then.
  const modelPending = step === 2 && connected.length === 0 && !choosing;
  const finish = () => { void window.beichen.firstRun?.complete(); props.onDone(); };
  const openLocalRadar = () => {
    void window.beichen.firstRun?.complete();
    props.onDone();
    window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "local-radar" } }));
  };
  const darkLook = BUILTIN_THEMES.find((theme) => theme.id === "codex")!.preview;
  const lightLook = BUILTIN_THEMES.find((theme) => theme.id === "paper")!.preview;
  const looks = [
    ...BUILTIN_THEMES.filter((theme) => !theme.art).map((theme) => ({ id: theme.id as string, label: theme.label[props.locale], preview: theme.preview })),
    { id: "system", label: text.system, preview: systemDark ? darkLook : lightLook },
  ];
  return (
    <div className="settings-layer wb-settings-layer wb-first-run-layer"
      style={{ alignItems: "flex-start", paddingTop: "max(32px, 14vh)" }}
      onKeyDown={(event) => { trapTabKey(event, event.currentTarget.querySelector<HTMLElement>(".wb-first-run")); }}>
      <section className="wb-first-run" style={{ outline: "none" }} role="dialog" aria-modal="true" aria-labelledby="wb-first-run-title" tabIndex={-1} ref={holdDialogFocus} data-step={step}>
        <header className="wb-first-run-head">
          <span className="wb-first-run-step">{text.step(step)}</span>
          <h2 id="wb-first-run-title">{step === 1 ? text.lookTitle : step === 2 ? text.modelTitle : text.folderTitle}</h2>
          <p>{step === 1 ? text.lookBody : step === 2 ? text.modelBody : safetyCopy(props.locale).folder}</p>
        </header>

        {step === 1 ? (
          <div className="wb-first-run-body">
            <div className="wb-first-run-field">
              <span id="wb-first-run-language">{text.language}</span>
              <Segmented value={prefs["general.locale"]} label={text.language} onChange={(locale) => setPreferences({ "general.locale": locale })}
                options={[{ value: "zh", label: "中文" }, { value: "en", label: "English" }]} />
            </div>
            <div className="wb-first-run-group" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <span id="wb-first-run-look" className="wb-first-run-field">{text.theme}</span>
              <div className="wb-theme-grid wb-first-run-looks" role="radiogroup" aria-labelledby="wb-first-run-look">
                {looks.map((look) => (
                  <button key={look.id} type="button" role="radio" aria-checked={lookChoice === look.id} data-theme-id={look.id}
                    className={`wb-theme-tile${lookChoice === look.id ? " is-checked" : ""}`} onClick={() => pickLook(look.id)}>
                    <span className="wb-theme-preview-frame">{look.id === "system"
                      ? <span className="wb-theme-preview-split"><ThemeMiniature preview={darkLook} />
                        <span className="wb-theme-preview-split-light"><ThemeMiniature preview={lightLook} /></span></span>
                      : <ThemeMiniature preview={look.preview} />}
                      {lookChoice === look.id ? <span className="wb-theme-check" aria-hidden="true"><Check size={12} strokeWidth={2.25} /></span> : null}</span>
                    <span className="wb-theme-name"><span>{look.label}</span></span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : choosing ? (
          <div className="wb-first-run-body wb-first-run-choices" role="group" aria-label={text.modelTitle}>
            {choices.map((choice) => <button key={choice.id} type="button" className="wb-first-run-choice" data-choice={choice.id}
              onClick={() => { props.setAuthMode(choice.id); setChose(true); }}>
              {choice.icon}<span><strong>{choice.title}</strong><small>{choice.hint}</small></span></button>)}
            <button type="button" className="wb-first-run-local-card" data-choice="local-engine" onClick={openLocalRadar}>
              <Radar size={20} strokeWidth={1.5} aria-hidden="true" />
              <span><strong>{text.localEngine}</strong><small>{text.localEngineHint}</small></span>
            </button>
          </div>
        ) : step === 2 ? (
          <div className="wb-first-run-body wb-first-run-models">
            <ModelAccess {...props} providerPicked={undefined} onPickProvider={undefined} tt={tt} mac={props.platform === "darwin"} firstRun />
            {connected.length ? null : <p className="wb-first-run-status" role="status">
              <strong>{modelStatus}</strong>{props.customApis.length ? null : <span>{text.notReadyHint}</span>}</p>}
          </div>
        ) : (
          <div className="wb-first-run-body">
            <div className="wb-first-run-folder">
              <span>{text.current}</span>
              <PathText path={props.config.cwd} />
            </div>
            <div className="wb-inline-controls wb-first-run-folder-actions">
              <button type="button" className="wb-btn" onClick={props.onPickDirectory}><FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" />{text.choose}</button>
              <button type="button" className="wb-btn" onClick={props.onScratch}><FolderPlus size={14} strokeWidth={1.75} aria-hidden="true" />{text.scratch}</button>
            </div>
          </div>
        )}

        <footer className="wb-first-run-actions">
          <button type="button" className="wb-btn wb-btn--ghost" onClick={finish}>{text.later}</button>
          <span className="wb-first-run-spacer" />
          {step > 1 ? <button type="button" className="wb-btn" onClick={() => setStep(step - 1)}>{text.back}</button> : null}
          {step < 3 ? <button type="button" className={`wb-btn${modelPending ? "" : " wb-btn--primary"}`} disabled={choosing} onClick={() => setStep(step + 1)}>{text.next}</button>
            : <button type="button" className="wb-btn wb-btn--primary" onClick={finish}>{text.finish}</button>}
        </footer>
        <span className="wb-visually-hidden">{text.title}</span>
      </section>
    </div>
  );
}
