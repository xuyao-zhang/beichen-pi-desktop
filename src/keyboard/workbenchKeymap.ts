import type { Locale } from "../types.ts";

/**
 * The workbench keymap: one table for the window-level shortcuts the shell dispatches, the keys that
 * work inside the composer, menus and the command center, and the chords that leave the terminal.
 * The window key handler (src/App.tsx), the command center's key hints, the terminal key route
 * (src/terminalKeys.ts) and the Ctrl+/ cheat sheet (ShortcutSheet.tsx) all read it, so a shortcut
 * cannot be listed in one place and bound differently in another.
 */
export type ShortcutId =
  | "command-center" | "shortcuts" | "new-session" | "terminal" | "side-chat" | "permission-mode" | "maximize"
  | "restore-pane" | "toggle-view" | "attention-next" | "mark-all-read" | "stop" | "restore-layout"
  | "turn-previous" | "turn-next" | "pane-next" | "pane-previous" | "undo";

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

interface Copy { zh: string; en: string }

export interface ShortcutBinding {
  id: ShortcutId;
  group: ShortcutGroup;
  chords: Chord[];
  label: Copy;
  /** When the shortcut applies, if not everywhere in the workbench. */
  when?: Copy;
  /** Also handled while the integrated terminal has focus (otherwise the key goes to the shell). */
  leavesTerminal?: boolean;
  /** Keys that are not modifier chords (for example "[" on any layout) are matched by their own rule. */
  match?: (event: ShortcutKey) => boolean;
}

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

export const WORKBENCH_SHORTCUTS: readonly ShortcutBinding[] = [
  { id: "command-center", group: "general", chords: [{ key: "k", mod: true }],
    label: { zh: "打开命令中心", en: "Open the command center" } },
  { id: "shortcuts", group: "general", chords: [{ key: "/", code: "Slash", mod: true }],
    label: { zh: "显示键盘快捷键", en: "Show keyboard shortcuts" } },
  { id: "undo", group: "general", chords: [{ key: "z", code: "KeyZ", mod: true }],
    label: { zh: "撤销刚才的移除", en: "Undo the last removal" },
    when: { zh: "显示“撤销”提示时，焦点不在输入框", en: "While the Undo notice shows, outside text fields" } },
  { id: "new-session", group: "general", chords: [{ key: "n", mod: true }],
    label: { zh: "新会话", en: "New session" }, when: { zh: "没有运行中的回合", en: "No turn running" } },
  { id: "stop", group: "run", chords: [{ key: "escape" }],
    label: { zh: "停止当前回合（保留已完成的工作）", en: "Stop the running turn (work so far is kept)" },
    when: { zh: "运行中，焦点在输入舱", en: "While running, composer focused" } },
  { id: "permission-mode", group: "run", chords: [{ key: "m", mod: true, shift: true }], leavesTerminal: true,
    label: { zh: "选择权限模式", en: "Choose the permission mode" } },
  { id: "side-chat", group: "run", chords: [{ key: ";", code: "Semicolon", mod: true }],
    label: { zh: "打开侧聊", en: "Open side chat" } },
  { id: "terminal", group: "layout", chords: [{ key: "`", code: "Backquote", mod: true }],
    label: { zh: "聚焦终端", en: "Focus the terminal" } },
  { id: "maximize", group: "layout", chords: [{ key: "m", code: "KeyM", mod: true, alt: true }], leavesTerminal: true,
    label: { zh: "最大化或还原当前面板", en: "Maximize or restore the focused pane" } },
  { id: "restore-layout", group: "layout", chords: [{ key: "escape" }],
    label: { zh: "还原最大化的面板", en: "Restore a maximized pane" }, when: { zh: "有面板最大化时", en: "While a pane is maximized" } },
  { id: "restore-pane", group: "layout", chords: [{ key: "t", mod: true, shift: true }], leavesTerminal: true,
    label: { zh: "恢复最近关闭的面板", en: "Reopen the last closed panel" } },
  { id: "toggle-view", group: "layout", chords: [{ key: "l", mod: true, shift: true }], leavesTerminal: true,
    label: { zh: "在编码视图和 Mission Control 之间切换", en: "Switch between Code and Mission Control" } },
  { id: "pane-next", group: "navigation", chords: [{ key: "f6" }], leavesTerminal: true,
    label: { zh: "焦点移到下一个区域", en: "Move focus to the next area" } },
  { id: "pane-previous", group: "navigation", chords: [{ key: "f6", shift: true }], leavesTerminal: true,
    label: { zh: "焦点移到上一个区域", en: "Move focus to the previous area" } },
  { id: "attention-next", group: "navigation", chords: [{ key: "a", code: "KeyA", mod: true, alt: true }],
    label: { zh: "打开下一个需要处理的会话", en: "Open the next session that needs you" } },
  { id: "mark-all-read", group: "navigation", chords: [{ key: "escape", shift: true }],
    label: { zh: "全部标为已读", en: "Mark all sessions read" } },
  { id: "turn-previous", group: "navigation", chords: [{ key: "[" }], match: turnBracket("["),
    label: { zh: "上一个用户回合", en: "Previous user turn" }, when: { zh: "焦点不在输入框", en: "Outside text fields" } },
  { id: "turn-next", group: "navigation", chords: [{ key: "]" }], match: turnBracket("]"),
    label: { zh: "下一个用户回合", en: "Next user turn" }, when: { zh: "焦点不在输入框", en: "Outside text fields" } },
];

