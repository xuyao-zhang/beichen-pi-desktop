import { useEffect, useRef, useState } from "react";
import { chordMatches } from "../keyboard/workbenchKeymap.ts";
import { resolvePluginKeybindings } from "./pluginCommands.ts";
import type { PluginCommandContribution, PluginSnapshot } from "./pluginTypes.ts";

// The person's shortcut overrides ("keyboard.overrides" in src/settings/preferences.ts), read straight from the
// stored record so the entry bundle does not pull in the whole preferences module for one key.
const PREFERENCES_KEY = "beichen-preferences-v2";
function storedOverrides(): Record<string, unknown> {
  try {
    const value = JSON.parse(window.localStorage.getItem(PREFERENCES_KEY) ?? "{}")?.["keyboard.overrides"];
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

/**
 * Runs plugin commands from their key chords. Host shortcuts and the person's own overrides always win:
 * a plugin chord that collides with either is ignored (and shown as a conflict on the plugin's page).
 * `enabled` is false while a dialog or menu owns the keyboard.
 */
export function usePluginKeybindings(snapshot: PluginSnapshot, run: (command: PluginCommandContribution) => void, enabled = true) {
  const [overrides, setOverrides] = useState(storedOverrides);
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const refresh = () => setOverrides(storedOverrides());
    window.addEventListener("storage", refresh);
    window.addEventListener("focus", refresh);
    return () => { window.removeEventListener("storage", refresh); window.removeEventListener("focus", refresh); };
  }, []);
  useEffect(() => {
    if (!enabled || !snapshot.keybindings.length) return;
    const { active } = resolvePluginKeybindings(snapshot.keybindings, overrides);
    if (!active.length) return;
    const commands = new Map(snapshot.commands.map((command) => [`plugin:${command.name}`, command]));
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      const altGraph = event.getModifierState?.("AltGraph") ?? false;
      const hit = active.find(({ chord }) => chordMatches(chord, { type: event.type, key: event.key, code: event.code, ctrlKey: event.ctrlKey,
        metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey, altGraph } as Parameters<typeof chordMatches>[1]));
      const command = hit && commands.get(hit.binding.command);
      if (!command) return;
      event.preventDefault();
      latest.current(command);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, overrides, snapshot.keybindings, snapshot.commands]);
}
