import type { Locale } from "./types";

/**
 * The two review labels the first-paint shell shows (inspector tabs and command center). The full
 * review copy (reviewCopy.ts) loads with the review panels and takes these values from here.
 */
export const REVIEW_LABELS = {
  en: { files: "Files", changes: "Changes" },
  zh: { files: "文件", changes: "改动" },
} satisfies Record<Locale, { files: string; changes: string }>;

export const reviewLabels = (locale: Locale) => REVIEW_LABELS[locale];
