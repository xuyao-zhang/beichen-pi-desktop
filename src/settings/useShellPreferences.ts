import { useMemo, type SetStateAction } from "react";
import type { Locale, VisualTheme } from "../types.ts";
import type { PluginThemeContribution } from "../plugins/pluginTypes.ts";
import { appearanceAttributes, customThemeOf, resolveTheme, type AppearanceAttributes, type Preferences } from "./preferences.ts";
import { getPreferences, setPreference, setPreferences, useMediaQuery, usePreferences, usePreferencesResync } from "./usePreferences.ts";

/**
 * What the shell needs from the preferences: the resolved theme (a plugin theme runs on the built-in base of its
 * mode with its tokens on top), the locale, and the attributes for .app-shell. Settings writes the values; the
 * shell only reads them, plus the two legacy writers (the old title-bar toggles and the --capture-* overrides) below.
 */
export function useShellPreferences(pluginThemes: readonly PluginThemeContribution[] = []): {
  preferences: Preferences; theme: VisualTheme; locale: Locale; appearance: AppearanceAttributes; pluginTheme?: PluginThemeContribution;
} {
  const preferences = usePreferences();
  usePreferencesResync();
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const chosen = resolveTheme(preferences, systemDark);
  const pluginTheme = chosen.startsWith("plugin:") ? pluginThemes.find((theme) => theme.id === chosen) : undefined;
  const theme = baseTheme(chosen, pluginTheme, preferences);
  const appearance = useMemo(() => appearanceAttributes(preferences, systemDark, reducedMotion, pluginTheme?.tokens,
    pluginTheme ? pluginTheme.mode === "dark" : undefined), [pluginTheme, preferences, reducedMotion, systemDark]);
  return { preferences, theme, locale: preferences["general.locale"], appearance, pluginTheme };
}

function baseTheme(chosen: string, plugin?: PluginThemeContribution, prefs?: Preferences): VisualTheme {
  // A builder theme runs on the built-in base of its mode, like a plugin theme (a missing one reads as light).
  if (chosen.startsWith("custom:")) return prefs && customThemeOf(prefs, chosen)?.mode === "dark" ? "codex" : "paper";
  if (!chosen.startsWith("plugin:")) return chosen as VisualTheme;
  return plugin?.mode === "light" ? "paper" : "codex";
}

const systemIsDark = () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches);

/** Picks a theme outright (it stops following the system, as choosing one in Settings does). */
export function setShellTheme(next: SetStateAction<VisualTheme>) {
  const current = baseTheme(resolveTheme(getPreferences(), systemIsDark()), undefined, getPreferences());
  const value = typeof next === "function" ? next(current) : next;
  setPreferences({ "appearance.theme": value, "appearance.followSystem": false });
}

export function setShellLocale(next: SetStateAction<Locale>) {
  const current = getPreferences()["general.locale"];
  setPreference("general.locale", typeof next === "function" ? next(current) : next);
}
