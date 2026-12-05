export interface ParsedArenaThink {
  thoughts: string[];
  answer: string;
  thinkingInProgress: boolean;
}

const COMPLETE_THINK_RE = /<think\b[^>]*>([\s\S]*?)<\/think>/gi;
const OPEN_THINK_RE = /<think\b[^>]*>([\s\S]*)$/i;

/**
 * Separates `<think>...</think>` reasoning blocks (including an unclosed
 * streaming `<think>...` block) from the visible Arena contender reply so raw
 * XML tags never leak into the side-by-side panes or line diffs.
 */
export function parseArenaThinkBlocks(raw: string): ParsedArenaThink {
  if (!raw || !/<think\b/i.test(raw)) {
    return { thoughts: [], answer: raw || "", thinkingInProgress: false };
  }

  const thoughts: string[] = [];
  let remainder = raw.replace(COMPLETE_THINK_RE, (_match, inner: string) => {
    const cleaned = inner.trim();
    if (cleaned) thoughts.push(cleaned);
    return "\n";
  });

  let thinkingInProgress = false;
  const openMatch = remainder.match(OPEN_THINK_RE);
  if (openMatch) {
    thinkingInProgress = true;
    const cleaned = openMatch[1].trim();
    if (cleaned) thoughts.push(cleaned);
    remainder = remainder.slice(0, openMatch.index);
  }

  // Strip any stray closing </think> tag if a model emitted an unmatched tag.
  const answer = remainder.replace(/<\/think>/gi, "").replace(/^\s+/, "").trimEnd();
  return { thoughts, answer, thinkingInProgress };
}
