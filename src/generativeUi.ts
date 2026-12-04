/**
 * /generative_ui: the composer turns "/generative_ui <what to debug>" into one
 * ordinary, tracked prompt that asks the Agent to publish an interactive
 * artifact. The Artifacts panel mounts its controls; Beichen evaluates every
 * view itself from the declared data (electron/artifacts/schema.cjs
 * evaluateInteractive), so no generated code, HTML or script ever runs in
 * Tier-1 interactive artifacts, and the same control values always give the
 * same views.
 */

const COMMAND = /^\/generative_ui(?:\s+([\s\S]*))?$/i;
const MAX_GOAL = 4_000;

export type GenerativeUiCommand = { kind: "prompt"; text: string } | { kind: "missing-goal" } | { kind: "too-long" };

export function generativeUiCommand(message: string): GenerativeUiCommand | undefined {
  const match = COMMAND.exec(message.trim());
  if (!match) return undefined;
  const goal = (match[1] ?? "").trim();
  if (!goal) return { kind: "missing-goal" };
  if (goal.length > MAX_GOAL) return { kind: "too-long" };
  return { kind: "prompt", text: [
    "Build interactive debug controls for: " + goal,
    "",
    "Publish them with publish_artifact as kind \"interactive\" (no other output format):",
    "- controls: up to 24 toggle, select (options), slider (min, max, step), or search controls, each with an id, label and initial value;",
    "- datasets: 1 to 8 tables of typed columns (string, number, boolean) with rows grounded in this project;",
    "- views: 1 to 14 table, bar, line, area, scatter, or metric views of one dataset; a view may compose filter/filters across controls (eq, lte, gte, contains),",
    "  a bar/line/area names its labelColumn and valueColumn (optional seriesColumn), a scatter names xColumn and yColumn, and a metric aggregates with sum, mean or count.",
    "Beichen renders the controls and evaluates every view itself from this data; no code, HTML or script runs.",
    "Keep it small and say in one sentence what each control lets the owner check.",
  ].join("\n") };
}

export function generativeUiIssue(locale: "en" | "zh", kind: "missing-goal" | "too-long") {
  if (kind === "missing-goal") return locale === "zh" ? "请在 /generative_ui 后说明要调试什么。" : "Say what to debug after /generative_ui.";
  return locale === "zh" ? "/generative_ui 的说明过长。" : "The /generative_ui request is too long.";
}
