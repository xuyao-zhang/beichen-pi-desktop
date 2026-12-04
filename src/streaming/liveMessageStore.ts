import type { AssistantStreamEvent } from "../liveMessage";
import type { AgentMessage, ContentBlock, MessageUsage } from "../types";
import type { DegenerationTrigger } from "../../resources/pi-extensions/think-normalizer.ts";

/**
 * Streaming render pipeline for the assistant message being written.
 *
 * Pi sends one `message_update` per text, reasoning or tool-argument delta, which can be hundreds per
 * second. The store applies deltas to a private working copy as they arrive (strings are appended in
 * place, nothing is cloned per delta) and publishes one immutable snapshot per animation frame. Only the
 * live transcript row subscribes to the snapshot; the shell re-renders when the coarse shape changes
 * (a message started or ended, or its first reasoning arrived), not on every delta.
 */
export interface LiveMessageShape {
  /** Stable identity of the live message (its start timestamp), used for the transcript row key. */
  message: AgentMessage;
  hasThinking: boolean;
}

export interface LiveScheduler {
  frame(callback: () => void): number;
  cancelFrame(handle: number): void;
  /** Fallback when frames are throttled (hidden window): flush at least this often. */
  timeout(callback: () => void, ms: number): number;
  cancelTimeout(handle: number): void;
}

export interface LiveMessageStore {
  start(message: AgentMessage): void;
  push(event: AssistantStreamEvent | undefined, usage?: MessageUsage): void;
  /** Applies buffered deltas now and publishes the snapshot. */
  flush(): void;
  /** Ends the live message: pending deltas are dropped and the shape becomes null. The last snapshot stays readable. */
  clear(): void;
  getSnapshot(): AgentMessage | null;
  getShape(): LiveMessageShape | null;
  /** Non-null when the 3-gram degeneration breaker trips on streaming thinking/output. */
  getDegeneration?(): DegenerationTrigger | null;
  subscribe(listener: () => void): () => void;
  /** Called synchronously from start/clear and from a flush when the shape changes. */
  onShape(listener: (shape: LiveMessageShape | null) => void): () => void;
  /** Number of snapshots published; for tests and diagnostics. */
  readonly publishes: number;
}

