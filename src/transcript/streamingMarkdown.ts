export interface MarkdownBlock {
  offset: number;
  source: string;
}

type ScanMode =
  | "idle"
  | "paragraph"
  | "fence"
  | "fence_closed"
  | "math"
  | "list"
  | "blockquote"
  | "indented"
  | "html"
  | "reflink";

type HtmlEndKind = "blank" | "script" | "style" | "pre" | "comment" | "pi" | "cdata";

interface ScanState {
  scanPos: number;
  mode: ScanMode;
  fenceChar: string;
  fenceLen: number;
  fenceReturnMode: "idle" | "list" | "blockquote";
  sawBlank: boolean;
  pendingSplit: number;
  htmlEnd: HtmlEndKind;
}

export interface MarkdownStream {
  source: string;
  settled: readonly MarkdownBlock[];
  offset: number;
  complexSuffix: boolean;
  /** @internal Incremental scanner cursor so every append runs in O(delta). */
  readonly _scan?: ScanState;
}

const INITIAL_SCAN: ScanState = {
  scanPos: 0,
  mode: "idle",
  fenceChar: "",
  fenceLen: 0,
  fenceReturnMode: "idle",
  sawBlank: false,
  pendingSplit: 0,
  htmlEnd: "blank",
};

export const emptyMarkdownStream: MarkdownStream = {
  source: "",
  settled: [],
  offset: 0,
  complexSuffix: false,
  _scan: INITIAL_SCAN,
};

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const INDENTED_FENCE_OPEN = /^(?:\t| {2,})(`{3,}|~{3,})(.*)$/;
const QUOTE_FENCE_OPEN = /^ {0,3}>[ \t]*(`{3,}|~{3,})(.*)$/;
const MATH_FENCE = /^ {0,3}\$\$[ \t]*$/;
const LIST_ITEM = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[\t ]|$)/;
const BLOCKQUOTE = /^ {0,3}>/;
const INDENTED_CODE = /^(?:\t| {4})/;
const LIST_CONTINUATION = /^(?:\t| {2,})/;
const HTML_OPEN = /^ {0,3}<(?:[a-zA-Z!?/])/;
const LINK_REF_DEF = /^ {0,3}\[[^\]\n]+\]:[ \t]*(?:\S|$)/;
const TASK_PREFIX = /^ {0,3}[-+*][ \t]+\[[ xX]\](?:[ \t]|$)/;

function isValidFenceOpen(marker: string, info: string): boolean {
  return marker[0] === "~" || !info.includes("`");
}

function isClosingFence(line: string, fenceChar: string, fenceLen: number, allowIndent: boolean): boolean {
  const trimmedStart = allowIndent ? line.replace(/^[\t ]+/, "") : line.replace(/^ {0,3}/, "");
  if (!trimmedStart || trimmedStart[0] !== fenceChar) return false;
  let run = 0;
  while (run < trimmedStart.length && trimmedStart[run] === fenceChar) run++;
  if (run < fenceLen) return false;
  return !trimmedStart.slice(run).trim();
}

