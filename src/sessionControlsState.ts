import type { AgentMessage, Locale, WorkbenchSession, WorkbenchSessionTree } from "./types.ts";
import type { SteeringQueue } from "./sessionControlsTypes.ts";
import { sessionControlsCopy } from "./sessionControlsCopy.ts";

const MAX_QUEUED = 32;
const MAX_QUEUED_TEXT = 4_000;

/** Session IDs from the current session up through every listed parent. */
export function sessionLineage(sessions: readonly Pick<WorkbenchSession, "id" | "parentSessionId">[], currentId: string | undefined) {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const lineage = new Set<string>();
  let cursor = currentId;
  while (cursor && byId.has(cursor) && !lineage.has(cursor)) {
    lineage.add(cursor);
    cursor = byId.get(cursor)?.parentSessionId;
  }
  return lineage;
}

function queuedTexts(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .slice(0, MAX_QUEUED).map((item) => item.length > MAX_QUEUED_TEXT ? `${item.slice(0, MAX_QUEUED_TEXT - 1)}…` : item);
}

export const EMPTY_STEERING_QUEUE: SteeringQueue = Object.freeze({ steering: [], followUp: [] }) as SteeringQueue;

/** Normalizes Pi's `queue_update` event. Unknown shapes clear the visible queue. */
export function steeringQueueFromEvent(event: unknown): SteeringQueue {
  if (!event || typeof event !== "object") return EMPTY_STEERING_QUEUE;
  const value = event as { steering?: unknown; followUp?: unknown };
  const steering = queuedTexts(value.steering);
  const followUp = queuedTexts(value.followUp);
  return steering.length || followUp.length ? { steering, followUp } : EMPTY_STEERING_QUEUE;
}

export function queuedCount(queue: SteeringQueue) {
  return queue.steering.length + queue.followUp.length;
}

/** Puts drafts that Pi returned from `clear_queue` back ahead of the current composer text. */
export function mergeQueuedIntoDraft(queue: SteeringQueue, draft: string) {
  return [...queue.steering, ...queue.followUp, draft].filter((part) => part.trim()).join("\n\n");
}

/**
 * Finds the rendered transcript row for a native Pi entry. Entries that have no
 * row of their own (tool results, compaction markers) resolve to the closest
 * rendered ancestor on the active branch. Entries on other branches return
 * undefined because the transcript shows only the active branch.
 */
export function transcriptRowForEntry(
  entryId: string,
  tree: WorkbenchSessionTree | null,
  rows: readonly { id: string; message?: AgentMessage }[],
  messageNodes: ReadonlyMap<AgentMessage, string>,
) {
  if (!tree?.leafId) return undefined;
  const byId = new Map(tree.nodes.map((node) => [node.id, node]));
  const active = new Set<string>();
  for (let cursor: string | null = tree.leafId; cursor && byId.has(cursor) && !active.has(cursor); cursor = byId.get(cursor)?.parentId ?? null) {
    active.add(cursor);
  }
  if (!active.has(entryId)) return undefined;
  const rowByEntry = new Map<string, string>();
  for (const row of rows) {
    const id = row.message ? messageNodes.get(row.message) : undefined;
    if (id) rowByEntry.set(id, row.id);
  }
  const seen = new Set<string>();
  for (let cursor: string | null = entryId; cursor && !seen.has(cursor); cursor = byId.get(cursor)?.parentId ?? null) {
    seen.add(cursor);
    const row = rowByEntry.get(cursor);
    if (row) return row;
  }
  // A match before the first rendered row (for example a compaction summary at
  // the root) reveals the first row so the reader lands at the right place.
  return rows[0]?.id;
}

export function isStoppedMessage(message: Pick<AgentMessage, "role" | "stopReason">) {
  return message.role === "assistant" && message.stopReason === "aborted";
}

export function parseCompactCommand(text: string) {
  const match = /^\/compact(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return undefined;
  const instructions = match[1]?.trim();
  return instructions ? { instructions: instructions.slice(0, 2_000) } : {};
}

export function formatCharacterCount(count: number, locale: Locale) {
  return new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en").format(Math.max(0, Math.floor(count)));
}

export function formatTokens(value: number | null | undefined, locale: Locale) {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en", { notation: value >= 10_000 ? "compact" : "standard",
    maximumFractionDigits: 1 }).format(Math.max(0, Math.round(value)));
}

/** Roving focus for small menus: arrows wrap, Home/End jump. */
export function nextMenuIndex(current: number, key: string, count: number) {
  if (count <= 0) return -1;
  if (key === "ArrowDown") return (current + 1 + count) % count;
  if (key === "ArrowUp") return (current - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return current;
}

/** Keeps a floating menu inside the viewport with an 8px margin. */
export function clampMenuPosition(x: number, y: number, width: number, height: number, viewportWidth: number, viewportHeight: number) {
  const margin = 8;
  return {
    left: Math.max(margin, Math.min(x, viewportWidth - width - margin)),
    top: Math.max(margin, Math.min(y, viewportHeight - height - margin)),
  };
}

const IPC_PREFIX = /^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/;

/**
 * Turns run-control failures from the main process into bilingual copy. Unknown
 * messages keep their text without Electron's IPC wrapper.
 */
export function describeRunError(error: unknown, locale: Locale) {
  const text = sessionControlsCopy(locale);
  const raw = (error instanceof Error ? error.message : typeof error === "string" ? error : "").replace(IPC_PREFIX, "").trim();
  if (raw.includes("消息发送已取消")) return text.sendCancelled;
  if (raw.includes("正在停止当前运行")) return text.stopInProgress;
  if (raw.includes("会话正在切换")) return text.sessionSwitching;
  if (raw.includes("请在当前回合结束后再切换模型或思考强度")) return text.selectionBusy;
  if (/^Nothing to compact/i.test(raw)) return text.compactNothing;
  if (/^Already compacted/i.test(raw)) return text.compactAlready;
  if (/^Compaction cancelled/i.test(raw)) return text.compactCancelled;
  return raw || (locale === "zh" ? "操作失败" : "The action failed.");
}
