import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type KeyboardEvent, type RefObject, type SetStateAction } from "react";
import type { IndexHit, IndexQuery, IndexSearch } from "../../../electron/indexing/contracts";
import type { MentionRange, WorkbenchMentionDraft } from "../../workbenchMentionState";
import type { WorkbenchMentionController } from "../../WorkbenchMentions";
import type { ComposerAssistApi, ComposerAssistView, ComposerSuggestion, TranscriptQuote } from "../../composerAssistTypes";
import type { SlashCommand } from "../../slashCommands";
import type { WorkbenchSlashController } from "../../WorkbenchSlashMenu";
import type { PluginCommandContribution } from "../../plugins/pluginTypes";
import type { Locale, PiCommandInfo } from "../../types";
import { MAX_TRANSCRIPT_QUOTE_BYTES, MAX_TRANSCRIPT_QUOTES, NO_TRANSCRIPT_QUOTES } from "./appHelpers";

type SlashModule = typeof import("../../slashCommands");

let cachedSlashModule: SlashModule | null = null;
let slashModulePromise: Promise<SlashModule> | null = null;
function loadSlashModule() {
  if (!slashModulePromise) {
    slashModulePromise = import("../../slashCommands").then((mod) => {
      cachedSlashModule = mod;
      return mod;
    });
  }
  return slashModulePromise;
}

/**
 * Lazy slash-command menu controller: keeps slashCommands.ts (6.8 KB) and WorkbenchSlashMenu.tsx (6.3 KB)
 * out of the initial entry bundle until the user types "/" (or after idle warm).
 */
