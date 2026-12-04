import { createHash } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { estimateMessageTokens, estimateTextTokens, estimateToolTokens, type MessageLike } from "./context-budget.ts";

export interface PrefixProbeState {
  lastSystemHash: string;
  lastToolsHash: string;
  lastMessageHashes: string[];
  lastMessageTokens?: number[];
  lastSystemTokens?: number;
  lastZone0Tokens?: number;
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

export interface ToolDefinitionLike {
  name: string;
  description?: string;
  parameters?: unknown;
  [key: string]: unknown;
}

const ZONE2_BUS_KEY = Symbol.for("beichen.pi.kvPrefix.zone2Bus");
const ZONE2_ORDER = [
  "plan-mode",
  "plan-reinjection",
  "rules-delta",
  "grill-me",
  "memory",
  "composer-suggestion",
] as const;

interface Zone2Bus {
  active: boolean;
  sessions: Map<string, Map<string, string>>;
}

function getZone2Bus(): Zone2Bus {
  const host = globalThis as typeof globalThis & { [ZONE2_BUS_KEY]?: Zone2Bus };
  if (!host[ZONE2_BUS_KEY]) {
    host[ZONE2_BUS_KEY] = { active: false, sessions: new Map() };
  }
  return host[ZONE2_BUS_KEY]!;
}

/** True when context-modes.ts has mounted the Zone 2 tail consumer in this process. */
export function isZone2TailActive(): boolean {
  return getZone2Bus().active;
}

/** Explicit toggle for test suites that mount/unmount Zone 2 tail injection. */
export function setZone2TailActive(active: boolean): void {
  getZone2Bus().active = Boolean(active);
}

/** Store or remove a per-turn ephemeral Zone 2 payload in memory (never written to JSONL or systemPrompt). */
export function setZone2Segment(sessionId: string | undefined, key: string, text: string | null | undefined): void {
  const sid = sessionId && sessionId.trim() ? sessionId.trim() : "__default__";
  const bus = getZone2Bus();
  let map = bus.sessions.get(sid);
  const cleaned = typeof text === "string" ? text.trim() : "";
  if (!cleaned) {
    if (map) {
      map.delete(key);
      if (map.size === 0) bus.sessions.delete(sid);
    }
    return;
  }
  if (!map) {
    map = new Map();
    bus.sessions.set(sid, map);
  }
  map.set(key, cleaned);
}

export function getZone2Segments(sessionId: string | undefined): Array<{ key: string; text: string }> {
  const sid = sessionId && sessionId.trim() ? sessionId.trim() : "__default__";
  const map = getZone2Bus().sessions.get(sid);
  if (!map || map.size === 0) return [];
  const entries = [...map.entries()];
  const rank = (key: string) => {
    const idx = (ZONE2_ORDER as readonly string[]).indexOf(key);
    return idx >= 0 ? idx : ZONE2_ORDER.length;
  };
  entries.sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
  return entries.map(([key, text]) => ({ key, text }));
}

export function clearZone2Session(sessionId?: string): void {
  const bus = getZone2Bus();
  if (!sessionId) {
    bus.sessions.clear();
    return;
  }
  bus.sessions.delete(sessionId);
}

export function isZone2Message(message: MessageLike | undefined): boolean {
  return Boolean(message && (message as { __beichenZone2?: unknown }).__beichenZone2 === true);
}

export function createPrefixProbeState(): PrefixProbeState {
  getZone2Bus().active = true;
  return {
    lastSystemHash: "",
    lastToolsHash: "",
    lastMessageHashes: [],
    lastMessageTokens: [],
    lastSystemTokens: 0,
    lastZone0Tokens: 0,
    turnCount: 0,
  };
}

/**
 * Binding VETO-2 rule: Zone 2 ephemeral payloads MUST NEVER mutate systemPrompt
 * or persist into JSONL; they are appended strictly after messages[last] on the
 * outgoing request only, keeping [Zone 0] + [Turn 1..N] 100% byte-identical and monotonic.
 */
export function appendEphemeralZone2Tail(messages: MessageLike[], ctx?: ExtensionContext): MessageLike[] {
  const sessionId = ctx?.sessionManager?.getSessionId?.() ?? "__default__";
  const segments = getZone2Segments(sessionId);
  const hasTrailingZone2 = messages.length > 0 && isZone2Message(messages[messages.length - 1]);
  if (segments.length === 0) {
    return hasTrailingZone2 ? messages.filter((msg) => !isZone2Message(msg)) : messages;
  }

  const baseMessages = hasTrailingZone2 ? messages.filter((msg) => !isZone2Message(msg)) : messages;
  const body = segments
    .map(({ key, text }) => `<zone2_item kind="${key}">\n${text}\n</zone2_item>`)
    .join("\n\n");
  const envelope = `<beichen_ephemeral_context zone="2">\n${body}\n</beichen_ephemeral_context>`;

  const tailMessage: MessageLike & { __beichenZone2: true } = {
    role: "user",
    content: [{ type: "text", text: envelope }],
    timestamp: 0,
    __beichenZone2: true,
  };
  return [...baseMessages, tailMessage];
}

function canonicalizeJson(value: unknown, depth = 0): unknown {
  if (depth > 24 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeJson(item, depth + 1));
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const val = record[key];
    if (val !== undefined) sorted[key] = canonicalizeJson(val, depth + 1);
  }
  return sorted;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Deterministically sort tool definitions by name and canonicalize parameter JSON keys. */
export function canonicalizeTools<T extends ToolDefinitionLike>(tools: readonly T[]): T[] {
  return [...tools]
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
    .map((tool) => ({
      ...tool,
      name: String(tool.name || ""),
      ...(tool.description !== undefined ? { description: String(tool.description) } : {}),
      ...(tool.parameters !== undefined ? { parameters: canonicalizeJson(tool.parameters) } : {}),
    }));
}

function compactSchemaNode(node: unknown, depth = 0): unknown {
  if (depth > 16 || node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((item) => compactSchemaNode(item, depth + 1));
  const record = node as Record<string, unknown>;
  const compact: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    if (
      key === "examples"
      || key === "default"
      || key === "title"
      || key === "$comment"
      || key === "description"
      || key === "additionalProperties"
    ) {
      continue;
    }
    const val = record[key];
    if (val === undefined) continue;
    compact[key] = compactSchemaNode(val, depth + 1);
  }
  return compact;
}

export function isCompactToolProfileActive(contextWindow?: number): boolean {
  if (process.env.BEICHEN_COMPACT_TOOLS === "1") return true;
  if (process.env.BEICHEN_COMPACT_TOOLS === "0") return false;
  return typeof contextWindow === "number" && Number.isFinite(contextWindow) && contextWindow > 0 && contextWindow <= 32_768;
}

/**
 * Compact Tool Profile for smaller local context windows (n_ctx <= 32K).
 * Preserves every tool name, required field, enum, and parameter type while trimming
 * verbose prose descriptions so tool schemas take >= 50% fewer Zone 0 tokens.
 */
export function buildCompactToolProfile<T extends ToolDefinitionLike>(
  tools: readonly T[],
  contextWindow?: number,
): T[] {
  const canonical = canonicalizeTools(tools);
  if (!isCompactToolProfileActive(contextWindow)) return canonical;
  return canonical.map((tool) => {
    const desc = typeof tool.description === "string"
      ? (tool.description.split(/(?:\.\s+|\n|；|。)/)[0]?.trim() || tool.description.trim()).slice(0, 36)
      : undefined;
    const compact: Record<string, unknown> = {
      name: tool.name,
      ...(desc ? { description: desc } : {}),
      ...(tool.parameters !== undefined ? { parameters: compactSchemaNode(tool.parameters) } : {}),
    };
    return compact as T;
  });
}

function hashMessageCanonical(message: MessageLike): string {
  const wire: Record<string, unknown> = {
    role: message.role ?? "",
    content: canonicalizeJson(message.content ?? ""),
  };
  if (typeof message.toolCallId === "string") wire.toolCallId = message.toolCallId;
  if (typeof message.toolName === "string") wire.toolName = message.toolName;
  if (typeof message.isError === "boolean") wire.isError = message.isError;
  return sha256(JSON.stringify(wire));
}

export function hashSystemPrompt(systemPrompt: string): string {
  return sha256(String(systemPrompt || ""));
}

export function hashCanonicalTools(tools: ReadonlyArray<ToolDefinitionLike>): string {
  const canonical = canonicalizeTools(tools).map((tool) => ({
    name: tool.name,
    description: tool.description ?? "",
    parameters: tool.parameters ?? null,
  }));
  return sha256(JSON.stringify(canonical));
}

/**
 * Computes exact SHA-256 longest-common-prefix across Zone 0 (systemPrompt + canonical tools[]),
 * Zone 1 (monotonic history), and Zone 2 (ephemeral tail), emitting BEICHEN_CONTEXT_REPORT v2 metrics.
 */
export function computePrefixProbe(
  systemPrompt: string,
  tools: ReadonlyArray<{ name: string; description?: string; parameters?: unknown }>,
  messages: readonly MessageLike[],
  state: PrefixProbeState,
): PrefixProbeResult {
  const canonicalTools = canonicalizeTools(tools);
  const systemHash = hashSystemPrompt(systemPrompt);
  const toolsHash = hashCanonicalTools(canonicalTools);

  const systemTokens = estimateTextTokens(systemPrompt || "");
  const toolsTokens = estimateToolTokens(
    canonicalTools.map((t) => ({
      name: t.name,
      description: t.description ?? "",
      parameters: t.parameters ?? {},
    })),
  );
  const zone0Tokens = systemTokens + toolsTokens;

  const zone1Messages: MessageLike[] = [];
  const zone2Messages: MessageLike[] = [];
  for (const msg of messages) {
    if (isZone2Message(msg)) zone2Messages.push(msg);
    else zone1Messages.push(msg);
  }

  const zone1Hashes = zone1Messages.map(hashMessageCanonical);
  const zone1MsgTokens = zone1Messages.map((msg) => estimateMessageTokens(msg));
  const zone1Tokens = zone1MsgTokens.reduce((sum, n) => sum + n, 0);
  const zone2Tokens = zone2Messages.reduce((sum, msg) => sum + estimateMessageTokens(msg), 0);
  const totalOutgoingTokens = zone0Tokens + zone1Tokens + zone2Tokens;

  let prefixBrokenAt: PrefixProbeResult["prefixBrokenAt"] = "none";
  let prefixStableTokens = 0;
  let prefixStabilityPct = 0;

  if (state.turnCount === 0) {
    prefixBrokenAt = "none";
    prefixStableTokens = 0;
    prefixStabilityPct = 0;
  } else {
    const prevMsgTokens = state.lastMessageTokens ?? [];
    const prevZone0 = state.lastZone0Tokens ?? zone0Tokens;
    const prevZone1 = prevMsgTokens.reduce((sum, n) => sum + n, 0);
    const prevCacheableTokens = prevZone0 + prevZone1;

    if (systemHash !== state.lastSystemHash) {
      prefixBrokenAt = "system";
      prefixStableTokens = 0;
    } else if (toolsHash !== state.lastToolsHash) {
      prefixBrokenAt = "tools";
      prefixStableTokens = Math.min(systemTokens, state.lastSystemTokens ?? systemTokens);
    } else {
      const commonLimit = Math.min(zone1Hashes.length, state.lastMessageHashes.length);
      let matched = 0;
      while (matched < commonLimit && zone1Hashes[matched] === state.lastMessageHashes[matched]) {
        matched++;
      }
      let matchedZone1Tokens = 0;
      for (let i = 0; i < matched; i++) matchedZone1Tokens += zone1MsgTokens[i] ?? 0;
      prefixStableTokens = zone0Tokens + matchedZone1Tokens;

      if (matched === state.lastMessageHashes.length) {
        prefixBrokenAt = "none";
      } else if (zone1Hashes.length < state.lastMessageHashes.length) {
        prefixBrokenAt = "compaction";
      } else {
        prefixBrokenAt = "history";
      }
    }

    const denom = Math.max(1, prevCacheableTokens);
    prefixStabilityPct = Math.max(0, Math.min(100, Math.round((prefixStableTokens / denom) * 100)));
  }

  const uncachedDeltaTokens = Math.max(0, totalOutgoingTokens - prefixStableTokens);

  state.lastSystemHash = systemHash;
  state.lastToolsHash = toolsHash;
  state.lastMessageHashes = zone1Hashes;
  state.lastMessageTokens = zone1MsgTokens;
  state.lastSystemTokens = systemTokens;
  state.lastZone0Tokens = zone0Tokens;
  state.turnCount += 1;

  return {
    zone0Tokens,
    zone1Tokens,
    zone2Tokens,
    prefixStableTokens,
    prefixStabilityPct,
    prefixBrokenAt,
    uncachedDeltaTokens,
  };
}
