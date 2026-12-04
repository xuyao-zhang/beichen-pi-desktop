export const MATH_DISPLAY_LANG = "beichen-math-display";
export const MATH_INLINE_PREFIX = "\uE000MATH:";
export const MATH_INLINE_SUFFIX = "\uE001";

const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const GFM_TABLE_SEP = /^[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)*\|?|[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)+)[ \t]*$/;

function isFenceOpen(line: string): { char: string; len: number } | null {
  const match = FENCE_LINE.exec(line);
  if (!match) return null;
  const marker = match[1];
  const info = match[2];
  if (marker[0] === "`" && info.includes("`")) return null;
  return { char: marker[0], len: marker.length };
}

function isFenceClose(line: string, char: string, len: number): boolean {
  const trimmed = line.replace(/^ {0,3}/, "");
  if (!trimmed || trimmed[0] !== char) return false;
  let run = 0;
  while (run < trimmed.length && trimmed[run] === char) run++;
  return run >= len && !trimmed.slice(run).trim();
}

function looksLikeTableHeader(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes("|")) return false;
  if (/^#{1,6}\s/.test(trimmed)) return false;
  if (/^>\s/.test(trimmed)) return false;
  return true;
}

/**
 * Fix tight-list GFM tables (e.g. a GFM table immediately after a list item or paragraph line
 * without a blank line) so remark-gfm always renders a real <table> instead of raw pipes.
 */
export function normalizeTightListTables(source: string): string {
  if (!source.includes("|") || !source.includes("-")) return source;
  const lines = source.split("\n");
  const out: string[] = [];
  let fence: { char: string; len: number } | null = null;
  let changed = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/\r$/, "");
    if (fence) {
      if (isFenceClose(line, fence.char, fence.len)) fence = null;
      out.push(raw);
      continue;
    }
    const open = isFenceOpen(line);
    if (open) {
      fence = open;
      out.push(raw);
      continue;
    }

    if (
      i > 0 &&
      i + 1 < lines.length &&
      looksLikeTableHeader(line) &&
      GFM_TABLE_SEP.test(lines[i + 1].replace(/\r$/, ""))
    ) {
      const prevLine = out[out.length - 1]?.replace(/\r$/, "") ?? "";
      if (prevLine.trim() && !prevLine.includes("|")) {
        out.push("");
        changed = true;
      }
    }
    out.push(raw);
  }
  return changed ? out.join("\n") : source;
}

/**
 * Gracefully close unterminated code fences, display math fences, or trailing inline code spans
 * while the active tail block is still streaming, preventing layout jumps and raw-delimiter flicker.
 */
export function stabilizeStreamingMarkdown(source: string): string {
  if (!source) return source;
  const lines = source.split("\n");
  let fence: { char: string; len: number } | null = null;
  let inDisplayMath = false;

  for (const raw of lines) {
    const line = raw.replace(/\r$/, "");
    if (fence) {
      if (isFenceClose(line, fence.char, fence.len)) fence = null;
      continue;
    }
    if (inDisplayMath) {
      if (/^ {0,3}\$\$[ \t]*$/.test(line)) inDisplayMath = false;
      continue;
    }
    const open = isFenceOpen(line);
    if (open) {
      fence = open;
      continue;
    }
    if (/^ {0,3}\$\$[ \t]*$/.test(line)) {
      inDisplayMath = true;
    }
  }

  if (fence) {
    const needsNewline = source.endsWith("\n") ? "" : "\n";
    return source + needsNewline + fence.char.repeat(fence.len);
  }
  if (inDisplayMath) {
    const needsNewline = source.endsWith("\n") ? "" : "\n";
    return source + needsNewline + "$$";
  }

  // Auto-close an unclosed trailing single-backtick inline code span on the last line.
  const lastNewline = source.lastIndexOf("\n");
  const tail = source.slice(lastNewline + 1);
  let singleTicks = 0;
  for (let i = 0; i < tail.length; i++) {
    if (tail[i] === "\\" && i + 1 < tail.length) { i++; continue; }
    if (tail[i] === "`") {
      let run = 1;
      while (i + run < tail.length && tail[i + run] === "`") run++;
      if (run === 1) singleTicks++;
      i += run - 1;
    }
  }
  if (singleTicks % 2 === 1 && !tail.endsWith("`")) {
    return source + "`";
  }
  return source;
}

function makeCodeSpan(content: string): string {
  let maxRun = 0;
  for (let i = 0; i < content.length; i++) {
    if (content[i] === "`") {
      let run = 1;
      while (i + run < content.length && content[i + run] === "`") run++;
      if (run > maxRun) maxRun = run;
      i += run - 1;
    }
  }
  const ticks = "`".repeat(maxRun + 1);
  const pad = content.startsWith("`") || content.endsWith("`") ? " " : "";
  return `${ticks}${pad}${content}${pad}${ticks}`;
}