export const REFERENCE_SHORTCUTS: readonly ShortcutReference[] = [
  { id: "send", group: "composer", keys: [[{ key: "enter" }]], label: { zh: "发送；运行中则排入引导队列", en: "Send; queue as steering while running" } },
  { id: "newline", group: "composer", keys: [[{ key: "enter", shift: true }]], label: { zh: "换行", en: "New line" } },
  { id: "history", group: "composer", keys: [[{ key: "arrowup" }], [{ key: "arrowdown" }]],
    label: { zh: "上一条 / 下一条已发送的提示", en: "Previous / next sent prompt" }, when: { zh: "输入框为空或正在浏览历史", en: "Empty composer or while browsing history" } },
  { id: "slash", group: "composer", keys: [["/"]], label: { zh: "斜杠命令菜单", en: "Slash command menu" } },
  { id: "mention", group: "composer", keys: [["@"]], label: { zh: "引用文件、符号、分支或会话", en: "Reference a file, symbol, branch or session" } },
  { id: "accept-suggestion", group: "composer", keys: [[{ key: "tab" }]], label: { zh: "采用输入建议", en: "Accept the suggestion" } },
  { id: "rewind", group: "composer", keys: [[{ key: "escape" }, { key: "escape" }]], label: { zh: "打开回退时间轴", en: "Open the Rewind timeline" },
    when: { zh: "输入框为空", en: "Empty composer" } },
  { id: "list-move", group: "lists", keys: [[{ key: "arrowup" }], [{ key: "arrowdown" }]], label: { zh: "在菜单和列表中移动", en: "Move in menus and lists" } },
  { id: "list-page", group: "lists", keys: [[{ key: "pageup" }], [{ key: "pagedown" }], [{ key: "home", mod: true }], [{ key: "end", mod: true }]],
    label: { zh: "翻页 / 跳到首项或末项", en: "Page / jump to the first or last item" } },
  { id: "list-run", group: "lists", keys: [[{ key: "enter" }]], label: { zh: "执行选中项", en: "Run the selected item" } },
  { id: "list-scope", group: "lists", keys: [[{ key: "tab" }], [{ key: "tab", shift: true }]], label: { zh: "切换命令中心范围", en: "Switch the command center scope" },
    when: { zh: "命令中心", en: "Command center" } },
  { id: "list-close", group: "lists", keys: [[{ key: "escape" }]], label: { zh: "关闭菜单或对话框", en: "Close a menu or dialog" } },
];

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = ["general", "run", "layout", "navigation", "composer", "lists"];

const GROUP_LABELS: Record<ShortcutGroup, Copy> = {
  general: { zh: "常用", en: "General" },
  run: { zh: "运行", en: "Run" },
  layout: { zh: "布局", en: "Layout" },
  navigation: { zh: "导航", en: "Navigation" },
  composer: { zh: "输入舱", en: "Composer" },
  lists: { zh: "菜单与命令中心", en: "Menus and the command center" },
};

export const groupLabel = (group: ShortcutGroup, locale: Locale) => GROUP_LABELS[group][locale];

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
export function leavesTerminal(event: ShortcutKey) {
  return WORKBENCH_SHORTCUTS.some((binding) => binding.leavesTerminal && binding.chords.some((chord) => chordMatches(chord, event)));
}

const KEY_NAMES: Record<string, string> = {
  escape: "Esc", enter: "Enter", tab: "Tab", arrowup: "↑", arrowdown: "↓", pageup: "PageUp", pagedown: "PageDown",
  home: "Home", end: "End", f6: "F6", "`": "`",
};

/** The key caps of one chord, e.g. ["Ctrl", "Alt", "M"] or ["⌘", "⌥", "M"]. */
export function chordKeys(chord: Chord | string, mac = false): string[] {
  if (typeof chord === "string") return [chord];
  const keys: string[] = [];
  if (chord.mod) keys.push(mac ? "⌘" : "Ctrl");
  if (chord.alt) keys.push(mac ? "⌥" : "Alt");
  if (chord.shift) keys.push(mac ? "⇧" : "Shift");
  const key = chord.key ?? "";
  keys.push(KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key));
  return keys;
}

export const chordText = (chord: Chord | string, mac = false) => chordKeys(chord, mac).join(mac ? "" : "+");

/** The first chord of a binding as text, for menus and the command center. */
export function shortcutText(id: ShortcutId, mac = false) {
  const binding = WORKBENCH_SHORTCUTS.find((item) => item.id === id);
  return binding ? chordText(binding.chords[0], mac) : "";
}

export interface ShortcutRow {
  id: string;
  group: ShortcutGroup;
  label: string;
  when?: string;
  /** One or more alternatives, each a sequence of chords, each chord a list of key caps. */
  keys: string[][][];
}

/** The cheat sheet rows for a locale and platform, grouped in display order. */
export function shortcutRows(locale: Locale, mac = false): ShortcutRow[] {
  const bindings: ShortcutRow[] = WORKBENCH_SHORTCUTS.map((binding) => ({
    id: binding.id, group: binding.group, label: binding.label[locale], when: binding.when?.[locale],
    keys: binding.chords.map((chord) => [chordKeys(chord, mac)]),
  }));
  const references: ShortcutRow[] = REFERENCE_SHORTCUTS.map((reference) => ({
    id: reference.id, group: reference.group, label: reference.label[locale], when: reference.when?.[locale],
    keys: reference.keys.map((sequence) => sequence.map((chord) => chordKeys(chord, mac))),
  }));
  const all = [...bindings, ...references];
  return SHORTCUT_GROUPS.flatMap((group) => all.filter((row) => row.group === group));
}
