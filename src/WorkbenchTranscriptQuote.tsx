import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Quote, X } from "lucide-react";
import type { Locale } from "./types";
import type { ComposerAssistApi, TranscriptQuote, TranscriptSelection } from "./composerAssistTypes";
import "./workbenchComposerAssist.css";

type CapturedSelection = { scope: string; value: TranscriptSelection };
const MAX_QUOTE_BYTES = 8192;

const copy = {
  zh: {
    action: "引用选中文字", failed: "无法核验所选文字。", changed: "所选内容与已保存的消息不一致，请重新选择。",
    source: "这条消息尚未保存，暂时无法引用。", pending: "待发送的引用", remove: "移除引用", assistant: "回复", user: "提问",
    sent: "随消息发送的引用", hint: "说明要如何处理引用的内容…", stale: "引用的消息已变化或会话已切换，请重新选择要引用的文字。",
    limit: "引用内容过长。每条消息最多 6 段、共 16 KB。", cancelled: "已停止，引用未发送。",
  },
  en: {
    action: "Quote selection", failed: "The selected text could not be verified.", changed: "The selection no longer matches the saved message. Select it again.",
    source: "This message is not saved yet, so it cannot be quoted.", pending: "Quotes to send", remove: "Remove quote", assistant: "Reply", user: "Prompt",
    sent: "Quoted excerpts sent with this message", hint: "Say what to do with the quoted text…",
    stale: "The quoted message changed or the session switched. Select the text to quote again.",
    limit: "The quotes are too long. Each message can carry up to 6 quotes and 16 KB.", cancelled: "Stopped. The quotes were not sent.",
  },
} as const;

/** Placeholder for a composer that holds quotes but no typed request yet. */
export function quoteComposerHint(locale: Locale) { return copy[locale].hint; }

/**
 * A send that carried quotes failed. `stale` receipts must be re-selected;
 * the others (Stop, transport) keep the quotes for a retry.
 */
export function transcriptQuoteError(locale: Locale, reason: unknown): { message: string; stale: boolean } | undefined {
  const value = String(reason instanceof Error ? reason.message : reason);
  const text = copy[locale];
  if (/composer_assist_quote_(?:stale|selection_changed|source_unavailable|invalid)|composer_assist_(?:timeline|scope)_unavailable|composer_assist_scope_changed/.test(value)) {
    return { message: text.stale, stale: true };
  }
  if (/composer_assist_quote_limit/.test(value)) return { message: text.limit, stale: true };
  if (/composer_assist_quote_cancelled|消息发送已取消/.test(value)) return { message: text.cancelled, stale: false };
  return undefined;
}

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

function failure(locale: Locale, reason: unknown) {
  const text = copy[locale];
  const code = /composer_assist_[a-z_]+/.exec(String(reason))?.[0] ?? "";
  if (code.endsWith("quote_selection_changed")) return text.changed;
  if (code.endsWith("quote_source_unavailable") || code.endsWith("timeline_unavailable")) return text.source;
  return text.failed;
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
  const [error, setError] = useState<{ scope: string; message: string; detail: string }>();
  const anchor = JSON.stringify([scopeKey, entryId]);
  const text = copy[locale];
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
      if (liveScope.current === anchor) setError({ scope: anchor, message: failure(locale, reason), detail: String(reason) });
    } finally { setWaiting((previous) => previous === anchor ? undefined : previous); }
  }

  return <div className="wb-quoteable-message">
    <div ref={source} className="wb-quote-source">{children}</div>
    {selection?.scope === anchor && api ? <button type="button" className="wb-inline-quote" disabled={waiting === anchor}
      aria-busy={waiting === anchor} onPointerDown={(event) => event.preventDefault()} onClick={() => void quote()}>
      <Quote size={13} aria-hidden="true" />{text.action}</button> : null}
    {error?.scope === anchor ? <p role="alert" className="wb-quote-error" title={error.detail}>{error.message}</p> : null}
  </div>;
}

function preview(value: string, limit = 120) {
  const compact = value.replace(/\s+/g, " ").trim();
  const characters = [...compact];
  return characters.length > limit ? characters.slice(0, limit - 1).join("") + "…" : compact;
}

/** Verified quotes waiting in the composer for the next send. */
export function WorkbenchQuoteChips({ quotes, locale, disabled, onRemove }: {
  quotes: readonly TranscriptQuote[];
  locale: Locale;
  disabled?: boolean;
  onRemove: (quote: TranscriptQuote) => void;
}) {
  if (!quotes.length) return null;
  const text = copy[locale];
  return <ul className="wb-quote-chips" aria-label={text.pending}>
    {quotes.map((quote, index) => <li key={quote.receipt} className="wb-quote-chip">
      <Quote size={12} aria-hidden="true" />
      <span className="wb-quote-chip-role">{quote.role === "assistant" ? text.assistant : text.user}</span>
      <span className="wb-quote-chip-text" title={quote.text}>{preview(quote.text)}</span>
      <button type="button" disabled={disabled} aria-label={`${text.remove} ${index + 1}`} title={text.remove} onClick={() => onRemove(quote)}>
        <X size={12} aria-hidden="true" />
      </button>
    </li>)}
  </ul>;
}

/** The excerpts a saved prompt carried, shown under the typed text. */
export function WorkbenchSentQuotes({ quotes, locale }: {
  quotes: readonly { role: "user" | "assistant"; selectedText: string }[];
  locale: Locale;
}) {
  if (!quotes.length) return null;
  const text = copy[locale];
  return <div className="wb-sent-quotes" aria-label={text.sent}>
    {quotes.map((quote, index) => <blockquote key={index} className="wb-sent-quote">
      <small>{quote.role === "assistant" ? text.assistant : text.user}</small>
      <span>{preview(quote.selectedText, 280)}</span>
    </blockquote>)}
  </div>;
}
