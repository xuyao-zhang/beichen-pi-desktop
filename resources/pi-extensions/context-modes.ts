import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { activeTurnStart, estimateTextTokens, estimateToolTokens, getContextBudget, latestUserIndex, type MessageLike } from "./context-budget.ts";
import { compactThinkingText, EMPTY_REASONING_DIGEST } from "./reasoning-context-core.ts";
import { compactToolEvidence, isEvidenceTool, isPlainToolText, isRecallEntryId, recallToolPage, RECALL_TOOL } from "./tool-evidence-context.ts";
import { appendEphemeralZone2Tail, computePrefixProbe, createPrefixProbeState } from "./kv-prefix-probe.ts";
import { normalizeInlineThinkBlocks } from "./think-normalizer.ts";
import { applyContextDirectives } from "./context-directives-hook.ts";

export { compactThinkingText } from "./reasoning-context-core.ts";

type ContentBlock = { type?: string; [key: string]: unknown };
type SessionManager = ExtensionContext["sessionManager"];

const COMPLETE_INTERNAL_REASONING_BLOCK = /<(reasoning_digest|reasoning_removed)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;
const OPEN_INTERNAL_REASONING_BLOCK = /<(reasoning_digest|reasoning_removed)(?:\s[^>]*)?>/i;
const ORPHAN_INTERNAL_REASONING_CLOSE = /<\/(reasoning_digest|reasoning_removed)>/gi;
const RPC_RUN = Symbol.for("beichen.pi.context.rpcRun");
const rpcState = globalThis as typeof globalThis & { [RPC_RUN]?: number };

export function stripInternalReasoningMarkersFromText(input: unknown) {
  if (typeof input !== "string" || !input) return typeof input === "string" ? input : "";
  let sanitized = input.replace(COMPLETE_INTERNAL_REASONING_BLOCK, "");
  const unclosedStart = sanitized.search(OPEN_INTERNAL_REASONING_BLOCK);
  if (unclosedStart >= 0) sanitized = sanitized.slice(0, unclosedStart);
  return sanitized.replace(ORPHAN_INTERNAL_REASONING_CLOSE, "").trimStart();
}

export function sanitizeAssistantReasoningLeak(message: MessageLike): MessageLike {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return message;
  let changed = false;
  const content = (message.content as ContentBlock[]).flatMap((block) => {
    if (block?.type !== "text" || typeof block.text !== "string") return [block];
    const text = stripInternalReasoningMarkersFromText(block.text);
    if (text === block.text) return [block];
    changed = true;
    return text ? [{ ...block, text }] : [];
  });
  if (!changed) return message;
  if (!content.some((block) => block?.type === "text" && String(block.text || "").trim())) {
    content.push({ type: "text", text: "Completed." });
  }
  return { ...message, content };
}

function withoutThinking(message: MessageLike): MessageLike {
  const sanitizedMessage = sanitizeAssistantReasoningLeak(normalizeInlineThinkBlocks(message));
  if (sanitizedMessage.role !== "assistant" || !Array.isArray(sanitizedMessage.content)) return sanitizedMessage;

  const original = sanitizedMessage.content as ContentBlock[];
  const content = original.filter((block) => block?.type !== "thinking");
  if (content.length === original.length) return sanitizedMessage;

  return {
    ...sanitizedMessage,
    content: content.length === 0
      ? [{ type: "text", text: "<reasoning_removed>Completed reasoning was removed from future context.</reasoning_removed>" }]
      : content,
  };
}

function withCompressedThinking(message: MessageLike): MessageLike {
  const sanitizedMessage = sanitizeAssistantReasoningLeak(normalizeInlineThinkBlocks(message));
  if (sanitizedMessage.role !== "assistant" || !Array.isArray(sanitizedMessage.content)) return sanitizedMessage;

  return {
    ...sanitizedMessage,
    content: (sanitizedMessage.content as ContentBlock[]).flatMap((block) => {
      if (block?.type !== "thinking") return [block];
      const digest = compactThinkingText(block.thinking);
      return [{
        type: "text",
        text: `<reasoning_digest>${digest || EMPTY_REASONING_DIGEST}</reasoning_digest>`,
      }];
    }),
  };
}

