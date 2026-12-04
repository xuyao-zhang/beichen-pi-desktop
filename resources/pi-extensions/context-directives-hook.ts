import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { MessageLike } from "./context-budget.ts";

/**
 * Phase 4.0 pass-through stub (replaced exclusively by w4-context-xray).
 * Non-destructively applies per-session pin / Stage-1 mask / evict directives
 * from <sessionDir>/<sessionId>.xray.json without mutating JSONL.
 */
export function applyContextDirectives(messages: MessageLike[], _sessionCtx: ExtensionContext): MessageLike[] {
  return messages;
}
