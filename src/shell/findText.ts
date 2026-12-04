import type { AgentMessage } from "../types";
import { textFromContent } from "../messageUtils.ts";

/**
 * The text of a message as the reader sees it, for Ctrl+F. The transcript is virtualised, so the search runs over
 * this data and not only over the mounted rows; the markdown markers are removed so the occurrence counts line up
 * with the rendered text.
 */
export function plainMessageText(message: AgentMessage): string {
  if ((message.role === "branchSummary" || message.role === "compactionSummary") && typeof message.summary === "string") return message.summary;
  return plainMarkdown(textFromContent(message.content));
}

export function plainMarkdown(text: string): string {
  return text
    .replace(/^\s*(`{3,}|~{3,}).*$/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[\s(])[*_]+|[*_]+(?=[\s).,;:!?]|$)/g, "$1");
}

export interface FoldedText {
  /** Case- and Unicode-folded text used for substring search. */
  folded: string;
  /** Original UTF-16 start offset for each code unit index in `folded`. */
  starts: number[];
  /** Original UTF-16 exclusive end offset for each code unit index in `folded`. */
  ends: number[];
}

export interface MatchSpan {
  /** Inclusive UTF-16 start offset in the original string. */
  start: number;
  /** Exclusive UTF-16 end offset in the original string. */
  end: number;
}

const COMBINING_MARK = /\p{M}/u;

function foldCluster(cluster: string): string {
  // Normalize to NFC so decomposed forms (e.g. I + U+0307 or e + U+0301) match composed forms (İ, é).
  let normalized = cluster.normalize("NFC");
  // Handle Turkish dotted capital İ (U+0130) and dotless small ı (U+0131) before general lowercasing,
  // because "\u0130".toLowerCase() produces "i\u0307" (2 code units) which fails to match ASCII "i".
  if (normalized === "\u0130" || normalized === "\u0131" || normalized === "i\u0307" || normalized === "I\u0307") {
    return "i";
  }
  if (normalized === "\u00df" || normalized === "\u1e9e") return "ss";
  if (normalized === "\ufb01") return "fi";
  if (normalized === "\ufb02") return "fl";
  if (normalized === "\ufb00") return "ff";
  if (normalized === "\ufb03") return "ffi";
  if (normalized === "\ufb04") return "ffl";

  normalized = normalized.toLowerCase();
  // Strip any stray combining dot above produced by locale-independent lowercasing of dotted I variants.
  if (normalized.includes("i\u0307")) {
    normalized = normalized.replace(/i\u0307/g, "i");
  }
  if (normalized === "\u0131") return "i";
  return normalized;
}

/**
 * Fold a Unicode string for case-insensitive search while preserving an exact UTF-16 offset map back to the
 * original string. Handles Turkish İ/ı, German ß/ẞ, NFD/NFC combining accents, ligatures, and surrogate pairs
 * without shifting offsets or causing DOM Range errors.
 */
export function foldUnicodeWithMap(source: string): FoldedText {
  let folded = "";
  const starts: number[] = [];
  const ends: number[] = [];
  const len = source.length;

  let i = 0;
  while (i < len) {
    const clusterStart = i;
    const cp = source.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    // Attach any trailing combining marks to the base code point so NFD/NFC clusters stay atomic.
    while (i < len) {
      const nextCp = source.codePointAt(i)!;
      const nextStep = nextCp > 0xffff ? 2 : 1;
      const nextChar = source.slice(i, i + nextStep);
      if (!COMBINING_MARK.test(nextChar)) break;
      i += nextStep;
    }
    const clusterEnd = i;
    const mapped = foldCluster(source.slice(clusterStart, clusterEnd));
    for (let k = 0; k < mapped.length; k++) {
      folded += mapped[k];
      starts.push(clusterStart);
      ends.push(clusterEnd);
    }
  }
  return { folded, starts, ends };
}

/**
 * Return exact UTF-16 `[start, end)` spans in `source` for every non-overlapping match of `needle`.
 */
export function findMatchSpans(source: string, needle: string): MatchSpan[] {
  if (!source || !needle) return [];
  const needleFolded = foldUnicodeWithMap(needle).folded;
  if (!needleFolded) return [];
  const { folded, starts, ends } = foldUnicodeWithMap(source);
  const spans: MatchSpan[] = [];
  let from = 0;
  while (from <= folded.length - needleFolded.length) {
    const at = folded.indexOf(needleFolded, from);
    if (at < 0) break;
    const lastIdx = at + needleFolded.length - 1;
    spans.push({
      start: starts[at],
      end: ends[lastIdx],
    });
    from = at + needleFolded.length;
  }
  return spans;
}

/** Start UTF-16 offsets of every case-/Unicode-insensitive occurrence of `needle` in `text`. */
export function occurrenceOffsets(text: string, needle: string): number[] {
  return findMatchSpans(text, needle).map((span) => span.start);
}

export interface TextSegment<T = unknown> {
  node: T;
  text: string;
  /** Insert a non-matching boundary before this segment (e.g. between separate block elements). */
  breakBefore?: boolean;
}

export interface SegmentMatch<T = unknown> {
  startNode: T;
  startOffset: number;
  endNode: T;
  endOffset: number;
}

/**
 * Find every occurrence of `needle` across a sequence of DOM text segments (supporting matches that cross
 * inline elements like `<strong>`, `<code>`, and syntax-highlighted `<span>` tokens), while preventing matches
 * from bridging across block boundaries (`breakBefore: true`).
 */
export function findSegmentMatches<T>(segments: readonly TextSegment<T>[], needle: string): SegmentMatch<T>[] {
  if (!segments.length || !needle) return [];

  let joined = "";
  const segIndex: number[] = [];
  const localStart: number[] = [];

  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s];
    if (!seg.text) continue;
    if (seg.breakBefore && joined.length > 0 && joined[joined.length - 1] !== "\u0000") {
      joined += "\u0000";
      segIndex.push(-1);
      localStart.push(0);
    }
    for (let k = 0; k < seg.text.length; k++) {
      joined += seg.text[k];
      segIndex.push(s);
      localStart.push(k);
    }
  }

  if (!joined) return [];
  const spans = findMatchSpans(joined, needle);
  const matches: SegmentMatch<T>[] = [];

  for (const span of spans) {
    if (span.start >= span.end || span.start < 0 || span.end > joined.length) continue;
    const firstSeg = segIndex[span.start];
    const lastSeg = segIndex[span.end - 1];
    if (firstSeg < 0 || lastSeg < 0) continue;

    const startNode = segments[firstSeg].node;
    const endNode = segments[lastSeg].node;
    const startOffset = Math.max(0, Math.min(segments[firstSeg].text.length, localStart[span.start]));
    const endOffset = Math.max(0, Math.min(segments[lastSeg].text.length, localStart[span.end - 1] + 1));
    matches.push({ startNode, startOffset, endNode, endOffset });
  }
  return matches;
}

export interface FindScrollIntent {
  needle: string;
  navToken: number;
}

/**
 * Pure scroll-intent predicate for streaming FindBar updates (B10-04).
 * Returns true only when the user changed the query or explicitly navigated (Next/Prev/Enter),
 * never when streaming chunks merely append or mutate transcript rows.
 */
export function nextFindScrollIntent(
  previousIntentKey: string,
  intent: FindScrollIntent,
): { shouldScroll: boolean; intentKey: string } {
  if (!intent.needle) return { shouldScroll: false, intentKey: "" };
  const intentKey = `${intent.needle}\u0000${intent.navToken}`;
  return { shouldScroll: previousIntentKey !== intentKey, intentKey };
}
