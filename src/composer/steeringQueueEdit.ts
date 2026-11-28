import type { SteeringQueue } from "../sessionControlsTypes.ts";

/**
 * Editing one queued message (S09). Pi keeps the queue; its RPC can only take the whole queue back
 * (`clear_queue`), so a single message is edited or removed by taking the queue back and queuing the
 * other messages again in their original order and kind. A message is never sent twice: what was taken
 * back is either queued again, moved into the composer, or held by the Undo notice.
 */
export type QueuedKind = "steer" | "followUp";

export interface QueuedMessage { kind: QueuedKind; text: string }

export function queuedMessages(queue: SteeringQueue): QueuedMessage[] {
  return [
    ...queue.steering.map((text) => ({ kind: "steer" as const, text })),
    ...queue.followUp.map((text) => ({ kind: "followUp" as const, text })),
  ];
}

/**
 * The plan for acting on the message shown at `index` (in the queue as displayed) once Pi has handed
 * the whole queue back. The shown queue can be stale by the time Pi answers (a message may have been
 * delivered meanwhile), so the target is matched by kind and text in what Pi returned; when it is no
 * longer there, everything returned is queued again and nothing is taken.
 */
export function planQueueEdit(shown: SteeringQueue, index: number, returned: SteeringQueue):
  { taken?: QueuedMessage; requeue: QueuedMessage[] } {
  const target = queuedMessages(shown)[index];
  const messages = queuedMessages(returned);
  const at = target ? messages.findIndex((message) => message.kind === target.kind && message.text === target.text) : -1;
  if (at < 0) return { requeue: messages };
  return { taken: messages[at], requeue: messages.filter((_, position) => position !== at) };
}

/** Pi's prompt command for queuing a message again while the run continues. */
export function requeueCommand(message: QueuedMessage) {
  return { type: "prompt", message: message.text, streamingBehavior: message.kind } as const;
}
