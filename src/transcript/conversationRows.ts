import type { ConversationEntry } from "../reasoningView";
import type { AgentMessage } from "../types";
import type { TranscriptRow } from "./WorkbenchTranscriptViewport";

export type ConversationRow =
  | { kind: "message"; entry: ConversationEntry; live: boolean }
  | { kind: "tool-activity" }
  | { kind: "silent-run" };

function messageKey(message: AgentMessage) {
  return `message:${message.role}:${message.timestamp ?? 0}`;
}

function estimatedHeight(entry: ConversationEntry) {
  if (entry.message.role === "branchSummary" || entry.message.role === "compactionSummary") return 60;
  let textLength = 0;
  let hasReasoning = false;
  let hasTools = false;
  for (const block of Array.isArray(entry.message.content) ? entry.message.content : []) {
    if (block?.type === "text") textLength += typeof block.text === "string" ? block.text.length : 0;
    if (block?.type === "thinking") hasReasoning ||= Boolean(block.thinking);
    if (block?.type === "toolCall") hasTools = true;
  }
  if (typeof entry.message.content === "string") textLength = entry.message.content.length;
  if (entry.thinkingOnly) textLength = 0;
  if (!textLength && !hasReasoning && !hasTools && !entry.message.errorMessage) return 1;
  return 48 + (hasReasoning ? 125 : 0) + (hasTools ? 44 : 0) + Math.min(360, Math.floor(textLength / 84) * 20);
}

export function createConversationRows(entries: readonly ConversationEntry[]) {
  const occurrences = new Map<string, number>();
  const rows: TranscriptRow<ConversationRow>[] = entries.map((entry) => {
    const key = messageKey(entry.message);
    const index = occurrences.get(key) ?? 0;
    occurrences.set(key, index + 1);
    return { id: `${key}:${index}`, estimatedHeight: estimatedHeight(entry), value: { kind: "message", entry, live: false } };
  });
  return {
    rows,
    live(entry: ConversationEntry): TranscriptRow<ConversationRow> {
      const key = messageKey(entry.message);
      return {
        id: `${key}:${occurrences.get(key) ?? 0}`,
        estimatedHeight: 160,
        value: { kind: "message", entry, live: true },
      };
    },
  };
}
