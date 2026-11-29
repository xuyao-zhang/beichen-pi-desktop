import type { CSSProperties } from "react";
import type { Locale, VisualTheme } from "../types.ts";

/**
 * User preferences: one typed, versioned record for everything the person can choose about how the
 * app looks and behaves. Settings (src/settings/) is the only place that edits it; every surface reads
 * it through usePreference(). It lives in localStorage so it is shared by every window of the profile
 * and survives restarts; windows follow each other's changes through the storage event.
 *
 * Contract for the shell:
 *   - appearanceAttributes(prefs, systemDark) returns the style and data-* attributes for .app-shell.
 *   - The CSS reads --wb-font-ui, --wb-font-mono, --wb-font-size-ui, --wb-font-size-body,
 *     --wb-font-size-code, --wb-line-height-body, --wb-transcript-width and, when the person picked one,
 *     the accent tokens --wb-accent / --wb-accent-hover / --wb-accent-text.
 *   - data-density, data-motion, data-tool-detail and data-timestamps select the matching CSS.
 */

export type ThemeId = VisualTheme | `plugin:${string}`;
export type Density = "compact" | "comfortable" | "spacious";
export type TranscriptWidth = "narrow" | "medium" | "wide" | "full";
export type LineHeight = "compact" | "normal" | "relaxed";
export type Motion = "system" | "reduce" | "full";
export type ToolDetail = "collapsed" | "summary" | "detailed";
export type Timestamps = "hover" | "always" | "never";
export type SendKey = "enter" | "mod-enter";

export interface Preferences {
  /** Locale of the interface. */
  "general.locale": Locale;
  /** Enter sends and Shift+Enter adds a line, or Ctrl/⌘+Enter sends and Enter adds a line. */
  "general.sendKey": SendKey;

  /** The theme in use when the app does not follow the system. */
  "appearance.theme": ThemeId;
  /** Follow the Windows light/dark setting with the two themes below. */
  "appearance.followSystem": boolean;
  "appearance.lightTheme": ThemeId;
  "appearance.darkTheme": ThemeId;
  /** "" keeps the theme's accent; otherwise a #rrggbb colour. */
  "appearance.accent": string;
  /** "" keeps the default stack; otherwise a font family name placed first. */
  "appearance.uiFont": string;
  "appearance.codeFont": string;
  /** Interface text size in px (12–16). Transcript prose is one step larger. */
  "appearance.uiFontSize": number;
  /** Code, diff and terminal text size in px (11–16). */
  "appearance.codeFontSize": number;
  "appearance.density": Density;
  "appearance.transcriptWidth": TranscriptWidth;
  "appearance.lineHeight": LineHeight;
  "appearance.motion": Motion;

  /** Open the inspector on its own when a turn produces changes, files or a browser check. */
  "interface.inspectorAutoOpen": boolean;
  /** Composer controls the person can hide. Hidden controls stay in the command center and Settings. */
  "interface.composer.permission": boolean;
  "interface.composer.model": boolean;
  "interface.composer.context": boolean;
  "interface.composer.tokenRate": boolean;
  /** The project · branch · environment breadcrumb in the title bar. */
  "interface.breadcrumb": boolean;
  /** The full run-context strip (environment, project, worktree, network…) above the composer. */
  "interface.runContext": boolean;
  /** How much of each tool call the transcript shows before it is expanded. */
  "interface.toolDetail": ToolDetail;
  "interface.timestamps": Timestamps;
  /** Prompt suggestions on the empty session page. */
  "interface.welcomeSuggestions": boolean;

  /** Shortcut id → replacement chord text ("Ctrl+Shift+K"), or "" to unbind. Absent ids keep their default. */
  "keyboard.overrides": Record<string, string>;
}

export type PreferenceKey = keyof Preferences;

export const DEFAULT_PREFERENCES: Readonly<Preferences> = Object.freeze({
  "general.locale": "zh",
  "general.sendKey": "enter",
  "appearance.theme": "codex",
  "appearance.followSystem": false,
  "appearance.lightTheme": "cream",
  "appearance.darkTheme": "codex",
  "appearance.accent": "",
  "appearance.uiFont": "",
  "appearance.codeFont": "",
  "appearance.uiFontSize": 13,
  "appearance.codeFontSize": 13,
  "appearance.density": "comfortable",
  "appearance.transcriptWidth": "medium",
  "appearance.lineHeight": "normal",
  "appearance.motion": "system",
  "interface.inspectorAutoOpen": true,
  "interface.composer.permission": true,
  "interface.composer.model": true,
  "interface.composer.context": true,
  "interface.composer.tokenRate": false,
  "interface.breadcrumb": true,
  "interface.runContext": false,
  "interface.toolDetail": "summary",
  "interface.timestamps": "hover",
  "interface.welcomeSuggestions": true,
  "keyboard.overrides": {},
} satisfies Preferences);

