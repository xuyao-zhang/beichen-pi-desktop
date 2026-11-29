import { lazy, Suspense } from "react";
import type { ContextPolicy } from "../../types";
import type { WorkbenchPermissionMode } from "../../permissionTypes";
import { permissionModeLabel } from "../../projectEnvironmentCopy";
import { WorkbenchSafetySettings } from "../../WorkbenchSafetySettings";
import { safetyStatement } from "../../safetyCopy";
import { formatTokenCount } from "../../app/appFormat";
import { Segmented, Select, SettingBlock, SettingRow, SettingSection } from "../controls/index.ts";
import type { SettingsPageProps } from "../pageTypes.ts";

// Web tools were an inspector tab; their home is Settings › Permissions & safety now.
const WebToolsSettings = lazy(() => import("../../WorkbenchWebToolsSettings").then(({ WorkbenchWebToolsSettings }) => ({ default: WorkbenchWebToolsSettings })));

const CONTEXT_TARGETS = [0, 4096, 8192, 16384, 32768, 65536, 131072, 262144];
const REMEMBERED: WorkbenchPermissionMode[] = ["manual", "accept-edits", "auto"];

const CONTEXT_COPY = {
  zh: {
    policy: { auto: "自动（本机和局域网模型）", on: "开启", off: "关闭" } as Record<ContextPolicy, string>,
    policyHelp: {
      auto: "长会话接近上限时，精简较早回合的大段工具输出。只用于本机或局域网中的模型。",
      on: "对这个窗口选择的模型都精简旧的工具输出，包括远程服务。",
      off: "不额外精简，按回复风格和代理自身的上下文处理。",
    } as Record<ContextPolicy, string>,
    targetAuto: "自动（按模型容量）",
    targetHelp: "目标越低越早精简，越高保留越多工具输出细节。",
  },
  en: {
    policy: { auto: "Automatic (local and private-network models)", on: "On", off: "Off" } as Record<ContextPolicy, string>,
    policyHelp: {
      auto: "In long sessions, large tool output from earlier turns is shortened near the limit. Only for models on this computer or a private network.",
      on: "Shortens old tool output for the model chosen in this window, including remote services.",
      off: "Nothing extra is trimmed; the response profile and the agent's own context handling apply.",
    } as Record<ContextPolicy, string>,
    targetAuto: "Automatic (fits the model)",
    targetHelp: "A lower target trims sooner; a higher one keeps more tool output.",
  },
} as const;

export default function AgentPage(props: SettingsPageProps) {
  const { locale } = props;
  const zh = locale === "zh";
  const text = CONTEXT_COPY[locale];
  const safety = window.beichen?.safety;
  const target = props.config.contextTargetTokens;
  const targets = CONTEXT_TARGETS.includes(target) ? CONTEXT_TARGETS : [...CONTEXT_TARGETS, target].sort((one, two) => one - two);
  const openComposerMenu = () => {
    props.onClose();
    window.setTimeout(() => document.querySelector<HTMLButtonElement>(".wb-composer-add")?.click(), 120);
  };
  const mode = props.permissionMode && REMEMBERED.includes(props.permissionMode) ? props.permissionMode : undefined;
  return (
    <>
      <SettingSection title={zh ? "权限" : "Permissions"}>
        {props.onPermissionMode ? (
          <SettingRow id="agent.permissionMode" locale={locale}
            aside={props.permissionMode && !mode ? (zh ? `这个窗口当前是“${permissionModeLabel(locale, props.permissionMode)}”，它不会被记住。`
              : `This window is in ${permissionModeLabel(locale, props.permissionMode)} right now, which is never remembered.`) : undefined}>
            <Segmented value={mode ?? ("" as WorkbenchPermissionMode)} onChange={(next) => props.onPermissionMode?.(next)}
              options={REMEMBERED.map((value) => ({ value, label: permissionModeLabel(locale, value) }))} />
          </SettingRow>
        ) : null}
        {props.onComposerSuggestions ? (
          // Next-step suggestions have one home, the + menu beside the composer; this row only points to it.
          <SettingRow id="agent.suggestions" locale={locale}>
            <button type="button" className="wb-button" onClick={openComposerMenu}>{zh ? "打开 + 菜单" : "Open the + menu"}</button>
          </SettingRow>
        ) : null}
      </SettingSection>

      <SettingSection title={zh ? "安全边界" : "What protects you"}>
        <SettingBlock id="agent.safety">
          <div className="wb-safety-statement">{safetyStatement(locale).map((sentence) => <p key={sentence}>{sentence}</p>)}</div>
        </SettingBlock>
      </SettingSection>

      {safety ? (
        <SettingSection title={zh ? "安全控制" : "Safety controls"} description={zh ? "这些设置对这台电脑上的所有项目生效。" : "These settings apply to every project on this computer."}>
          <SettingBlock id="agent.controls"><WorkbenchSafetySettings api={safety} locale={locale} /></SettingBlock>
        </SettingSection>
      ) : null}

      <SettingSection title={zh ? "上下文" : "Context"}>
        <SettingRow id="agent.contextPolicy" locale={locale} description={text.policyHelp[props.config.contextPolicy]}>
          <Select value={props.config.contextPolicy} disabled={props.busy} onChange={props.onContextPolicy}
            options={(["auto", "on", "off"] as ContextPolicy[]).map((value) => ({ value, label: text.policy[value] }))} />
        </SettingRow>
        <SettingRow id="agent.contextTarget" locale={locale} description={text.targetHelp}>
          <Select value={target} disabled={props.busy} onChange={props.onContextTarget}
            options={targets.map((value) => ({ value, label: value ? formatTokenCount(value) : text.targetAuto }))} />
        </SettingRow>
      </SettingSection>

      <SettingSection title={zh ? "Web 工具" : "Web tools"}>
        {props.webSettings ? (
          <SettingBlock id="agent.web">
            <Suspense fallback={<p className="wb-setting-empty" role="status">{zh ? "正在读取…" : "Loading…"}</p>}>
              <WebToolsSettings api={props.webSettings} locale={locale} scopeKey={props.webScopeKey ?? ""} />
            </Suspense>
          </SettingBlock>
        ) : (
          <SettingRow id="agent.web" locale={locale}
            aside={zh ? "打开一个编码会话后可以在这里管理。" : "Open a code session to manage them here."} />
        )}
      </SettingSection>
    </>
  );
}
