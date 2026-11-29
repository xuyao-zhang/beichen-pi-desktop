import type { Locale } from "./types.ts";

/**
 * The one formatter for how much of the context window is used, shared by every surface that states it
 * (Session details today; the composer ring's popover can call it too): "120 / 32.8k tokens · <1 %".
 */

/** 120 -> "120", 32768 -> "32.8k", 1_000_000 -> "1M". Integers below 1000 stay exact. */
export function formatCompactTokens(value: number) {
  const count = Math.max(0, Math.round(value));
  if (count < 1000) return String(count);
  const trim = (number: number) => number.toFixed(1).replace(/\.0$/, "");
  if (count < 1_000_000) return `${trim(count / 1000)}k`;
  return `${trim(count / 1_000_000)}M`;
}

/** The share of the window: "<1 %" below one percent, one decimal below ten, whole percents above. */
export function formatContextShare(percent: number, locale: Locale) {
  const space = locale === "zh" ? "" : " ";
  if (!Number.isFinite(percent) || percent <= 0) return `0${space}%`;
  if (percent < 1) return `<1${space}%`;
  if (percent < 10) return `${percent.toFixed(1).replace(/\.0$/, "")}${space}%`;
  return `${Math.round(percent)}${space}%`;
}

/** "120 / 32.8k tokens · <1 %" (zh: "120 / 32.8k Token · <1%"). */
export function formatContextUsage(used: number, limit: number, percent: number | null | undefined, locale: Locale) {
  const unit = locale === "zh" ? "Token" : "tokens";
  const base = `${formatCompactTokens(used)} / ${formatCompactTokens(limit)} ${unit}`;
  return typeof percent === "number" ? `${base} · ${formatContextShare(percent, locale)}` : base;
}
