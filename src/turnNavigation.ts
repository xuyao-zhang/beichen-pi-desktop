/**
 * "[" and "]" move between user turns in the transcript (field study: Antigravity
 * "Jump to previous/next prompt", Codex turn minimap).
 *
 * `turns` are row indexes of user turns in transcript order; `anchor` is the
 * row at the top of the viewport and how far it is scrolled past its start.
 * Previous goes to the start of the turn being read when it is scrolled into,
 * otherwise to the turn before; next goes to the first turn below the anchor.
 */
const AT_START = 8;

export function adjacentTurn(turns: readonly number[], anchor: { index: number; offset: number } | undefined, direction: "previous" | "next") {
  if (!turns.length) return undefined;
  if (!anchor) return direction === "next" ? turns[0] : turns.at(-1);
  if (direction === "next") return turns.find((index) => index > anchor.index);
  if (turns.includes(anchor.index) && anchor.offset > AT_START) return anchor.index;
  for (let position = turns.length - 1; position >= 0; position--) {
    if (turns[position] < anchor.index) return turns[position];
  }
  return undefined;
}

/** The turn keys act only outside text entry and only without command modifiers (AltGr layouts allowed). */
export function turnKey(event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; altGraph?: boolean },
  target: Element | null): "previous" | "next" | undefined {
  if (event.key !== "[" && event.key !== "]") return undefined;
  if ((event.ctrlKey || event.metaKey || event.altKey) && !event.altGraph) return undefined;
  if (target && (target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], .xterm") || (target as HTMLElement).isContentEditable)) {
    return undefined;
  }
  return event.key === "[" ? "previous" : "next";
}
