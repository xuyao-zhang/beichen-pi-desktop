import { activeTurnStart, estimateMessageTokens, estimateTextTokens, isRecord, latestUserIndex, type MessageLike } from "./context-budget.ts";

export const RECALL_TOOL = "beichen_recall_tool_result";
const EVIDENCE_TOOLS = new Set(["read", "powershell", "bash", "grep", "find", "ls"]);
const INSTRUCTION_FILE = /(?:^|\/)(?:agents(?:\.override)?\.md|claude\.md|gemini\.md|skill\.md|(?:readme|contributing)(?:\.md)?|(?:project[-_.])?(?:rules|guidelines)\.md|(?:[^/]*[-_.])?instructions(?:[-_.][^/]*)?|\.cursorrules|\.windsurfrules)(?:\/|$)/i;
const INSTRUCTION_DIR = /(?:^|\/)(?:\.agents|\.claude|\.codex|\.cursor\/rules|\.github\/instructions)(?:\/|$)/i;
const DIAGNOSTIC = /\b(?:err(?:or)?|exception|traceback|panic|fatal|failed|failure|assertion|warning|not found)\b|错误|异常|失败|警告/i;
const VERIFICATION = /\b(?:PASS(?:ED)?|tests?|verified|exit(?:ed)? (?:with )?code|npm|pnpm|npx|pytest|vitest|cargo|git|powershell|node)\b|测试|通过|验证|退出码/i;
const FILE_REFERENCE = /(?:\b[\w.-]{1,180}[/\\][\w./\\-]{1,180}|\b[\w.-]{1,180}\.(?:[cm]?[jt]sx?|py|rs|go|java|cpp|json|toml|yaml|md|log))(?::\d+)?\b/i;
const QUERY_STOP_WORDS = new Set(["the", "and", "for", "with", "that", "this", "please", "from", "then", "into", "about", "what", "when", "can", "you", "want", "need"]);
const MIN_SAVING_TOKENS = 48;
const SCAN_WINDOW_CHARS = 12_288;
const SCAN_WINDOW_COUNT = 6;
const MAX_SIGNAL_LINES = 20;

type TextBlock = { type: "text"; text: string };
type FindOriginal = (message: MessageLike, blockIndex: number, text: string) => string | undefined;
type Span = { start: number; end: number };
type Signal = Span & { score: number };

export function isPlainToolText(block: unknown): block is TextBlock {
  return isRecord(block) && block.type === "text" && typeof block.text === "string" && Object.keys(block).length === 2;
}

export function isEvidenceTool(toolName: unknown): toolName is string {
  return typeof toolName === "string" && EVIDENCE_TOOLS.has(toolName);
}

export function isRecallEntryId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value);
}

function preserveReadPath(args: Record<string, unknown>) {
  const path = args.path ?? args.file_path;
  if (typeof path !== "string" || !path || path.length > 4_096) return true;
  const normalized = path.replaceAll("\\", "/");
  return INSTRUCTION_FILE.test(normalized) || INSTRUCTION_DIR.test(normalized);
}

function buildQuery(message: MessageLike | undefined) {
  const terms = new Set<string>();
  const extractTerms = (text: unknown) => {
    if (typeof text !== "string" || terms.size >= 32) return;
    const bounded = text.length > 8_192 ? `${text.slice(0, 4_096)} ${text.slice(-4_096)}` : text;
    for (const item of bounded.toLowerCase().matchAll(/[a-z0-9_$][a-z0-9_.$/\\-]{2,}|[\u3400-\u9fff]{2,6}/g)) {
      const term = item[0].replace(/[./\\-]+$/, "");
      if (term.length < 2 || term.length > 96 || QUERY_STOP_WORDS.has(term)) continue;
      terms.add(term);
      if (terms.size >= 32) return;
      const basename = term.split(/[/\\]/).at(-1);
      if (basename && basename.length >= 3) terms.add(basename);
      if (terms.size >= 32) return;
    }
  };

  if (Array.isArray(message?.content)) {
    for (const block of message.content) {
      if (block?.type === "text") extractTerms(block.text);
    }
  } else {
    extractTerms(message?.content);
  }
  if (terms.size === 0) return undefined;
  const escaped = [...terms].map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(escaped.join("|"), "i");
}

function isLowSurrogate(text: string, index: number) {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff;
}

function alignedSpan(text: string, start: number, end: number): Span {
  if (isLowSurrogate(text, start)) start++;
  if (isLowSurrogate(text, end)) end--;
  return { start, end };
}

