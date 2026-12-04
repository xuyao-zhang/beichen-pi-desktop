import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { Locale } from "../types";
import { findSegmentMatches, nextFindScrollIntent, occurrenceOffsets, type TextSegment } from "./findText.ts";

const COPY = {
  zh: { label: "在会话中查找", placeholder: "查找", count: (n: number, m: number) => `${n} / ${m}`, none: "无结果", next: "下一个", previous: "上一个", close: "关闭查找" },
  en: { label: "Find in conversation", placeholder: "Find", count: (n: number, m: number) => `${n} of ${m}`, none: "No results", next: "Next match", previous: "Previous match", close: "Close find" },
};

type Highlights = { set(name: string, value: unknown): void; delete(name: string): void };
const highlights = (): Highlights | undefined => (globalThis as unknown as { CSS?: { highlights?: Highlights } }).CSS?.highlights;
const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;

const BLOCK_ANCESTOR = "p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, td, th, tr, dt, dd, div, section, article";

/**
 * Text ranges of every occurrence of `needle` inside one transcript row element (Unicode/case-insensitive),
 * supporting matches across inline spans (`<strong>`, `<code>`, syntax tokens) without throwing Range errors.
 */
function rangesIn(root: Element, needle: string): Range[] {
  const segments: TextSegment<Text>[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let lastBlock: Element | null = null;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent?.closest("button:not([data-find-include]), summary, [data-find-skip]")) continue;
    const text = node.nodeValue ?? "";
    if (!text) continue;
    const block = parent?.closest(BLOCK_ANCESTOR) ?? root;
    const breakBefore = lastBlock !== null && block !== lastBlock;
    lastBlock = block;
    segments.push({ node: node as Text, text, breakBefore });
  }

  const matches = findSegmentMatches(segments, needle);
  const ranges: Range[] = [];
  for (const match of matches) {
    try {
      const range = document.createRange();
      range.setStart(match.startNode, match.startOffset);
      range.setEnd(match.endNode, match.endOffset);
      ranges.push(range);
    } catch {
      // Ignore stale or detached DOM nodes defensively.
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
  /** Incremented only on explicit user navigation (Next / Prev / Enter / Shift+Enter). */
  const [navToken, setNavToken] = useState(0);
  /** Tracks the last query/navigation intent already honored so streaming row updates never yank scroll. */
  const honoredIntent = useRef("");
  const pendingIntent = useRef("");
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => { field.current?.focus(); field.current?.select(); }, [focusToken]);

  const needle = query.trim();
  const matches = useMemo(() => {
    if (!needle) return [] as { rowId: string; occurrence: number }[];
    const found: { rowId: string; occurrence: number }[] = [];
    for (const row of rows) {
      const offsets = occurrenceOffsets(row.text, needle);
      for (let occurrence = 0; occurrence < offsets.length; occurrence++) {
        found.push({ rowId: row.id, occurrence });
      }
    }
    return found;
  }, [needle, rows]);

  useEffect(() => { setCurrent(0); }, [needle]);

  // Record scroll intent ONLY when needle or explicit navToken changes (never on streaming rows updates).
  useEffect(() => {
    const decision = nextFindScrollIntent(honoredIntent.current, { needle, navToken });
    if (!decision.intentKey) {
      honoredIntent.current = "";
      pendingIntent.current = "";
    } else if (decision.shouldScroll) {
      pendingIntent.current = decision.intentKey;
    }
  }, [needle, navToken]);

  const active = matches.length ? matches[Math.min(current, matches.length - 1)] : undefined;
  const rowId = active?.rowId;
  const occurrence = active?.occurrence ?? 0;

  useEffect(() => {
    const registry = highlights();
    const intentKey = needle ? `${needle}\u0000${navToken}` : "";
    if (rowId === undefined) {
      registry?.delete("wb-find");
      registry?.delete("wb-find-current");
      if (intentKey) {
        honoredIntent.current = intentKey;
        pendingIntent.current = "";
      }
      return;
    }

    const follow = Boolean(intentKey) && pendingIntent.current === intentKey;
    if (follow) reveal(rowId);

    let frame = 0;
    let tries = 0;
    const paint = () => {
      const all: Range[] = [];
      let currentRange: Range | undefined;
      for (const element of document.querySelectorAll<HTMLElement>("[data-transcript-row]")) {
        const found = rangesIn(element, needle);
        if (element.dataset.transcriptRow === rowId) currentRange = found[occurrence] ?? found[0];
        all.push(...found);
      }
      if (follow && !currentRange && tries++ < 20) {
        frame = window.requestAnimationFrame(paint);
        return;
      }
      if (registry && HighlightCtor) {
        registry.set("wb-find", new HighlightCtor(...all.filter((range) => range !== currentRange)));
        if (currentRange) registry.set("wb-find-current", new HighlightCtor(currentRange));
        else registry.delete("wb-find-current");
      }
      if (follow) {
        honoredIntent.current = intentKey;
        pendingIntent.current = "";
        const anchorEl = currentRange?.startContainer instanceof Element
          ? currentRange.startContainer
          : currentRange?.startContainer.parentElement;
        anchorEl?.scrollIntoView({ block: "center" });
      }
    };
    frame = window.requestAnimationFrame(paint);
    return () => window.cancelAnimationFrame(frame);
  }, [rowId, occurrence, needle, navToken, rows, reveal]);

  useEffect(() => () => { highlights()?.delete("wb-find"); highlights()?.delete("wb-find-current"); }, []);

  const step = (delta: number) => {
    if (matches.length) {
      setCurrent((value) => (value + delta + matches.length) % matches.length);
      setNavToken((value) => value + 1);
    }
  };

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