export function useLazySlashMenu({
  draft,
  locale,
  commands,
  pluginRuntime,
  pluginCommands,
  pluginCommandsRef,
  insertPluginCommand,
  actions,
  textareaRef,
  setDraft,
  disabled,
}: {
  draft: string;
  locale: Locale;
  commands: readonly PiCommandInfo[];
  pluginRuntime: typeof import("../../plugins/pluginRuntime") | null;
  pluginCommands: readonly PluginCommandContribution[];
  pluginCommandsRef: RefObject<{ commands: readonly PluginCommandContribution[]; reserved: string[] }>;
  insertPluginCommand: (command: PluginCommandContribution, args?: string) => void;
  actions: {
    new?: () => void;
    fork?: () => void;
    rewind?: () => void;
    compact?: () => void;
    btw?: boolean;
    "grill-me"?: boolean;
    generative_ui?: boolean;
    arena?: () => void;
    plan?: boolean;
    swarm?: boolean;
    "run-workflow"?: boolean;
    mission?: () => void;
    changes?: () => void;
    terminal?: () => void;
    usage?: () => void;
    model?: () => void;
    settings?: () => void;
  };
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  setDraft: (next: string) => void;
  disabled: boolean;
}): WorkbenchSlashController {
  const [mod, setMod] = useState<SlashModule | null>(cachedSlashModule);
  const id = useId().replace(/:/g, "") + "-slash";
  const [focused, setFocused] = useState(false);
  const [composing, setComposing] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ query: string; index: number } | null>(null);

  const wantsSlash = !disabled && /^\s*\//.test(draft);
  useEffect(() => {
    if (mod || !wantsSlash) return;
    let active = true;
    void loadSlashModule().then((loaded) => { if (active) setMod(loaded); }).catch(() => undefined);
    return () => { active = false; };
  }, [mod, wantsSlash]);

  if (dismissed !== null && dismissed !== draft) setDismissed(null);

  const slashCommands = useMemo<SlashCommand[]>(() => {
    if (!mod) return [];
    const list: SlashCommand[] = [
      ...mod.builtinSlashCommands(locale, actions),
      ...mod.piSlashCommands(commands),
    ];
    pluginCommandsRef.current = {
      commands: pluginCommands,
      reserved: list.flatMap((command) => [command.name, ...(command.aliases ?? [])]),
    };
    if (pluginRuntime) {
      list.push(...pluginRuntime.pluginSlashCommands(pluginCommands, (command) => insertPluginCommand(command), pluginCommandsRef.current.reserved));
    }
    return list;
  }, [actions, commands, insertPluginCommand, locale, mod, pluginCommands, pluginCommandsRef, pluginRuntime]);

  const query = mod ? mod.slashQuery(draft) : null;
  const sections = useMemo(() => (mod && query !== null ? mod.slashSections(slashCommands, query) : []), [mod, query, slashCommands]);
  const choices = useMemo(() => (mod ? mod.flattenSlashSections(sections) : []), [mod, sections]);
  const open = Boolean(mod && !disabled && focused && !composing && query !== null && dismissed !== draft);
  const selected = !mod || !choices.length ? -1
    : cursor && cursor.query === query ? Math.min(cursor.index, choices.length - 1)
      : mod.preferredSlashIndex(choices, query ?? "");

  const choose = useCallback((index: number) => {
    const command = choices[index];
    if (!mod || !command || !open) return false;
    const next = mod.slashDraftAfter(command);
    setCursor(null);
    setDismissed(null);
    setDraft(next);
    if (command.mode === "insert") {
      requestAnimationFrame(() => {
        const editor = textareaRef.current;
        if (!editor || editor.value !== next) return;
        editor.focus({ preventScroll: true });
        editor.setSelectionRange(next.length, next.length);
      });
    } else {
      command.run?.();
    }
    return true;
  }, [choices, mod, open, setDraft, textareaRef]);

  const keyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return false;
    const modified = event.ctrlKey || event.altKey || event.metaKey;
    if (event.key === "Escape" && !modified) {
      setDismissed(draft);
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !modified && choices.length) {
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setCursor({ query: query ?? "", index: (selected + delta + choices.length) % choices.length });
    } else if ((event.key === "PageDown" || event.key === "PageUp") && !modified && choices.length) {
      const delta = event.key === "PageDown" ? 6 : -6;
      setCursor({ query: query ?? "", index: Math.max(0, Math.min(choices.length - 1, selected + delta)) });
    } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && !modified) {
      const command = choices[selected];
      if (event.key === "Enter" && command?.mode === "insert" && draft.toLocaleLowerCase() === "/" + command.name.toLocaleLowerCase()) {
        setDismissed(draft);
        return false;
      }
      if (!choose(selected)) return false;
    } else {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }, [choices, choose, draft, open, query, selected]);

  const activeId = open && selected >= 0 ? `${id}-${choices[selected].id}` : undefined;
  const aria = {
    "aria-autocomplete": "list" as const,
    "aria-haspopup": "listbox" as const,
    "aria-expanded": open,
    "aria-controls": open ? id : undefined,
    "aria-activedescendant": activeId,
  };

  return {
    id, open, sections, choices, selected, aria, keyDown, choose,
    hover(index: number) { if (index !== selected) setCursor({ query: query ?? "", index }); },
    focus() { setFocused(true); },
    blur() { setFocused(false); },
    compositionStart() { setComposing(true); },
    compositionEnd() { setComposing(false); },
  };
}

function selectedDocumentText() {
  const selection = document.getSelection();
  return Boolean(selection && selection.rangeCount > 0 && !selection.isCollapsed);
}

