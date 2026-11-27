import type { WorkbenchCheckpoint, WorkbenchCheckpointSummary } from "./rewindTypes.ts";
import type { WorkbenchSessionTree } from "./types.ts";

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

const SUMMARY_CONTENT_ROLES = new Set(["user", "assistant", "toolResult", "bashExecution", "message", "custom_message", "compaction", "branch_summary"]);

export function canSummarizeCheckpoint(tree: WorkbenchSessionTree | null, checkpoint: WorkbenchCheckpoint | undefined) {
  if (!tree?.leafId || !checkpoint?.entryId || checkpoint.sessionId !== tree.sessionId) return false;
  const byId = new Map(tree.nodes.map((node) => [node.id, node]));
  if (byId.size !== tree.nodes.length) return false;
  const seen = new Set<string>();
  let hasSuffix = false;
  let id: string | null = tree.leafId;
  while (id && !seen.has(id)) {
    const node = byId.get(id);
    if (!node) return false;
    if (id === checkpoint.entryId) return hasSuffix;
    hasSuffix ||= typeof node.messageTimestamp === "number" || SUMMARY_CONTENT_ROLES.has(node.role);
    seen.add(id);
    id = node.parentId;
  }
  return false;
}

export function savedSummarySession(result: WorkbenchCheckpointSummary, checkpointId: string) {
  return result.checkpointId === checkpointId && result.cancelled === false && result.summaryEntryId && result.session?.id
    ? result.session : null;
}
