import type { WorkbenchCheckpoint } from "./rewindTypes.ts";

const DOUBLE_ESCAPE_MS = 650;

export function rewindEscapeTap(previous: number | null, now: number, input: {
  key: string;
  composerFocused: boolean;
  draft: string;
  attachments: number;
  modal: boolean;
  busy: boolean;
  composing: boolean;
  repeat: boolean;
  modified: boolean;
}) {
  if (input.key !== "Escape" || !input.composerFocused || input.draft.trim() || input.attachments ||
      input.modal || input.busy || input.composing || input.repeat || input.modified) {
    return { previous: null, open: false };
  }
  const elapsed = previous === null ? Infinity : now - previous;
  if (elapsed >= 0 && elapsed <= DOUBLE_ESCAPE_MS) return { previous: null, open: true };
  return { previous: now, open: false };
}

export function chronologicalCheckpoints(checkpoints: WorkbenchCheckpoint[], sessionId: string) {
  return checkpoints.filter((checkpoint) => checkpoint.sessionId === sessionId).sort((left, right) =>
    left.createdAt - right.createdAt || left.id.localeCompare(right.id));
}