/** Lightweight composer assist subscription that only attaches a selectionchange listener while a suggestion exists. */
export function useComposerAssistState({
  api,
  scopeKey,
  draft,
  blocked,
  onAdopt,
}: {
  api?: ComposerAssistApi;
  scopeKey: string;
  draft: string;
  blocked: boolean;
  onAdopt: (text: string) => void;
}) {
  const [data, setData] = useState<{ scope: string; view: ComposerAssistView }>();
  useEffect(() => {
    if (!api) return;
    let active = true;
    let generation = 0;
    function refresh() {
      const next = ++generation;
      void api?.view().then((view) => {
        if (active && next === generation) setData({ scope: scopeKey, view });
      }, () => {
        if (active && next === generation) setData((previous) => previous?.scope === scopeKey ? undefined : previous);
      });
    }
    const unsubscribe = api.onChanged(refresh);
    refresh();
    return () => { active = false; unsubscribe(); };
  }, [api, scopeKey]);

  const view = api && data?.scope === scopeKey ? data.view : undefined;
  const suggestion: ComposerSuggestion | null | undefined = view?.suggestion;

  const [selecting, setSelecting] = useState(false);
  const [ime, setIme] = useState(false);
  const composing = useRef(false);
  const [settled, setSettled] = useState<{ scope: string; id: string }>();

  useEffect(() => {
    if (!suggestion) {
      setSelecting(false);
      return;
    }
    const update = () => setSelecting(selectedDocumentText());
    update();
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, [suggestion]);

  useEffect(() => {
    composing.current = false;
    setIme(false);
  }, [scopeKey]);

  const visible = suggestion && !draft && !blocked && !ime && !selecting &&
    (settled?.scope !== scopeKey || settled.id !== suggestion.id) ? suggestion : undefined;

  return {
    view,
    suggestion: {
      visible,
      onCompositionStart() { composing.current = true; setIme(true); },
      onCompositionEnd() { composing.current = false; setIme(false); },
      onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
        if (!visible || !["Tab", "ArrowRight", "Escape"].includes(event.key) || event.defaultPrevented || event.shiftKey || event.ctrlKey ||
            event.altKey || event.metaKey || event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing.current ||
            event.currentTarget.value !== "" || event.currentTarget.selectionStart !== event.currentTarget.selectionEnd || selectedDocumentText()) return false;
        if (event.key !== "Escape") onAdopt(visible.text);
        event.preventDefault();
        event.stopPropagation();
        setSettled({ scope: scopeKey, id: visible.id });
        return true;
      },
    },
  };
}

export function useTranscriptQuotes({
  indexScope,
  indexScopeRef,
  locale,
  composerRef,
  setToast,
}: {
  indexScope: string;
  indexScopeRef: RefObject<string>;
  locale: Locale;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  setToast: Dispatch<SetStateAction<string | null>>;
}) {
  const [quoteDraft, setQuoteDraft] = useState<{ scope: string; quotes: TranscriptQuote[] }>();
  const quoteDraftRef = useRef<{ scope: string; quotes: TranscriptQuote[] }>(undefined);
  const replaceQuoteDraft = useCallback((next: { scope: string; quotes: TranscriptQuote[] } | undefined) => {
    quoteDraftRef.current = next;
    setQuoteDraft(next);
  }, []);
  const pendingQuotes = quoteDraft?.scope === indexScope ? quoteDraft.quotes : NO_TRANSCRIPT_QUOTES;
  useEffect(() => {
    if (quoteDraftRef.current && quoteDraftRef.current.scope !== indexScope) replaceQuoteDraft(undefined);
  }, [indexScope, replaceQuoteDraft]);

  const addTranscriptQuote = useCallback((quote: TranscriptQuote) => {
    const scope = indexScopeRef.current;
    const current = quoteDraftRef.current?.scope === scope ? quoteDraftRef.current.quotes : [];
    if (current.some((item) => item.entryId === quote.entryId && item.offset === quote.offset && item.text === quote.text)) return true;
    const bytes = [...current, quote].reduce((total, item) => total + new TextEncoder().encode(item.text).length, 0);
    if (current.length >= MAX_TRANSCRIPT_QUOTES || bytes > MAX_TRANSCRIPT_QUOTE_BYTES) {
      setToast(locale === "zh" ? `每条消息最多引用 ${MAX_TRANSCRIPT_QUOTES} 段、共 16 KB 文字。` :
        `Each message can carry up to ${MAX_TRANSCRIPT_QUOTES} quotes and 16 KB of text.`);
      return false;
    }
    replaceQuoteDraft({ scope, quotes: [...current, quote] });
    window.requestAnimationFrame(() => composerRef.current?.focus());
    return true;
  }, [composerRef, indexScopeRef, locale, replaceQuoteDraft, setToast]);

  const removeTranscriptQuote = useCallback((quote: TranscriptQuote) => {
    const draft = quoteDraftRef.current;
    if (!draft) return;
    const quotes = draft.quotes.filter((item) => item !== quote);
    replaceQuoteDraft(quotes.length ? { ...draft, quotes } : undefined);
    composerRef.current?.focus();
  }, [composerRef, replaceQuoteDraft]);

  return { quoteDraftRef, pendingQuotes, replaceQuoteDraft, addTranscriptQuote, removeTranscriptQuote };
}

