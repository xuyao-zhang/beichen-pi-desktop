import type { Locale } from "../types.ts";
import type { SendKey } from "./preferences.ts";

/** A short hint appended to the composer placeholder when sending needs Ctrl/⌘+Enter. */
export function sendKeyHint(locale: Locale, sendKey: SendKey, mac = false) {
  if (sendKey !== "mod-enter") return "";
  const chord = mac ? "⌘↩" : "Ctrl+Enter";
  return locale === "zh" ? `${chord} 发送` : `${chord} to send`;
}

export function withSendKeyHint(placeholder: string | undefined, locale: Locale, sendKey: SendKey, mac = false) {
  const hint = sendKeyHint(locale, sendKey, mac);
  return placeholder === undefined || !hint ? placeholder : `${placeholder} · ${hint}`;
}
