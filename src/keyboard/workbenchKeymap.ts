
/**
 * The workbench keymap core: the types, chord matching and key-cap text the window key handler and the command
 * center use. The shortcut table and the override layer live in keymapTable.ts, which loads right after start
 * (useEffectiveShortcuts) so the table stays out of the entry bundle; the cheat-sheet rows, parsing, conflicts and
 * shortcut copy live in keymapTools.ts. Callers pass the effective bindings (useEffectiveShortcuts()).
 */
export type ShortcutId =
  | "command-center" | "shortcuts" | "new-session" | "terminal" | "side-chat" | "permission-mode" | "maximize"
  | "restore-pane" | "toggle-view" | "attention-next" | "mark-all-read" | "stop" | "restore-layout"
  | "turn-previous" | "turn-next" | "pane-next" | "pane-previous" | "undo" | "settings" | "toggle-sidebar" | "toggle-inspector"
  | "find" | "close-pane" | "session-next" | "session-previous" | "go-to-session" | "changes" | "browser" | "model-menu"
  | "rename-session" | "zoom-in" | "zoom-out" | "zoom-reset" | "compute-hud" | "context-xray" | "arena";

export type ShortcutGroup = "general" | "run" | "layout" | "navigation" | "composer" | "lists";

export interface Chord {
  /** `KeyboardEvent.key`, lower-cased. */
  key?: string;
  /** `KeyboardEvent.code`, for keys whose character depends on the layout. */
  code?: string;
  /** Ctrl on Windows and Linux, ⌘ on macOS. */
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export interface ShortcutKey {
  type: string;
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  /** True when the AltGr key produced this event (Ctrl+Alt on many Windows layouts). */
  altGraph?: boolean;
}


export interface ShortcutBinding {
  id: ShortcutId;
  group: ShortcutGroup;
  chords: Chord[];
  /** Also handled while the integrated terminal has focus (otherwise the key goes to the shell). */
  leavesTerminal?: boolean;
  /** Keys that are not modifier chords (for example "[" on any layout) are matched by their own rule. */
  match?: (event: ShortcutKey) => boolean;
  /** Cannot be remapped (a protected key, or a family of chords such as Ctrl+1–9). */
  fixed?: boolean;
}

/** Copy of a shortcut (keymapTools.ts SHORTCUT_COPY, kept out of the entry bundle). */
export interface Copy { zh: string; en: string }

/** Keys handled by a focused control rather than the window (listed in the cheat sheet only). */
export interface ShortcutReference {
  id: string;
  group: ShortcutGroup;
  /** Each entry is one key sequence; tokens are joined with + and sequences with a space. */
  keys: (Chord | string)[][];
  label: Copy;
  when?: Copy;
}

export function chordMatches(chord: Chord, event: ShortcutKey) {
  const mod = event.ctrlKey || event.metaKey;
  if (Boolean(chord.mod) !== mod || Boolean(chord.shift) !== event.shiftKey || Boolean(chord.alt) !== event.altKey) return false;
  // AltGr types characters on many Windows layouts; it is never a Ctrl+Alt shortcut.
  if (chord.alt && chord.mod && event.altGraph) return false;
  // A Latin letter in `key` is what the user typed on their layout (AZERTY sends key "z" with code KeyW), so it decides.
  // Everything else (a shifted digit, a non-Latin layout, punctuation) falls back to the physical key.
  // A chord with only a code (a hand-edited or synced profile) has no typed letter to compare, so the physical key decides.
  if (chord.code && event.code === chord.code && (chord.key === undefined || !/^[a-z]$/i.test(event.key ?? ""))) return true;
  return chord.key !== undefined && event.key.toLowerCase() === chord.key;
}

/** Every binding this key event matches, in table order (the shell runs the first that applies). */
export function matchShortcuts(event: ShortcutKey, bindings: readonly ShortcutBinding[] = []): ShortcutId[] {
  if (event.type !== "keydown") return [];
  return bindings.filter((binding) => binding.match ? binding.match(event) : binding.chords.some((chord) => chordMatches(chord, event)))
    .map((binding) => binding.id);
}

/** True for a key the workbench takes back from the integrated terminal. */
export function leavesTerminal(event: ShortcutKey, bindings: readonly ShortcutBinding[] = []) {
  return bindings.some((binding) => binding.leavesTerminal && binding.chords.some((chord) => chordMatches(chord, event)));
}

const KEY_NAMES: Record<string, string> = {
  escape: "Esc", enter: "Enter", tab: "Tab", arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→", pageup: "PageUp",
  pagedown: "PageDown", home: "Home", end: "End", " ": "Space", backspace: "Backspace", delete: "Delete", insert: "Insert", "`": "`",
};

function keyName(key: string) {
  if (KEY_NAMES[key]) return KEY_NAMES[key];
  if (/^f\d{1,2}$/.test(key)) return key.toUpperCase();
  return key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1);
}

/** The key caps of one chord, e.g. ["Ctrl", "Alt", "M"] or ["⌘", "⌥", "M"]. */
export function chordKeys(chord: Chord | string, mac = false): string[] {
  if (typeof chord === "string") return [chord];
  const keys: string[] = [];
  if (chord.mod) keys.push(mac ? "⌘" : "Ctrl");
  if (chord.alt) keys.push(mac ? "⌥" : "Alt");
  if (chord.shift) keys.push(mac ? "⇧" : "Shift");
  keys.push(keyName(chord.key ?? ""));
  return keys;
}

export const chordText = (chord: Chord | string, mac = false) => chordKeys(chord, mac).join(mac ? "" : "+");

/** The first chord of a binding as text, for menus and the command center ("" when it is unbound). */
export function shortcutText(id: ShortcutId, mac = false, bindings: readonly ShortcutBinding[] = []) {
  const binding = bindings.find((item) => item.id === id);
  return binding?.chords[0] ? chordText(binding.chords[0], mac) : "";
}
