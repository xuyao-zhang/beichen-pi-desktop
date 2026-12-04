import type { SteeringQueue } from "../../sessionControlsTypes";
import type { Locale, WorkbenchSession } from "../../types";

const MAX_QUEUED = 32;
const MAX_QUEUED_TEXT = 4_000;

export const EMPTY_STEERING_QUEUE: SteeringQueue = Object.freeze({ steering: [], followUp: [] }) as SteeringQueue;

function queuedTexts(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .slice(0, MAX_QUEUED)
    .map((item) => (item.length > MAX_QUEUED_TEXT ? `${item.slice(0, MAX_QUEUED_TEXT - 1)}…` : item));
}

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

export function reportRunError(error: unknown, locale: Locale, setToast: (message: string | null) => void) {
  void import("../../sessionControlsState").then(
    ({ describeRunError }) => setToast(describeRunError(error, locale)),
    () => setToast(error instanceof Error ? error.message : String(error)),
  );
}
