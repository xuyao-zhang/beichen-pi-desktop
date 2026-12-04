import {
  type Chord, type ShortcutBinding, type ShortcutId, type ShortcutKey,
} from "./workbenchKeymap.ts";

export { runContextShortcut } from "./shortcutActions.ts";

/**
 * Bilingual search synonyms for window shortcuts so Settings search and Settings › Keyboard match
 * both unified terms (`检视器`, `侧边问答`) and common aliases (`检查器`, `侧聊`, `btw`, `inspector`).
 */
export const SHORTCUT_SEARCH_SYNONYMS: Readonly<Partial<Record<ShortcutId, string>>> = {
  "command-center": "command palette 命令中心 命令面板",
  "shortcuts": "keyboard shortcuts keybindings hotkeys 键盘 快捷键 热键",
  "settings": "settings preferences 设置 偏好",
  "side-chat": "side chat btw 侧边问答 侧聊 旁聊",
  "toggle-inspector": "inspector panel 检视器 检查器 面板",
  "close-pane": "inspector panel close 检视器 检查器 关闭面板",
  "changes": "diff changes review 改动 差异 审查",
  "terminal": "terminal shell powershell 终端 命令行",
  "find": "find search conversation 查找 搜索 对话",
  "compute-hud": "compute hud gpu vram local radar airgap 本地算力 显存 显卡 雷达 离线",
  "context-xray": "context xray kv cache token masking 上下文 透视 缓存 遮罩",
  "arena": "arena compare models side by side 双模型 对比 舞台",
};

/** Normalizes zh UI copy to the unified workbench glossary (`检视器`, `侧边问答`). */
export function unifyZhGlossary(text: string): string {
  return text.replaceAll("检查器", "检视器").replaceAll("侧聊", "侧边问答");
}

/**
 * The window shortcut table and the override layer (keyboard.overrides). Loaded lazily by useEffectiveShortcuts and
 * statically by the lazy UI that edits or lists shortcuts, so the first frame does not carry it.
 */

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
  { id: "zoom-in", group: "general", chords: [{ key: "=", code: "Equal", mod: true }, { key: "+", code: "Equal", mod: true, shift: true }, { key: "+", code: "NumpadAdd", mod: true }] },
  { id: "zoom-out", group: "general", chords: [{ key: "-", code: "Minus", mod: true }, { key: "-", code: "NumpadSubtract", mod: true }] },
  { id: "zoom-reset", group: "general", chords: [{ key: "0", code: "Digit0", mod: true }] },
  { id: "permission-mode", group: "run", chords: [{ key: "m", mod: true, shift: true }], leavesTerminal: true },
  { id: "side-chat", group: "run", chords: [{ key: ";", code: "Semicolon", mod: true }] },
  { id: "model-menu", group: "run", chords: [{ key: "i", code: "KeyI", mod: true, shift: true }] },
  { id: "compute-hud", group: "run", chords: [{ key: "g", code: "KeyG", mod: true, shift: true }] },
  { id: "context-xray", group: "run", chords: [{ key: "x", code: "KeyX", mod: true, shift: true }] },
  { id: "arena", group: "run", chords: [{ key: "a", code: "KeyA", mod: true, shift: true }] },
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
  // A chord recorded with only a code (a hand-edited or synced profile) is judged by the key that code types.
  const named = codeKey(chord.code);
  return [chord.key ?? "", named].some((key) => isProtectedKey(chord, key));
}

function codeKey(code: string | undefined) {
  if (!code) return "";
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1].toLowerCase();
  return ({ Escape: "escape", Enter: "enter", NumpadEnter: "enter", F6: "f6", F4: "f4", Tab: "tab" } as Record<string, string>)[code] ?? "";
}

function isProtectedKey(chord: Chord, key: string) {
  if (key === "escape" || key === "enter" || key === "f6") return true;
  if (chord.mod && !chord.alt && !chord.shift && ["c", "v", "x", "z", "a", "y"].includes(key)) return true;
  if (chord.mod && chord.shift && !chord.alt && key === "z") return true;
  return Boolean(chord.alt && !chord.mod && (key === "f4" || key === "tab"));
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