type MentionStateModule = typeof import("../../workbenchMentionState");
let cachedMentionState: MentionStateModule | null = null;
let mentionStatePromise: Promise<MentionStateModule> | null = null;
function loadMentionState() {
  if (!mentionStatePromise) {
    mentionStatePromise = import("../../workbenchMentionState").then((mod) => {
      cachedMentionState = mod;
      return mod;
    });
  }
  return mentionStatePromise;
}

export function reconcileMentionDraftFast(draft: WorkbenchMentionDraft, nextText: string, scopeKey: string): WorkbenchMentionDraft {
  if (!draft.references.length) return { text: nextText, references: draft.references };
  if (cachedMentionState) return cachedMentionState.reconcileReferences(draft, nextText, scopeKey);
  return { text: nextText, references: draft.references };
}

/** Lazy @-mention controller: keeps WorkbenchMentions.tsx and workbenchMentionState.ts out of initial entry bundle until "@" is typed. */
export function useLazyMentions(options: {
  scopeKey: string;
  draft: WorkbenchMentionDraft;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  search: (input: IndexQuery) => Promise<IndexSearch>;
  onDraftChange: (next: WorkbenchMentionDraft) => void;
  disabled?: boolean;
}): WorkbenchMentionController {
  const [mod, setMod] = useState<MentionStateModule | null>(cachedMentionState);
  const id = useId() + "-workbench-mentions";
  const [active, setActive] = useState<{ key: string; range: MentionRange }>();
  const [result, setResult] = useState<{ key: string; hits: IndexHit[]; selected: number; outcome: "ready" | "failed" }>();
  const editorOptions = useRef(options);
  editorOptions.current = options;
  const modRef = useRef(mod);
  modRef.current = mod;
  const live = useRef<{ key: string; range: MentionRange } | undefined>(undefined);
  const composing = useRef(false);
  const dismissed = useRef<string | undefined>(undefined);
  const edit = useRef<{ text: string; offset: number; scopeKey: string } | undefined>(undefined);
  const request = useRef(0);

  const wantsMentions = !options.disabled && (options.draft.text.includes("@") || options.draft.references.length > 0);
  useEffect(() => {
    if (mod || !wantsMentions) return;
    let mounted = true;
    void loadMentionState().then((loaded) => { if (mounted) setMod(loaded); }).catch(() => undefined);
    return () => { mounted = false; };
  }, [mod, wantsMentions]);

  function clear() {
    live.current = undefined;
    setActive(undefined);
  }

  function capture(editor: HTMLTextAreaElement) {
    const state = editorOptions.current;
    const loaded = modRef.current;
    if (!loaded || state.disabled || composing.current || document.activeElement !== editor) { clear(); return; }
    const draft = editor.value === state.draft.text ? state.draft : loaded.reconcileReferences(state.draft, editor.value, state.scopeKey);
    const range = loaded.locateMention(draft, editor.selectionStart, editor.selectionEnd, state.scopeKey);
    if (!range) { dismissed.current = undefined; clear(); return; }
    const key = loaded.mentionKey(state.scopeKey, range);
    if (dismissed.current === key) { clear(); return; }
    dismissed.current = undefined;
    if (live.current?.key === key) return;
    live.current = { key, range };
    setActive(live.current);
  }

  useLayoutEffect(() => {
    const editor = options.textareaRef.current;
    if (!editor || !mod) return;
    const pending = edit.current;
    if (pending && pending.text === options.draft.text && pending.scopeKey === options.scopeKey) {
      edit.current = undefined;
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(pending.offset, pending.offset);
    } else if (pending && pending.scopeKey !== options.scopeKey) {
      edit.current = undefined;
    }
    capture(editor);
  }, [mod, options.draft.text, options.draft.references, options.scopeKey, options.disabled, options.textareaRef]);

  useEffect(() => {
    const current = active;
    const nonce = ++request.current;
    if (!current || options.disabled) return;
    const timer = setTimeout(() => {
      if (nonce !== request.current || live.current?.key !== current.key) return;
      void editorOptions.current.search({ query: current.range.query, limit: 16 }).then(({ hits }) => {
        if (nonce === request.current && live.current?.key === current.key) {
          setResult({ key: current.key, hits, selected: 0, outcome: "ready" });
        }
      }).catch(() => {
        if (nonce === request.current && live.current?.key === current.key) {
          setResult({ key: current.key, hits: [], selected: 0, outcome: "failed" });
        }
      });
    }, 80);
    return () => { clearTimeout(timer); request.current++; };
  }, [active, options.disabled]);

  const view = active && result?.key === active.key ? result : undefined;

  function choose(index: number) {
    const state = editorOptions.current;
    const loaded = modRef.current;
    const editor = state.textareaRef.current;
    const target = view?.hits[index];
    const available = live.current;
    if (!loaded || !editor || !available || !target || state.disabled || composing.current || view.key !== available.key) return false;
    const draft = editor.value === state.draft.text ? state.draft : loaded.reconcileReferences(state.draft, editor.value, state.scopeKey);
    const range = loaded.locateMention(draft, editor.selectionStart, editor.selectionEnd, state.scopeKey);
    if (!range || loaded.mentionKey(state.scopeKey, range) !== available.key) { capture(editor); return false; }
    const next = loaded.replaceMention(draft, range, target, state.scopeKey, crypto.randomUUID());
    edit.current = { text: next.draft.text, offset: next.caret, scopeKey: state.scopeKey };
    dismissed.current = available.key;
    clear();
    state.onDraftChange(next.draft);
    return true;
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing.current) {
      return ["Enter", "Tab", "Escape", "ArrowDown", "ArrowUp"].includes(event.key);
    }
    if (!live.current || options.disabled) return false;
    if (event.key === "Escape") {
      dismissed.current = live.current.key;
      clear();
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && view?.hits.length) {
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setResult({ ...view, selected: (view.selected + delta + view.hits.length) % view.hits.length });
    } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const selected = view && choose(view.selected);
      if (!selected && event.key !== "Enter") return false;
    } else {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  const open = Boolean(active && !options.disabled);
  const aria = {
    "aria-autocomplete": "list" as const,
    "aria-haspopup": "listbox" as const,
    "aria-expanded": open,
    "aria-controls": open ? id : undefined,
    "aria-activedescendant": open && view?.hits.length ? id + "-" + view.selected : undefined,
  };
  return {
    id, aria, open, result: view, keyDown, choose,
    input(editor: HTMLTextAreaElement) {
      const state = editorOptions.current;
      state.onDraftChange(reconcileMentionDraftFast(state.draft, editor.value, state.scopeKey));
      if (!modRef.current && editor.value.includes("@")) {
        void loadMentionState().then((loaded) => { modRef.current = loaded; setMod(loaded); }).catch(() => undefined);
        return;
      }
      capture(editor);
    },
    select: capture,
    focus: capture,
    blur: clear,
    compositionStart() { composing.current = true; clear(); },
    compositionEnd(editor: HTMLTextAreaElement) {
      composing.current = false;
      queueMicrotask(() => capture(editor));
    },
  };
}
