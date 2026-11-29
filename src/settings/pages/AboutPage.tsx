import { useState } from "react";
import { Check, ChevronDown, Copy, ExternalLink, FolderOpen, RotateCcw } from "lucide-react";
import { dependencies, homepage } from "../../../package.json";
import { DEFAULT_PREFERENCES, serializePreferences } from "../preferences.ts";
import { getPreferences, setPreferences } from "../usePreferences.ts";
import { SettingBlock, SettingRow, SettingSection } from "../controls/index.ts";
import { PROFILE_ORDER, profileCopy } from "../profileCopy.ts";
import type { SettingsPageProps } from "../pageTypes.ts";

// There is no update feed: new versions are downloaded from the release page.
const RELEASES_URL = `${String(homepage).replace(/#.*$/, "")}/releases`;
const ENGINE_VERSION = String(dependencies["@earendil-works/pi-coding-agent"] ?? "").replace(/^[^\d]*/, "");

const GUIDE = {
  zh: {
    intro: "回复风格只改变代理汇报进度和保留思考的方式，不改变模型、权限或文件。可以随时在“模型 › 回复风格”切换，下一回合生效。",
    suits: "适合", chatTitle: "聊天", chat: "聊天视图用于问答、写作和讨论方案。它不会读写项目文件；需要改动代码时切回编码视图，可以继续同一段对话。",
    apiTitle: "自定义 API", api: "在“模型 › 自定义 API”填写地址、协议、密钥和模型 ID，支持 OpenAI、Anthropic、Google 协议和不需要密钥的本地服务。密钥由 Windows 加密保存。",
  },
  en: {
    intro: "A response profile changes only how the agent reports progress and how much reasoning it keeps, never the model, permissions or files. Switch it any time in Models › Response profile; it applies from the next turn.",
    suits: "Suits", chatTitle: "Chat", chat: "The Chat view is for questions, writing and planning. It does not read or write project files; switch back to Code when you need changes and the conversation continues.",
    apiTitle: "Custom APIs", api: "Under Models › Custom APIs, enter the address, protocol, key and model ID. OpenAI, Anthropic and Google protocols are supported, as are local servers without a key. Windows encrypts the key.",
  },
} as const;

