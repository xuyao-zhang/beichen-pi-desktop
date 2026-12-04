import {
  DEFAULT_PREFERENCES, parseStoredPreferences, type CustomTheme, type PreferenceKey, type Preferences, type StoredChord, type ThemeId,
} from "./preferences.ts";
import type { VisualTheme } from "../types.ts";

/**
 * Full validation of every preference: enums, ranges, theme ids, fonts, colours, recorded chords and builder themes.
 * Kept out of the entry bundle: usePreferences loads it right after start and re-validates the stored record, and
 * Settings uses it before every write.
 */

const BUILTIN_THEMES: readonly VisualTheme[] = ["codex", "paper", "cream", "ink", "cyber", "wuxia", "nekomimi", "midnight"];
const enumOf = <T extends string>(...values: T[]) => (value: unknown): value is T => typeof value === "string" && (values as string[]).includes(value);
const isTheme = (value: unknown): value is ThemeId => typeof value === "string"
  && ((BUILTIN_THEMES as readonly string[]).includes(value) || /^plugin:[a-z0-9][a-z0-9-]{1,63}\/[a-z0-9][a-z0-9-]{0,63}$/.test(value)
    || /^custom:[a-z0-9][a-z0-9-]{0,63}$/.test(value));
const isBool = (value: unknown): value is boolean => typeof value === "boolean";
const isHex = (value: unknown): value is string => value === "" || (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value));
const isFont = (value: unknown): value is string => typeof value === "string" && value.length <= 80 && !/[;{}<>\\"]/.test(value);
const inRange = (min: number, max: number) => (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const isStoredChord = (value: unknown): value is StoredChord => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const chord = value as Record<string, unknown>;
  return Object.keys(chord).every((key) => ["key", "code", "mod", "shift", "alt"].includes(key))
    && (chord.key === undefined || (typeof chord.key === "string" && chord.key.length >= 1 && chord.key.length <= 24))
    && (chord.code === undefined || (typeof chord.code === "string" && /^[A-Za-z0-9]{1,24}$/.test(chord.code)))
    && (chord.key !== undefined || chord.code !== undefined)
    && ["mod", "shift", "alt"].every((key) => chord[key] === undefined || typeof chord[key] === "boolean");
};
const isOverrides = (value: unknown): value is Record<string, StoredChord | null> => !!value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length <= 200
  && Object.entries(value).every(([key, chord]) => /^[a-z0-9:.-]{1,80}$/.test(key) && (chord === null || isStoredChord(chord)));
/** A colour a theme token may hold: hex or a colour function, never url(), var() or anything longer than 64 characters. */
export const isThemeColor = (value: unknown) => typeof value === "string" && value.length <= 64
  && /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab)\([0-9a-z.,%\s/+-]+\))$/i.test(value.trim());
const isCustomTheme = (theme: any): theme is CustomTheme =>
  !!theme && typeof theme === "object" && typeof theme.id === "string" && /^custom:[a-z0-9][a-z0-9-]{0,63}$/.test(theme.id)
  && typeof theme.label === "string" && theme.label.length >= 1 && theme.label.length <= 60 && (theme.mode === "light" || theme.mode === "dark")
  && !!theme.tokens && typeof theme.tokens === "object" && !Array.isArray(theme.tokens) && Object.keys(theme.tokens).length <= 80
  && Object.entries(theme.tokens).every(([token, colour]) => /^--wb-[a-z0-9-]{1,40}$/.test(token) && isThemeColor(colour));
const isCustomThemes = (value: unknown): value is CustomTheme[] => Array.isArray(value) && value.length <= 24 && value.every(isCustomTheme);

const VALIDATORS: { [K in PreferenceKey]: (value: unknown) => value is Preferences[K] } = {
  "general.locale": enumOf("zh", "en"),
  "general.sendKey": enumOf("enter", "mod-enter"),
  "general.followUp": enumOf("steer", "queue"),
  "general.preventSleep": isBool,
  "general.restoreLastSession": isBool,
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
  "appearance.contrast": inRange(0, 100),
  "appearance.zoom": inRange(-3, 4),
  "appearance.customThemes": isCustomThemes,
  "interface.inspectorAutoOpen": isBool,
  "interface.inspectorSide": enumOf("start", "end"),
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

export function isValidPreference<K extends PreferenceKey>(key: K, value: unknown): value is Preferences[K] {
  return VALIDATORS[key]?.(value) ?? false;
}

/** The stored record with every value validated; unknown keys and invalid values fall back to their defaults one by one. */
export function sanitizePreferences(prefs: Preferences): Preferences {
  const result: Preferences = { ...DEFAULT_PREFERENCES, "keyboard.overrides": {}, "appearance.customThemes": [] };
  for (const key of Object.keys(VALIDATORS) as PreferenceKey[]) {
    if (VALIDATORS[key](prefs[key])) (result as unknown as Record<string, unknown>)[key] = prefs[key];
  }
  // One bad saved theme must not drop the others: keep the valid entries, and a theme id that points at nothing falls back.
  const savedThemes: unknown = prefs["appearance.customThemes"];
  if (Array.isArray(savedThemes) && !isCustomThemes(savedThemes)) result["appearance.customThemes"] = savedThemes.filter(isCustomTheme).slice(0, 24);
  const known = new Set<string>(result["appearance.customThemes"].map((theme) => theme.id));
  for (const key of ["appearance.theme", "appearance.lightTheme", "appearance.darkTheme"] as const) {
    const id = result[key] as string;
    if (typeof id === "string" && id.startsWith("custom:") && !known.has(id)) (result as unknown as Record<string, unknown>)[key] = DEFAULT_PREFERENCES[key];
  }
  return result;
}

/** Parses and fully validates stored preferences (with the legacy migration of parseStoredPreferences). */
export function parsePreferences(serialized: string | null,
  legacy: { theme?: string | null; locale?: string | null; systemLocale?: string | null } = {}): Preferences {
  return sanitizePreferences(parseStoredPreferences(serialized, legacy));
}
