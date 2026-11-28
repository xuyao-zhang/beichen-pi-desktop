import type { Locale, ProfileId } from "../types";

// Formatting helpers shared by the first-paint shell (App.tsx) and the lazily loaded Settings panel.
export function profileSubtitle(id: ProfileId, locale: Locale) {
  const subtitles: Record<ProfileId, [string, string]> = {
    codex: ["精简 Pi Codex", "Compact Pi Codex"],
    benchmark: ["极致跑分与严苛验证", "Maximum benchmark performance"],
    efficiency: ["低延迟高吞吐", "Low latency and high throughput"],
    ultra: ["精简静默执行", "Compact silent execution"],
    quantum: ["回合后思考压缩", "Post-turn reasoning compression"],
    ghost: ["回合后思考剔除", "Post-turn reasoning removal"],
  };
  return subtitles[id][locale === "zh" ? 0 : 1];
}

export function formatTokenCount(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US").format(Math.max(0, Math.round(value)));
}

export function formatContextWindow(value?: number) {
  if (!value) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 ? 1 : 0)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return String(value);
}

export function formatPercent(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value > 0 && value < 1) return value.toFixed(2);
  if (value < 10) return value.toFixed(1);
  return String(Math.round(value));
}
