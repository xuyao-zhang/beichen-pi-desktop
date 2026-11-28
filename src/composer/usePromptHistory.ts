import { useCallback, useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { appendPrompt, historyStep, loadPromptHistory, savePromptHistory, type HistoryBrowse } from "./promptHistory.ts";

/**
 * Up / Down prompt history for one workspace's composer (see promptHistory.ts for the rules).
 * `record` stores a sent prompt; `keyDown` handles the arrow keys and returns true when it used one.
 */
export function usePromptHistory(scope: string, setDraft: (text: string) => void) {
  const entries = useRef<string[]>([]);
  const browsing = useRef<HistoryBrowse | null>(null);
  const draftSetter = useRef(setDraft);
  draftSetter.current = setDraft;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  useEffect(() => {
    entries.current = loadPromptHistory(scope);
    browsing.current = null;
  }, [scope]);

  const record = useCallback((text: string) => {
    // Another window of the same workspace may have added prompts since this one loaded them.
    const stored = loadPromptHistory(scope);
    entries.current = appendPrompt(stored.length ? stored : entries.current, text);
    browsing.current = null;
    savePromptHistory(scope, entries.current);
  }, [scope]);

  const keyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>) => {
    const field = event.currentTarget;
    // Browsing starts from the stored list, so prompts sent from another window of this workspace count too.
    if (!browsing.current && event.key === "ArrowUp" && field.value === "") {
      const stored = loadPromptHistory(scopeRef.current);
      if (stored.length) entries.current = stored;
    }
    const step = historyStep({ key: event.key, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, altKey: event.altKey, metaKey: event.metaKey,
      isComposing: event.nativeEvent.isComposing, keyCode: event.nativeEvent.keyCode },
    { value: field.value, selectionStart: field.selectionStart, selectionEnd: field.selectionEnd }, entries.current, browsing.current);
    if (!step) {
      if (browsing.current && field.value !== browsing.current.text) browsing.current = null;
      return false;
    }
    event.preventDefault();
    browsing.current = step.browsing;
    draftSetter.current(step.text);
    // The caret goes to the end of the recalled prompt once React has written it.
    requestAnimationFrame(() => {
      if (field.value === step.text) field.setSelectionRange(step.text.length, step.text.length);
    });
    return true;
  }, []);

  return useMemo(() => ({ record, keyDown }), [record, keyDown]);
}
