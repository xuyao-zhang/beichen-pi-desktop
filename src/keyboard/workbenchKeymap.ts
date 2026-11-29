import type { Locale } from "../types.ts";

/**
 * The workbench keymap: one table for the window-level shortcuts the shell dispatches and the chords that leave
 * the terminal. The keys handled by focused controls (composer, menus), the cheat-sheet rows and the editing helpers
 * the Keyboard settings page uses live in keymapTools.ts, which only lazy UI loads (entry bundle budget).
 * The window key handler (src/App.tsx), the command center's key hints, the terminal key route
 * (src/terminalKeys.ts) and the Ctrl+/ cheat sheet (ShortcutSheet.tsx) all read it, so a shortcut
 * cannot be listed in one place and bound differently in another.
 */
export type ShortcutId =
  | "command-center" | "shortcuts" | "new-session" | "terminal" | "side-chat" | "permission-mode" | "maximize"
  | "restore-pane" | "toggle-view" | "attention-next" | "mark-all-read" | "stop" | "restore-layout"
  | "turn-previous" | "turn-next" | "pane-next" | "pane-previous" | "undo" | "settings" | "toggle-sidebar" | "toggle-inspector"
  | "find" | "close-pane" | "session-next" | "session-previous" | "go-to-session" | "changes" | "browser" | "model-menu"
  | "rename-session" | "zoom-in" | "zoom-out" | "zoom-reset";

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

const turnBracket = (bracket: "[" | "]") => (event: ShortcutKey) =>
  event.key === bracket && (!(event.ctrlKey || event.metaKey || event.altKey) || Boolean(event.altGraph));

/**
 * Esc precedence (first that applies wins): an open popup or menu closes (it consumes the key before the window
 * sees it); the shortcut recorder cancels; a maximized pane is restored; the running turn stops, only while the
 * composer has focus and no popup is open. The two Esc bindings lead the table so that order holds.
 */
export const WORKBENCH_SHORTCUTS: readonly ShortcutBinding[] = [
  { id: "restore-layout", group: "layout", chords: [{ key: "escape" }] },
  { id: "stop", group: "run", chords: [{ key: "escape" }] },
  { id: "command-center", group: "general", chords: [{ key: "k", mod: true }] },
  { id: "shortcuts", group: "general", chords: [{ key: "/", code: "Slash", mod: true }] },
  { id: "undo", group: "general", chords: [{ key: "z", code: "KeyZ", mod: true }] },
  { id: "settings", group: "general", chords: [{ key: ",", code: "Comma", mod: true }] },
  { id: "new-session", group: "general", chords: [{ key: "n", mod: true }] },
  { id: "zoom-in", group: "general", chords: [{ key: "=", code: "Equal", mod: true }, { key: "+", code: "NumpadAdd", mod: true }] },
  { id: "zoom-out", group: "general", chords: [{ key: "-", code: "Minus", mod: true }, { key: "-", code: "NumpadSubtract", mod: true }] },
  { id: "zoom-reset", group: "general", chords: [{ key: "0", code: "Digit0", mod: true }] },
  { id: "permission-mode", group: "run", chords: [{ key: "m", mod: true, shift: true }], leavesTerminal: true },
  { id: "side-chat", group: "run", chords: [{ key: ";", code: "Semicolon", mod: true }] },
  { id: "model-menu", group: "run", chords: [{ key: "i", code: "KeyI", mod: true, shift: true }] },
  { id: "terminal", group: "layout", chords: [{ key: "`", code: "Backquote", mod: true }] },
  { id: "toggle-sidebar", group: "layout", chords: [{ key: "b", code: "KeyB", mod: true }] },
  { id: "toggle-inspector", group: "layout", chords: [{ key: "b", code: "KeyB", mod: true, alt: true }] },
  { id: "changes", group: "layout", chords: [{ key: "d", code: "KeyD", mod: true, shift: true }] },
  { id: "browser", group: "layout", chords: [{ key: "b", code: "KeyB", mod: true, shift: true }] },
  { id: "close-pane", group: "layout", chords: [{ key: "w", code: "KeyW", mod: true }] },
  { id: "maximize", group: "layout", chords: [{ key: "m", code: "KeyM", mod: true, alt: true }], leavesTerminal: true },
  { id: "restore-pane", group: "layout", chords: [{ key: "t", mod: true, shift: true }], leavesTerminal: true },
  { id: "toggle-view", group: "layout", chords: [{ key: "l", mod: true, shift: true }], leavesTerminal: true },
  { id: "pane-next", group: "navigation", chords: [{ key: "f6" }], leavesTerminal: true },
  { id: "pane-previous", group: "navigation", chords: [{ key: "f6", shift: true }], leavesTerminal: true },
  { id: "find", group: "navigation", chords: [{ key: "f", code: "KeyF", mod: true }] },
  { id: "session-next", group: "navigation", chords: [{ key: "tab", mod: true }] },
  { id: "session-previous", group: "navigation", chords: [{ key: "tab", mod: true, shift: true }] },
  { id: "go-to-session", group: "navigation", fixed: true,
    chords: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => ({ key: String(digit), code: `Digit${digit}`, mod: true })) },
  { id: "rename-session", group: "navigation", chords: [{ key: "f2" }] },
  { id: "attention-next", group: "navigation", chords: [{ key: "a", code: "KeyA", mod: true, alt: true }] },
  { id: "mark-all-read", group: "navigation", chords: [{ key: "escape", shift: true }] },
  { id: "turn-previous", group: "navigation", chords: [{ key: "[" }], match: turnBracket("[") },
  { id: "turn-next", group: "navigation", chords: [{ key: "]" }], match: turnBracket("]") },
];


