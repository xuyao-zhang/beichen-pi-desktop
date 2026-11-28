import { useEffect, useId, useState } from "react";
import { BellRing, CheckCheck, CircleAlert, CircleX, LoaderCircle, SkipForward } from "lucide-react";
import { waitLabel, type AttentionItem, type SessionAttention } from "./sessionAttention";
import { attentionCopy } from "./sessionAttentionCopy";
import type { Locale } from "./types";
import "./workbenchAttention.css";


const ICONS = { running: LoaderCircle, waiting: CircleAlert, failed: CircleX, unread: BellRing } as const;

/** Status glyph for a session row; the label is part of the row button's accessible name. */
export function SessionStatusGlyph({ status, locale }: { status?: SessionAttention; locale: Locale }) {
  if (!status) return null;
  const Icon = ICONS[status];
  return <>
    <span className="wb-session-status" data-status={status} aria-hidden="true"><Icon size={12} /></span>
    <span className="wb-visually-hidden">{attentionCopy(locale).status[status]}</span>
  </>;
}

const VISIBLE_ROWS = 5;

/** Pinned list of sessions that need the user, most urgent and longest-waiting first. */
export function WorkbenchAttention({ items, locale, nextShortcut, markShortcut, disabled, onOpen, onNext, onMarkAllRead }: {
  items: readonly AttentionItem[];
  locale: Locale;
  nextShortcut: string;
  markShortcut: string;
  disabled?: boolean;
  onOpen: (item: AttentionItem) => void;
  onNext: () => void;
  onMarkAllRead: () => void;
}) {
  const text = attentionCopy(locale);
  const heading = useId();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!items.length) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [items.length]);
  if (!items.length) return null;
  return <section className="wb-attention" aria-labelledby={heading}>
    <header>
      <h3 id={heading}>{text.title}<span className="wb-attention-count">{items.length}</span></h3>
      <button type="button" className="wb-attention-action" onClick={onNext} disabled={disabled}
        aria-label={text.next} aria-keyshortcuts="Control+Alt+A" title={`${text.next} (${nextShortcut})`}>
        <SkipForward size={13} aria-hidden="true" />
      </button>
      <button type="button" className="wb-attention-action" onClick={onMarkAllRead}
        aria-label={text.markAll} aria-keyshortcuts="Shift+Escape" title={`${text.markAll} (${markShortcut})`}
        disabled={!items.some((item) => item.status === "unread" || item.status === "failed")}>
        <CheckCheck size={13} aria-hidden="true" />
      </button>
    </header>
    <ul>
      {items.slice(0, VISIBLE_ROWS).map((item) => {
        const Icon = ICONS[item.status];
        const waited = waitLabel(item.since, now, locale);
        return <li key={item.sessionId} data-status={item.status}>
          <button type="button" className="wb-attention-row" disabled={disabled} title={`${item.title}\n${item.cwd}`}
            onClick={() => onOpen(item)} data-session-id={item.sessionId}>
            <span className="wb-session-status" data-status={item.status} aria-hidden="true"><Icon size={12} /></span>
            <span className="wb-attention-title">{item.title}</span>
            <span className="wb-visually-hidden">{text.status[item.status]}, </span>
            <time dateTime={new Date(item.since).toISOString()}>{item.status === "waiting" ? text.waited(waited) : waited}</time>
          </button>
        </li>;
      })}
    </ul>
    {items.length > VISIBLE_ROWS ? <p className="wb-attention-more">{text.more(items.length - VISIBLE_ROWS)}</p> : null}
  </section>;
}
