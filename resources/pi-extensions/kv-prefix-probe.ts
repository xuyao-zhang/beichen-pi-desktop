import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { MessageLike } from "./context-budget.ts";

export interface PrefixProbeState {
  lastSystemHash: string;
  lastToolsHash: string;
  lastMessageHashes: string[];
  turnCount: number;
}

export interface PrefixProbeResult {
  zone0Tokens: number;
  zone1Tokens: number;
  zone2Tokens: number;
  prefixStableTokens: number;
  prefixStabilityPct: number;
  prefixBrokenAt: "none" | "system" | "tools" | "history" | "compaction";
  uncachedDeltaTokens: number;
}

export function createPrefixProbeState(): PrefixProbeState {
  return { lastSystemHash: "", lastToolsHash: "", lastMessageHashes: [], turnCount: 0 };
}

/**
 * Phase 4.0 stub (replaced exclusively by w4-kv-local-engine).
 * Binding VETO-2 rule: Zone 2 ephemeral payloads MUST NEVER mutate systemPrompt
 * or persist into JSONL; they are appended strictly after messages[last] on the
 * outgoing request only.
 */
export function appendEphemeralZone2Tail(messages: MessageLike[], _ctx: ExtensionContext): MessageLike[] {
  return messages;
}

/** Phase 4.0 pass-through stub (replaced exclusively by w4-kv-local-engine). */
export function computePrefixProbe(
  _systemPrompt: string,
  _tools: ReadonlyArray<{ name: string; description?: string; parameters?: unknown }>,
  _messages: readonly MessageLike[],
  _state: PrefixProbeState,
): PrefixProbeResult | null {
  return null;
}
