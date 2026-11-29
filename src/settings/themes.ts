import type { VisualTheme } from "../types.ts";
import type { Copy } from "./catalog.ts";

/**
 * Built-in themes as the gallery shows them. The preview colours are theme art (the tiles draw a miniature
 * of the theme before it is applied), so they are literal here rather than tokens.
 */
export interface ThemePreview {
  canvas: string;
  sidebar: string;
  raised: string;
  text: string;
  meta: string;
  accent: string;
}

export interface BuiltinTheme {
  id: VisualTheme;
  mode: "light" | "dark";
  /** Art themes have illustrated backgrounds; the gallery lists them after the neutral ones. */
  art: boolean;
  label: Copy;
  description: Copy;
  preview: ThemePreview;
}

export const BUILTIN_THEMES: readonly BuiltinTheme[] = [
  { id: "codex", mode: "dark", art: false, label: { zh: "曜石", en: "Obsidian" }, description: { zh: "默认深色", en: "Default dark" },
    preview: { canvas: "#1c1c1b", sidebar: "#161615", raised: "#262625", text: "#ecebe7", meta: "#a19d96", accent: "#d97757" } },
  { id: "paper", mode: "light", art: false, label: { zh: "纸白", en: "Paper" }, description: { zh: "默认浅色", en: "Default light" },
    preview: { canvas: "#faf9f7", sidebar: "#f3f2ee", raised: "#ffffff", text: "#1f1e1c", meta: "#5f5c56", accent: "#b4532f" } },
  { id: "cream", mode: "light", art: true, label: { zh: "奶油", en: "Creamy Cozy" }, description: { zh: "暖奶油色插画", en: "Warm cream illustration" },
    preview: { canvas: "#fbf3e6", sidebar: "#f4e8d5", raised: "#fffaf2", text: "#3b2f25", meta: "#76655a", accent: "#b0603a" } },
  { id: "ink", mode: "light", art: true, label: { zh: "水墨", en: "Ink Wash" }, description: { zh: "宣纸与墨色", en: "Rice paper and ink" },
    preview: { canvas: "#eee9df", sidebar: "#e5dfd4", raised: "#f6f2ea", text: "#2b2721", meta: "#716b62", accent: "#8a3b2a" } },
  { id: "wuxia", mode: "dark", art: true, label: { zh: "武林", en: "Wuxia" }, description: { zh: "夜色与旧铜", en: "Night and old bronze" },
    preview: { canvas: "#101111", sidebar: "#141515", raised: "#1b1c1c", text: "#ddd7c9", meta: "#98958d", accent: "#b8935a" } },
  { id: "nekomimi", mode: "light", art: true, label: { zh: "猫娘", en: "Gentle Nekomimi" }, description: { zh: "柔和的粉色", en: "Soft pinks" },
    preview: { canvas: "#fff4f7", sidebar: "#fbe7ee", raised: "#ffffff", text: "#4a2f3a", meta: "#8a6772", accent: "#c25b7c" } },
  { id: "midnight", mode: "dark", art: true, label: { zh: "星夜", en: "Midnight Glass" }, description: { zh: "深蓝与冷光", en: "Deep blue and cool light" },
    preview: { canvas: "#07101e", sidebar: "#0a1322", raised: "#0f1b2f", text: "#dce8ff", meta: "#8796ab", accent: "#6fa8ff" } },
  { id: "cyber", mode: "dark", art: true, label: { zh: "赛博", en: "Cyber Tech" }, description: { zh: "黑底与青色霓虹", en: "Black with cyan neon" },
    preview: { canvas: "#05070d", sidebar: "#0a0f1a", raised: "#101828", text: "#d6f8ff", meta: "#7d93a8", accent: "#23e5ff" } },
];

export const themeLabel = (id: string, locale: "zh" | "en") => BUILTIN_THEMES.find((theme) => theme.id === id)?.label[locale];

/** Preview colours for a plugin theme from its tokens, falling back to the default of its mode. */
export function pluginPreview(tokens: Record<string, string>, mode: "light" | "dark"): ThemePreview {
  const base = BUILTIN_THEMES.find((theme) => theme.id === (mode === "dark" ? "codex" : "paper"))!.preview;
  const pick = (name: string, fallback: string) => tokens[name] ?? fallback;
  return {
    canvas: pick("--wb-canvas", base.canvas), sidebar: pick("--wb-sidebar", pick("--wb-panel", base.sidebar)), raised: pick("--wb-raised", base.raised),
    text: pick("--wb-text", base.text), meta: pick("--wb-meta", base.meta), accent: pick("--wb-accent", base.accent),
  };
}

/** Eight accents spread around the wheel, each readable as button text with white or near-black. */
export const ACCENT_SWATCHES: readonly { value: string; label: Copy }[] = [
  { value: "#c96442", label: { zh: "陶土", en: "Clay" } },
  { value: "#b7791f", label: { zh: "琥珀", en: "Amber" } },
  { value: "#5f8a3a", label: { zh: "橄榄", en: "Olive" } },
  { value: "#2b8a7e", label: { zh: "青绿", en: "Teal" } },
  { value: "#3b6fd8", label: { zh: "蓝", en: "Blue" } },
  { value: "#6757d6", label: { zh: "靛", en: "Indigo" } },
  { value: "#9a4fc4", label: { zh: "紫", en: "Violet" } },
  { value: "#c2446b", label: { zh: "玫瑰", en: "Rose" } },
];
