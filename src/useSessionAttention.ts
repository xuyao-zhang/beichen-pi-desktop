import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ATTENTION_VISIBLE_ROWS, attentionItems, markSeen, nextAttention, parseSeen, readSeen, sessionAttention, SESSION_SEEN_STORAGE_KEY, tasksBySession, writeSeen,
  type SeenMap,
} from "./sessionAttention";
import type { WorkbenchTask } from "./types";

function lookingAtWindow() {
  return document.visibilityState === "visible";
}

/**
 * Sidebar attention state. A session counts as seen when the user opens it and
 * while it stays the current session of a focused, visible window, so a run that
 * finishes behind another window or application stays unread. The seen map is
 * shared by every window through localStorage and survives restarts.
 */
export function useSessionAttention({ tasks, loaded, currentSessionId, activeBusy, titlesBySession }: {
  tasks: readonly WorkbenchTask[];
  /** True once the first task list arrived, so a fresh profile can take a baseline. */
  loaded: boolean;
  currentSessionId?: string;
  /** False when the active window's turn has already settled (prevents stale running dots after HTTP 500). */
  activeBusy?: boolean;
  /** Canonical session titles so "Needs you" matches the timeline and title bar. */
  titlesBySession?: ReadonlyMap<string, string>;
}) {
  const stored = useRef(readSeen());
  const [seen, setSeen] = useState<SeenMap>(() => stored.current ?? {});
  const [looking, setLooking] = useState(lookingAtWindow);
  const latest = useMemo(() => tasksBySession(tasks), [tasks]);

  const update = useCallback((change: (current: SeenMap) => SeenMap) => {
    setSeen((current) => {
      const next = change(current);
      if (next !== current) writeSeen(next);
      return next;
    });
  }, []);

  // The first time this profile tracks attention, everything that already finished counts as seen.
  useEffect(() => {
    if (stored.current || !loaded) return;
    stored.current = {};
    update((current) => markSeen(current, [...latest.values()]));
  }, [latest, loaded, update]);

  useEffect(() => {
    const refresh = () => setLooking(lookingAtWindow());
    const sync = (event: StorageEvent) => {
      if (event.key !== SESSION_SEEN_STORAGE_KEY) return;
      setSeen(parseSeen(event.newValue) ?? {});
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("blur", refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("blur", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const currentTask = currentSessionId ? latest.get(currentSessionId) : undefined;
  const latestRef = useRef(latest);
  latestRef.current = latest;
  // Opening a session is looking at it, whatever the window focus.
  useEffect(() => {
    const opened = currentSessionId ? latestRef.current.get(currentSessionId) : undefined;
    if (opened) update((current) => markSeen(current, [opened]));
  }, [currentSessionId, update]);
  useEffect(() => {
    if (!currentTask) return;
    if (looking || currentTask.state === "failed" || currentTask.state === "completed") {
      update((current) => markSeen(current, [currentTask]));
    }
  }, [currentTask, looking, update]);

  // Synchronously fold the active session's settled task into effectiveSeen so the focused
  // active session NEVER flashes a transient unread/failed dot for even a single render frame (G2-LIVE-3).
  const effectiveSeen = useMemo(() => {
    if (!currentSessionId || !currentTask) return seen;
    if (currentTask.state !== "failed" && currentTask.state !== "completed" && !looking) return seen;
    return markSeen(seen, [currentTask]);
  }, [currentSessionId, currentTask, looking, seen]);

  const activeSessionId = currentSessionId;
  const items = useMemo(
    () => attentionItems(tasks, effectiveSeen, { activeSessionId, activeIdle: activeBusy === false, titlesBySession }),
    [activeBusy, activeSessionId, effectiveSeen, tasks, titlesBySession],
  );
  const displayedIds = useMemo(
    () => new Set(items.slice(0, ATTENTION_VISIBLE_ROWS).map((item) => item.sessionId)),
    [items],
  );
  const statusFor = useCallback(
    (sessionId: string) => {
      const isActive = Boolean(activeSessionId && sessionId === activeSessionId);
      return sessionAttention(latest.get(sessionId), effectiveSeen[sessionId], {
        isActive,
        activeIdle: isActive && activeBusy === false,
      });
    },
    [activeBusy, activeSessionId, effectiveSeen, latest],
  );
  const markAllRead = useCallback(() => update((current) => markSeen(current, [...latest.values()]
    .filter((task) => task.state === "completed" || task.state === "failed"))), [latest, update]);
  const next = useCallback(() => nextAttention(items, currentSessionId), [currentSessionId, items]);
  return { items, displayedIds, statusFor, markAllRead, next };
}

export type SessionAttentionState = ReturnType<typeof useSessionAttention>;