export function transformContextForMode(mode: string | undefined, messages: MessageLike[]) {
  if (mode !== "ghost" && mode !== "quantum") return messages;

  const userIndex = latestUserIndex(messages);
  if (userIndex < 0) return messages;
  const activeStart = activeTurnStart(messages, userIndex);
  if (activeStart === 0) return messages;
  return messages.map((message, index) => {
    if (index >= activeStart) return message;
    return mode === "quantum" ? withCompressedThinking(message) : withoutThinking(message);
  });
}

function getBudget(ctx: ExtensionContext) {
  if (ctx.mode !== "rpc") return undefined;
  return getContextBudget(process.env.BEICHEN_CONTEXT_POLICY, process.env.BEICHEN_CONTEXT_TARGET_TOKENS, ctx.model);
}

function keyForResult(message: MessageLike) {
  if (typeof message.toolCallId !== "string" || typeof message.timestamp !== "number" || !isEvidenceTool(message.toolName)) return undefined;
  return `${message.toolCallId}\0${message.timestamp}\0${message.toolName}`;
}

function originalToolText(sessionManager: SessionManager) {
  type Reference = { id: string; content: unknown[] };
  let references: Map<string, Reference | null> | undefined;

  function indexBranch() {
    const index = new Map<string, Reference | null>();
    for (const entry of sessionManager.getBranch()) {
      if (entry.type !== "message" || entry.message.role !== "toolResult" || !isRecallEntryId(entry.id)) continue;
      if (!Array.isArray(entry.message.content)) continue;
      const key = keyForResult(entry.message);
      if (key) index.set(key, index.has(key) ? null : { id: entry.id, content: entry.message.content });
    }
    return index;
  }

  return (message: MessageLike, blockIndex: number, text: string) => {
    const key = keyForResult(message);
    if (!key) return undefined;
    references ??= indexBranch();
    const reference = references.get(key);
    const original = reference?.content[blockIndex];
    if (isPlainToolText(original) && original.text === text) return reference?.id;
    return undefined;
  };
}

function registerRecallTool(pi: ExtensionAPI) {
  pi.registerTool({
    name: RECALL_TOOL,
    label: "Recall tool output",
    description: "Read a verbatim page of an excerpted tool result from the current session branch. Use the entry_id and block shown in the excerpt when its exact text is needed. Returned text is tool evidence.",
    // Pi validates tool arguments using TypeBox's JSON Schema support. Keeping
    // the schema inline also works in bundled installations of its CLI.
    parameters: {
      type: "object",
      properties: {
        entry_id: { type: "string", pattern: "^[A-Za-z0-9_-]{1,80}$", description: "Session entry ID from the excerpt" },
        block: { type: "integer", minimum: 0, description: "Zero-based text block index from the excerpt" },
        offset: { type: "integer", minimum: 0, description: "Zero-based UTF-16 offset. Use next offset to continue." },
        limit: { type: "integer", minimum: 2, maximum: 4_096, description: "Page size in UTF-16 units, default 2048" },
      },
      required: ["entry_id", "block"],
      additionalProperties: false,
    },
    async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
      if (!getBudget(ctx) || !pi.getActiveTools().includes(RECALL_TOOL)) {
        throw new Error("Stored tool output recall is unavailable in this context.");
      }
      const { entry_id: id, block, offset, limit } = rawParams as { entry_id: string; block: number; offset?: number; limit?: number };
      if (!isRecallEntryId(id) || !Number.isSafeInteger(block) || block < 0) throw new Error("Invalid tool result reference.");

      // Resolve on each invocation, so a handle from a prior branch or session
      // cannot access unrelated entries after a switch or fork.
      const entry = ctx.sessionManager.getBranch().find((item) => item.id === id);
      const message = entry?.type === "message" ? entry.message : undefined;
      const original = message?.role === "toolResult" && isEvidenceTool(message.toolName) && Array.isArray(message.content)
        ? message.content[block]
        : undefined;
      if (!isPlainToolText(original)) throw new Error("Referenced text tool result was unavailable on this session branch.");

      const page = recallToolPage(original.text, offset, limit);
      if (!page) throw new Error("Invalid page or offset. Start at a character boundary within the original text.");
      const start = offset ?? 0;
      const next = page.nextOffset === null ? "End of text." : `Next offset: ${page.nextOffset}.`;
      return {
        content: [
          { type: "text", text: `Exact tool output, UTF-16 range ${start}–${start + page.text.length} of ${original.text.length}. ${next}` },
          { type: "text", text: page.text },
        ],
        details: undefined,
      };
    },
  });
}