const FALLBACK_MS = 120;
const INLINE_THINK_SCAN_RE = /(?:^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:\n[ \t]{0,3}\1[ \t]*(?=\n|$)|$)|$)|(`+)[\s\S]*?\2|<(\/?)(think|thought|\|thought\||\|\/thought\|)>/gi;

type ThinkNormalizerModule = typeof import("../../resources/pi-extensions/think-normalizer.ts");
let cachedNormalizer: ThinkNormalizerModule | null = null;
let loadingNormalizer: Promise<ThinkNormalizerModule | null> | null = null;

function warmThinkNormalizer() {
  if (cachedNormalizer || loadingNormalizer) return;
  loadingNormalizer = import("../../resources/pi-extensions/think-normalizer.ts")
    .then((mod) => (cachedNormalizer = mod))
    .catch(() => null);
}

/**
 * Compact, code-fence-safe inline <think>/<thought>/<|thought|> splitter run once per published frame
 * (only when a text block contains "<"). Keeps entry bundle delta < 1 KB while giving local models
 * immediate frame-0 streaming thinking extraction.
 */
function splitInlineThinkBlocks(raw: string, template: ContentBlock): ContentBlock[] | null {
  if (!raw.includes("<")) return null;
  if (cachedNormalizer) {
    const res = cachedNormalizer.extractInlineThinkText(raw);
    if (!res.changed) return null;
    return res.segments.map((seg) =>
      seg.type === "thinking" ? { type: "thinking", thinking: seg.text } : { ...template, type: "text", text: seg.text },
    );
  }
  const out: ContentBlock[] = [];
  let cursor = 0, active = "", saw = false;
  const emit = (kind: "thinking" | "text", slice: string) => {
    if (!slice) return;
    const prev = out.at(-1);
    if (kind === "thinking") {
      if (prev?.type === "thinking") prev.thinking = `${String(prev.thinking || "")}${slice}`;
      else out.push({ type: "thinking", thinking: slice });
    } else {
      const cleaned = prev?.type === "thinking" ? slice.replace(/^\s*\n/, "") : slice;
      if (!cleaned) return;
      if (prev?.type === "text") prev.text = `${String(prev.text || "")}${cleaned}`;
      else out.push({ ...template, type: "text", text: cleaned });
    }
  };
  INLINE_THINK_SCAN_RE.lastIndex = 0;
  for (let m = INLINE_THINK_SCAN_RE.exec(raw); m; m = INLINE_THINK_SCAN_RE.exec(raw)) {
    const tag = m[4]?.toLowerCase();
    if (!tag) continue;
    const isClose = m[3] === "/" || tag === "|/thought|";
    const norm = tag === "|/thought|" ? "|thought|" : tag;
    if (!active && !isClose) {
      emit("text", raw.slice(cursor, m.index));
      active = norm; saw = true; cursor = m.index + m[0].length;
    } else if (active && isClose && norm === active) {
      emit("thinking", raw.slice(cursor, m.index));
      active = ""; cursor = m.index + m[0].length;
    }
  }
  if (!saw) return null;
  emit(active ? "thinking" : "text", raw.slice(cursor));
  return out;
}

export const browserScheduler: LiveScheduler = {
  frame: (callback) => window.requestAnimationFrame(() => callback()),
  cancelFrame: (handle) => window.cancelAnimationFrame(handle),
  timeout: (callback, ms) => window.setTimeout(callback, ms),
  cancelTimeout: (handle) => window.clearTimeout(handle),
};

function cloneContent(content: AgentMessage["content"] | undefined): ContentBlock[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  return content.map((block) => ({ ...block }));
}

function eventIndex(event: AssistantStreamEvent, content: ContentBlock[]) {
  return Number.isInteger(event.contentIndex) && Number(event.contentIndex) >= 0 ? Number(event.contentIndex) : content.length;
}

function setBlock(content: ContentBlock[], index: number, block: ContentBlock) {
  while (content.length <= index) content.push({ type: "pending" });
  content[index] = block;
}

/** The same transitions as applyAssistantStreamEvent (src/liveMessage.ts), applied in place. */
function applyInPlace(content: ContentBlock[], event: AssistantStreamEvent, dirtyArguments: Set<ContentBlock>) {
  const index = eventIndex(event, content);
  const existing = content[index];
  const delta = typeof event.delta === "string" ? event.delta : "";
  switch (event.type) {
    case "thinking_start":
      warmThinkNormalizer();
      setBlock(content, index, { type: "thinking", thinking: "" });
      return true;
    case "thinking_delta":
      warmThinkNormalizer();
      if (existing?.type === "thinking") existing.thinking = `${String(existing.thinking || "")}${delta}`;
      else setBlock(content, index, { type: "thinking", thinking: delta });
      return true;
    case "thinking_end":
      setBlock(content, index, { ...(existing?.type === "thinking" ? existing : {}), type: "thinking",
        thinking: typeof event.content === "string" ? event.content : String(existing?.thinking || "") });
      return true;
    case "text_start":
      setBlock(content, index, { type: "text", text: "" });
      return true;
    case "text_delta":
      if (delta.includes("<")) warmThinkNormalizer();
      if (existing?.type === "text") existing.text = `${String(existing.text || "")}${delta}`;
      else setBlock(content, index, { type: "text", text: delta });
      return true;
    case "text_end":
      if (typeof event.content === "string" && event.content.includes("<")) warmThinkNormalizer();
      setBlock(content, index, { ...(existing?.type === "text" ? existing : {}), type: "text",
        text: typeof event.content === "string" ? event.content : String(existing?.text || "") });
      return true;
    case "toolcall_start":
      setBlock(content, index, { type: "toolCall", id: String(event.id || ""), name: String(event.toolName || "tool"), arguments: {}, argumentsText: "" });
      return true;
    case "toolcall_delta": {
      // Arguments are parsed once per published frame, not once per delta (see publish()).
      const block: ContentBlock = existing?.type === "toolCall" ? existing : { type: "toolCall", arguments: {}, argumentsText: "" };
      block.argumentsText = `${String(block.argumentsText || "")}${delta}`;
      if (block !== existing) setBlock(content, index, block);
      dirtyArguments.add(block);
      return true;
    }
    case "toolcall_end": {
      const block: ContentBlock = event.toolCall ? { ...event.toolCall, type: "toolCall" } : { ...(existing?.type === "toolCall" ? existing : {}), type: "toolCall" };
      if (existing) dirtyArguments.delete(existing);
      if (!event.toolCall && typeof block.argumentsText === "string") dirtyArguments.add(block);
      setBlock(content, index, block);
      return true;
    }
    default:
      return false;
  }
}

function hasThinking(content: ContentBlock[]) {
  // Same rule as thinkingBlocksFromContent: any non-empty reasoning text counts.
  return content.some((block) => block.type === "thinking" && String(block.thinking || "").length > 0);
}

export function createLiveMessageStore(scheduler: LiveScheduler = browserScheduler): LiveMessageStore {
  let base: AgentMessage | null = null;
  let content: ContentBlock[] = [];
  let usage: MessageUsage | undefined;
  let pending: Array<{ event?: AssistantStreamEvent; usage?: MessageUsage }> = [];
  const dirtyArguments = new Set<ContentBlock>();
  let degeneration: DegenerationTrigger | null = null;
  let snapshot: AgentMessage | null = null;
  let shape: LiveMessageShape | null = null;
  let frame: number | null = null;
  let fallback: number | null = null;
  let publishes = 0;
  const listeners = new Set<() => void>();
  const shapeListeners = new Set<(shape: LiveMessageShape | null) => void>();

  const cancel = () => {
    if (frame !== null) scheduler.cancelFrame(frame);
    if (fallback !== null) scheduler.cancelTimeout(fallback);
    frame = fallback = null;
  };
  const setShape = (next: LiveMessageShape | null) => {
    if (next === shape || (next && shape && next.message === shape.message && next.hasThinking === shape.hasThinking)) return;
    shape = next;
    for (const listener of [...shapeListeners]) listener(shape);
  };
  const publish = () => {
    if (!base) return;
    for (const block of dirtyArguments) {
      try {
        block.arguments = JSON.parse(String(block.argumentsText || ""));
      } catch {
        // Keep the last complete object while arguments are still streaming.
      }
    }
    dirtyArguments.clear();
    const publishedContent: ContentBlock[] = [];
    for (const block of content) {
      if (block.type === "text" && typeof block.text === "string" && block.text.includes("<")) {
        const split = splitInlineThinkBlocks(block.text, block);
        if (split) {
          publishedContent.push(...split);
          continue;
        }
      }
      if (!degeneration && cachedNormalizer && block.type === "thinking" && typeof block.thinking === "string" && block.thinking.length > 96) {
        const hit = cachedNormalizer.detectTrigramDegeneration(block.thinking, "thinking");
        if (hit) degeneration = hit;
      }
      publishedContent.push({ ...block });
    }
    snapshot = { ...base, content: publishedContent, ...(usage ? { usage } : {}) };
    publishes++;
    for (const listener of [...listeners]) listener();
    if (shape) setShape({ message: shape.message, hasThinking: hasThinking(publishedContent) });
  };
  const flush = () => {
    cancel();
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    if (!base) base = { role: "assistant", content: [], timestamp: Date.now() };
    let changed = false;
    for (const item of batch) {
      if (item.usage) { usage = item.usage; changed = true; }
      if (item.event?.type && applyInPlace(content, item.event, dirtyArguments)) changed = true;
    }
    if (!shape) setShape({ message: base, hasThinking: hasThinking(content) });
    if (changed) publish();
  };
  const schedule = () => {
    if (frame === null) frame = scheduler.frame(flush);
    if (fallback === null) fallback = scheduler.timeout(flush, FALLBACK_MS);
  };

  return {
    start(message) {
      cancel();
      pending = [];
      dirtyArguments.clear();
      degeneration = null;
      base = { ...message, content: [] };
      content = cloneContent(message.content);
      usage = message.usage;
      setShape({ message: base, hasThinking: hasThinking(content) });
      publish();
    },
    push(event, nextUsage) {
      pending.push({ event, usage: nextUsage });
      schedule();
    },
    flush,
    clear() {
      cancel();
      pending = [];
      dirtyArguments.clear();
      degeneration = null;
      base = null;
      content = [];
      usage = undefined;
      setShape(null);
    },
    getSnapshot: () => snapshot,
    getShape: () => shape,
    getDegeneration: () => degeneration,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onShape(listener) {
      shapeListeners.add(listener);
      return () => { shapeListeners.delete(listener); };
    },
    get publishes() { return publishes; },
  };
}
