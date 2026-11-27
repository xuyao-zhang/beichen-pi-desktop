import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Quote } from "lucide-react";
import type { Locale } from "./types";
import type { ComposerAssistApi, TranscriptQuote, TranscriptSelection } from "./composerAssistTypes";
import "./workbenchComposerAssist.css";

type CapturedSelection = { scope: string; value: TranscriptSelection };
const MAX_QUOTE_BYTES = 8192;

function capture(source: HTMLElement | null, scope: string, entryId?: string): CapturedSelection | undefined {
  const selected = document.getSelection();
  if (!source || !entryId || !selected || selected.isCollapsed || selected.rangeCount !== 1) return undefined;
  const range = selected.getRangeAt(0);
  if (!source.contains(range.startContainer) || !source.contains(range.endContainer)) return undefined;
  const text = range.toString();
  if (!text.trim() || new TextEncoder().encode(text).length > MAX_QUOTE_BYTES) return undefined;
  const prefix = document.createRange();
  prefix.selectNodeContents(source);
  prefix.setEnd(range.startContainer, range.startOffset);
  return { scope, value: { entryId, text, offset: prefix.toString().length } };
}

export function WorkbenchTranscriptQuote({ api, entryId, scopeKey, locale, onQuote, children }: {
  api?: Pick<ComposerAssistApi, "quote">;
  entryId?: string;
  scopeKey: string;
  locale: Locale;
  onQuote: (value: TranscriptQuote) => boolean | void;
  children: ReactNode;
}) {
  const source = useRef<HTMLDivElement>(null);
  const liveScope = useRef("");
  const [selection, setSelection] = useState<CapturedSelection>();
  const [waiting, setWaiting] = useState<string>();
  const [error, setError] = useState<{ scope: string; message: string }>();
  const anchor = JSON.stringify([scopeKey, entryId]);
  const actionLabel = locale === "zh" ? "引用选中文字" : "Quote selection";
  const failed = locale === "zh" ? "无法核验所选文字。" : "The selected text could not be verified.";
  useLayoutEffect(() => {
    liveScope.current = anchor;
    setSelection(undefined);
    setError(undefined);
    return () => { liveScope.current = ""; };
  }, [anchor]);
  useEffect(() => {
    if (!entryId || !api) return;
    function check() { setSelection(capture(source.current, anchor, entryId)); }
    document.addEventListener("selectionchange", check);
    check();
    return () => document.removeEventListener("selectionchange", check);
  }, [anchor, api, entryId]);

  async function quote() {
    const expected = capture(source.current, anchor, entryId);
    if (!api || !expected || waiting === anchor) return;
    setError(undefined);
    setWaiting(anchor);
    try {
      const data = await api.quote(expected.value);
      if (liveScope.current === anchor && onQuote(data) !== false) {
        const current = capture(source.current, anchor, entryId);
        if (current?.value.offset === expected.value.offset && current.value.text === expected.value.text) document.getSelection()?.removeAllRanges();
        setSelection(undefined);
      }
    } catch (reason) {
      if (liveScope.current === anchor) setError({ scope: anchor, message: String(reason) });
    } finally { setWaiting((previous) => previous === anchor ? undefined : previous); }
  }

  return <div className="wb-quoteable-message">
    <div ref={source} className="wb-quote-source">{children}</div>
    {selection?.scope === anchor && api ? <button type="button" className="wb-inline-quote" disabled={waiting === anchor}
      onPointerDown={(event) => event.preventDefault()} onClick={() => void quote()}><Quote size={13} aria-hidden="true" />{actionLabel}</button> : null}
    {error?.scope === anchor ? <p role="alert" className="wb-quote-error" title={error.message}>{failed}</p> : null}
  </div>;
}
