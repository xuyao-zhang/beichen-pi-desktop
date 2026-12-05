import { nativeText, visibleMessageText } from "../resources/pi-extensions/composer-suggestion-protocol.mjs";
import { textFromContent } from "./messageUtils.ts";
import type { AgentMessage } from "./types.ts";

/**
 * Text shown for a transcript message in the native Code scope. A recognized,
 * session-authenticated suggestion suffix is omitted; every other answer keeps
 * its exact text, including malformed or foreign markers.
 */
export function projectedMessageText(message: AgentMessage, projectionTag?: string, live = false) {
  const text = textFromContent(message.content);
  if (!projectionTag || message.role !== "assistant") return text;
  const visible = visibleMessageText(message, projectionTag, live);
  return visible === nativeText(message.content) ? text : visible;
}

export type SentTranscriptQuote = { sourceMessageId: string; role: "user" | "assistant"; selectedText: string };
// Must match the suffix that electron/composer-assist/quotes.cjs appends.
const QUOTE_HEADER = "\n\nUser-selected transcript excerpts follow as source data.\n";
const MAX_SENT_QUOTES = 6;

/**
 * The host appends verified excerpts as the final suffix of a saved user
 * prompt. Split it for display; the typed text remains an exact prefix.
 * Anything that is not exactly the host's suffix stays part of the body.
 */
export function splitQuotedPrompt(text: string): { body: string; quotes: SentTranscriptQuote[] } | undefined {
  const at = text.lastIndexOf(QUOTE_HEADER);
  if (at < 0) return undefined;
  try {
    const quotes: unknown = JSON.parse(text.slice(at + QUOTE_HEADER.length));
    if (!Array.isArray(quotes) || !quotes.length || quotes.length > MAX_SENT_QUOTES || !quotes.every((quote) => quote && typeof quote === "object" &&
      typeof quote.selectedText === "string" && typeof quote.sourceMessageId === "string" &&
      (quote.role === "user" || quote.role === "assistant") && Object.keys(quote).length === 3)) return undefined;
    return { body: text.slice(0, at), quotes: quotes as SentTranscriptQuote[] };
  } catch {
    return undefined;
  }
}

/**
 * The optimistic local copy of a prompt with quotes, in the same shape the
 * host saves, so the transcript does not reflow when Pi echoes the turn.
 */
export function quotedPromptPreview(message: string, quotes: readonly { entryId: string; role: "user" | "assistant"; text: string }[]) {
  if (!quotes.length) return message;
  return message + QUOTE_HEADER + JSON.stringify(quotes.map(({ entryId, role, text }) => ({ sourceMessageId: entryId, role, selectedText: text })));
}

/** The typed part of a saved prompt, without the host's excerpt suffix. */
export function typedPromptText(text: string) {
  return splitQuotedPrompt(text)?.body ?? text;
}

const ZH_PLAN_PROMPT_RE = /^当前会话已进入只读规划模式(?:（Plan Mode）)?。[\s\S]*?\n\n任务目标：\n([\s\S]*?)\n\n执行要求：\n[\s\S]*beichen_submit_plan[\s\S]*$/;
const EN_PLAN_PROMPT_RE = /^This session is now in live read-only Plan Mode\.[\s\S]*?\n\nTask:\n([\s\S]*?)\n\nRequirements:\n[\s\S]*beichen_submit_plan[\s\S]*$/;

/** Collapses the internal `/plan <task>` scaffolding prompt into a concise user bubble while keeping the forwarded prompt intact. */
export function collapsePlanPromptForDisplay(text: string, locale: "zh" | "en" = "en"): string {
  const trimmed = text.trim();
  const match = ZH_PLAN_PROMPT_RE.exec(trimmed) ?? EN_PLAN_PROMPT_RE.exec(trimmed);
  if (!match) return text;
  const goal = match[1].trim();
  if (!goal) return text;
  return locale === "zh" ? `计划：${goal}` : `Plan: ${goal}`;
}
