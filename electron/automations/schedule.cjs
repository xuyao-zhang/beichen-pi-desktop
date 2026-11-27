"use strict";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const formatters = new Map();

function formatter(zone) {
  let cached = formatters.get(zone);
  if (!cached) {
    cached = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone, calendar: "gregory", numberingSystem: "latn", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    if (formatters.size >= 128) formatters.delete(formatters.keys().next().value);
    formatters.set(zone, cached);
  }
  return cached;
}

function validateSchedule(value) {
  if (value?.kind === "interval" && Number.isInteger(value.everyMinutes) && value.everyMinutes >= 1 && value.everyMinutes <= 10_080) {
    return { kind: "interval", everyMinutes: value.everyMinutes };
  }
  if (value?.kind !== "calendar" || typeof value.timeZone !== "string" || value.timeZone.length > 96 ||
      !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(value.timeZone) ||
      !Number.isInteger(value.minuteOfDay) || value.minuteOfDay < 0 || value.minuteOfDay >= 1_440) {
    throw new Error("invalid_schedule");
  }
  let timeZone;
  try {
    timeZone = formatter(value.timeZone).resolvedOptions().timeZone;
  } catch {
    throw new Error("invalid_time_zone");
  }
  if (value.weekdays === undefined) return { kind: "calendar", timeZone, minuteOfDay: value.minuteOfDay };
  if (!Array.isArray(value.weekdays) || !value.weekdays.length || value.weekdays.length > 7 ||
      value.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
    throw new Error("invalid_schedule");
  }
  return { kind: "calendar", timeZone, minuteOfDay: value.minuteOfDay, weekdays: [...new Set(value.weekdays)].sort((a, b) => a - b) };
}

function checkTimestamp(value) {
  if (!Number.isSafeInteger(value) || value < Date.UTC(1970, 0, 1) || value >= Date.UTC(9_900, 0, 1)) {
    throw new Error("invalid_automation_timestamp");
  }
  return value;
}

function civilParts(zone, timestamp) {
  const fields = Object.fromEntries(formatter(zone).formatToParts(timestamp).filter((part) => part.type !== "literal")
    .map((part) => [part.type, Number(part.value)]));
  return fields;
}

function civilValue(zone, timestamp) {
  const { year, month, day, hour, minute } = civilParts(zone, timestamp);
  return Date.UTC(year, month - 1, day, hour, minute);
}

function matchingOccurrence(zone, wallMinute) {
  const offsets = new Set();
  for (const hours of [-36, -24, -12, 0, 12, 24, 36]) {
    const sampled = wallMinute + hours * 60 * MINUTE;
    offsets.add(civilValue(zone, sampled) - sampled);
  }
  let first;
  for (const offset of offsets) {
    const absolute = wallMinute - offset;
    if (civilValue(zone, absolute) === wallMinute && (first === undefined || absolute < first)) first = absolute;
  }
  return first;
}

function calendarSearch(spec, timestamp, direction) {
  const { year, month, day } = civilParts(spec.timeZone, timestamp);
  const civilStart = Date.UTC(year, month - 1, day);
  for (let count = 0; count < 16; count++) {
    const calendarDay = civilStart + count * DAY * direction;
    if (spec.weekdays && !spec.weekdays.includes(new Date(calendarDay).getUTCDay())) continue;
    const occurrence = matchingOccurrence(spec.timeZone, calendarDay + spec.minuteOfDay * MINUTE);
    if (occurrence === undefined) continue;
    if (direction === 1 ? occurrence > timestamp : occurrence <= timestamp) return occurrence;
  }
  throw new Error("calendar_occurrence_unavailable");
}

function nextOccurrence(spec, anchor, timestamp) {
  checkTimestamp(anchor);
  checkTimestamp(timestamp);
  const from = Math.max(anchor, timestamp);
  if (spec.kind === "calendar") return calendarSearch(spec, from, 1);
  const period = MINUTE * spec.everyMinutes;
  return anchor + (Math.floor((from - anchor) / period) + 1) * period;
}

function latestOccurrence(spec, anchor, timestamp) {
  checkTimestamp(anchor);
  checkTimestamp(timestamp);
  if (timestamp <= anchor) return undefined;
  const last = spec.kind === "calendar"
    ? calendarSearch(spec, timestamp, -1)
    : anchor + Math.floor((timestamp - anchor) / (MINUTE * spec.everyMinutes)) * (MINUTE * spec.everyMinutes);
  return last > anchor ? last : undefined;
}

module.exports = { validateSchedule, nextOccurrence, latestOccurrence, checkTimestamp };