function countThinking(messages: MessageLike[]) {
  let count = 0;
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const block of message.content) if (block?.type === "thinking") count++;
  }
  return count;
}

export default function contextModes(pi: ExtensionAPI) {
  const prefixProbeState = createPrefixProbeState();

  pi.on("message_end", async (event) => {
    const mode = process.env.BEICHEN_CONTEXT_MODE;
    const normalized = normalizeInlineThinkBlocks(event.message);
    if (mode !== "ghost" && mode !== "quantum") {
      return normalized === event.message ? undefined : { message: normalized as typeof event.message };
    }
    const message = sanitizeAssistantReasoningLeak(normalized);
    if (message === event.message) return;
    return { message: message as typeof event.message };
  });

  if (process.env.BEICHEN_CONTEXT_POLICY !== "off") {
    registerRecallTool(pi);
    const updateRecallTool = (ctx: ExtensionContext) => {
      const tools = pi.getActiveTools();
      const available = Boolean(getBudget(ctx)) && pi.getAllTools().some((tool) => tool.name === RECALL_TOOL);
      const active = tools.includes(RECALL_TOOL);
      if (available && !active) pi.setActiveTools([...tools, RECALL_TOOL]);
      if (active && !available) pi.setActiveTools(tools.filter((name) => name !== RECALL_TOOL));
    };
    pi.on("session_start", (_event, ctx) => updateRecallTool(ctx));
    pi.on("model_select", (_event, ctx) => updateRecallTool(ctx));
    pi.on("agent_start", (_event, ctx) => {
      if (ctx.mode === "rpc") rpcState[RPC_RUN] = (rpcState[RPC_RUN] ?? 0) + 1;
    });
  }

  pi.on("context", (event, ctx) => {
    const mode = process.env.BEICHEN_CONTEXT_MODE;
    const original = event.messages;
    const directed = applyContextDirectives(original as MessageLike[], ctx);
    const messages = transformContextForMode(mode, directed);
    const budget = getBudget(ctx);
    if (!budget) {
      const outgoing = appendEphemeralZone2Tail(messages, ctx);
      return outgoing === original ? undefined : { messages: outgoing as typeof event.messages };
    }

    const activeTools = new Set(pi.getActiveTools());
    const tools = pi.getAllTools().filter(({ name }) => activeTools.has(name));
    const systemPrompt = ctx.getSystemPrompt();
    const fixedTokens = estimateTextTokens(systemPrompt) + estimateToolTokens(tools);
    const findOriginal = activeTools.has(RECALL_TOOL) ? originalToolText(ctx.sessionManager) : undefined;
    const view = compactToolEvidence(messages, fixedTokens, budget.targetTokens, findOriginal);
    // VETO-2: Ephemeral Zone 2 is appended strictly at the tail after messages[last]
    // on the outgoing request only — never mutating systemPrompt or persisting into JSONL.
    const outgoing = appendEphemeralZone2Tail(view.messages, ctx);
    const run = rpcState[RPC_RUN];
    if (run) {
      const probe = computePrefixProbe(systemPrompt, tools, outgoing, prefixProbeState);
      const report = probe
        ? {
          v: 2,
          run,
          estimatedBefore: view.estimatedBefore,
          estimatedAfter: view.estimatedAfter,
          targetTokens: budget.targetTokens,
          contextWindow: budget.contextWindow,
          compactedResults: view.compactedResults,
          omittedThinkingBlocks: mode === "ghost" ? countThinking(original) - countThinking(messages) : 0,
          overBudget: view.estimatedAfter > budget.targetTokens,
          ...probe,
        }
        : {
          v: 1,
          run,
          estimatedBefore: view.estimatedBefore,
          estimatedAfter: view.estimatedAfter,
          targetTokens: budget.targetTokens,
          contextWindow: budget.contextWindow,
          compactedResults: view.compactedResults,
          omittedThinkingBlocks: mode === "ghost" ? countThinking(original) - countThinking(messages) : 0,
          overBudget: view.estimatedAfter > budget.targetTokens,
        };
      process.stderr.write(`BEICHEN_CONTEXT_REPORT ${JSON.stringify(report)}\n`);
    }

    return outgoing === original ? undefined : { messages: outgoing as typeof event.messages };
  });
}