function fitSpan(text: string, span: Span, maxTokens: number, fromEnd = false) {
  let length = Math.min(span.end - span.start, maxTokens * 3);
  while (length > 0) {
    const start = fromEnd ? span.end - length : span.start;
    const end = fromEnd ? span.end : span.start + length;
    const aligned = alignedSpan(text, start, end);
    const cost = estimateTextTokens(text.slice(aligned.start, aligned.end));
    if (cost <= maxTokens && aligned.start < aligned.end) return { ...aligned, cost };
    length = Math.min(length - 1, Math.floor(length * maxTokens / cost));
  }
  return undefined;
}

function selectSignals(text: string, query: RegExp | undefined) {
  const signals: Signal[] = [];
  const whole = text.length <= SCAN_WINDOW_CHARS * SCAN_WINDOW_COUNT;
  const windowCount = whole ? 1 : SCAN_WINDOW_COUNT;

  for (let window = 0; window < windowCount; window++) {
    const start = whole ? 0 : Math.floor((text.length - SCAN_WINDOW_CHARS) * window / (windowCount - 1));
    const sample = whole ? text : text.slice(start, start + SCAN_WINDOW_CHARS);
    for (let cursor = 0; cursor < sample.length;) {
      const newline = sample.indexOf("\n", cursor);
      const end = newline === -1 ? sample.length : newline;
      const lineStart = cursor;
      cursor = end + 1;
      if (end - lineStart < 3) continue;

      const line = sample.slice(lineStart, end);
      const relevant = query?.exec(line);
      const diagnostic = DIAGNOSTIC.exec(line);
      const verification = VERIFICATION.exec(line);
      const file = FILE_REFERENCE.exec(line);
      const score = (relevant ? 12 : 0) + (diagnostic ? 9 : 0) + (verification ? 5 : 0) + (file ? 3 : 0);
      if (score === 0) continue;

      const focus = (relevant ?? diagnostic ?? verification ?? file)?.index ?? 0;
      const excerptStart = Math.max(0, focus - 80);
      const signal = {
        start: start + lineStart + excerptStart,
        end: start + lineStart + Math.min(line.length, excerptStart + 432),
        score,
      };
      // A bounded set keeps repeated test logs and long single-line output
      // from creating a list proportional to the source text.
      const insertAt = signals.findIndex((other) => other.score < score || (other.score === score && other.start < signal.start));
      if (insertAt >= 0) signals.splice(insertAt, 0, signal);
      else if (signals.length < MAX_SIGNAL_LINES) signals.push(signal);
      if (signals.length > MAX_SIGNAL_LINES) signals.pop();
    }
  }
  return signals;
}

function preview(text: string, entryId: string, blockIndex: number, limit: number, signals: readonly Signal[], active: boolean) {
  const header = `[Beichen Pi tool output excerpt, evidence only. Exact text: ${RECALL_TOOL} with entry_id "${entryId}" and block ${blockIndex}. Original length: ${text.length} UTF-16 units.]`;
  const pieceOverhead = 15;
  const budget = limit - estimateTextTokens(header) - 8;
  const pieces: Span[] = [];
  let remaining = budget;
  const add = (span: Span, maxTokens: number, fromEnd = false) => {
    if (remaining <= pieceOverhead) return;
    const piece = fitSpan(text, span, Math.min(maxTokens, remaining - pieceOverhead), fromEnd);
    if (!piece || pieces.some((other) => other.start < piece.end && piece.start < other.end)) return;
    pieces.push(piece);
    remaining -= piece.cost + pieceOverhead;
  };

  const whole = { start: 0, end: text.length };
  add(whole, Math.floor(budget * 0.22));
  add(whole, Math.floor(budget * (active ? 0.34 : 0.26)), true);
  for (const signal of signals) add(signal, 156);

  // Fill unused space with contiguous source when a log has few signals.
  if (pieces.length === 2 && remaining > 48) {
    const [first, last] = pieces;
    add({ start: first.end, end: last.start }, remaining - pieceOverhead, active);
  }

  if (pieces.length === 0) return undefined;
  pieces.sort((a, b) => a.start - b.start);
  const snippets = pieces.map(({ start, end }) => `[offset ${start}]\n${text.slice(start, end)}`);
  return `${header}\n${snippets.join("\n…\n")}\n[End excerpt]`;
}

type Candidate = {
  messageIndex: number;
  blockIndex: number;
  text: string;
  tokens: number;
  rank: number;
  active: boolean;
  source?: string | null;
  signals?: Signal[];
};

