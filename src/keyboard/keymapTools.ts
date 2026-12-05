import type { Locale } from "../types.ts";
import { isProtectedChord, WORKBENCH_SHORTCUTS } from "./keymapTable.ts";
import {
  chordKeys, chordText, type Chord, type ShortcutBinding, type ShortcutGroup, type ShortcutId,
  type ShortcutKey, type ShortcutReference,
} from "./workbenchKeymap.ts";

/**
 * Keymap tools for lazy UI (the Ctrl+/ cheat sheet, Settings › Keyboard, the plugin manager): the keys focused
 * controls handle, chord parsing and recording, conflict detection, the recorder's refusals and the cheat-sheet rows.
 */

type Copy = { zh: string; en: string };

/** What each window shortcut does and when it applies, in both languages (the cheat sheet, Settings, search). */
export const SHORTCUT_COPY: Readonly<Record<ShortcutId, { label: Copy; when?: Copy }>> = {
  "restore-layout": { label: { zh: "还原最大化的面板", en: "Restore a maximized pane" }, when: { zh: "有面板最大化时", en: "While a pane is maximized" } },
  "stop": { label: { zh: "停止当前回合（保留已完成的工作）", en: "Stop the running turn (work so far is kept)" }, when: { zh: "运行中，焦点在输入框且没有打开的菜单", en: "While running, composer focused, no menu open" } },
  "command-center": { label: { zh: "打开命令中心", en: "Open the command center" } },
  "shortcuts": { label: { zh: "显示键盘快捷键", en: "Show keyboard shortcuts" } },
  "undo": { label: { zh: "撤销刚才的移除", en: "Undo the last removal" }, when: { zh: "显示“撤销”提示时，焦点不在输入框", en: "While the Undo notice shows, outside text fields" } },
  "settings": { label: { zh: "打开设置", en: "Open settings" } },
  "new-session": { label: { zh: "新会话", en: "New session" }, when: { zh: "没有运行中的回合", en: "No turn running" } },
  "zoom-in": { label: { zh: "放大", en: "Zoom in" } },
  "zoom-out": { label: { zh: "缩小", en: "Zoom out" } },
  "zoom-reset": { label: { zh: "恢复实际大小", en: "Reset zoom" } },
  "permission-mode": { label: { zh: "选择权限模式", en: "Choose the permission mode" } },
  "side-chat": { label: { zh: "打开侧边问答", en: "Open side chat" } },
  "model-menu": { label: { zh: "选择模型和思考强度", en: "Choose the model and effort" } },
  "compute-hud": { label: { zh: "打开本地算力面板", en: "Open local compute HUD" } },
  "context-xray": { label: { zh: "打开上下文透视", en: "Open context X-Ray" } },
  "arena": { label: { zh: "打开双模型对比舞台", en: "Open multi-model arena" } },
  "terminal": { label: { zh: "聚焦终端", en: "Focus the terminal" } },
  "toggle-sidebar": { label: { zh: "显示或隐藏侧边栏", en: "Show or hide the sidebar" } },
  "toggle-inspector": { label: { zh: "显示或隐藏检视器", en: "Show or hide the inspector" } },
  "changes": { label: { zh: "打开改动", en: "Open changes" } },
  "browser": { label: { zh: "打开浏览器", en: "Open the browser" } },
  "close-pane": { label: { zh: "关闭当前检视器面板", en: "Close the focused inspector panel" }, when: { zh: "焦点在检视器中", en: "Inspector focused" } },
  "maximize": { label: { zh: "最大化或还原当前面板", en: "Maximize or restore the focused pane" } },
  "restore-pane": { label: { zh: "恢复最近关闭的面板", en: "Reopen the last closed panel" } },
  "toggle-view": { label: { zh: "在编码视图和智能体之间切换", en: "Switch between Code and Agents" } },
  "pane-next": { label: { zh: "焦点移到下一个区域", en: "Move focus to the next area" } },
  "pane-previous": { label: { zh: "焦点移到上一个区域", en: "Move focus to the previous area" } },
  "find": { label: { zh: "在对话中查找", en: "Find in the conversation" } },
  "session-next": { label: { zh: "下一个会话", en: "Next session" } },
  "session-previous": { label: { zh: "上一个会话", en: "Previous session" } },
  "go-to-session": { label: { zh: "打开侧边栏中的第 1–9 个会话", en: "Open session 1–9 in the sidebar" } },
  "rename-session": { label: { zh: "重命名当前会话", en: "Rename the current session" } },
  "attention-next": { label: { zh: "打开下一个需要处理的会话", en: "Open the next session that needs you" } },
  "mark-all-read": { label: { zh: "全部标为已读", en: "Mark all sessions read" } },
  "turn-previous": { label: { zh: "上一个用户回合", en: "Previous user turn" }, when: { zh: "焦点不在输入框", en: "Outside text fields" } },
  "turn-next": { label: { zh: "下一个用户回合", en: "Next user turn" }, when: { zh: "焦点不在输入框", en: "Outside text fields" } },
};

