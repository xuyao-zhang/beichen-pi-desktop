import type { Locale } from "./types.ts";

/**
 * The few panel names the shell needs at first render. The full copy tables for
 * these panels load with their lazy chunks; tests/surface-labels.test.mjs keeps
 * these strings identical to the panels' own copy.
 */
const SURFACE_LABELS = {
  en: { automation: "Automations", workflows: "Workflows", workflowFailure: "The workflow action did not complete.", ecosystem: "Local ecosystem" },
  zh: { automation: "自动化", workflows: "工作流", workflowFailure: "未完成该工作流操作。", ecosystem: "本机生态" },
} satisfies Record<Locale, Record<string, string>>;

export function surfaceLabels(locale: Locale) {
  return SURFACE_LABELS[locale];
}