function detectHtmlEnd(line: string): HtmlEndKind {
  const trimmed = line.trimStart();
  if (/^<!--/.test(trimmed)) return "comment";
  if (/^<\?/.test(trimmed)) return "pi";
  if (/^<!\[CDATA\[/.test(trimmed)) return "cdata";
  if (/^<script(?:\s|>|$)/i.test(trimmed)) return "script";
  if (/^<style(?:\s|>|$)/i.test(trimmed)) return "style";
  if (/^<pre(?:\s|>|$)/i.test(trimmed)) return "pre";
  return "blank";
}

function htmlBlockClosed(line: string, kind: HtmlEndKind): boolean {
  switch (kind) {
    case "comment": return line.includes("-->");
    case "pi": return line.includes("?>");
    case "cdata": return line.includes("]]>");
    case "script": return /<\/script>/i.test(line);
    case "style": return /<\/style>/i.test(line);
    case "pre": return /<\/pre>/i.test(line);
    default: return false;
  }
}

/**
 * True only for lines that may depend on a later CommonMark link reference definition (`[label]` or `[text][ref]`).
 * Inline links `[text](url)`, images `![alt](url)`, code spans `` `a[0]` ``, task checkboxes `- [x]`,
 * and identifier subscripts `arr[0]` do NOT trigger this, keeping normal Markdown O(n).
 */
export function hasPotentialReferenceLink(line: string): boolean {
  if (!line.includes("[")) return false;
  if (LINK_REF_DEF.test(line)) return true;

  // Strip task list prefix, escaped brackets (including LaTeX \[...\]), and inline code spans.
  let cleaned = line.replace(TASK_PREFIX, "").replace(/\\[\[\]]/g, "");
  if (!cleaned.includes("[")) return false;
  cleaned = cleaned.replace(/`+[^`]*`+/g, "");
  if (!cleaned.includes("[")) return false;
  // Remove inline links and images: ![alt](url) and [text](url)
  cleaned = cleaned.replace(/!?\[[^\]\n]*\]\([^)\n]*\)/g, "");
  if (!cleaned.includes("[")) return false;

  // Scan remaining `[...]` segments; ignore identifier/array indexing like `arr[0]` or `foo["k"]`.
  const bracket = /\[([^\]\n]+)\]/g;
  for (let match = bracket.exec(cleaned); match; match = bracket.exec(cleaned)) {
    const prev = match.index > 0 ? cleaned[match.index - 1] : "";
    if (/[\w)\]}]/.test(prev)) continue;
    const inner = match[1].trim();
    if (!inner || /^\d+$/.test(inner)) continue;
    return true;
  }
  return false;
}

function isComplexMode(mode: ScanMode): boolean {
  return mode === "list" || mode === "blockquote" || mode === "indented" || mode === "html" || mode === "reflink";
}

function isPrefixAppend(previous: string, next: string, settledOffset: number): boolean {
  const prevLen = previous.length;
  if (prevLen === 0) return true;
  if (next.length < prevLen) return false;
  if (prevLen <= 4096) return next.startsWith(previous);
  // O(1) prefix verification for long append-only streams: verify start, 8 evenly-spaced anchors
  // across the settled prefix, and the entire active unsettled tail so chunk scanning stays O(delta).
  if (next.slice(0, 64) !== previous.slice(0, 64)) return false;
  const tailStart = Math.max(64, Math.min(settledOffset, prevLen));
  if (tailStart < prevLen && next.slice(tailStart, prevLen) !== previous.slice(tailStart, prevLen)) return false;
  const span = tailStart - 64;
  if (span > 0) {
    const step = Math.max(16, Math.floor(span / 8));
    for (let pos = 64; pos < tailStart; pos += step) {
      const end = Math.min(pos + 16, tailStart);
      if (next.slice(pos, end) !== previous.slice(pos, end)) return false;
    }
  }
  return true;
}

/**
 * Incrementally partition append-only Markdown into permanently settled independent blocks plus an active tail.
 * Runs in O(delta) per appended chunk and settles paragraphs, headings, fenced code blocks, math blocks,
 * GFM tables, lists, blockquotes, indented code blocks, and HTML blocks once structurally terminated.
 */
export function advanceMarkdownStream(previous: MarkdownStream, source: string): MarkdownStream {
  if (previous.source === source) return previous;
  const prior = isPrefixAppend(previous.source, source, previous.offset) ? previous : emptyMarkdownStream;
  if (prior.source === source) return prior;

  const baseScan = prior._scan ?? { ...INITIAL_SCAN, scanPos: prior.offset };
  let mode: ScanMode = baseScan.mode;
  let fenceChar = baseScan.fenceChar;
  let fenceLen = baseScan.fenceLen;
  let fenceReturnMode = baseScan.fenceReturnMode;
  let sawBlank = baseScan.sawBlank;
  let pendingSplit = baseScan.pendingSplit;
  let htmlEnd: HtmlEndKind = baseScan.htmlEnd;
  let offset = prior.offset;
  let scanPos = baseScan.scanPos;

  // Once a genuine unresolved link reference or link definition is present, hold the suffix intact for resolution.
  if (mode === "reflink") {
    return {
      source,
      settled: prior.settled,
      offset,
      complexSuffix: true,
      _scan: { scanPos, mode, fenceChar, fenceLen, fenceReturnMode, sawBlank, pendingSplit, htmlEnd },
    };
  }

  const additions: MarkdownBlock[] = [];

  const settleUpTo = (end: number) => {
    if (end > offset) {
      additions.push({ offset, source: source.slice(offset, end) });
    }
    offset = end;
    mode = "idle";
    sawBlank = false;
    pendingSplit = end;
  };

  const enterIdleLine = (line: string, start: number, nextPos: number) => {
    if (!line.trim()) {
      offset = nextPos;
      return;
    }
    if (LINK_REF_DEF.test(line)) {
      mode = "reflink";
      return;
    }
    const fenceMatch = FENCE_OPEN.exec(line);
    if (fenceMatch && isValidFenceOpen(fenceMatch[1], fenceMatch[2])) {
      mode = "fence";
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      fenceReturnMode = "idle";
      return;
    }
    if (MATH_FENCE.test(line)) {
      mode = "math";
      return;
    }
    if (BLOCKQUOTE.test(line)) {
      mode = "blockquote";
      sawBlank = false;
      pendingSplit = nextPos;
      if (hasPotentialReferenceLink(line)) mode = "reflink";
      return;
    }
    if (LIST_ITEM.test(line)) {
      mode = "list";
      sawBlank = false;
      pendingSplit = nextPos;
      if (hasPotentialReferenceLink(line)) mode = "reflink";
      return;
    }
    if (INDENTED_CODE.test(line)) {
      mode = "indented";
      sawBlank = false;
      pendingSplit = nextPos;
      return;
    }
    if (HTML_OPEN.test(line)) {
      htmlEnd = detectHtmlEnd(line);
      if (htmlEnd !== "blank" && htmlBlockClosed(line, htmlEnd)) {
        mode = "fence_closed";
      } else {
        mode = "html";
        sawBlank = false;
        pendingSplit = nextPos;
      }
      return;
    }
    if (hasPotentialReferenceLink(line)) {
      mode = "reflink";
      return;
    }
    mode = "paragraph";
    // unused parameter guard
    void start;
  };

  for (let start = scanPos; start < source.length;) {
    const newline = source.indexOf("\n", start);
    if (newline === -1) break;
    const nextPos = newline + 1;
    const line = source.slice(start, newline).replace(/\r$/, "");
    const blank = !line.trim();

    if (mode === "fence") {
      const checkLine = fenceReturnMode === "blockquote" ? line.replace(/^ {0,3}>[ \t]?/, "") : line;
      if (isClosingFence(checkLine, fenceChar, fenceLen, fenceReturnMode !== "idle")) {
        if (fenceReturnMode === "idle") {
          mode = "fence_closed";
        } else {
          mode = fenceReturnMode;
          sawBlank = false;
        }
        fenceChar = "";
        fenceLen = 0;
        fenceReturnMode = "idle";
      }
    } else if (mode === "math") {
      if (MATH_FENCE.test(line)) {
        mode = "fence_closed";
      }
    } else if (mode === "fence_closed") {
      if (blank) {
        settleUpTo(nextPos);
      } else {
        settleUpTo(start);
        enterIdleLine(line, start, nextPos);
      }
    } else if (mode === "idle") {
      enterIdleLine(line, start, nextPos);
    } else if (mode === "paragraph") {
      if (blank) {
        settleUpTo(nextPos);
      } else {
        const fenceMatch = FENCE_OPEN.exec(line);
        if (fenceMatch && isValidFenceOpen(fenceMatch[1], fenceMatch[2])) {
          settleUpTo(start);
          mode = "fence";
          fenceChar = fenceMatch[1][0];
          fenceLen = fenceMatch[1].length;
          fenceReturnMode = "idle";
        } else if (hasPotentialReferenceLink(line)) {
          mode = "reflink";
        }
      }
    } else if (mode === "list") {
      if (blank) {
        sawBlank = true;
        pendingSplit = nextPos;
      } else if (sawBlank) {
        if (LIST_CONTINUATION.test(line) || LIST_ITEM.test(line)) {
          sawBlank = false;
          const nestedFence = INDENTED_FENCE_OPEN.exec(line);
          if (nestedFence && isValidFenceOpen(nestedFence[1], nestedFence[2])) {
            mode = "fence";
            fenceChar = nestedFence[1][0];
            fenceLen = nestedFence[1].length;
            fenceReturnMode = "list";
          } else if (hasPotentialReferenceLink(line)) {
            mode = "reflink";
          }
        } else {
          settleUpTo(pendingSplit);
          enterIdleLine(line, start, nextPos);
        }
      } else {
        const nestedFence = INDENTED_FENCE_OPEN.exec(line);
        if (nestedFence && isValidFenceOpen(nestedFence[1], nestedFence[2])) {
          mode = "fence";
          fenceChar = nestedFence[1][0];
          fenceLen = nestedFence[1].length;
          fenceReturnMode = "list";
        } else {
          const topFence = FENCE_OPEN.exec(line);
          if (topFence && isValidFenceOpen(topFence[1], topFence[2])) {
            settleUpTo(start);
            mode = "fence";
            fenceChar = topFence[1][0];
            fenceLen = topFence[1].length;
            fenceReturnMode = "idle";
          } else if (hasPotentialReferenceLink(line)) {
            mode = "reflink";
          }
        }
      }
    } else if (mode === "blockquote") {
      if (blank) {
        sawBlank = true;
        pendingSplit = nextPos;
      } else if (sawBlank) {
        if (BLOCKQUOTE.test(line)) {
          sawBlank = false;
          const qFence = QUOTE_FENCE_OPEN.exec(line);
          if (qFence && isValidFenceOpen(qFence[1], qFence[2])) {
            mode = "fence";
            fenceChar = qFence[1][0];
            fenceLen = qFence[1].length;
            fenceReturnMode = "blockquote";
          } else if (hasPotentialReferenceLink(line)) {
            mode = "reflink";
          }
        } else {
          settleUpTo(pendingSplit);
          enterIdleLine(line, start, nextPos);
        }
      } else {
        const qFence = QUOTE_FENCE_OPEN.exec(line);
        if (qFence && isValidFenceOpen(qFence[1], qFence[2])) {
          mode = "fence";
          fenceChar = qFence[1][0];
          fenceLen = qFence[1].length;
          fenceReturnMode = "blockquote";
        } else if (hasPotentialReferenceLink(line)) {
          mode = "reflink";
        }
      }
    } else if (mode === "indented") {
      if (blank) {
        sawBlank = true;
        pendingSplit = nextPos;
      } else if (sawBlank) {
        if (INDENTED_CODE.test(line)) {
          sawBlank = false;
        } else {
          settleUpTo(pendingSplit);
          enterIdleLine(line, start, nextPos);
        }
      }
    } else if (mode === "html") {
      if (htmlEnd === "blank") {
        if (blank) settleUpTo(nextPos);
      } else if (htmlBlockClosed(line, htmlEnd)) {
        mode = "fence_closed";
      }
    }

    scanPos = nextPos;
    start = nextPos;
    if (mode === "reflink") break;
  }

  return {
    source,
    offset,
    complexSuffix: isComplexMode(mode),
    settled: additions.length ? [...prior.settled, ...additions] : prior.settled,
    _scan: { scanPos, mode, fenceChar, fenceLen, fenceReturnMode, sawBlank, pendingSplit, htmlEnd },
  };
}