export const shortcutLabel = (id: ShortcutId, locale: Locale) => SHORTCUT_COPY[id]?.label[locale] ?? id;
export const shortcutWhen = (id: ShortcutId, locale: Locale) => SHORTCUT_COPY[id]?.when?.[locale];

const formatOf = (chord: Chord) => chordText(chord, false);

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

const KEY_ALIASES: Record<string, string> = {
  esc: "escape", escape: "escape", enter: "enter", return: "enter", tab: "tab", space: " ", spacebar: " ", up: "arrowup", "↑": "arrowup",
  down: "arrowdown", "↓": "arrowdown", left: "arrowleft", "←": "arrowleft", right: "arrowright", "→": "arrowright", pageup: "pageup",
  pagedown: "pagedown", home: "home", end: "end", backspace: "backspace", delete: "delete", del: "delete", insert: "insert", ins: "insert",
  arrowup: "arrowup", arrowdown: "arrowdown", arrowleft: "arrowleft", arrowright: "arrowright", plus: "+",
};

/** `KeyboardEvent.code` for keys whose character depends on the layout, so a remapped chord works on any layout. */
const PUNCTUATION_CODES: Record<string, string> = {
  ",": "Comma", ".": "Period", "/": "Slash", ";": "Semicolon", "'": "Quote", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash",
  "-": "Minus", "=": "Equal", "`": "Backquote",
};

export function codeFor(key: string) {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return PUNCTUATION_CODES[key];
}

const MODIFIER_TOKENS = {
  mod: ["ctrl", "control", "cmd", "command", "meta", "mod", "⌘"],
  shift: ["shift", "⇧"],
  alt: ["alt", "option", "opt", "⌥"],
} as const;

/** A chord from its text ("Ctrl+Shift+K", "Alt+F4", "Ctrl+,", "Shift+Esc"), or null when it is not a valid chord. */
export function parseChordText(text: string): Chord | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 40) return null;
  // "Ctrl++" names the plus key; every other "+" separates tokens.
  const tokens = trimmed === "+" ? ["+"] : trimmed.endsWith("++") ? [...trimmed.slice(0, -2).split("+"), "+"] : trimmed.split("+");
  const chord: Chord = {};
  let key: string | undefined;
  for (const raw of tokens) {
    const token = raw.trim().toLowerCase();
    if (!token) return null;
    const modifier = (Object.keys(MODIFIER_TOKENS) as (keyof typeof MODIFIER_TOKENS)[])
      .find((name) => (MODIFIER_TOKENS[name] as readonly string[]).includes(token));
    if (modifier) {
      if (chord[modifier]) return null;
      chord[modifier] = true;
      continue;
    }
    if (key !== undefined) return null;
    const named = KEY_ALIASES[token] ?? (/^f([1-9]|1[0-9]|2[0-4])$/.test(token) ? token : [...token].length === 1 ? token : undefined);
    if (!named) return null;
    key = named;
  }
  if (key === undefined) return null;
  chord.key = key;
  const code = codeFor(key);
  if (code) chord.code = code;
  return chord;
}

