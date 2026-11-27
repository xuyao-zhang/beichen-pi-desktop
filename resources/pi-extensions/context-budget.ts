export type MessageLike = {
  role?: string;
  content?: unknown;
  toolCallId?: unknown;
  toolName?: unknown;
  timestamp?: unknown;
  stopReason?: unknown;
  isError?: unknown;
  excludeFromContext?: unknown;
  command?: unknown;
  output?: unknown;
  fullOutputPath?: unknown;
  summary?: unknown;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function isPrivateIPv4(a: number, b: number) {
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function isLocalModelEndpoint(value: unknown) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return false;

    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    if (hostname === "localhost" || hostname === "[::1]") return true;
    if (hostname.startsWith("[")) {
      if (/^\[f[cd][\da-f]{2}:/.test(hostname)) return true;
      // URL normalizes IPv4-mapped IPv6 to hexadecimal groups.
      const mapped = /^\[::ffff:([\da-f]{1,4}):[\da-f]{1,4}\]$/.exec(hostname);
      if (!mapped) return false;
      const prefix = Number.parseInt(mapped[1], 16);
      return isPrivateIPv4(prefix >>> 8, prefix & 0xff);
    }
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return false;
    const [a, b] = hostname.split(".").map(Number);
    return isPrivateIPv4(a, b);
  } catch {
    return false;
  }
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

type ContextModel = { baseUrl?: unknown; contextWindow?: unknown; maxTokens?: unknown };

export function getContextBudget(policy: string | undefined, configuredTarget: string | undefined, model?: ContextModel) {
  if (!model || !positiveInteger(model.contextWindow) || policy === "off") return undefined;
  if (policy !== "on" && !isLocalModelEndpoint(model.baseUrl)) return undefined;

  const contextWindow = model.contextWindow;
  const configured = configuredTarget?.trim() || "0";
  const target = /^\d+$/.test(configured) ? Number(configured) : 0;
  const outputLimit = positiveInteger(model.maxTokens) ? model.maxTokens : 4_096;
  const safetyMargin = Math.min(4_096, Math.floor(contextWindow / 4));
  // Some local servers advertise output limits close to the full window. Leave
  // usable input room in that case without changing Pi's actual generation options.
  const reserve = Math.min(Math.floor(contextWindow * 0.6), outputLimit + safetyMargin);
  const defaultTarget = Math.max(1, Math.min(65_536, Math.floor(contextWindow * 0.75)));
  const targetTokens = Math.min(contextWindow - reserve, positiveInteger(target) ? target : defaultTarget);

  return { contextWindow, targetTokens };
}

export function estimateTextTokens(text: unknown) {
  // A UTF-8 byte estimate accounts for multilingual text without allocating a
  // tokenizer input or dividing every script's character count by four.
  return typeof text === "string" ? Math.ceil(Buffer.byteLength(text, "utf8") / 3) : 0;
}

function estimateJsonTokens(value: unknown, depth = 0): number {
  if (typeof value === "string") return 2 + estimateTextTokens(value);
  if (value == null || typeof value === "boolean") return 1;
  if (typeof value === "number") return estimateTextTokens(String(value));
  if (!isRecord(value) || depth >= 24) return 16;

  let tokens = 2;
  if (Array.isArray(value)) {
    for (const item of value) tokens += 1 + estimateJsonTokens(item, depth + 1);
  } else {
    for (const key in value) {
      if (Object.hasOwn(value, key)) tokens += 3 + estimateTextTokens(key) + estimateJsonTokens(value[key], depth + 1);
    }
  }
  return tokens;
}

export function estimateToolTokens(tools: readonly { name: string; description: string; parameters: unknown }[]) {
  let tokens = 0;
  for (const { name, description, parameters } of tools) {
    tokens += 8 + estimateTextTokens(name) + estimateTextTokens(description) + estimateJsonTokens(parameters);
  }
  return tokens;
}

export function estimateMessageTokens(message: MessageLike): number {
  if (message.role === "bashExecution") {
    if (message.excludeFromContext) return 0;
    return 32 + estimateTextTokens(message.command) + estimateTextTokens(message.output) + estimateTextTokens(message.fullOutputPath);
  }
  if (message.role === "compactionSummary" || message.role === "branchSummary") {
    return 48 + estimateTextTokens(message.summary);
  }

  let tokens = 6;
  if (message.role === "toolResult") {
    tokens += estimateTextTokens(message.toolCallId) + estimateTextTokens(message.toolName);
  }
  if (typeof message.content === "string") return tokens + estimateTextTokens(message.content);
  if (!Array.isArray(message.content)) return tokens;

  for (const block of message.content) {
    tokens += 4;
    if (!isRecord(block)) continue;
    switch (block.type) {
      case "image":
        // Keep Pi's estimate for an image. Counting its base64 data as text
        // would vastly inflate the prompt estimate on vision-capable providers.
        tokens += 1_200;
        break;
      case "toolCall":
        tokens += estimateTextTokens(block.id) + estimateTextTokens(block.name) + estimateTextTokens(block.namespace)
          + estimateJsonTokens(block.arguments) + estimateTextTokens(block.thoughtSignature);
        break;
      default:
        tokens += estimateTextTokens(block.text) + estimateTextTokens(block.thinking)
          + estimateTextTokens(block.textSignature) + estimateTextTokens(block.thinkingSignature);
    }
  }
  return tokens;
}

export function latestUserIndex(messages: readonly MessageLike[]) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return i;
  }
  return -1;
}

export function activeTurnStart(messages: readonly MessageLike[], userIndex = latestUserIndex(messages)) {
  for (let i = userIndex - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    if (message.stopReason !== undefined && message.stopReason !== "stop" && message.stopReason !== "length") continue;
    if (!message.content.some((block) => block?.type === "toolCall")) return i + 1;
  }
  // Steering can insert user messages between a tool batch and the response
  // that closes it. Only a terminal assistant message closes that older loop.
  return 0;
}
