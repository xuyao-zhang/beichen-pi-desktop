import { useMemo } from "react";
import { getPreferences, usePreference } from "../settings/usePreferences.ts";
import { effectiveShortcuts, type ShortcutBinding, type ShortcutOverrides } from "./workbenchKeymap.ts";

/**
 * The keymap in effect for this window: the shipped table with the person's keyboard.overrides applied. The window
 * key handler, the command center hints and the cheat sheet all read it, so a remapped chord shows and works
 * everywhere at once. Plugins bind only their own commands (allowedPluginChord), never these host shortcuts.
 */
export function useEffectiveShortcuts(): ShortcutBinding[] {
  const [overrides] = usePreference("keyboard.overrides");
  return useMemo(() => effectiveShortcuts(overrides), [overrides]);
}

let cached: { overrides: ShortcutOverrides; bindings: ShortcutBinding[] } | undefined;

/** The same map outside React (the terminal's key route), recomputed only when the overrides change. */
export function currentShortcuts(): ShortcutBinding[] {
  const overrides = getPreferences()["keyboard.overrides"];
  if (cached?.overrides !== overrides) cached = { overrides, bindings: effectiveShortcuts(overrides) };
  return cached.bindings;
}