export default function AboutPage(props: SettingsPageProps) {
  const { locale } = props;
  const zh = locale === "zh";
  const guide = GUIDE[locale];
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [resetDone, setResetDone] = useState(false);

  const diagnostics = () => [
    `北辰 Pi ${props.appVersion ?? ""}`,
    `Agent engine ${ENGINE_VERSION}`,
    `Platform ${props.platform ?? navigator.platform} · ${navigator.userAgent.match(/Electron\/[\d.]+/)?.[0] ?? ""} · ${navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0] ?? ""}`,
    `Surface ${props.config.surface} · route ${props.config.routeTier ?? "-"} · profile ${props.config.profile} · permission ${props.permissionMode ?? "-"}`,
    `Model ${props.config.provider ?? "-"}/${props.config.modelId ?? "-"} · thinking ${props.thinkingLevel ?? "-"} · context ${props.config.contextPolicy}/${props.config.contextTargetTokens}`,
    `Window ${window.innerWidth}×${window.innerHeight} @${window.devicePixelRatio}`,
    `Changed preferences ${serializePreferences(getPreferences())}`,
  ].join("\n");
  const copy = async () => {
    try { await navigator.clipboard.writeText(diagnostics()); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* Clipboard denied. */ }
  };
  const resetAll = () => {
    setPreferences({ ...DEFAULT_PREFERENCES, "keyboard.overrides": {}, "appearance.customThemes": getPreferences()["appearance.customThemes"],
      "general.locale": getPreferences()["general.locale"] });
    setConfirming(false);
    setResetDone(true);
  };

  return (
    <>
      <SettingSection title="北辰 Pi">
        <SettingRow id="about.version" locale={locale} description={zh ? `代理引擎 ${ENGINE_VERSION}。` : `Agent engine ${ENGINE_VERSION}.`}>
          <span className="wb-setting-value">{props.appVersion ? `v${props.appVersion}` : "—"}</span>
        </SettingRow>
        <SettingRow id="about.diagnostics" locale={locale}>
          <div className="wb-inline-controls">
            <button type="button" className="wb-button" onClick={() => void copy()}>
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} strokeWidth={1.75} aria-hidden="true" />}{copied ? (zh ? "已复制" : "Copied") : (zh ? "复制诊断信息" : "Copy diagnostics")}
            </button>
            {window.beichen?.openLogs ? (
              <button type="button" className="wb-button" onClick={() => void window.beichen.openLogs?.()}>
                <FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" />{zh ? "打开日志" : "Open logs"}
              </button>
            ) : null}
          </div>
        </SettingRow>
        <SettingRow id="about.updates" locale={locale}>
          <button type="button" className="wb-button" onClick={() => window.open(RELEASES_URL)}>
            <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />{zh ? "发布页" : "Release page"}
          </button>
        </SettingRow>
        <SettingRow id="about.privacy" locale={locale}
          aside={zh ? "会话、设置和凭据都保存在这台电脑的用户数据文件夹中；API 密钥由 Windows 加密。"
            : "Sessions, settings and credentials stay in the user data folder on this computer; Windows encrypts API keys."} />
        <SettingRow id="about.licence" locale={locale} />
        <SettingRow id="about.author" locale={locale} description={zh ? "关注 B 站的北辰捡垃圾。" : "Follow 北辰捡垃圾 on Bilibili."} />
      </SettingSection>

      <SettingSection title={zh ? "使用指南" : "User guide"}>
        <SettingBlock id="about.guide">
          <div className="wb-guide">
            <p className="wb-setting-description">{guide.intro}</p>
            {PROFILE_ORDER.filter((id) => props.profiles.some((profile) => profile.id === id)).map((id) => {
              const entry = profileCopy(id, locale);
              return (
                <details key={id} className="wb-guide-entry" data-profile={id}>
                  <summary><strong>{entry.name}</strong><span>{entry.effect}</span><ChevronDown size={14} aria-hidden="true" /></summary>
                  <p>{entry.advanced}</p>
                  <p><span className="wb-guide-term">{guide.suits}</span>{entry.suits}</p>
                </details>
              );
            })}
            <details className="wb-guide-entry"><summary><strong>{guide.chatTitle}</strong><span>{guide.chat.split(/[。.]/)[0]}</span><ChevronDown size={14} aria-hidden="true" /></summary><p>{guide.chat}</p></details>
            <details className="wb-guide-entry"><summary><strong>{guide.apiTitle}</strong><span>{guide.api.split(/[，,]/)[0]}</span><ChevronDown size={14} aria-hidden="true" /></summary><p>{guide.api}</p></details>
          </div>
        </SettingBlock>
      </SettingSection>

      <SettingSection title={zh ? "重置" : "Reset"}>
        <SettingRow id="about.reset" locale={locale}
          aside={resetDone ? <span className="wb-setting-note" role="status">{zh ? "已恢复默认。" : "Defaults restored."}</span> : undefined}>
          {confirming ? (
            <div className="wb-inline-controls" role="group" aria-label={zh ? "确认重置" : "Confirm reset"}>
              <button type="button" className="wb-button is-ghost" autoFocus onClick={() => setConfirming(false)}>{zh ? "取消" : "Cancel"}</button>
              <button type="button" className="wb-button is-danger-solid" onClick={resetAll}>{zh ? "重置" : "Reset"}</button>
            </div>
          ) : (
            <button type="button" className="wb-button is-danger" onClick={() => { setResetDone(false); setConfirming(true); }}>
              <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />{zh ? "重置…" : "Reset…"}
            </button>
          )}
        </SettingRow>
      </SettingSection>
    </>
  );
}
