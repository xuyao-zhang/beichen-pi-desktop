import type { MissionText } from "./missionCopy.ts";
import type { MissionRun, MissionTaskResult, MissionWait } from "./missionTypes.ts";
import { missionWaitText } from "./missionState.ts";
import type { Locale } from "./types.ts";

/**
 * Plain words for one task row on the Agents page: a state word, how long it has run and what it does next, never an
 * id, a tool name or a model. Those, and the counters, live behind the row's collapsed Details.
 */
const fill = (template: string, values: Record<string, string | number>) => template.replace(/\{(\w+)\}/g, (match, key: string) => key in values ? String(values[key]) : match);

export type MissionTone = "running" | "wait" | "done" | "fail" | "idle";

export function missionTone(state: string): MissionTone {
  if (state === "running" || state === "starting" || state === "cancelling") return "running";
  if (state === "awaiting_input") return "wait";
  if (state === "completed") return "done";
  if (state === "failed" || state === "blocked" || state === "interrupted") return "fail";
  return "idle";
}

/** "5 s", "2 min 5 s", "1 h 3 min": a duration a person reads, from a millisecond count. */
export function missionDuration(text: MissionText, milliseconds: number) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "";
  const total = Math.floor(milliseconds / 1000);
  if (total < 60) return fill(text.elapsedSeconds, { n: total });
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return fill(text.elapsedMinutes, { m: minutes, s: total % 60 });
  return fill(text.elapsedHours, { h: Math.floor(minutes / 60), m: minutes % 60 });
}

/** The translated sentence for a worker's reason code ("worker-failed"); nothing for a code this build does not know. */
export function missionReasonText(text: MissionText, reason: string | undefined) {
  if (!reason) return "";
  const key = `reason_${reason.replace(/-/g, "_")}`;
  return (text as Record<string, string>)[key] ?? "";
}

/** What a running worker is doing, from the tool it has open: "Reading", "Editing", "Writing a document". */
export function missionActivity(text: MissionText, locale: Locale, activeTool: string | undefined) {
  if (!activeTool) return "";
  const words = text as Record<string, string>;
  const name = activeTool.trim().toLowerCase();
  const own = words[`verb_${name}`];
  if (own) return own;
  const kind = /^(read|cat|view|open)/.test(name) ? "read" : /(grep|search|find|glob)/.test(name) ? "search" : /^(ls|list|tree)/.test(name) ? "list"
    : /(patch|edit|write|replace|create)/.test(name) ? "edit" : /(bash|shell|powershell|exec|run|command)/.test(name) ? "command" : /(web|fetch|http|browse)/.test(name) ? "web" : "";
  return (kind && words[`activity_${kind}`]) || text.nextWorking;
}

export function missionChangeText(text: MissionText, result: MissionTaskResult | undefined) {
  const changes = result?.changes;
  if (!changes) return "";
  return changes.length === 0 ? text.noChanges : changes.length === 1 ? text.changedOne : fill(text.changedFiles, { n: changes.length });
}

/** The one meta line of a row: state · elapsed · what is next, in words. Empty parts are left out. */
export function missionRowMeta({ text, locale, state, elapsed, activeTool, wait, result, reason }: {
  text: MissionText; locale: Locale; state: string; elapsed?: number; activeTool?: string; wait?: MissionWait; result?: MissionTaskResult; reason?: string;
}) {
  const label = (text as Record<string, string>)[state] ?? "";
  const time = elapsed !== undefined ? missionDuration(text, elapsed) : "";
  let next = "";
  if (state === "queued") next = wait ? missionWaitText(text, wait) : "";
  else if (state === "running") next = missionActivity(text, locale, activeTool) || text.nextWorking;
  else if (state === "awaiting_input") next = text.nextAnswer;
  else if (state === "completed") next = missionChangeText(text, result);
  else if (state === "failed" || state === "blocked" || state === "interrupted" || state === "cancelled") next = missionReasonText(text, reason);
  const live = state === "queued" || state === "starting";
  return { label, time: live ? "" : time, next };
}

export function missionLevelText(text: MissionText, level: string) {
  return (text as Record<string, string>)[`level_${level}`] ?? level;
}

export function missionUsageText(text: MissionText, run: MissionRun | undefined, tokens: string) {
  if (!run) return "";
  const noun = (count: number, one: string, other: string) => `${count} ${count === 1 ? one : other}`;
  return [noun(run.toolCalls, text.toolCall, text.toolCalls), noun(run.turns, text.turn, text.turns), run.tokens.input + run.tokens.output > 0 ? tokens : ""]
    .filter(Boolean).join(" · ");
}
