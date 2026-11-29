import { useMemo, useSyncExternalStore } from "react";
import { usePreference } from "../settings/usePreferences.ts";
import type { ShortcutBinding } from "./workbenchKeymap.ts";
import type { ShortcutContext } from "./shortcutActions.ts";

/**
 * The keymap in effect for this window: the shipped table with the person's keyboard.overrides applied. The window
 * key handler, the command center hints and the cheat sheet all read it, so a remapped chord shows and works
 * everywhere at once. The table (keymapTable.ts) loads right after start instead of with the entry bundle; until it
 * arrives (a few milliseconds) the list is empty and no window shortcut fires.
 */
type Table = typeof import("./keymapTable.ts");
let table: Table | undefined;
const listeners = new Set<() => void>();
export const keymapReady: Promise<Table> = import("./keymapTable.ts").then((module) => {
  table = module;
  for (const listener of listeners) listener();
  return module;
});
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const NONE: ShortcutBinding[] = [];

/** Runs a context shortcut (shortcutActions.ts) once the keymap has loaded; the shell passes its own session type. */
export function runLoadedShortcut(id: Parameters<Table["runContextShortcut"]>[0], context: ShortcutContext<any>) {
  return table ? table.runContextShortcut(id, context) : false;
}

export function useEffectiveShortcuts(): ShortcutBinding[] {
  const [overrides] = usePreference("keyboard.overrides");
  const loaded = useSyncExternalStore(subscribe, () => table, () => table);
  return useMemo(() => (loaded ? loaded.effectiveShortcuts(overrides) : NONE), [loaded, overrides]);
}