export function chordMatches(chord: Chord, event: ShortcutKey) {
  const mod = event.ctrlKey || event.metaKey;
  if (Boolean(chord.mod) !== mod || Boolean(chord.shift) !== event.shiftKey || Boolean(chord.alt) !== event.altKey) return false;
  // AltGr types characters on many Windows layouts; it is never a Ctrl+Alt shortcut.
  if (chord.alt && chord.mod && event.altGraph) return false;
  if (chord.code && event.code === chord.code) return true;
  return chord.key !== undefined && event.key.toLowerCase() === chord.key;
}

/** Every binding this key event matches, in table order (the shell runs the first that applies). */
export function matchShortcuts(event: ShortcutKey, bindings: readonly ShortcutBinding[] = WORKBENCH_SHORTCUTS): ShortcutId[] {
  if (event.type !== "keydown") return [];
  return bindings.filter((binding) => binding.match ? binding.match(event) : binding.chords.some((chord) => chordMatches(chord, event)))
    .map((binding) => binding.id);
}

/** True for a key the workbench takes back from the integrated terminal. */
export function leavesTerminal(event: ShortcutKey, bindings: readonly ShortcutBinding[] = WORKBENCH_SHORTCUTS) {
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
export function shortcutText(id: ShortcutId, mac = false, bindings: readonly ShortcutBinding[] = WORKBENCH_SHORTCUTS) {
  const binding = bindings.find((item) => item.id === id);
  return binding?.chords[0] ? chordText(binding.chords[0], mac) : "";
}

// ---- Overrides: keyboard.overrides maps a shortcut id to a recorded chord, or null to unbind it. ----

export type ShortcutOverrides = Readonly<Record<string, Chord | null>>;

/** A stored override as a chord (a recorded chord object), or null when it is not one. */
export function normalizeChord(value: unknown): Chord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const key = typeof input.key === "string" && input.key.length <= 24 ? input.key.toLowerCase() : undefined;
  const code = typeof input.code === "string" && /^[A-Za-z0-9]{1,24}$/.test(input.code) ? input.code : undefined;
  if (!key && !code) return null;
  const chord: Chord = {};
  if (key) chord.key = key;
  if (code) chord.code = code;
  if (input.mod === true) chord.mod = true;
  if (input.shift === true) chord.shift = true;
  if (input.alt === true) chord.alt = true;
  return chord;
}

/**
 * Keys that can never be rebound or taken: Esc and Enter (stop, confirm, close), F6 (moving between areas), the
 * text-editing keys every field needs (Ctrl+C/V/X/Z/Y/A, Ctrl+Shift+Z) and Alt+F4.
 */
export function isProtectedChord(chord: Chord) {
  const key = chord.key ?? "";
  if (key === "escape" || key === "enter" || key === "f6") return true;
  if (chord.mod && !chord.alt && !chord.shift && ["c", "v", "x", "z", "a", "y"].includes(key)) return true;
  if (chord.mod && chord.shift && !chord.alt && key === "z") return true;
  return chord.alt && !chord.mod && (key === "f4" || key === "tab");
}

/** A shortcut whose chords are protected (Stop, pane cycling, Undo) or a fixed family (Ctrl+1–9) keeps its keys. */
export function isFixedShortcut(id: string) {
  const binding = WORKBENCH_SHORTCUTS.find((item) => item.id === id);
  return Boolean(binding && (binding.fixed || binding.chords.some(isProtectedChord)));
}

/**
 * The keymap in effect: each override replaces the binding's chords with the recorded chord, and null unbinds it
 * (a custom match rule goes with the default chord). Unknown ids, fixed shortcuts, protected chords and values that
 * are not chords are ignored, so a damaged or hostile record can never take Esc, Enter or the editing keys.
 */
export function effectiveShortcuts(overrides: ShortcutOverrides = {}): ShortcutBinding[] {
  return WORKBENCH_SHORTCUTS.map((binding) => {
    if (!Object.hasOwn(overrides, binding.id) || isFixedShortcut(binding.id)) return binding;
    const value = overrides[binding.id];
    if (value === null) return { ...binding, chords: [], match: undefined };
    const chord = normalizeChord(value);
    return chord && !isProtectedChord(chord) ? { ...binding, chords: [chord], match: undefined } : binding;
  });
}
