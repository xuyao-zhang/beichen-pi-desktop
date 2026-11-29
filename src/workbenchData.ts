import { useCallback, useEffect, useMemo, useState } from "react";
import { matchesWorkbenchQuery } from "./workbenchState";
import type { SessionInfo, WorkbenchSession, WorkbenchTask } from "./types";

export function useWorkbenchSessions(
  enabled: boolean,
  fallback: SessionInfo[],
  query: string,
  archived: boolean,
  revision: number | string,
) {
  const canLoad = enabled && typeof window.beichen.listWorkbenchSessions === "function";
  const view = JSON.stringify([query.trim(), archived]);
  const key = JSON.stringify([view, revision]);
  const [response, setResponse] = useState<{ key: string; view: string; sessions: WorkbenchSession[] } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const local = useMemo(() => archived ? [] : fallback
    .filter((session) => matchesWorkbenchQuery(query, session.title, session.cwd))
    .map((session) => ({ ...session, pinned: false, archived: false })), [archived, fallback, query]);
  useEffect(() => {
    const load = window.beichen.listWorkbenchSessions;
    if (!canLoad || !load) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void load({ query: query.trim() || undefined, includeArchived: archived }).then(
        (sessions) => {
          if (!active) return;
          setResponse({ key, view, sessions: sessions.filter((session) => session.archived === archived) });
          setFailure(null);
        },
        (error: unknown) => { if (active) setFailure({ key, message: error instanceof Error ? error.message : String(error) }); },
      );
    }, query.trim() ? 120 : 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [archived, canLoad, key, query, view]);
  // A refresh of the same view keeps the previous rows on screen until the new list arrives.
  const shown = canLoad && response?.view === view ? response.sessions : undefined;
  return {
    sessions: shown ?? local,
    loading: canLoad && !shown && failure?.key !== key,
    error: canLoad && failure?.key === key ? failure.message : "",
  };
}

export function useWorkbenchTasks(enabled: boolean) {
  const [tasks, setTasks] = useState<WorkbenchTask[]>([]);
  const [loading, setLoading] = useState(false);
  // True once a task list has arrived, so consumers can tell "no tasks" from "not loaded yet".
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const refresh = useCallback(() => retry((value) => value + 1), []);
  useEffect(() => {
    const load = window.beichen.listWorkbenchTasks;
    if (!enabled || !load) return;
    let disposed = false;
    let running = false;
    let invalidated = false;
    const fetchTasks = async () => {
      if (running) {
        invalidated = true;
        return;
      }
      running = true;
      try {
        do {
          invalidated = false;
          try {
            const next = await load();
            if (disposed) return;
            setTasks(next);
            setLoaded(true);
            setError("");
          } catch (failure) {
            if (disposed) return;
            setError(failure instanceof Error ? failure.message : String(failure));
          }
        } while (invalidated && !disposed);
      } finally {
        running = false;
        if (!disposed) setLoading(false);
      }
    };
    setLoading(true);
    const unsubscribe = window.beichen.onWorkbenchTasks?.(() => void fetchTasks());
    void fetchTasks();
    // A closing window stops asking: the main process may already have closed its stores.
    const stop = () => { disposed = true; };
    window.addEventListener("pagehide", stop);
    return () => {
      disposed = true;
      window.removeEventListener("pagehide", stop);
      unsubscribe?.();
    };
  }, [attempt, enabled]);
  return { tasks, loading, loaded, error, refresh };
}
