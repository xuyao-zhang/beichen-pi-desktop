import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { Locale } from "../types";

const COPY = {
  zh: { label: "在会话中查找", placeholder: "查找", count: (n: number, m: number) => `${n} / ${m}`, none: "无结果", next: "下一个", previous: "上一个", close: "关闭查找" },
  en: { label: "Find in conversation", placeholder: "Find", count: (n: number, m: number) => `${n} of ${m}`, none: "No results", next: "Next match", previous: "Previous match", close: "Close find" },
};

type Highlights = { set(name: string, value: unknown): void; delete(name: string): void };
const highlights = (): Highlights | undefined => (globalThis as unknown as { CSS?: { highlights?: Highlights } }).CSS?.highlights;
const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;

/** Text ranges of every occurrence of `needle` inside one element (case-insensitive). */
function rangesIn(root: Element, needle: string): Range[] {
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest("button, summary, [data-find-skip]")) continue;
    const text = (node.nodeValue ?? "").toLocaleLowerCase();
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      ranges.push(range);
    }
  }
  return ranges;
}

/**
 * Find in conversation (Ctrl+F): searches every row of the virtualised transcript (not only the mounted ones),
 * shows "n of m", Enter / Shift+Enter move between matches (the row scrolls into view), Esc closes, and the
 * mounted matches are highlighted with the CSS Custom Highlight API.
 */
export function FindBar({ locale, rows, reveal, onClose, focusToken = 0 }: {
  locale: Locale;
  /** Bumps each time Ctrl+F is pressed while the bar is already open: the field takes focus again. */
  focusToken?: number;
  rows: readonly { id: string; text: string }[];
  reveal: (id: string) => void;
  onClose: () => void;
}) {
  const copy = COPY[locale];
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus(); field.current?.select(); }, [focusToken]);
  const needle = query.trim().toLocaleLowerCase();
  const matches = useMemo(() => {
    if (!needle) return [] as { rowId: string; occurrence: number }[];
    const found: { rowId: string; occurrence: number }[] = [];
    for (const row of rows) {
      const text = row.text.toLocaleLowerCase();
      let occurrence = 0;
      for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) found.push({ rowId: row.id, occurrence: occurrence++ });
    }
    return found;
  }, [needle, rows]);
  useEffect(() => { setCurrent(0); }, [needle]);
  const active = matches.length ? matches[Math.min(current, matches.length - 1)] : undefined;

  useEffect(() => {
    const registry = highlights();
    if (!active) { registry?.delete("wb-find"); registry?.delete("wb-find-current"); return; }
    reveal(active.rowId);
    let frame = 0;
    let tries = 0;
    const paint = () => {
      const all: Range[] = [];
      let currentRange: Range | undefined;
      for (const element of document.querySelectorAll<HTMLElement>("[data-transcript-row]")) {
        const found = rangesIn(element, needle);
        if (element.dataset.transcriptRow === active.rowId) currentRange = found[active.occurrence] ?? found[0];
        all.push(...found);
      }
      if (!currentRange && tries++ < 20) { frame = window.requestAnimationFrame(paint); return; }
      if (registry && HighlightCtor) {
        registry.set("wb-find", new HighlightCtor(...all.filter((range) => range !== currentRange)));
        if (currentRange) registry.set("wb-find-current", new HighlightCtor(currentRange));
      }
      currentRange?.startContainer.parentElement?.scrollIntoView({ block: "center" });
    };
    frame = window.requestAnimationFrame(paint);
    return () => window.cancelAnimationFrame(frame);
  }, [active, needle, reveal]);
  useEffect(() => () => { highlights()?.delete("wb-find"); highlights()?.delete("wb-find-current"); }, []);

  const step = (delta: number) => { if (matches.length) setCurrent((value) => (value + delta + matches.length) % matches.length); };
  return <div className="wb-find-bar" role="search" aria-label={copy.label}
    onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
    <input ref={field} type="search" aria-label={copy.label} placeholder={copy.placeholder} value={query}
      onChange={(event) => setQuery(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
      }} />
    <span className="wb-find-count" aria-live="polite">{needle ? matches.length ? copy.count(Math.min(current, matches.length - 1) + 1, matches.length) : copy.none : ""}</span>
    <button type="button" className="wb-icon-btn" aria-label={copy.previous} title={copy.previous} disabled={!matches.length} onClick={() => step(-1)}><ChevronUp size={14} aria-hidden="true" /></button>
    <button type="button" className="wb-icon-btn" aria-label={copy.next} title={copy.next} disabled={!matches.length} onClick={() => step(1)}><ChevronDown size={14} aria-hidden="true" /></button>
    <button type="button" className="wb-icon-btn" aria-label={copy.close} title={copy.close} onClick={onClose}><X size={14} aria-hidden="true" /></button>
  </div>;
}
