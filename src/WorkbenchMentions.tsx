import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";
import type { IndexHit, IndexQuery, IndexSearch } from "../electron/indexing/contracts";
import type { Locale } from "./types";
import {
  locateMention, mentionKey, reconcileReferences, replaceMention, verifiedReferences,
  type MentionRange, type WorkbenchMentionDraft, type WorkbenchReference,
} from "./workbenchMentionState";
import "./workbenchMentions.css";

export type { WorkbenchMentionDraft, WorkbenchReference } from "./workbenchMentionState";

interface MentionOptions {
  scopeKey: string;
  draft: WorkbenchMentionDraft;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  search: (input: IndexQuery) => Promise<IndexSearch>;
  onDraftChange: (next: WorkbenchMentionDraft) => void;
  disabled?: boolean;
}

type SearchResult = { key: string; hits: IndexHit[]; selected: number; outcome: "ready" | "failed" };
type Active = { key: string; range: MentionRange };

export function useWorkbenchMentions(options: MentionOptions) {
  const id = useId() + "-workbench-mentions";
  const [active, setActive] = useState<Active>();
  const [result, setResult] = useState<SearchResult>();
  const editorOptions = useRef(options);
  editorOptions.current = options;
  const live = useRef<Active | undefined>(undefined);
  const composing = useRef(false);
  const dismissed = useRef<string | undefined>(undefined);
  const edit = useRef<{ text: string; offset: number; scopeKey: string } | undefined>(undefined);
  const request = useRef(0);

  function clear() {
    live.current = undefined;
    setActive(undefined);
  }

  function capture(editor: HTMLTextAreaElement) {
    const state = editorOptions.current;
    if (state.disabled || composing.current || document.activeElement !== editor) { clear(); return; }
    const draft = editor.value === state.draft.text ? state.draft : reconcileReferences(state.draft, editor.value, state.scopeKey);
    const range = locateMention(draft, editor.selectionStart, editor.selectionEnd, state.scopeKey);
    if (!range) { dismissed.current = undefined; clear(); return; }
    const key = mentionKey(state.scopeKey, range);
    if (dismissed.current === key) { clear(); return; }
    dismissed.current = undefined;
    if (live.current?.key === key) return;
    live.current = { key, range };
    setActive(live.current);
  }

  useLayoutEffect(() => {
    const editor = options.textareaRef.current;
    if (!editor) return;
    const pending = edit.current;
    if (pending && pending.text === options.draft.text && pending.scopeKey === options.scopeKey) {
      edit.current = undefined;
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(pending.offset, pending.offset);
    } else if (pending && pending.scopeKey !== options.scopeKey) {
      edit.current = undefined;
    }
    capture(editor);
  }, [options.draft.text, options.draft.references, options.scopeKey, options.disabled, options.textareaRef]);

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
    const editor = state.textareaRef.current;
    const target = view?.hits[index];
    const available = live.current;
    if (!editor || !available || !target || state.disabled || composing.current || view.key !== available.key) return false;
    const draft = editor.value === state.draft.text ? state.draft : reconcileReferences(state.draft, editor.value, state.scopeKey);
    const range = locateMention(draft, editor.selectionStart, editor.selectionEnd, state.scopeKey);
    if (!range || mentionKey(state.scopeKey, range) !== available.key) { capture(editor); return false; }
    const next = replaceMention(draft, range, target, state.scopeKey, crypto.randomUUID());
    edit.current = { text: next.draft.text, offset: next.caret, scopeKey: state.scopeKey };
    dismissed.current = available.key;
    clear();
    state.onDraftChange(next.draft);
    return true;
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Let the IME handle its keys without running composer-level send, history, or rewind handlers.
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
      state.onDraftChange(reconcileReferences(state.draft, editor.value, state.scopeKey));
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

export type WorkbenchMentionController = ReturnType<typeof useWorkbenchMentions>;
