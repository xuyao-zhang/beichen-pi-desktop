import { DEFAULT_PREFERENCES, LAYOUT_PRESET_IDS, type LayoutPresetId, type Preferences } from "./preferences.ts";

export type PresetId = LayoutPresetId;

export const INTERFACE_KEYS = [
  "interface.inspectorAutoOpen", "interface.composer.permission", "interface.composer.model", "interface.composer.context",
  "interface.composer.tokenRate", "interface.breadcrumb", "interface.runContext", "interface.toolDetail", "interface.timestamps",
  "interface.welcomeSuggestions", "interface.inspectorSide",
] as const satisfies readonly (keyof Preferences)[];

/** What each preset sets. Panes: Focus hides the sidebar and the inspector; Knowledge work & Pro open the inspector. */
export const LAYOUT_PRESETS: Record<PresetId, { prefs: Partial<Preferences>; navigation: boolean; inspector: boolean }> = {
  focus: {
    navigation: false, inspector: false,
    prefs: {
      "interface.inspectorAutoOpen": false, "interface.composer.permission": true, "interface.composer.model": true,
      "interface.composer.context": false, "interface.composer.tokenRate": false, "interface.breadcrumb": false, "interface.runContext": false,
      "interface.toolDetail": "collapsed", "interface.welcomeSuggestions": false,
    },
  },
  standard: {
    navigation: true, inspector: false,
    prefs: Object.fromEntries(INTERFACE_KEYS.filter((key) => key !== "interface.inspectorSide").map((key) => [key, DEFAULT_PREFERENCES[key]])) as Partial<Preferences>,
  },
  pro: {
    navigation: true, inspector: true,
    prefs: {
      "interface.inspectorAutoOpen": true, "interface.composer.permission": true, "interface.composer.model": true,
      "interface.composer.context": true, "interface.composer.tokenRate": true, "interface.breadcrumb": true, "interface.runContext": true,
      "interface.toolDetail": "detailed", "interface.welcomeSuggestions": true,
    },
  },
  knowledge: {
    navigation: true, inspector: true,
    prefs: {
      "appearance.transcriptWidth": "wide", "appearance.lineHeight": "relaxed", "interface.inspectorAutoOpen": true,
      "interface.composer.permission": true, "interface.composer.model": true, "interface.composer.context": true,
      "interface.composer.tokenRate": false, "interface.breadcrumb": true, "interface.runContext": false,
      "interface.toolDetail": "collapsed", "interface.welcomeSuggestions": true,
    },
  },
};

export function matchingPreset(prefs: Preferences): PresetId | undefined {
  return LAYOUT_PRESET_IDS.find((id) =>
    Object.entries(LAYOUT_PRESETS[id].prefs).every(([key, value]) => prefs[key as keyof Preferences] === value));
}

export const PRESET_COPY: Record<PresetId, { zh: [string, string]; en: [string, string] }> = {
  focus: { zh: ["专注", "只留对话和输入框。"], en: ["Focus", "Only the conversation and the composer."] },
  standard: { zh: ["标准", "侧边栏、对话和常用控件。"], en: ["Standard", "Sidebar, conversation and the usual controls."] },
  pro: { zh: ["专业", "检视器、运行环境条、生成速度和完整工具详情。"], en: ["Pro", "Inspector, run context, generation speed and full tool detail."] },
  knowledge: {
    zh: ["知识工作", "宽幅阅读、舒展行距，检视器随时呈现成果、浏览器和文档。"],
    en: ["Knowledge work", "Generous reading width, relaxed spacing, and inspector ready for artifacts, browser and docs."],
  },
};
