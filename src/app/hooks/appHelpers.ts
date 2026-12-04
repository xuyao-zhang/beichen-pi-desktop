import { createContext, useEffect, useState } from "react";
import type { TranscriptDisclosures } from "../../transcript/TranscriptDisclosure";
import type { TranscriptPosition } from "../../transcript/WorkbenchTranscriptViewport";
import type { MessageMenuRequest } from "../../WorkbenchMessageMenu";
import type { TranscriptQuote } from "../../composerAssistTypes";
import type { Locale, ModelInfo } from "../../types";

export const THINKING_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export type TranscriptMemory = { position?: TranscriptPosition; disclosures: TranscriptDisclosures };

export const emptyIndexSearch = async () => ({ hits: [], generation: 0, truncated: false });
export const MAX_ATTACHMENTS = 4;
export const SHORTCUTS_TITLE = { zh: "键盘快捷键", en: "Keyboard shortcuts" } as const;
export const CONNECT_MODEL = { zh: "连接模型", en: "Connect a model" } as const;
export const MAX_TRANSCRIPT_QUOTES = 6;
export const MAX_TRANSCRIPT_QUOTE_BYTES = 16 * 1024;
export const NO_TRANSCRIPT_QUOTES: TranscriptQuote[] = [];

export const FailedTurnActions = createContext<{ retry?: () => void; changeModel?: () => void } | null>(null);

export function useVisitedInspector(visible: boolean, scope: string) {
  const [visitedScope, setVisitedScope] = useState<string>();
  useEffect(() => {
    if (visible) setVisitedScope(scope);
  }, [visible, scope]);
  return visible || visitedScope === scope;
}

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function retry<T>(work: () => Promise<T>, attempts = 5): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      lastError = error;
      await sleep(350 + attempt * 250);
    }
  }
  throw lastError;
}

export function sortThinkingLevels(levels: string[]) {
  return [...new Set(levels)].sort((left, right) => {
    const leftIndex = THINKING_ORDER.indexOf(left);
    const rightIndex = THINKING_ORDER.indexOf(right);
    return (leftIndex < 0 ? THINKING_ORDER.length : leftIndex) - (rightIndex < 0 ? THINKING_ORDER.length : rightIndex);
  });
}

export function realModelId(id: string | undefined) {
  return id && id.toLowerCase() !== "unknown" ? id : undefined;
}

export function thinkingLabel(level: string, locale: Locale) {
  const labels: Record<string, [string, string]> = {
    off: ["关闭", "Off"],
    minimal: ["极低", "Minimal"],
    low: ["低", "Low"],
    medium: ["中", "Medium"],
    high: ["高", "High"],
    xhigh: ["超高", "Extra high"],
    max: ["极高", "Max"],
  };
  return labels[level]?.[locale === "zh" ? 0 : 1] || level;
}

export function modelOptionValue(model: Pick<ModelInfo, "provider" | "id">) {
  return `${encodeURIComponent(model.provider)}::${encodeURIComponent(model.id)}`;
}

export function estimateTokenCount(text: string) {
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const remaining = Math.max(0, text.length - cjk);
  return cjk * 0.95 + remaining / 4;
}

export function friendlyModelError(raw: unknown, locale: Locale) {
  const value = String(raw || (locale === "zh" ? "模型请求失败" : "The model request failed")).trim();
  const status = /^\s*(?:HTTP(?:\/\d(?:\.\d)?)?\s+)?(4\d\d|5\d\d)\b|(?:status(?: code)?|HTTP|error)[^0-9]{0,16}(4\d\d|5\d\d)\b|\b(400|401|403|404|408|422|429|500|502|503|504|529)\b/i.exec(value);
  const code = status?.[1] ?? status?.[2] ?? status?.[3];
  const zh = locale === "zh";
  if (code === "429") return /quota|RESOURCE_EXHAUSTED/i.test(value)
    ? (zh ? "模型配额已用尽，错误码 429。请在“设置 → 模型”中切换 API、订阅或模型后重试。" : "The model quota is used up (429). Switch the API, subscription or model in Settings > Models, then retry.")
    : (zh ? "服务商限流了这次请求，错误码 429。稍后重试或换个模型。" : "The provider rate-limited this request (429). Retry later or use another model.");
  if (code === "401") return zh ? "模型认证失败，错误码 401。请重新连接 API 或订阅。" : "Model authentication failed (401). Reconnect the API or subscription.";
  if (code === "403") return zh ? "服务商拒绝了这次请求，错误码 403。请换用有权限的项目或服务商。" : "The provider denied the request (403). Use an authorized project or provider.";
  if (code === "404") return zh ? "所选模型已不可用，错误码 404。请换一个服务商当前支持的模型。" : "The selected model is unavailable (404). Choose a model the provider supports now.";
  if (code === "408") return zh ? "模型服务响应超时（HTTP 408），请重试或切换其他模型。" : "Model provider timed out (HTTP 408). Retry or switch to another model.";
  if (code && code.startsWith("5")) return zh
    ? `模型服务返回 ${code} 错误，请稍后重试或切换其他模型。`
    : `Model provider returned HTTP ${code}. Retry in a moment or switch to another model.`;
  if (code && code.startsWith("4")) return zh
    ? `模型服务拒绝了请求（HTTP ${code}），请检查输入或切换其他模型。`
    : `Model provider rejected the request (HTTP ${code}). Check your input or switch to another model.`;
  if (/^\s*[\[{<]/.test(value) || /"(?:error|message|type|status)"\s*:/.test(value)) {
    return zh ? "模型服务返回错误，请展开详情查看原始响应。" : "The model provider returned an error. Open Details to view the raw response.";
  }
  return value.length > 500 ? `${value.slice(0, 500)}…` : value;
}

export function messageMenuRequest(
  event: { clientX: number; clientY: number; currentTarget: HTMLElement; target: EventTarget | null },
  entryId: string | undefined,
  text: string,
): MessageMenuRequest {
  const keyboard = event.clientX === 0 && event.clientY === 0;
  const box = event.currentTarget.getBoundingClientRect();
  return {
    x: keyboard ? box.right - 196 : event.clientX,
    y: keyboard ? box.top + 8 : event.clientY,
    entryId,
    text,
    returnFocus: (event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("button, [tabindex]") : null) ?? event.currentTarget,
  };
}
