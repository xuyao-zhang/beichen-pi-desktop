import type { AgentMessage, ContentBlock, SessionStats } from "../types.ts";
import { classifyToolRun, TOOL_KIND_ORDER, type ToolKind } from "../toolActivitySummary.ts";

/**
 * Session Details telemetry (W08), computed from what the session actually holds: Pi's own session
 * statistics (tokens, cost, context use) and the transcript (prompts, tool calls by kind and their
 * failures, the files the agent's edit tools changed, how long the session has been active).
 */
export interface SessionTelemetry {
  prompts: number;
  replies: number;
  toolCalls: number;
  toolFailures: number;
  toolKinds: Array<{ kind: ToolKind; count: number }>;
  /** Workspace-relative paths changed by write, edit, apply_patch and multi_edit calls, in first-touch order. */
  editedFiles: string[];
  /** First and latest message times (ms), when the transcript has them. */
  startedAt?: number;
  lastActivityAt?: number;
  tokens?: SessionStats["tokens"];
  cost?: number;
  context?: { tokens: number; window: number; percent: number };
  observedMemoryTokens?: number;
  observedToolTokens?: number;
  stopped: number;
  errors: number;
}

const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
const PATCH_MOVE = /^\*\*\* Move to: (.+)$/gm;

function editedPaths(name: string, args: unknown): string[] {
  const input = args && typeof args === "object" ? args as Record<string, unknown> : {};
  const lower = name.toLowerCase();
  if (lower === "apply_patch" && typeof input.patch === "string") {
    return [...input.patch.matchAll(PATCH_FILE), ...input.patch.matchAll(PATCH_MOVE)].map((match) => match[1].trim());
  }
  if (lower === "multi_edit" && Array.isArray(input.files)) {
    return input.files.flatMap((file) => file && typeof file === "object" && typeof (file as { path?: unknown }).path === "string"
      ? [(file as { path: string }).path] : []);
  }
  const path = input.path ?? input.file_path ?? input.filePath;
  return typeof path === "string" && path ? [path] : [];
}

const blocks = (message: AgentMessage): ContentBlock[] => Array.isArray(message.content) ? message.content : [];

function estimateCharsTokens(text: string): number {
  return text ? Math.ceil(text.length / 4) : 0;
}

function messageTextChars(content: AgentMessage["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block) => block.text ?? block.thinking ?? "").join("\n");
}

export function sessionTelemetry(messages: readonly AgentMessage[], stats: SessionStats | null): SessionTelemetry {
  const kinds = new Map<ToolKind, number>();
  const edited = new Map<string, string>();
  let prompts = 0;
  let replies = 0;
  let toolCalls = 0;
  let toolFailures = 0;
  let stopped = 0;
  let errors = 0;
  let startedAt: number | undefined;
  let lastActivityAt: number | undefined;
  let observedToolTokens = 0;
  let observedMemoryTokens = 0;
  for (const message of messages) {
    if (typeof message.timestamp === "number" && Number.isFinite(message.timestamp) && message.timestamp > 0) {
      startedAt = startedAt === undefined ? message.timestamp : Math.min(startedAt, message.timestamp);
      lastActivityAt = lastActivityAt === undefined ? message.timestamp : Math.max(lastActivityAt, message.timestamp);
    }
    if (message.role === "user") {
      prompts++;
      const text = messageTextChars(message.content);
      const memoryMatch = text.match(/<beichen[_-]memory>[\s\S]*?<\/beichen[_-]memory>/g);
      if (memoryMatch) {
        for (const chunk of memoryMatch) observedMemoryTokens += estimateCharsTokens(chunk);
      }
    }
    if (message.role === "assistant") {
      replies++;
      if (message.stopReason === "aborted") stopped++;
      else if (message.stopReason === "error" || message.errorMessage) errors++;
      for (const block of blocks(message)) {
        if (block.type !== "toolCall") continue;
        toolCalls++;
        observedToolTokens += estimateCharsTokens(String(block.name ?? "")) + estimateCharsTokens(JSON.stringify(block.arguments ?? {}));
        const name = String(block.name ?? "tool");
        const kind = classifyToolRun({ name, args: block.arguments });
        kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
        if (kind === "edit") {
          for (const path of editedPaths(name, block.arguments)) {
            const key = path.replaceAll("\\", "/").toLowerCase();
            if (!edited.has(key)) edited.set(key, path.replaceAll("\\", "/"));
          }
        }
      }
    }
    if (message.role === "toolResult") {
      if (message.isError) toolFailures++;
      observedToolTokens += estimateCharsTokens(messageTextChars(message.content));
    }
  }
  const usage = stats?.contextUsage;
  const totalToolCalls = Math.max(toolCalls, stats?.toolCalls ?? 0);
  return {
    prompts: Math.max(prompts, stats?.userMessages ?? 0),
    replies: Math.max(replies, stats?.assistantMessages ?? 0),
    toolCalls: totalToolCalls,
    toolFailures,
    toolKinds: TOOL_KIND_ORDER.filter((kind) => kinds.has(kind)).map((kind) => ({ kind, count: kinds.get(kind) ?? 0 })),
    editedFiles: [...edited.values()],
    startedAt,
    lastActivityAt,
    tokens: stats?.tokens,
    cost: typeof stats?.cost === "number" && Number.isFinite(stats.cost) ? stats.cost : undefined,
    context: usage && typeof usage.tokens === "number" && usage.contextWindow > 0
      ? { tokens: usage.tokens, window: usage.contextWindow, percent: usage.percent ?? (usage.tokens / usage.contextWindow) * 100 } : undefined,
    ...(observedMemoryTokens > 0 ? { observedMemoryTokens } : {}),
    ...(observedToolTokens > 0 ? { observedToolTokens } : {}),
    stopped,
    errors,
  };
}