const LONE_KEYS = new Set(["control", "shift", "alt", "meta", "os", "altgraph", "dead", "unidentified", "process", "capslock", "fn", "hyper", "super"]);

/** The chord a key event would record, or null for a lone modifier, a dead key or an IME composition key. */
export function chordFromEvent(event: Pick<ShortcutKey, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): Chord | null {
  const key = event.key.toLowerCase();
  if (!key || LONE_KEYS.has(key)) return null;
  // A Latin letter is recorded as typed (AZERTY's "z" on KeyW is "z"), because the matcher trusts a Latin `key`.
  // With Shift (or a layout's own symbols) a digit or punctuation key changes character, so those record the physical key.
  const code = event.code ?? "";
  const typedLetter = /^[a-z]$/.test(key);
  const physical = typedLetter ? undefined
    : /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase()
    : /^Digit[0-9]$/.test(code) ? code.slice(5)
    : Object.entries(PUNCTUATION_CODES).find(([, value]) => value === code)?.[0];
  const chord: Chord = { key: physical ?? key };
  const chordCode = codeFor(chord.key!);
  if (chordCode) chord.code = chordCode;
  if (event.ctrlKey || event.metaKey) chord.mod = true;
  if (event.shiftKey) chord.shift = true;
  if (event.altKey) chord.alt = true;
  return chord;
}

/** Canonical text of a chord, the form stored in keyboard.overrides. */
export const formatChord = formatOf;

export function sameChord(one: Chord, two: Chord) {
  return Boolean(one.mod) === Boolean(two.mod) && Boolean(one.shift) === Boolean(two.shift) && Boolean(one.alt) === Boolean(two.alt)
    && (one.key === two.key || (one.code !== undefined && one.code === two.code));
}


/** Whether a plugin may bind its own command to `chord`: never a protected chord, a host default or a person's override. */
export function allowedPluginChord(chord: Chord, bindings: readonly ShortcutBinding[]) {
  if (isProtectedChord(chord)) return false;
  return !bindings.some((binding) => binding.chords.some((other) => sameChord(other, chord)))
    && !WORKBENCH_SHORTCUTS.some((binding) => binding.chords.some((other) => sameChord(other, chord)));
}

export interface ShortcutConflict {
  /** Canonical chord text. */
  chord: string;
  /** Window shortcuts bound to it. */
  ids: ShortcutId[];
  /** Keys a focused control handles (composer, lists) that use the same chord. */
  references: string[];
}

/** Escape is shared on purpose: Stop runs while a turn runs, otherwise it restores a maximized pane. */
const SHARED_CHORDS: ReadonlyArray<readonly string[]> = [["stop", "restore-layout"]];
const shared = (ids: readonly string[]) => SHARED_CHORDS.some((group) => ids.every((id) => group.includes(id)));

function referenceChords() {
  return REFERENCE_SHORTCUTS.flatMap((reference) => reference.keys
    .filter((sequence) => sequence.length === 1 && typeof sequence[0] !== "string")
    .map((sequence) => ({ id: reference.id, chord: sequence[0] as Chord })));
}

function defaultHas(id: string, chord: Chord) {
  return WORKBENCH_SHORTCUTS.find((binding) => binding.id === id)?.chords.some((other) => sameChord(other, chord)) ?? false;
}

/** What else would use `chord` if the shortcut `id` took it: other window shortcuts and keys of focused controls. */
export function conflictsFor(id: string, chord: Chord, bindings: readonly ShortcutBinding[]) {
  const ids = bindings.filter((binding) => binding.id !== id && binding.chords.some((other) => sameChord(other, chord)))
    .map((binding) => binding.id).filter((other) => !shared([other, id]));
  const references = defaultHas(id, chord) ? []
    : [...new Set(referenceChords().filter((entry) => sameChord(entry.chord, chord)).map((entry) => entry.id))];
  return { ids, references };
}

