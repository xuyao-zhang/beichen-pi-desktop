import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Locale } from "./types";
import type { ComposerAssistApi, ComposerAssistView, ComposerSuggestion } from "./composerAssistTypes";
import "./workbenchComposerAssist.css";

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
  const [adopted, setAdopted] = useState<{ scope: string; id: string }>();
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
    (adopted?.scope !== scopeKey || adopted.id !== suggestion.id) ? suggestion : undefined;
  return {
    visible,
    onCompositionStart() { composing.current = true; setIme(true); },
    onCompositionEnd() { composing.current = false; setIme(false); },
    onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
      if (!visible || !["Tab", "ArrowRight"].includes(event.key) || event.defaultPrevented || event.shiftKey || event.ctrlKey ||
          event.altKey || event.metaKey || event.repeat || event.nativeEvent.isComposing || composing.current ||
          event.currentTarget.value !== "" || event.currentTarget.selectionStart !== event.currentTarget.selectionEnd || selectedDocumentText()) return false;
      if (onAdopt(visible.text) === false) return false;
      event.preventDefault();
      event.stopPropagation();
      setAdopted({ scope: scopeKey, id: visible.id });
      return true;
    },
  };
}

export function WorkbenchComposerSuggestion({ value, locale }: { value?: ComposerSuggestion; locale: Locale }) {
  if (!value) return null;
  const keys = locale === "zh" ? "按 Tab 或右方向键填入输入框" : "Press Tab or Right Arrow to add this to the draft";
  return <span className="wb-composer-ghost" role="status" aria-label={`${value.text}. ${keys}`}>
    <span>{value.text}</span><kbd aria-hidden="true">Tab</kbd>
  </span>;
}