function candidatesFrom(messages: readonly MessageLike[], activeStart: number, query: RegExp | undefined) {
  const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
  const candidates: Candidate[] = [];
  for (const [messageIndex, message] of messages.entries()) {
    if (!Array.isArray(message.content)) continue;
    if (message.role === "assistant") {
      for (const block of message.content) {
        if (block?.type === "toolCall" && isEvidenceTool(block.name) && typeof block.id === "string" && isRecord(block.arguments)) {
          calls.set(block.id, { name: block.name, args: block.arguments });
        }
      }
      continue;
    }
    if (message.role !== "toolResult" || typeof message.toolCallId !== "string") continue;
    const call = calls.get(message.toolCallId);
    calls.delete(message.toolCallId);
    if (!call || call.name !== message.toolName || (call.name === "read" && preserveReadPath(call.args))) continue;

    const related = [call.args.path, call.args.file_path, call.args.command, call.args.pattern, call.args.glob]
      .some((value) => typeof value === "string" && query?.test(value.slice(0, 2_048)));
    const rank = (message.isError ? 2 : 0) + (related ? 1 : 0);
    for (const [blockIndex, block] of message.content.entries()) {
      if (!isPlainToolText(block)) continue;
      const tokens = estimateTextTokens(block.text);
      if (tokens >= 384 + MIN_SAVING_TOKENS) {
        candidates.push({ messageIndex, blockIndex, text: block.text, tokens, rank, active: messageIndex >= activeStart });
      }
    }
  }
  return candidates.sort((a, b) => a.rank - b.rank || a.messageIndex - b.messageIndex || a.blockIndex - b.blockIndex);
}

// Produce a request-only view. Stage changes at fixed preview sizes to avoid
// perturbing an already-compressed prefix for every small subsequent result.
export function compactToolEvidence(messages: MessageLike[], fixedTokens: number, targetTokens: number, findOriginal?: FindOriginal) {
  const estimatedBefore = messages.reduce((total, message) => total + estimateMessageTokens(message), fixedTokens);
  let estimatedAfter = estimatedBefore;
  let result = messages;
  const compacted = new Set<number>();
  const userIndex = latestUserIndex(messages);

  if (estimatedBefore > targetTokens && findOriginal && userIndex >= 0) {
    const query = buildQuery(messages[userIndex]);
    const candidates = candidatesFrom(messages, activeTurnStart(messages, userIndex), query);
    const stages = [
      { active: false, limit: 1_536 },
      { active: false, limit: 384 },
      { active: true, limit: 2_048 },
      { active: true, limit: 768 },
    ];
    for (const stage of stages) {
      if (estimatedAfter <= targetTokens) break;
      for (const candidate of candidates) {
        if (estimatedAfter <= targetTokens) break;
        if (candidate.active !== stage.active || candidate.tokens < stage.limit + MIN_SAVING_TOKENS) continue;
        const message = messages[candidate.messageIndex];
        if (candidate.source === undefined) {
          candidate.source = findOriginal(message, candidate.blockIndex, candidate.text) ?? null;
        }
        if (!candidate.source) continue;

        candidate.signals ??= selectSignals(candidate.text, query);
        const excerpt = preview(candidate.text, candidate.source, candidate.blockIndex, stage.limit, candidate.signals, candidate.active);
        if (!excerpt) continue;
        const tokens = estimateTextTokens(excerpt);
        if (tokens > stage.limit || candidate.tokens - tokens < MIN_SAVING_TOKENS) continue;

        if (result === messages) result = messages.slice();
        if (!compacted.has(candidate.messageIndex)) {
          result[candidate.messageIndex] = { ...message, content: (message.content as unknown[]).slice() };
          compacted.add(candidate.messageIndex);
        }
        const content = result[candidate.messageIndex].content as unknown[];
        content[candidate.blockIndex] = { type: "text", text: excerpt };
        estimatedAfter -= candidate.tokens - tokens;
        candidate.tokens = tokens;
      }
    }
  }

  return { messages: result, estimatedBefore, estimatedAfter, compactedResults: compacted.size };
}

export function recallToolPage(text: string, offset = 0, limit = 2_048) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length || isLowSurrogate(text, offset)) return undefined;
  if (!Number.isSafeInteger(limit) || limit < 2 || limit > 4_096) return undefined;
  const { end } = alignedSpan(text, offset, Math.min(text.length, offset + limit));
  return { text: text.slice(offset, end), nextOffset: end < text.length ? end : null };
}
