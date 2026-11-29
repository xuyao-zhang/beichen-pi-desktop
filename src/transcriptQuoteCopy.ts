import type { Locale } from "./types";
import { paneTitles } from "./shell/paneTitles.ts";

/** Copy and error mapping for transcript quotes (kept off the entry bundle with the quote UI). */
export const quoteCopy = {
  zh: {
    action: "引用选中文字", failed: "无法核验所选文字。", changed: "所选内容与已保存的消息不一致，请重新选择。",
    source: "这条消息尚未保存，暂时无法引用。", pending: "待发送的引用", remove: "移除引用", assistant: "回复", user: "提问",
    sent: "随消息发送的引用", hint: paneTitles.zh.quoteHint, stale: "引用的消息已变化或会话已切换，请重新选择要引用的文字。",
    limit: "引用内容过长。每条消息最多 6 段、共 16 KB。", cancelled: "已停止，引用未发送。",
  },
  en: {
    action: "Quote selection", failed: "The selected text could not be verified.", changed: "The selection no longer matches the saved message. Select it again.",
    source: "This message is not saved yet, so it cannot be quoted.", pending: "Quotes to send", remove: "Remove quote", assistant: "Reply", user: "Prompt",
    sent: "Quoted excerpts sent with this message", hint: paneTitles.en.quoteHint,
    stale: "The quoted message changed or the session switched. Select the text to quote again.",
    limit: "The quotes are too long. Each message can carry up to 6 quotes and 16 KB.", cancelled: "Stopped. The quotes were not sent.",
  },
} as const;

/** Placeholder for a composer that holds quotes but no typed request yet. */
export function quoteComposerHint(locale: Locale) { return quoteCopy[locale].hint; }

/**
 * A send that carried quotes failed. `stale` receipts must be re-selected;
 * the others (Stop, transport) keep the quotes for a retry.
 */
export function transcriptQuoteError(locale: Locale, reason: unknown): { message: string; stale: boolean } | undefined {
  const value = String(reason instanceof Error ? reason.message : reason);
  const text = quoteCopy[locale];
  if (/composer_assist_quote_(?:stale|selection_changed|source_unavailable|invalid)|composer_assist_(?:timeline|scope)_unavailable|composer_assist_scope_changed/.test(value)) {
    return { message: text.stale, stale: true };
  }
  if (/composer_assist_quote_limit/.test(value)) return { message: text.limit, stale: true };
  if (/composer_assist_quote_cancelled|消息发送已取消/.test(value)) return { message: text.cancelled, stale: false };
  return undefined;
}

