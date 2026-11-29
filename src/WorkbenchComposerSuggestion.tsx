import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { Locale } from "./types";
import type { ComposerAssistApi, ComposerAssistView, ComposerSuggestion } from "./composerAssistTypes";
import "./workbenchComposerAssist.css";
import { Keycaps } from "./design/Keycaps.tsx";

function selectedDocumentText() {
  const selection = document.getSelection();
  return Boolean(selection && selection.rangeCount > 0 && !selection.isCollapsed);
}

export function useComposerAssistView(api: ComposerAssistApi | undefined, scopeKey: string) {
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
  return api && data?.scope === scopeKey ? data.view : undefined;
}

export function useComposerSuggestion({ suggestion, scopeKey, draft, blocked, onAdopt }: {
  suggestion?: ComposerSuggestion | null;
  scopeKey: string;
  draft: string;
  blocked?: boolean;
  onAdopt: (text: string) => boolean | void;
}) {
  const [selecting, setSelecting] = useState(false);
  const [ime, setIme] = useState(false);
  const composing = useRef(false);
  // A suggestion leaves the composer once it is adopted or dismissed with Escape.
  const [settled, setSettled] = useState<{ scope: string; id: string }>();
  useEffect(() => {
    const update = () => setSelecting(selectedDocumentText());
    update();
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, []);
  useEffect(() => {
    composing.current = false;
    setIme(false);
  }, [scopeKey]);
  const visible = suggestion && !draft && !blocked && !ime && !selecting &&
    (settled?.scope !== scopeKey || settled.id !== suggestion.id) ? suggestion : undefined;
  return {
    visible,
    onCompositionStart() { composing.current = true; setIme(true); },
    onCompositionEnd() { composing.current = false; setIme(false); },
    onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
      if (!visible || !["Tab", "ArrowRight", "Escape"].includes(event.key) || event.defaultPrevented || event.shiftKey || event.ctrlKey ||
          event.altKey || event.metaKey || event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing.current ||
          event.currentTarget.value !== "" || event.currentTarget.selectionStart !== event.currentTarget.selectionEnd || selectedDocumentText()) return false;
      // Escape only hides the ghost; the press is consumed so it never counts toward the double-Escape rewind.
      if (event.key !== "Escape" && onAdopt(visible.text) === false) return false;
      event.preventDefault();
      event.stopPropagation();
      setSettled({ scope: scopeKey, id: visible.id });
      return true;
    },
  };
}

function pixels(value: string) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function WorkbenchComposerSuggestion({ value, locale, anchor }: {
  value?: ComposerSuggestion;
  locale: Locale;
  /** When given, the ghost aligns with the first text line of this sibling field. */
  anchor?: RefObject<HTMLTextAreaElement | null>;
}) {
  const ghost = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const field = anchor?.current;
    const element = ghost.current;
    if (!value || !field || !element) return;
    const place = () => {
      const style = getComputedStyle(field);
      const parent = element.offsetParent instanceof HTMLElement ? element.offsetParent : undefined;
      const start = field.offsetLeft + pixels(style.borderLeftWidth) + pixels(style.paddingLeft);
      const end = parent ? parent.clientWidth - (field.offsetLeft + field.offsetWidth) + pixels(style.borderRightWidth) + pixels(style.paddingRight) : 9;
      element.style.insetBlockStart = `${field.offsetTop + pixels(style.borderTopWidth) + pixels(style.paddingTop)}px`;
      element.style.insetInlineStart = `${start}px`;
      element.style.insetInlineEnd = `${Math.max(0, end)}px`;
      element.style.lineHeight = style.lineHeight;
      element.style.fontSize = style.fontSize;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(field);
    return () => observer.disconnect();
  }, [anchor, value]);
  if (!value) return null;
  const keys = locale === "zh" ? "按 Tab 或右方向键填入输入框，按 Esc 忽略" : "Press Tab or Right Arrow to add this to the draft, or Escape to dismiss it";
  return <span ref={ghost} className={`wb-composer-ghost${anchor ? " wb-composer-ghost-anchored" : ""}`} role="status" aria-label={`${value.text}. ${keys}`}>
    <span>{value.text}</span><Keycaps chord="Tab" hidden />
  </span>;
}