function makeMathDisplayFence(tex: string): string {
  let maxRun = 2;
  const matches = tex.match(/`+/g);
  if (matches) {
    for (const run of matches) if (run.length > maxRun) maxRun = run.length;
  }
  const fence = "`".repeat(maxRun + 1);
  return `\n\n${fence}${MATH_DISPLAY_LANG}\n${tex.trim()}\n${fence}\n\n`;
}

function looksLikeCurrencySpan(inner: string): boolean {
  // Reject currency ranges like "$5 and $10" or "$100, $200" where inner starts with a number followed by prose words.
  return /^\d[\d,.]*(?:\s+(?:and|or|to|vs\.?|per|for|in|of|more|less|plus)\b|,?\s+[a-zA-Z]{2,})/i.test(inner.trim());
}

/**
 * Protect TeX math expressions (`$$...$$`, `\[...\]`, `$...$`, `\(...\)`) outside code blocks/spans
 * before CommonMark parses `_`, `*`, and `\\`.
 */
export function extractMathDelimiters(source: string): string {
  if (!source.includes("$") && !source.includes("\\[") && !source.includes("\\(")) return source;

  let out = "";
  let i = 0;
  const len = source.length;
  let atLineStart = true;

  while (i < len) {
    // 1. Skip fenced code blocks untouched.
    if (atLineStart) {
      const lineEnd = source.indexOf("\n", i);
      const endOfLine = lineEnd === -1 ? len : lineEnd;
      const line = source.slice(i, endOfLine).replace(/\r$/, "");
      const open = isFenceOpen(line);
      if (open) {
        let pos = lineEnd === -1 ? len : lineEnd + 1;
        while (pos < len) {
          const nextEnd = source.indexOf("\n", pos);
          const curEnd = nextEnd === -1 ? len : nextEnd;
          const curLine = source.slice(pos, curEnd).replace(/\r$/, "");
          pos = nextEnd === -1 ? len : nextEnd + 1;
          if (isFenceClose(curLine, open.char, open.len)) break;
        }
        out += source.slice(i, pos);
        i = pos;
        atLineStart = true;
        continue;
      }
    }

    const ch = source[i];

    // 2. Skip inline code spans untouched.
    if (ch === "`") {
      let run = 1;
      while (i + run < len && source[i + run] === "`") run++;
      const ticks = "`".repeat(run);
      const close = source.indexOf(ticks, i + run);
      if (close !== -1) {
        const end = close + run;
        out += source.slice(i, end);
        atLineStart = source[end - 1] === "\n";
        i = end;
        continue;
      }
      out += ticks;
      i += run;
      atLineStart = false;
      continue;
    }

    // 3. Preserve escaped characters (except \[ and \( which open TeX math).
    if (ch === "\\" && i + 1 < len) {
      const next = source[i + 1];
      if (next === "[") {
        const close = source.indexOf("\\]", i + 2);
        if (close !== -1) {
          const tex = source.slice(i + 2, close);
          if (tex.trim()) {
            out += makeMathDisplayFence(tex);
            i = close + 2;
            atLineStart = i < len && source[i - 1] === "\n";
            continue;
          }
        }
      } else if (next === "(") {
        const close = source.indexOf("\\)", i + 2);
        if (close !== -1) {
          const tex = source.slice(i + 2, close);
          if (tex.trim() && !tex.includes("\n\n")) {
            out += makeCodeSpan(MATH_INLINE_PREFIX + tex.trim() + MATH_INLINE_SUFFIX);
            i = close + 2;
            atLineStart = false;
            continue;
          }
        }
      } else if (next === "$") {
        out += "\\$";
        i += 2;
        atLineStart = false;
        continue;
      }
    }

    // 4. Display math $$...$$
    if (ch === "$" && source[i + 1] === "$") {
      let close = source.indexOf("$$", i + 2);
      while (close !== -1 && source[close - 1] === "\\") {
        close = source.indexOf("$$", close + 2);
      }
      if (close !== -1) {
        const tex = source.slice(i + 2, close);
        if (tex.trim()) {
          out += makeMathDisplayFence(tex);
          i = close + 2;
          atLineStart = false;
          continue;
        }
      }
    }

    // 5. Inline math $...$
    if (ch === "$" && source[i + 1] !== "$") {
      const next = source[i + 1];
      const prev = i > 0 ? source[i - 1] : "";
      if (next && !/[\s$]/.test(next) && prev !== "\\") {
        let close = -1;
        for (let j = i + 1; j < len; j++) {
          if (source[j] === "\\" && j + 1 < len) { j++; continue; }
          if (source[j] === "\n" && source[j + 1] === "\n") break;
          if (source[j] === "$") {
            if (source[j + 1] === "$") break;
            if (!/\s/.test(source[j - 1]) && !/[0-9]/.test(source[j + 1] ?? "")) {
              close = j;
            }
            break;
          }
        }
        if (close !== -1) {
          const inner = source.slice(i + 1, close);
          if (inner.trim() && !looksLikeCurrencySpan(inner)) {
            out += makeCodeSpan(MATH_INLINE_PREFIX + inner + MATH_INLINE_SUFFIX);
            i = close + 1;
            atLineStart = false;
            continue;
          }
        }
      }
    }

    out += ch;
    atLineStart = ch === "\n";
    i++;
  }
  return out;
}

export function preprocessMarkdown(source: string, streaming = false): string {
  const stabilized = streaming ? stabilizeStreamingMarkdown(source) : source;
  const withTables = normalizeTightListTables(stabilized);
  return extractMathDelimiters(withTables);
}
