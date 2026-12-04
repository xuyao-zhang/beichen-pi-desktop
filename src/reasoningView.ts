import { compactThinkingText, EMPTY_REASONING_DIGEST } from "../resources/pi-extensions/reasoning-context-core.ts";
import { extractInlineThinkText } from "../resources/pi-extensions/think-normalizer.ts";
import { textFromContent } from "./messageUtils.ts";
import type { AgentMessage, ContentBlock, ProfileId } from "./types.ts";

export interface ConversationEntry {
  message: AgentMessage;
  thinkingOnly: boolean;
  contextSettled: boolean;
  /** Number of consecutive identical retry errors collapsed into this single entry (>= 2 when collapsed). */
  retryCount?: number;
}

export interface ReasoningDisposition {
  kind: "compressed" | "deleted";
  digests: string[];
}

export function thinkingBlocksFromContent(content: AgentMessage["content"] | unknown) {
  if (!Array.isArray(content)) return [];
  const blocks: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const item = block as ContentBlock;
    if (item.type === "thinking") {
      const value = String(item.thinking || "");
      if (value) blocks.push(value);
      continue;
    }
    if (item.type === "text" && typeof item.text === "string" && item.text.includes("<")) {
      const extracted = extractInlineThinkText(item.text, { detectDegeneration: false });
      if (extracted.changed) {
        for (const seg of extracted.segments) {
          if (seg.type === "thinking" && seg.text) blocks.push(seg.text);
        }
      }
    }
  }
  return blocks;
}

function hasToolCall(content: AgentMessage["content"] | unknown) {
  return Array.isArray(content) && content.some((block) => block?.type === "toolCall");
}

export function reasoningDispositionForMessage(
  content: AgentMessage["content"] | unknown,
  profile: ProfileId | undefined,
  completed: boolean,
): ReasoningDisposition | null {
  const thinkingBlocks = thinkingBlocksFromContent(content);
  if (!completed || !thinkingBlocks.length) return null;
  if (profile === "ghost") return { kind: "deleted", digests: [] };
  if (profile === "quantum") {
    return {
      kind: "compressed",
      digests: thinkingBlocks.map((thinking) => compactThinkingText(thinking) || EMPTY_REASONING_DIGEST),
    };
  }
  return null;
}

function collapsibleErrorKey(entry: ConversationEntry): string | null {
  const { message, thinkingOnly } = entry;
  if (thinkingOnly || message.role !== "assistant") return null;
  if (message.stopReason === "aborted") return null;
  const isError = message.stopReason === "error" || Boolean(message.errorMessage);
  if (!isError) return null;
  if (hasToolCall(message.content) || thinkingBlocksFromContent(message.content).length > 0) return null;
  const rawError = typeof message.errorMessage === "string" ? message.errorMessage.trim() : "";
  const bodyText = textFromContent(message.content).trim();
  const normalized = (rawError || bodyText).replace(/\s+/g, " ").trim();
  return normalized || "__unknown_error__";
}

function collapseConsecutiveErrors(entries: ConversationEntry[]): ConversationEntry[] {
  if (entries.length < 2) return entries;
  const out: ConversationEntry[] = [];
  let prevErrorKey: string | null = null;
  for (const entry of entries) {
    const key = collapsibleErrorKey(entry);
    if (key && prevErrorKey === key && out.length > 0) {
      const last = out[out.length - 1];
      out[out.length - 1] = {
        ...entry,
        retryCount: (last.retryCount ?? 1) + 1,
      };
      continue;
    }
    out.push(entry);
    prevErrorKey = key;
  }
  return out;
}

export function buildConversationEntries(messages: AgentMessage[], silent: boolean, activeRun = false, includeBranchSummaries = false): ConversationEntry[] {
  const conversation = messages.filter((message) => message.role === "user" || message.role === "assistant" ||
    (includeBranchSummaries && (message.role === "branchSummary" || message.role === "compactionSummary") &&
      typeof message.summary === "string" && message.summary.trim()));
  const latestUserIndex = activeRun
    ? conversation.reduce((last, message, index) => message.role === "user" ? index : last, -1)
    : conversation.length;
  const contextSettledAt = (index: number) => !activeRun || index < latestUserIndex;
  if (!silent) {
    return collapseConsecutiveErrors(
      conversation.map((message, index) => ({ message, thinkingOnly: false, contextSettled: contextSettledAt(index) })),
    );
  }

  const entries: ConversationEntry[] = [];
  let assistantTurn: Array<{ message: AgentMessage; index: number }> = [];
  const flushAssistantTurn = () => {
    if (!assistantTurn.length) return;
    const final = [...assistantTurn].reverse().find(({ message }) =>
      textFromContent(message.content).trim() && !hasToolCall(message.content))
      || [...assistantTurn].reverse().find(({ message }) => textFromContent(message.content).trim())
      || assistantTurn.at(-1);
    for (const entry of assistantTurn) {
      const thinkingOnly = entry !== final;
      if (!thinkingOnly || thinkingBlocksFromContent(entry.message.content).length) {
        entries.push({ message: entry.message, thinkingOnly, contextSettled: contextSettledAt(entry.index) });
      }
    }
    assistantTurn = [];
  };

  for (let index = 0; index < conversation.length; index += 1) {
    const message = conversation[index];
    if (message.role !== "assistant") {
      flushAssistantTurn();
      entries.push({ message, thinkingOnly: false, contextSettled: contextSettledAt(index) });
    } else {
      assistantTurn.push({ message, index });
    }
  }
  flushAssistantTurn();
  return collapseConsecutiveErrors(entries);
}
