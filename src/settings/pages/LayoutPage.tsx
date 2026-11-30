import { useState } from "react";
import { Check, RotateCcw } from "lucide-react";
import { DEFAULT_PREFERENCES, type Preferences } from "../preferences.ts";
import { setPreferences, usePreference, usePreferences } from "../usePreferences.ts";
import { Segmented, SettingRow, SettingSection, Switch } from "../controls/index.ts";
import type { SettingsPageProps } from "../pageTypes.ts";

type PresetId = "focus" | "standard" | "pro";

const INTERFACE_KEYS = [
  "interface.inspectorAutoOpen", "interface.composer.permission", "interface.composer.model", "interface.composer.context",
  "interface.composer.tokenRate", "interface.breadcrumb", "interface.runContext", "interface.toolDetail", "interface.timestamps",
  "interface.welcomeSuggestions", "interface.inspectorSide",
] as const satisfies readonly (keyof Preferences)[];

/** What each preset sets. Panes: Focus hides the sidebar and the inspector; Standard and Pro show the sidebar. */
export const LAYOUT_PRESETS: Record<PresetId, { prefs: Partial<Preferences>; navigation: boolean; inspector: boolean }> = {
  focus: {
    navigation: false, inspector: false,
    prefs: { "interface.inspectorAutoOpen": false, "interface.composer.permission": true, "interface.composer.model": true,
      "interface.composer.context": false, "interface.composer.tokenRate": false, "interface.breadcrumb": false, "interface.runContext": false,
      "interface.toolDetail": "collapsed", "interface.welcomeSuggestions": false },
  },
  standard: {
    navigation: true, inspector: false,
    prefs: Object.fromEntries(INTERFACE_KEYS.filter((key) => key !== "interface.inspectorSide").map((key) => [key, DEFAULT_PREFERENCES[key]])) as Partial<Preferences>,
  },
  pro: {
    navigation: true, inspector: true,
    prefs: { "interface.inspectorAutoOpen": true, "interface.composer.permission": true, "interface.composer.model": true,
      "interface.composer.context": true, "interface.composer.tokenRate": true, "interface.breadcrumb": true, "interface.runContext": true,
      "interface.toolDetail": "detailed", "interface.welcomeSuggestions": true },
  },
};

function matchingPreset(prefs: Preferences): PresetId | undefined {
  return (Object.keys(LAYOUT_PRESETS) as PresetId[]).find((id) =>
    Object.entries(LAYOUT_PRESETS[id].prefs).every(([key, value]) => prefs[key as keyof Preferences] === value));
}

const PRESET_COPY: Record<PresetId, { zh: [string, string]; en: [string, string] }> = {
  focus: { zh: ["专注", "只留对话和输入框。"], en: ["Focus", "Only the conversation and the composer."] },
  standard: { zh: ["标准", "侧边栏、对话和常用控件。"], en: ["Standard", "Sidebar, conversation and the usual controls."] },
  pro: { zh: ["专业", "检查器、运行环境条、生成速度和完整工具详情。"], en: ["Pro", "Inspector, run context, generation speed and full tool detail."] },
};

/** A schematic of the shell that follows the options on this page, so a change is visible behind the overlay. */
function LayoutPreview({ prefs, navigation, inspector, side }: { prefs: Preferences; navigation: boolean; inspector: boolean; side: "start" | "end" }) {
  return (
    <div className="wb-layout-preview" aria-hidden="true" data-side={side}>
      <span className={`wb-layout-preview-sidebar${navigation ? "" : " is-hidden"}`} data-shown={navigation}>
        {navigation ? <><i /><i /><i className="is-short" /></> : null}
      </span>
      <span className="wb-layout-preview-main">
        <span className="wb-layout-preview-title">{prefs["interface.breadcrumb"] ? <i /> : null}</span>
        <span className="wb-layout-preview-lines"><i /><i /><i className="is-short" /></span>
        {prefs["interface.runContext"] ? <span className="wb-layout-preview-strip" /> : null}
        <span className="wb-layout-preview-composer">
          {prefs["interface.composer.permission"] ? <b /> : null}
          <span className="wb-layout-preview-spacer" />
          {prefs["interface.composer.model"] ? <b className="is-wide" /> : null}
          {prefs["interface.composer.context"] ? <b className="is-ring" /> : null}
          {prefs["interface.composer.tokenRate"] ? <b /> : null}
          <b className="is-send" />
        </span>
      </span>
      <span className={`wb-layout-preview-inspector${inspector ? "" : " is-hidden"}`} data-shown={inspector}>
        {inspector ? <><i /><i className="is-short" /></> : null}
      </span>
    </div>
  );
}

