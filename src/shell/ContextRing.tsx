import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { ShellCopy } from "./shellCopy";
import type { Locale } from "../types";

const format = (value: number | null, locale: Locale) => value == null ? "—"
  : new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en-US").format(Math.round(value));

/**
 * The composer's 18 px context ring (spec §4.4). Hover or focus shows tokens used / limit / remaining /
 * rate; "All token details" expands the full token dashboard in place; a click opens Session details.
 * /usage pins it open with the details expanded (`pinRequest` changes).
 */
export function ContextRing({ locale, shell, percent, percentText, used, limit, rate, meter, details, onOpenDetails, pinRequest = 0, alwaysShow = false }: {
  locale: Locale;
  shell: ShellCopy;
  percent: number | null;
  /** The context share formatted by the one shared formatter (P1-21). */
  percentText?: string;
  used: number | null;
  limit: number | null;
  rate: number;
  /** The context meter line ("Context 12%", "Compacting"), read by screen readers and tests. */
  meter: string;
  details: ReactNode;
  onOpenDetails?: () => void;
  pinRequest?: number;
  /** Keep the ring visible below the 5 % threshold (while compacting). */
  alwaysShow?: boolean;
}) {
  const text = shell;
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popover = useId();
  const closeTimer = useRef(0);
  useEffect(() => {
    if (!pinRequest) return;
    setPinned(true);
    setExpanded(true);
    window.requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
  }, [pinRequest]);
  useEffect(() => {
    if (!pinned) return;
    const outside = (event: PointerEvent) => { if (!host.current?.contains(event.target as Node)) { setPinned(false); setExpanded(false); } };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      setPinned(false);
      setExpanded(false);
      button.current?.focus({ preventScroll: true });
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => { window.removeEventListener("pointerdown", outside, true); window.removeEventListener("keydown", escape, true); };
  }, [pinned]);
  const value = Math.max(0, Math.min(100, percent ?? 0));
  const radius = 7;
  const circumference = 2 * Math.PI * radius;
  const remaining = used != null && limit != null ? Math.max(0, limit - used) : null;
  const open = pinned || hover;
  const level = value >= 90 ? "fail" : value >= 75 ? "wait" : undefined;
  // Below 5 % the ring says nothing and reads as an empty radio button, so it steps aside (the meter stays for screen readers
  // and Session details has the numbers). /usage and compaction bring it back.
  if (!alwaysShow && !pinRequest && !pinned && (percent == null || percent < 5)) {
    return <span className="wb-visually-hidden" data-context-meter="composer">{meter}</span>;
  }
  return <div ref={host} className="wb-context-ring-host" data-open={open ? "true" : undefined}
    onPointerEnter={() => { window.clearTimeout(closeTimer.current); setHover(true); }}
    onPointerLeave={() => { closeTimer.current = window.setTimeout(() => setHover(false), 160); }}
    onFocus={() => setHover(true)}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setHover(false); }}>
    <button ref={button} type="button" className="wb-context-ring" data-level={level} aria-describedby={open ? popover : undefined}
      aria-label={`${meter}${onOpenDetails ? ` · ${text.openDetails}` : ""}`} onClick={onOpenDetails}>
      <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
        <circle className="wb-context-ring-track" cx="9" cy="9" r={radius} />
        {value >= 1 ? <circle className="wb-context-ring-value" cx="9" cy="9" r={radius} strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - value / 100)} transform="rotate(-90 9 9)" /> : null}
      </svg>
      <span className="wb-visually-hidden" data-context-meter="composer">{meter}</span>
    </button>
    {open ? <div id={popover} role="dialog" aria-label={text.context} className="wb-context-popover" data-expanded={expanded ? "true" : undefined}>
      <header><strong>{text.context}</strong><span>{percent == null ? "—" : percentText ?? `${value.toFixed(value < 10 ? 1 : 0)}%`}</span></header>
      <dl>
        <div><dt>{text.contextUsed}</dt><dd>{format(used, locale)}</dd></div>
        <div><dt>{text.contextLimit}</dt><dd>{format(limit, locale)}</dd></div>
        <div><dt>{text.contextRemaining}</dt><dd>{format(remaining, locale)}</dd></div>
        <div><dt>{text.tokenRate}</dt><dd className="live-token-rate">{rate.toFixed(1)} tok/s</dd></div>
      </dl>
      <div className="wb-context-actions">
        <button type="button" className="wb-btn" aria-expanded={expanded} onClick={() => { setPinned(true); setExpanded((current) => !current); }}>{text.tokenDetails}</button>
        {onOpenDetails ? <button type="button" className="wb-btn" onClick={() => { setPinned(false); setHover(false); onOpenDetails(); }}>{text.openDetails}</button> : null}
        {window.beichen.contextXray ? <button type="button" className="wb-btn" onClick={() => {
          setPinned(false);
          setHover(false);
          window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "context-xray", open: true } }));
        }}>{locale === "zh" ? "上下文透视" : "Context X-Ray"}</button> : null}
      </div>
      {expanded ? <div className="wb-context-details">{details}</div> : null}
    </div> : null}
  </div>;
}
