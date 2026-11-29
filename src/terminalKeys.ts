import { leavesTerminal, type ShortcutBinding } from "./keyboard/workbenchKeymap.ts";
import { effectiveShortcuts, type ShortcutOverrides } from "./keyboard/keymapTable.ts";
import { getPreferences } from "./settings/usePreferences.ts";

let cached: { overrides: ShortcutOverrides; bindings: ShortcutBinding[] } | undefined;

/** The effective keymap outside React (the terminal panel is lazy, so the table can load with it). */
function currentShortcuts(): ShortcutBinding[] {
  const overrides = getPreferences()["keyboard.overrides"];
  if (cached?.overrides !== overrides) cached = { overrides, bindings: effectiveShortcuts(overrides) };
  return cached.bindings;
}

/**
 * Where a key pressed inside the integrated terminal goes.
 *
 * - "window": the workbench chords marked `leavesTerminal` in the keymap
 *   (src/keyboard/workbenchKeymap.ts: Ctrl/Cmd+Alt+M maximize, Ctrl/Cmd+Shift+M
 *   permission mode, +T reopen closed panel, +L switch view) and F6 / Shift+F6 pane
 *   cycling. xterm would otherwise turn them into shell control bytes and stop the
 *   event, so the workbench never saw them and keyboard users were trapped in the terminal.
 * - "clipboard": Ctrl/Cmd+Shift+C copies the selection, Ctrl/Cmd+Shift+V pastes.
 * - "shell": everything else is the shell's input.
 */
export type TerminalKeyRoute = "window" | "clipboard" | "shell";

export interface TerminalKey {
  type: string;
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  altGraph?: boolean;
  getModifierState?: (key: string) => boolean;
}

/** `bindings` defaults to the effective keymap, so a remapped window chord also leaves the terminal. */
export function terminalKeyRoute(event: TerminalKey, bindings: readonly ShortcutBinding[] = currentShortcuts()): TerminalKeyRoute {
  if (event.type !== "keydown") return "shell";
  const altGraph = event.altGraph ?? Boolean(event.getModifierState?.("AltGraph"));
  if (leavesTerminal({ type: event.type, key: event.key, code: event.code, ctrlKey: event.ctrlKey, metaKey: event.metaKey,
    shiftKey: event.shiftKey, altKey: event.altKey, altGraph }, bindings)) return "window";
  const primary = event.ctrlKey || event.metaKey;
  if (!primary || !event.shiftKey || event.altKey) return "shell";
  const key = event.key.toLowerCase();
  if (key === "c" || key === "v") return "clipboard";
  return "shell";
}
