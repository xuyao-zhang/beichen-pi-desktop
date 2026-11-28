import { useEffect, useRef, useState } from "react";
import { ArchiveRestore, GitBranch, MessageSquareText } from "lucide-react";
import { sessionControlsCopy } from "./sessionControlsCopy";
import type { HistorySearchHit, HistorySearchResult, HistorySearchSession } from "./sessionControlsTypes";
import type { Locale } from "./types";
import "./sessionControls.css";

type SearchState =
  | { key: string; status: "loading" }
  | { key: string; status: "ready"; result: HistorySearchResult }
  | { key: string; status: "error" };

export function useHistorySearch(query: string, archived: boolean, revision: number) {
  const search = window.beichen.searchWorkbenchHistory;
  const trimmed = query.trim();
  const key = JSON.stringify([trimmed, archived, revision]);
  const [state, setState] = useState<SearchState | null>(null);
  // A revision bump (for example after a run settles) revalidates in place: the
  // previous hits for the same query stay visible instead of flashing a spinner.
  const settled = useRef<{ query: string; archived: boolean; result: HistorySearchResult } | null>(null);
  if (state?.status === "ready") settled.current = { query: state.result.query, archived: state.result.scope === "archived", result: state.result };
  useEffect(() => {
    if (!search || !trimmed) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void search({ query: trimmed, scope: archived ? "archived" : "active" }).then(
        (result) => { if (active) setState({ key, status: "ready", result }); },
        () => { if (active) setState({ key, status: "error" }); },
      );
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [archived, key, search, trimmed]);
  if (!search || !trimmed) return null;
  if (state?.key === key) return state;
  const previous = settled.current;
  return previous && previous.query === trimmed && previous.archived === archived
    ? { key, status: "ready" as const, result: previous.result, refreshing: true }
    : { key, status: "loading" as const };
}

export function WorkbenchHistoryHits({ query, archived, revision, locale, busy, onOpen, onRestore }: {
  query: string;
  archived: boolean;
  revision: number;
  locale: Locale;
  busy: boolean;
  onOpen(session: HistorySearchSession, hit: HistorySearchHit): void;
  onRestore?(session: HistorySearchSession): void;
}) {
  const text = sessionControlsCopy(locale);
  const state = useHistorySearch(query, archived, revision);
  if (!state) return null;
  const sessions = state.status === "ready" ? state.result.sessions : [];
  return <section className="wb-history-hits" aria-label={text.historyMatches} aria-busy={state.status === "loading"}>
    <h3><MessageSquareText size={13} aria-hidden="true" />{text.historyMatches}</h3>
    {state.status === "loading" ? <p className="wb-history-status" role="status">{text.historySearching}</p> : null}
    {state.status === "error" ? <p className="wb-error" role="alert">{text.historyFailed}</p> : null}
    {state.status === "ready" && !sessions.length ? <p className="wb-history-status" role="status">{text.historyNoMatches}</p> : null}
    {sessions.map((session) => <div className="wb-history-session" key={session.sessionId} data-history-session={session.sessionId}>
      <div className="wb-history-session-title">
        <span title={session.title}>{session.title}</span>
        <small>{text.historyMatchCount(session.matchCount)}</small>
        {session.archived ? <em className="wb-history-archived">{text.historyArchived}</em> : null}
        {session.archived && onRestore ? <button type="button" className="wb-history-restore" disabled={busy}
          aria-label={text.historyRestoreLabel(session.title)} title={text.historyRestoreLabel(session.title)}
          onClick={() => onRestore(session)}><ArchiveRestore size={13} aria-hidden="true" />{text.historyRestore}</button> : null}
      </div>
      <ul>
        {session.hits.map((hit) => {
          const role = text.roles[hit.role] ?? text.roles.message;
          return <li key={hit.entryId}>
            <button type="button" className="wb-history-hit" disabled={busy} data-history-entry={hit.entryId}
              aria-label={text.historyOpenHit(role, session.title)} title={hit.active ? undefined : text.historyOtherBranchHint}
              onClick={() => onOpen(session, hit)}>
              <span className="wb-history-role">{role}{hit.active ? null : <i><GitBranch size={11} aria-hidden="true" />{text.historyOtherBranch}</i>}</span>
              <span className="wb-history-snippet">{hit.before}<mark>{hit.match}</mark>{hit.after}</span>
            </button>
          </li>;
        })}
      </ul>
    </div>)}
    {state.status === "ready" && state.result.truncated ? <p className="wb-history-status">{text.historyTruncated}</p> : null}
  </section>;
}
