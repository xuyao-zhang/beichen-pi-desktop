import type { Locale } from "./types.ts";

/**
 * Copy and diagnostics for render failures caught by the workbench error
 * boundaries. Diagnostics never include prompts, file contents or session
 * text: only the failing surface, the error and the component stack.
 */

const en = {
  appTitle: "Beichen Pi hit an unexpected problem",
  appBody: "The window can reload without losing saved sessions. Your Pi engine keeps running.",
  paneTitle: "This panel stopped working",
  paneBody: "Other panels and the conversation keep working.",
  rowBody: "This message could not be displayed.",
  chunkBody: "Part of the app could not be loaded. Reload the window to fetch it again.",
  reloadPane: "Reload panel",
  reloadWindow: "Reload window",
  copy: "Copy diagnostics",
  copied: "Diagnostics copied",
  copyFailed: "Could not copy diagnostics",
};

export type ErrorCopy = typeof en;

const zh: ErrorCopy = {
  appTitle: "北辰 Pi 遇到了意外问题",
  appBody: "重新加载窗口不会丢失已保存的会话，Pi 引擎仍在运行。",
  paneTitle: "此面板已停止工作",
  paneBody: "其他面板和对话仍可正常使用。",
  rowBody: "这条消息无法显示。",
  chunkBody: "应用的一部分未能加载。请重新加载窗口以重新获取。",
  reloadPane: "重新加载面板",
  reloadWindow: "重新加载窗口",
  copy: "复制诊断信息",
  copied: "诊断信息已复制",
  copyFailed: "无法复制诊断信息",
};

export function errorCopy(locale: Locale): ErrorCopy {
  return locale === "zh" ? zh : en;
}

/** The interface language as the app last set it on the document. */
export function documentLocale(): Locale {
  try { return document.documentElement.lang.toLowerCase().startsWith("zh") ? "zh" : "en"; } catch { return "zh"; }
}

const CHUNK_FAILURE = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w-]+ failed/i;

/** A lazy panel whose code failed to load cannot recover by re-rendering: React caches the failed import. */
export function isChunkLoadError(error: unknown) {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "");
  return CHUNK_FAILURE.test(message);
}

function lines(text: string | undefined, limit: number) {
  return (text ?? "").split("\n").map((line) => line.trim()).filter(Boolean).slice(0, limit);
}

export function diagnosticsText(input: { scope: string; error: unknown; componentStack?: string; at?: Date; userAgent?: string }) {
  const error = input.error instanceof Error ? input.error : new Error(String(input.error ?? "Unknown error"));
  const message = error.message.length > 2_000 ? error.message.slice(0, 2_000) + "…" : error.message;
  return [
    "Beichen Pi render failure",
    `time: ${(input.at ?? new Date()).toISOString()}`,
    `surface: ${input.scope}`,
    `error: ${error.name}: ${message}`,
    ...(input.userAgent ? [`runtime: ${input.userAgent}`] : []),
    "stack:",
    ...lines(error.stack, 24).map((line) => "  " + line),
    "component stack:",
    ...lines(input.componentStack, 24).map((line) => "  " + line),
  ].join("\n");
}