const BUILTIN_THEMES: readonly VisualTheme[] = ["codex", "cream", "ink", "cyber", "wuxia", "nekomimi", "midnight", "paper"];
/** Built-in themes whose base is dark. Plugin themes declare their own mode. */
export const DARK_THEMES: ReadonlySet<string> = new Set(["codex", "cyber", "wuxia", "midnight"]);

const enumOf = <T extends string>(...values: T[]) => (value: unknown): value is T => typeof value === "string" && (values as string[]).includes(value);
const isTheme = (value: unknown): value is ThemeId => typeof value === "string"
  && ((BUILTIN_THEMES as readonly string[]).includes(value) || /^plugin:[a-z0-9][a-z0-9-]{1,63}\/[a-z0-9][a-z0-9-]{0,63}$/.test(value));
const isBool = (value: unknown): value is boolean => typeof value === "boolean";
const isHex = (value: unknown): value is string => value === "" || (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value));
const isFont = (value: unknown): value is string => typeof value === "string" && value.length <= 80 && !/[;{}<>\\"]/.test(value);
const inRange = (min: number, max: number) => (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const isOverrides = (value: unknown): value is Record<string, string> => !!value && typeof value === "object" && !Array.isArray(value)
  && Object.entries(value).every(([key, chord]) => /^[a-z0-9:.-]{1,80}$/.test(key) && typeof chord === "string" && chord.length <= 40);

const VALIDATORS: { [K in PreferenceKey]: (value: unknown) => value is Preferences[K] } = {
  "general.locale": enumOf("zh", "en"),
  "general.sendKey": enumOf("enter", "mod-enter"),
  "appearance.theme": isTheme,
  "appearance.followSystem": isBool,
  "appearance.lightTheme": isTheme,
  "appearance.darkTheme": isTheme,
  "appearance.accent": isHex,
  "appearance.uiFont": isFont,
  "appearance.codeFont": isFont,
  "appearance.uiFontSize": inRange(12, 16),
  "appearance.codeFontSize": inRange(11, 16),
  "appearance.density": enumOf("compact", "comfortable", "spacious"),
  "appearance.transcriptWidth": enumOf("narrow", "medium", "wide", "full"),
  "appearance.lineHeight": enumOf("compact", "normal", "relaxed"),
  "appearance.motion": enumOf("system", "reduce", "full"),
  "interface.inspectorAutoOpen": isBool,
  "interface.composer.permission": isBool,
  "interface.composer.model": isBool,
  "interface.composer.context": isBool,
  "interface.composer.tokenRate": isBool,
  "interface.breadcrumb": isBool,
  "interface.runContext": isBool,
  "interface.toolDetail": enumOf("collapsed", "summary", "detailed"),
  "interface.timestamps": enumOf("hover", "always", "never"),
  "interface.welcomeSuggestions": isBool,
  "keyboard.overrides": isOverrides,
};

export const PREFERENCES_STORAGE_KEY = "beichen-preferences-v2";
const LEGACY_THEME_KEY = "beichen-theme-v1.1";
const LEGACY_LOCALE_KEY = "beichen-locale-v1.1";

export function isValidPreference<K extends PreferenceKey>(key: K, value: unknown): value is Preferences[K] {
  return VALIDATORS[key]?.(value) ?? false;
}

/** Parses stored preferences; unknown keys and invalid values fall back to their defaults one by one. */
export function parsePreferences(serialized: string | null, legacy: { theme?: string | null; locale?: string | null } = {}): Preferences {
  const result: Preferences = { ...DEFAULT_PREFERENCES, "keyboard.overrides": {} };
  let stored: Record<string, unknown> = {};
  try {
    const parsed = serialized ? JSON.parse(serialized) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) stored = parsed;
  } catch { /* A damaged record keeps the defaults. */ }
  if (!serialized) {
    if (legacy.theme && isTheme(legacy.theme)) stored["appearance.theme"] = legacy.theme;
    if (legacy.locale === "zh" || legacy.locale === "en") stored["general.locale"] = legacy.locale;
  }
  for (const key of Object.keys(VALIDATORS) as PreferenceKey[]) {
    if (key in stored && VALIDATORS[key](stored[key])) (result as unknown as Record<string, unknown>)[key] = stored[key];
  }
  return result;
}

/** Only values that differ from the defaults are written, so new defaults reach people who never changed them. */
export function serializePreferences(prefs: Preferences) {
  const changed: Partial<Record<PreferenceKey, unknown>> = {};
  for (const key of Object.keys(DEFAULT_PREFERENCES) as PreferenceKey[]) {
    if (JSON.stringify(prefs[key]) !== JSON.stringify(DEFAULT_PREFERENCES[key])) changed[key] = prefs[key];
  }
  return JSON.stringify(changed);
}

export function readStoredPreferences(storage: Pick<Storage, "getItem"> | null = safeStorage()): Preferences {
  if (!storage) return parsePreferences(null);
  try {
    return parsePreferences(storage.getItem(PREFERENCES_STORAGE_KEY), {
      theme: storage.getItem(LEGACY_THEME_KEY),
      locale: storage.getItem(LEGACY_LOCALE_KEY),
    });
  } catch {
    return parsePreferences(null);
  }
}

export function writeStoredPreferences(prefs: Preferences, storage: Pick<Storage, "setItem"> | null = safeStorage()) {
  try {
    storage?.setItem(PREFERENCES_STORAGE_KEY, serializePreferences(prefs));
    // Older builds and the first-paint script still read these two keys.
    storage?.setItem(LEGACY_THEME_KEY, prefs["appearance.theme"]);
    storage?.setItem(LEGACY_LOCALE_KEY, prefs["general.locale"]);
  } catch { /* A read-only profile keeps the in-memory value. */ }
}

function safeStorage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

/** The theme that applies now. */
export function resolveTheme(prefs: Preferences, systemDark: boolean): ThemeId {
  if (!prefs["appearance.followSystem"]) return prefs["appearance.theme"];
  return systemDark ? prefs["appearance.darkTheme"] : prefs["appearance.lightTheme"];
}

const UI_STACK = `"Segoe UI Variable Text", "Segoe UI", Inter, "Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", system-ui, sans-serif`;
const MONO_STACK = `"Cascadia Code", "JetBrains Mono", "Cascadia Mono", Consolas, "Microsoft YaHei UI", monospace`;
const WIDTHS: Record<TranscriptWidth, string> = { narrow: "640px", medium: "760px", wide: "960px", full: "100%" };
const LINE_HEIGHTS: Record<LineHeight, string> = { compact: "1.5", normal: "1.65", relaxed: "1.8" };

const quoteFont = (name: string) => /^[\w-]+$/.test(name) ? name : `"${name}"`;

/** sRGB relative luminance (WCAG 2.x). */
export function luminance(hex: string) {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrastRatio(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

function mix(hex: string, toward: string, amount: number) {
  const part = (source: string, offset: number) => parseInt(source.slice(offset, offset + 2), 16);
  return "#" + [1, 3, 5].map((offset) => Math.round(part(hex, offset) + (part(toward, offset) - part(hex, offset)) * amount)
    .toString(16).padStart(2, "0")).join("");
}

/** Accent tokens for a picked colour: the text on it is whichever of near-black or white reads better. */
export function accentTokens(accent: string, dark: boolean): Record<string, string> {
  const onAccent = contrastRatio(accent, "#ffffff") >= contrastRatio(accent, "#141413") ? "#ffffff" : "#141413";
  return {
    "--wb-accent": accent,
    "--wb-accent-hover": mix(accent, dark ? "#ffffff" : "#000000", 0.12),
    "--wb-accent-text": onAccent,
  };
}

export interface AppearanceAttributes {
  style: CSSProperties;
  "data-density": Density;
  "data-motion": "reduce" | "full";
  "data-tool-detail": ToolDetail;
  "data-timestamps": Timestamps;
  "data-theme-dark": "true" | "false";
}

/**
 * Style and data attributes for the .app-shell element. Inline custom properties win over the theme
 * classes, so a person's font, size and accent apply on top of any theme.
 */
export function appearanceAttributes(prefs: Preferences, systemDark: boolean, systemReducedMotion: boolean,
  themeTokens: Record<string, string> = {}, themeDark?: boolean): AppearanceAttributes {
  const theme = resolveTheme(prefs, systemDark);
  const dark = themeDark ?? DARK_THEMES.has(theme);
  const uiSize = prefs["appearance.uiFontSize"];
  const style: Record<string, string> = {
    ...themeTokens,
    "--wb-font-ui": prefs["appearance.uiFont"] ? `${quoteFont(prefs["appearance.uiFont"])}, ${UI_STACK}` : UI_STACK,
    "--wb-font-mono": prefs["appearance.codeFont"] ? `${quoteFont(prefs["appearance.codeFont"])}, ${MONO_STACK}` : MONO_STACK,
    "--wb-font-size-ui": `${uiSize}px`,
    "--wb-font-size-body": `${uiSize + 1.5}px`,
    "--wb-font-size-code": `${prefs["appearance.codeFontSize"]}px`,
    "--wb-line-height-body": LINE_HEIGHTS[prefs["appearance.lineHeight"]],
    "--wb-transcript-width": WIDTHS[prefs["appearance.transcriptWidth"]],
  };
  if (prefs["appearance.accent"]) Object.assign(style, accentTokens(prefs["appearance.accent"], dark));
  const motion = prefs["appearance.motion"];
  return {
    style: style as CSSProperties,
    "data-density": prefs["appearance.density"],
    "data-motion": motion === "system" ? (systemReducedMotion ? "reduce" : "full") : motion,
    "data-tool-detail": prefs["interface.toolDetail"],
    "data-timestamps": prefs["interface.timestamps"],
    "data-theme-dark": dark ? "true" : "false",
  };
}
