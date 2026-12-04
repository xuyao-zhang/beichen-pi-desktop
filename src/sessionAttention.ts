import type { WorkbenchTask } from "./types.ts";

/**
 * Per-session status for the sidebar (field study: Codex activity view, O05/O06).
 *
 * - running: the session's turn is queued or running in some window.
 * - waiting: the run is paused on an approval, question or editor dialog.
 * - failed:  the last run failed and nobody has looked at it since.
 * - unread:  the last run finished while the user was not looking at it.
 *
 * "Seen" is a per-session timestamp: a finished task is unread while its
 * updatedAt is newer than the time the user last viewed that session.
 */
export type SessionAttention = "running" | "waiting" | "failed" | "unread";

export type SeenMap = Readonly<Record<string, number>>;

export interface AttentionItem {
  sessionId: string;
  title: string;
  cwd: string;
  status: SessionAttention;
  /** When the session entered its current status (the task's last update). */
  since: number;
}

const SEEN_KEY = "beichen-session-seen-v1";
const MAX_SEEN = 500;

export function sessionAttention(
  task: Pick<WorkbenchTask, "state" | "updatedAt"> | undefined,
  seenAt: number | undefined,
  options?: { isActive?: boolean; activeIdle?: boolean },
): SessionAttention | undefined {
  if (!task) return undefined;
  if (task.state === "queued" || task.state === "running") {
    if (options?.isActive && options?.activeIdle) return undefined;
    return "running";
  }
  if (task.state === "awaiting_input") return "waiting";
  if (options?.isActive) return undefined;
  const unseen = !Number.isFinite(seenAt) || (seenAt as number) < task.updatedAt;
  if (task.state === "failed") return unseen ? "failed" : undefined;
  if (task.state === "completed") return unseen ? "unread" : undefined;
  return undefined;
}

/** The newest task per session; mission rows without a session are not sessions. */
export function tasksBySession(tasks: readonly WorkbenchTask[]) {
  const latest = new Map<string, WorkbenchTask>();
  for (const task of tasks) {
    if (!task.sessionId) continue;
    const previous = latest.get(task.sessionId);
    if (!previous || previous.updatedAt < task.updatedAt) latest.set(task.sessionId, task);
  }
  return latest;
}

const PRIORITY: Record<SessionAttention, number> = { waiting: 0, failed: 1, unread: 2, running: 3 };

/** Max rows rendered inline in the pinned "Needs you" section (matches WorkbenchAttention). */
export const ATTENTION_VISIBLE_ROWS = 5;

export interface AttentionOptions {
  /** Currently viewed/focused session: never marked unread/failed unless genuinely waiting for input. */
  activeSessionId?: string;
  /** True when the active session's turn is settled (prevents stale running/error attention flashes). */
  activeIdle?: boolean;
  /** Canonical titles keyed by session ID so "Needs you" and the timeline never disagree. */
  titlesBySession?: ReadonlyMap<string, string>;
}

/**
 * Sessions that need the user, most urgent first: waiting for input, then
 * failed, then finished-but-unread; within each, the longest wait first.
 * Running sessions are listed for status but never need attention.
 */
export function attentionItems(tasks: readonly WorkbenchTask[], seen: SeenMap, options?: AttentionOptions): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const task of tasksBySession(tasks).values()) {
    const id = task.sessionId as string;
    const isActive = Boolean(options?.activeSessionId && id === options.activeSessionId);
    const status = sessionAttention(task, seen[id], { isActive, activeIdle: isActive && options?.activeIdle });
    if (!status || status === "running") continue;
    const title = options?.titlesBySession?.get(id)?.trim() || task.title;
    items.push({ sessionId: id, title, cwd: task.cwd, status, since: task.updatedAt });
  }
  return items.sort((left, right) => PRIORITY[left.status] - PRIORITY[right.status] || left.since - right.since ||
    left.sessionId.localeCompare(right.sessionId));
}

/** Guarantees each session ID appears at most once across "Needs you" and timeline buckets. */
export function dedupeSidebarSessions<T extends { id: string }>(
  sessions: readonly T[],
  excludedIds?: ReadonlySet<string>,
): T[] {
  const seen = new Set<string>(excludedIds);
  const unique: T[] = [];
  for (const session of sessions) {
    if (!session.id || seen.has(session.id)) continue;
    seen.add(session.id);
    unique.push(session);
  }
  return unique;
}

/** Single canonical title lookup for a session ID across title bar, sidebar, and "Needs you". */
export function resolveSessionTitle(
  sessionId: string | undefined,
  sources: readonly (readonly { id: string; title?: string }[])[],
  fallback: string,
): string {
  if (sessionId) {
    for (const list of sources) {
      const match = list.find((item) => item.id === sessionId);
      const title = match?.title?.trim();
      if (title) return title;
    }
  }
  return fallback;
}

/** The next session after the current one in attention order, wrapping; never the current session itself. */
export function nextAttention(items: readonly AttentionItem[], currentId: string | undefined) {
  const others = items.filter((item) => item.sessionId !== currentId);
  if (!others.length) return undefined;
  const index = items.findIndex((item) => item.sessionId === currentId);
  if (index < 0) return others[0];
  return [...items.slice(index + 1), ...items.slice(0, index)].find((item) => item.sessionId !== currentId);
}

/** Marks sessions seen up to each task's last update; returns the same map when nothing changes. */
export function markSeen(seen: SeenMap, tasks: readonly Pick<WorkbenchTask, "sessionId" | "updatedAt">[]): SeenMap {
  let next: Record<string, number> | undefined;
  for (const task of tasks) {
    if (!task.sessionId || !Number.isFinite(task.updatedAt)) continue;
    if ((seen[task.sessionId] ?? -Infinity) >= task.updatedAt) continue;
    next ??= { ...seen };
    next[task.sessionId] = task.updatedAt;
  }
  return next ? pruneSeen(next) : seen;
}

/** Keeps the newest entries so storage stays bounded. */
export function pruneSeen(seen: SeenMap): SeenMap {
  const entries = Object.entries(seen).filter(([id, at]) => typeof id === "string" && id.length <= 200 && Number.isFinite(at));
  if (entries.length <= MAX_SEEN) return Object.fromEntries(entries);
  return Object.fromEntries(entries.sort((left, right) => right[1] - left[1]).slice(0, MAX_SEEN));
}

export function parseSeen(raw: string | null): SeenMap | undefined {
  if (!raw || raw.length > 100_000) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    return pruneSeen(Object.fromEntries(Object.entries(value).filter(([, at]) => typeof at === "number")));
  } catch {
    return undefined;
  }
}

export function readSeen(): SeenMap | undefined {
  try { return parseSeen(window.localStorage.getItem(SEEN_KEY)); } catch { return undefined; }
}

export function writeSeen(seen: SeenMap) {
  try { window.localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* Read-only profiles keep the in-memory state. */ }
}

export const SESSION_SEEN_STORAGE_KEY = SEEN_KEY;

/** Compact wait time for a status row: "now", "4m", "2h", "3d". */
export function waitLabel(since: number, now: number, locale: "zh" | "en") {
  const minutes = Math.max(0, Math.floor((now - since) / 60_000));
  if (minutes < 1) return locale === "zh" ? "刚刚" : "now";
  if (minutes < 60) return locale === "zh" ? `${minutes} 分钟` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return locale === "zh" ? `${hours} 小时` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return locale === "zh" ? `${days} 天` : `${days}d`;
}
