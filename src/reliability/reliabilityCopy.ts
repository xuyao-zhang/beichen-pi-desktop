import type { Locale } from "../types";

export const RELIABILITY_COPY = {
  zh: {
    title: "已熔断重复工具循环",
    identicalFailure: (tool: string, count: number) => `工具「${tool}」连续 ${count} 次以相同参数失败，已自动拦截。`,
    pingPong: (tool: string, count: number) => `检测到涉及「${tool}」的 ${count} 轮交替死循环，已自动暂停。`,
    consecutiveErrors: (count: number) => `当前回合已连续出现 ${count} 次工具错误，已触发保护熔断。`,
    fallbackSummary: "当前模型陷入重复错误，建议切换模型或升级至云端继续处理。",
    escalateAction: "切换或升级模型",
    dismiss: "忽略",
  },
  en: {
    title: "Tool loop paused",
    identicalFailure: (tool: string, count: number) => `Tool "${tool}" failed ${count} times with identical arguments and was paused.`,
    pingPong: (tool: string, count: number) => `Detected a ${count}x alternating tool cycle involving "${tool}".`,
    consecutiveErrors: (count: number) => `Paused after ${count} consecutive tool errors in this turn.`,
    fallbackSummary: "The current model appears stuck. Switch models or escalate to cloud to continue.",
    escalateAction: "Switch model",
    dismiss: "Dismiss",
  },
} as const;

export function reliabilityCopy(locale: Locale) {
  return locale === "zh" ? RELIABILITY_COPY.zh : RELIABILITY_COPY.en;
}