/**
 * Every chord bound twice, or remapped onto a key a focused control handles. The shipped defaults that share a
 * control's key on purpose (Esc stops a run from the composer) are not conflicts.
 */
export function findShortcutConflicts(bindings: readonly ShortcutBinding[]): ShortcutConflict[] {
  const byChord = new Map<string, { chord: Chord; ids: ShortcutId[] }>();
  for (const binding of bindings) {
    for (const chord of binding.chords) {
      const text = formatChord(chord);
      const entry = byChord.get(text) ?? { chord, ids: [] };
      if (!entry.ids.includes(binding.id)) entry.ids.push(binding.id);
      byChord.set(text, entry);
    }
  }
  const references = referenceChords();
  const conflicts: ShortcutConflict[] = [];
  for (const [text, { chord, ids }] of byChord) {
    const remapped = ids.filter((id) => !defaultHas(id, chord));
    const hits = remapped.length ? [...new Set(references.filter((entry) => sameChord(entry.chord, chord)).map((entry) => entry.id))] : [];
    if ((ids.length > 1 && !shared(ids)) || hits.length) conflicts.push({ chord: text, ids, references: hits });
  }
  return conflicts;
}

export type ReservedReason = "protected" | "plain";

/**
 * Chords the recorder refuses: protected keys (isProtectedChord), and plain keys that would stop typing — a chord
 * needs Ctrl, ⌘ or Alt unless it is a function key.
 */
export function reservedChord(chord: Chord): ReservedReason | null {
  if (isProtectedChord(chord)) return "protected";
  if (!chord.mod && !chord.alt && !/^f\d{1,2}$/.test(chord.key ?? "")) return "plain";
  return null;
}

export interface ShortcutRow {
  id: string;
  group: ShortcutGroup;
  label: string;
  when?: string;
  /** One or more alternatives, each a sequence of chords, each chord a list of key caps. */
  keys: string[][][];
}

export type SendKey = "enter" | "mod-enter";

export interface ShortcutRowOptions {
  /** The effective keymap (effectiveShortcuts); unbound shortcuts are left out. */
  bindings?: readonly ShortcutBinding[];
  /** general.sendKey: with "mod-enter" the composer sends on Ctrl/⌘+Enter and Enter adds a line. */
  sendKey?: SendKey;
}

/** The composer's send and new-line keys for the chosen send key. */
export function composerKeyReferences(sendKey: SendKey = "enter"): { send: Chord[][]; newline: Chord[][] } {
  return sendKey === "mod-enter"
    ? { send: [[{ key: "enter", mod: true }]], newline: [[{ key: "enter" }], [{ key: "enter", shift: true }]] }
    : { send: [[{ key: "enter" }]], newline: [[{ key: "enter", shift: true }]] };
}

/** The cheat sheet rows for a locale and platform, grouped in display order. */
export function shortcutRows(locale: Locale, mac = false, options: ShortcutRowOptions = {}): ShortcutRow[] {
  const composerKeys = composerKeyReferences(options.sendKey);
  const bindings: ShortcutRow[] = (options.bindings ?? WORKBENCH_SHORTCUTS).filter((binding) => binding.chords.length).map((binding) => ({
    id: binding.id, group: binding.group, label: shortcutLabel(binding.id, locale), when: shortcutWhen(binding.id, locale),
    keys: binding.chords.map((chord) => [chordKeys(chord, mac)]),
  }));
  const references: ShortcutRow[] = REFERENCE_SHORTCUTS.map((reference) => {
    const keys = reference.id === "send" ? composerKeys.send : reference.id === "newline" ? composerKeys.newline : reference.keys;
    return {
      id: reference.id, group: reference.group, label: reference.label[locale], when: reference.when?.[locale],
      keys: keys.map((sequence) => sequence.map((chord) => chordKeys(chord, mac))),
    };
  });
  const all = [...bindings, ...references];
  return SHORTCUT_GROUPS.flatMap((group) => all.filter((row) => row.group === group));
}