export default function LayoutPage(props: SettingsPageProps) {
  const { locale } = props;
  const zh = locale === "zh";
  const prefs = usePreferences();
  const [toolDetail, setToolDetail] = usePreference("interface.toolDetail");
  const [timestamps, setTimestamps] = usePreference("interface.timestamps");
  const layout = props.layout ?? { navigation: true, inspector: false, inspectorSide: prefs["interface.inspectorSide"] };
  const preset = matchingPreset(prefs);
  // Pointing at a preset card previews what it would change, before it is applied.
  const [peek, setPeek] = useState<PresetId | null>(null);
  const shown = peek && peek !== preset ? { prefs: { ...prefs, ...LAYOUT_PRESETS[peek].prefs } as Preferences, navigation: LAYOUT_PRESETS[peek].navigation, inspector: LAYOUT_PRESETS[peek].inspector }
    : { prefs, navigation: layout.navigation, inspector: layout.inspector };
  const toggle = (key: (typeof INTERFACE_KEYS)[number]) => (
    <Switch checked={prefs[key] as boolean} onChange={(checked) => setPreferences({ [key]: checked })} />
  );
  const applyPreset = (id: PresetId) => {
    setPreferences(LAYOUT_PRESETS[id].prefs);
    props.onLayout?.({ navigation: LAYOUT_PRESETS[id].navigation, inspector: LAYOUT_PRESETS[id].inspector });
  };
  return (
    <>
      <LayoutPreview prefs={shown.prefs} navigation={shown.navigation} inspector={shown.inspector} side={layout.inspectorSide} />
      <SettingSection title={zh ? "预设" : "Presets"}>
        <SettingRow id="layout.preset" locale={locale} stack hideLabel>
          <div className="wb-preset-list" role="radiogroup" aria-label={zh ? "布局预设" : "Layout preset"}>
            {(Object.keys(LAYOUT_PRESETS) as PresetId[]).map((id) => (
              <button key={id} type="button" role="radio" aria-checked={preset === id} className={`wb-preset${preset === id ? " is-checked" : ""}`}
                tabIndex={preset === id || (!preset && id === "standard") ? 0 : -1} data-preset={id} onClick={() => applyPreset(id)}
                onPointerEnter={() => setPeek(id)} onPointerLeave={() => setPeek(null)} onFocus={() => setPeek(id)} onBlur={() => setPeek(null)}>
                {preset === id ? <span className="wb-theme-check" aria-hidden="true"><Check size={12} strokeWidth={2.25} /></span> : null}
                <strong>{PRESET_COPY[id][locale][0]}</strong>
                <small>{PRESET_COPY[id][locale][1]}</small>
              </button>
            ))}
          </div>
        </SettingRow>
      </SettingSection>

      <SettingSection title={zh ? "输入框" : "Composer"}>
        <SettingRow id="interface.composer.permission" locale={locale}>{toggle("interface.composer.permission")}</SettingRow>
        <SettingRow id="interface.composer.model" locale={locale}>{toggle("interface.composer.model")}</SettingRow>
        <SettingRow id="interface.composer.context" locale={locale}>{toggle("interface.composer.context")}</SettingRow>
        <SettingRow id="interface.composer.tokenRate" locale={locale}>{toggle("interface.composer.tokenRate")}</SettingRow>
      </SettingSection>

      <SettingSection title={zh ? "窗口" : "Window"}>
        <SettingRow id="interface.breadcrumb" locale={locale}>{toggle("interface.breadcrumb")}</SettingRow>
        <SettingRow id="interface.runContext" locale={locale}>{toggle("interface.runContext")}</SettingRow>
        <SettingRow id="interface.inspectorAutoOpen" locale={locale}>{toggle("interface.inspectorAutoOpen")}</SettingRow>
        <SettingRow id="layout.inspectorSide" locale={locale}>
          <Segmented value={layout.inspectorSide} onChange={(side) => { setPreferences({ "interface.inspectorSide": side }); props.onLayout?.({ inspectorSide: side }); }}
            options={[{ value: "start", label: zh ? "左侧" : "Left" }, { value: "end", label: zh ? "右侧" : "Right" }]} />
        </SettingRow>
      </SettingSection>

      <SettingSection title={zh ? "对话" : "Conversation"}>
        <SettingRow id="interface.toolDetail" locale={locale}>
          <Segmented value={toolDetail} onChange={setToolDetail} options={[
            { value: "collapsed", label: zh ? "折叠" : "Collapsed" }, { value: "summary", label: zh ? "摘要" : "Summary" }, { value: "detailed", label: zh ? "展开" : "Detailed" }]} />
        </SettingRow>
        <SettingRow id="interface.timestamps" locale={locale}>
          <Segmented value={timestamps} onChange={setTimestamps} options={[
            { value: "hover", label: zh ? "悬停时" : "On hover" }, { value: "always", label: zh ? "总是" : "Always" }, { value: "never", label: zh ? "从不" : "Never" }]} />
        </SettingRow>
        <SettingRow id="interface.welcomeSuggestions" locale={locale}>{toggle("interface.welcomeSuggestions")}</SettingRow>
      </SettingSection>

      <SettingSection title={zh ? "重置" : "Reset"}>
        <SettingRow id="layout.reset" locale={locale}>
          <button type="button" className="wb-btn" onClick={() => {
            setPreferences(Object.fromEntries(INTERFACE_KEYS.map((key) => [key, DEFAULT_PREFERENCES[key]])) as Partial<Preferences>);
            props.onResetLayout?.();
          }}><RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />{zh ? "恢复默认" : "Reset"}</button>
        </SettingRow>
      </SettingSection>
    </>
  );
}
