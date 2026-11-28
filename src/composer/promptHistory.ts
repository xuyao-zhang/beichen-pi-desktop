/**
 * Prompt history for the composer: Up in an empty composer recalls the previous prompt sent in this
 * workspace, Up/Down keep walking while a recalled prompt is unchanged, and Down past the newest entry
 * returns to the empty draft. Prompts are kept per workspace in localStorage (the newest 200). Nothing
 * happens while an input method is composing, with a modifier held, or once the recalled text is edited.
 */
export const PROMPT_HISTORY_LIMIT = 200;
const STORAGE_PREFIX = "beichen-prompt-history-v1:";

export interface HistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function storage(): HistoryStorage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export const promptHistoryKey = (scope: string) => STORAGE_PREFIX + scope;

export function loadPromptHistory(scope: string, store: HistoryStorage | undefined = storage()): string[] {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(promptHistoryKey(scope)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(-PROMPT_HISTORY_LIMIT) : [];
  } catch {
    return [];
  }
}

/** Appends a sent prompt (newest last); a repeat of the newest entry is not stored twice. */
export function appendPrompt(entries: readonly string[], text: string): string[] {
  const value = text.trim() ? text : "";
  if (!value || entries.at(-1) === value) return [...entries];
  return [...entries, value].slice(-PROMPT_HISTORY_LIMIT);
}

export function savePromptHistory(scope: string, entries: readonly string[], store: HistoryStorage | undefined = storage()) {
  try {
    store?.setItem(promptHistoryKey(scope), JSON.stringify(entries.slice(-PROMPT_HISTORY_LIMIT)));
  } catch {
    // A full or blocked store only loses the history, never the prompt.
  }
}

/** Where the composer is browsing: `index` counts from the newest entry (0 = newest). */
export interface HistoryBrowse { index: number; text: string }

export interface HistoryKey {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
  keyCode: number;
}

export interface HistoryField { value: string; selectionStart: number; selectionEnd: number }

/**
 * The next history step for a key in the composer, or undefined when the key belongs to the text.
 * Up recalls from an empty composer, or while a recalled prompt is unchanged and the caret is on its
 * first line; Down moves newer while the caret is on the last line, and past the newest entry clears.
 */
export function historyStep(event: HistoryKey, field: HistoryField, entries: readonly string[], browsing: HistoryBrowse | null):
  { browsing: HistoryBrowse | null; text: string } | undefined {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return undefined;
  if (event.isComposing || event.keyCode === 229 || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return undefined;
  if (field.selectionStart !== field.selectionEnd) return undefined;
  const active = browsing && field.value === browsing.text ? browsing : null;
  if (!active && field.value !== "") return undefined;
  const beforeCaret = field.value.slice(0, field.selectionStart);
  const afterCaret = field.value.slice(field.selectionEnd);
  if (event.key === "ArrowUp") {
    if (active && beforeCaret.includes("\n")) return undefined;
    const index = active ? active.index + 1 : 0;
    if (index >= entries.length) return active ? { browsing: active, text: active.text } : undefined;
    const text = entries[entries.length - 1 - index];
    return { browsing: { index, text }, text };
  }
  if (!active || afterCaret.includes("\n")) return undefined;
  if (active.index === 0) return { browsing: null, text: "" };
  const index = active.index - 1;
  const text = entries[entries.length - 1 - index];
  return { browsing: { index, text }, text };
}
