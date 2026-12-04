import type { MessageLike } from "./context-budget.ts";

/**
 * Phase 4.0 pass-through stub (replaced exclusively by w4-reliability-shield).
 * Extracts inline <think>/<thought>/<|thought|> outside Markdown code fences
 * into native thinking blocks before ghost/quantum transforms run.
 */
export function normalizeInlineThinkBlocks(message: MessageLike): MessageLike {
  return message;
}
