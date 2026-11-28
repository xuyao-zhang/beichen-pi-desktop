import type { ReviewCopy } from "./reviewCopy";

type CopyKey = { [Key in keyof ReviewCopy]: ReviewCopy[Key] extends string ? Key : never }[keyof ReviewCopy];

// The review service speaks English to keep its contract stable. The desktop
// maps each known refusal to bilingual copy and keeps any other message as is.
const KNOWN: [RegExp, CopyKey][] = [
  [/This diff changed|This hunk no longer matches|does not exist in this diff|Select a current diff/i, "staleDiff"],
  [/Wait for the current run to finish/i, "waitRun"],
  [/Wait for the workspace to finish switching/i, "waitSwitch"],
  [/cannot be (?:changed|discarded) from this view|Select the matching staged or unstaged diff/i, "unavailableAction"],
  [/requires an active full Code session/i, "scopeUnavailable"],
  [/Unstage the change first/i, "worktreeOnly"],
  [/Turn off Ignore whitespace/i, "noWhitespaceDiscard"],
  [/whole new file instead of one hunk/i, "untrackedHunk"],
  [/Select between 1 and 50 saved review comments/i, "commentLimit"],
  [/review comment is no longer available/i, "commentGone"],
  [/not in a Git repository/i, "noRepository"],
];

export function reviewFailure(text: ReviewCopy, error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const message = raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "").trim();
  const known = KNOWN.find(([pattern]) => pattern.test(message));
  return known ? text[known[1]] : message || text.unavailableAction;
}

/** True when a refusal means the reviewed revision is stale and the view should reload. */
export const isStaleReview = (error: unknown) =>
  /This diff changed|This hunk no longer matches|does not exist in this diff/i.test(error instanceof Error ? error.message : String(error ?? ""));
