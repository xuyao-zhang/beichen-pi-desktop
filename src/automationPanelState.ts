import type {
  AutomationDefinition, AutomationReceipt, AutomationSchedule, AutomationTriage,
} from "../electron/automations/contracts";

export interface AutomationTriggerDraft {
  scheduleMode: "none" | "calendar" | "interval";
  timeZone: string;
  wallTime: string;
  weekdays: number[];
  interval: string;
  gitRef: string;
  paths: string;
  webhook: boolean;
}

export function automationTriggerDraft(triggers?: AutomationDefinition["triggers"]): AutomationTriggerDraft {
  const schedule = triggers?.schedule;
  const minute = schedule?.kind === "calendar" ? schedule.minuteOfDay : 9 * 60;
  const wallTime = String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(minute % 60).padStart(2, "0");
  return {
    scheduleMode: schedule?.kind ?? "none",
    timeZone: schedule?.kind === "calendar" ? schedule.timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC",
    wallTime,
    weekdays: schedule?.kind === "calendar" ? schedule.weekdays ?? [] : [],
    interval: schedule?.kind === "interval" ? String(schedule.everyMinutes) : "60",
    gitRef: triggers?.gitRef ?? "",
    paths: triggers?.paths?.join("\n") ?? "",
    webhook: triggers?.webhook ?? false,
  };
}

interface ScheduleCopy { days: readonly string[]; scheduleDaily: string; scheduleDays: string; scheduleEvery: string; daysJoin: string; schedule: string }

/** What a schedule means in words ("Daily at 09:00", "Mon, Wed at 09:00", "Every 30 min"), for a job that has no next run to show. */
export function scheduleText(copy: ScheduleCopy, schedule: AutomationSchedule): string {
  if (schedule.kind === "interval") return copy.scheduleEvery.replace("{n}", String(schedule.everyMinutes));
  if (schedule.kind !== "calendar") return copy.schedule;
  const time = String(Math.floor(schedule.minuteOfDay / 60)).padStart(2, "0") + ":" + String(schedule.minuteOfDay % 60).padStart(2, "0");
  const days = [...new Set(schedule.weekdays ?? [])].sort().map((day) => copy.days[day]).filter(Boolean);
  return days.length && days.length < 7 ? copy.scheduleDays.replace("{days}", days.join(copy.daysJoin)).replace("{time}", time) : copy.scheduleDaily.replace("{time}", time);
}

export function automationTriggers(draft: AutomationTriggerDraft): AutomationDefinition["triggers"] {
  let schedule: AutomationSchedule | undefined;
  if (draft.scheduleMode === "calendar") {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(draft.wallTime) || !draft.timeZone.trim()) throw new Error("invalid_schedule");
    const [hours, minutes] = draft.wallTime.split(":").map(Number);
    schedule = { kind: "calendar", timeZone: draft.timeZone.trim(), minuteOfDay: hours * 60 + minutes,
      ...(draft.weekdays.length ? { weekdays: [...new Set(draft.weekdays)].sort() } : {}) };
  } else if (draft.scheduleMode === "interval") {
    const minutes = Number(draft.interval);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10_080) throw new Error("invalid_schedule");
    schedule = { kind: "interval", everyMinutes: minutes };
  }
  const gitRef = draft.gitRef.trim();
  const paths = [...new Set(draft.paths.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))];
  return {
    ...(schedule ? { schedule } : {}), ...(gitRef ? { gitRef } : {}), ...(paths.length ? { paths } : {}),
    ...(draft.webhook ? { webhook: true } : {}),
  };
}

export function canCancelAutomation(receipt: AutomationReceipt): boolean {
  return ["queued", "dispatching", "running"].includes(receipt.state);
}

export function canApproveAutomation(item: AutomationTriage): boolean {
  return item.state === "pending" && item.receipt.state === "succeeded" &&
    !item.report.resourcesHeld && !item.report.diffIssue && !item.diff?.truncated;
}
