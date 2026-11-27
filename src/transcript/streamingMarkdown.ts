interface MarkdownBlock {
  offset: number;
  source: string;
}

export interface MarkdownStream {
  source: string;
  settled: readonly MarkdownBlock[];
  offset: number;
  complexSuffix: boolean;
}

export const emptyMarkdownStream: MarkdownStream = { source: "", settled: [], offset: 0, complexSuffix: false };

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CONTEXTUAL_LINE = /^(?:\t| {4}| {0,3}(?:>|<|(?:[-+*]|\d{1,9}[.)])(?:[\t ]|$)))/;

/** Split only fully delimited, independent blocks. The final source stays intact. */
export function advanceMarkdownStream(previous: MarkdownStream, source: string): MarkdownStream {
  const prior = source.startsWith(previous.source) ? previous : emptyMarkdownStream;
  if (prior.source === source) return prior;
  if (prior.complexSuffix) return { ...prior, source };

  let fence: string | undefined;
  let nonempty = false;
  let offset = prior.offset;
  const additions: MarkdownBlock[] = [];
  for (let start = offset; start < source.length;) {
    const newline = source.indexOf("\n", start);
    if (newline === -1) break;
    const line = source.slice(start, newline).replace(/\r$/, "");
    const match = FENCE.exec(line);
    if (fence) {
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length && !match[2].trim()) fence = undefined;
    } else if (!line.trim()) {
      if (nonempty) additions.push({ offset, source: source.slice(offset, newline + 1) });
      offset = newline + 1;
      nonempty = false;
    } else if (CONTEXTUAL_LINE.test(line) || line.includes("[")) {
      return { source, offset, complexSuffix: true, settled: additions.length ? [...prior.settled, ...additions] : prior.settled };
    } else {
      nonempty = true;
      if (match && (match[1][0] === "~" || !match[2].includes("`"))) fence = match[1];
    }
    start = newline + 1;
  }
  return { source, offset, complexSuffix: false, settled: additions.length ? [...prior.settled, ...additions] : prior.settled };
}
