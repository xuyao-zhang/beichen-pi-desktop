import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Archive, Folder, GitFork, LocateFixed, MoreHorizontal, Pin, Plus, Search } from "lucide-react";
import { WorkbenchDialog, PaneWindowControls } from "./WorkbenchControls";
import type { WorkbenchText } from "./workbenchCopy";
import { arrangeWorkbenchSessions } from "./workbenchState";
import { sessionLineage } from "./sessionControlsState";
import { sessionControlsCopy } from "./sessionControlsCopy";
// Transcript search results load with the first query (entry bundle budget).
const WorkbenchHistoryHits = lazy(() => import("./WorkbenchHistoryHits").then((module) => ({ default: module.WorkbenchHistoryHits })));
import type { HistorySearchHit, HistorySearchSession } from "./sessionControlsTypes";
import { workspaceLabel } from "./uiUtils";
import { SessionStatusGlyph } from "./WorkbenchAttention";
import type { SessionAttention } from "./sessionAttention";
import type { Locale, WorkbenchSession, WorkbenchSessionColor, WorkbenchSessionPatch } from "./types";

const SESSION_COLORS: WorkbenchSessionColor[] = ["clay", "olive", "ochre", "slate"];

export function WorkbenchNavigation({
  text, locale, cwd, visible, sessions, sessionId, query, loading, error, archived, canArchive, busy, maximized,
  onQuery, onArchive, onNew, onNewManaged, onWorkspace, onOpen, onOptions, onMaximize, revision = 0, onOpenHit, onRestoreHit,
  statusFor, attention,
}: {
  text: WorkbenchText;
  locale: Locale;
  cwd: string;
  visible: boolean;
  sessions: WorkbenchSession[];
  sessionId?: string;
  query: string;
  loading: boolean;
  error: string;
  archived: boolean;
  canArchive: boolean;
  busy: boolean;
  maximized: boolean;
  onQuery: (query: string) => void;
  onArchive: () => void;
  onNew: () => void;
  onNewManaged?: () => void;
  onWorkspace: () => void;
  onOpen: (session: WorkbenchSession) => void;
  onOptions?: (session: WorkbenchSession) => void;
  onMaximize: () => void;
  revision?: number;
  onOpenHit?: (session: HistorySearchSession, hit: HistorySearchHit) => void;
  onRestoreHit?: (session: HistorySearchSession) => void;
  /** Running / waiting / failed / unread status per session (sidebar attention). */
  statusFor?: (sessionId: string) => SessionAttention | undefined;
  /** The pinned "needs attention" list, shown above the session list. */
  attention?: ReactNode;
}) {
  const ordered = arrangeWorkbenchSessions(sessions);
  const controls = sessionControlsCopy(locale);
  const lineage = sessionLineage(sessions, sessionId);
  const titles = new Map(sessions.map((session) => [session.id, session.title]));
  const list = useRef<HTMLDivElement>(null);
  const located = useRef<string | undefined>(undefined);
  const currentListed = Boolean(sessionId && ordered.some(({ session }) => session.id === sessionId));
  const locate = (focus: boolean) => {
    const row = list.current?.querySelector<HTMLElement>(".wb-session-row.current");
    if (!row) return false;
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (focus) row.querySelector<HTMLButtonElement>(".wb-session-open")?.focus({ preventScroll: true });
    return true;
  };
  // After a restart or a session switch the selected session is brought into
  // view once, without stealing focus from the composer.
  useEffect(() => {
    if (!visible || !currentListed || located.current === sessionId) return;
    if (locate(false)) located.current = sessionId;
  }, [currentListed, sessionId, visible]);
  const dateFormatter = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { month: "short", day: "numeric" });
  return (
    <aside id="wb-navigation" className="wb-navigation wb-pane" data-workbench-pane="navigation" aria-label={text.navigation} hidden={!visible}>
      <div className="wb-pane-header">
        <h2>{text.navigation}</h2>
        <PaneWindowControls text={text} maximized={maximized} onMaximize={onMaximize} />
      </div>
      <button className="wb-workspace-link" type="button" title={cwd} disabled={busy} onClick={onWorkspace}>
        <Folder size={15} /><span><strong>{workspaceLabel(cwd)}</strong><small>{text.switchWorkspace}</small></span>
      </button>
      <button className="wb-new-session" type="button" disabled={busy} onClick={onNew}>
        <Plus size={16} />{text.newSession}
      </button>
      {onNewManaged ? <button className="wb-new-managed" type="button" title={text.managedStart}
        disabled={busy} onClick={onNewManaged}><GitFork size={14} />{text.newManagedSession}</button> : null}
      <div className="wb-session-search">
        <Search size={14} />
        <input type="search" aria-label={text.search} placeholder={text.search} value={query}
          onChange={(event) => onQuery(event.currentTarget.value)} />
        {currentListed ? <button type="button" className="wb-session-locate" aria-label={controls.locateCurrent}
          title={controls.locateCurrent} onClick={() => locate(true)}><LocateFixed size={14} aria-hidden="true" /></button> : null}
      </div>
      {canArchive ? (
        <button className="wb-archive-toggle" type="button" aria-pressed={archived} onClick={onArchive}>
          <Archive size={14} />{archived ? text.allSessions : text.archivedSessions}
        </button>
      ) : null}
      {attention}
      <div className="wb-pane-scroll wb-session-list" ref={list}>
        {onOpenHit && query.trim() ? <Suspense fallback={<p className="wb-empty" role="status">{sessionControlsCopy(locale).historySearching}</p>}>
          <WorkbenchHistoryHits query={query} archived={archived} revision={revision} locale={locale}
            busy={busy} onOpen={onOpenHit} onRestore={onRestoreHit} />
        </Suspense> : null}
        {ordered.map(({ session, depth }) => {
          const current = session.id === sessionId;
          const onBranch = lineage.has(session.id);
          const parentTitle = session.parentSessionId ? titles.get(session.parentSessionId) : undefined;
          const status = statusFor?.(session.id);
          return (
            <div className={`wb-session-row ${current ? "current" : ""}${onBranch && !current ? " on-branch" : ""}`}
              key={session.id} style={{ paddingInlineStart: depth * 12 }} data-session-color={session.color}
              data-session-id={session.id} data-session-depth={depth} data-attention={status}>
              <button className="wb-session-open" type="button" aria-current={current ? "true" : undefined}
                disabled={busy} onClick={() => onOpen(session)} title={`${session.title}\n${session.cwd}`}>
                {session.parentSessionId ? <GitFork className="wb-session-fork" size={13} aria-hidden="true" /> : <i aria-hidden="true" />}
                <span>{session.title}</span>
                <SessionStatusGlyph status={status} locale={locale} />
                {parentTitle ? <small className="wb-visually-hidden">{controls.forkOf(parentTitle)}</small> : null}
                {onBranch && !current ? <small className="wb-visually-hidden">{controls.currentBranch}</small> : null}
                {session.pinned ? <Pin size={12} aria-label={text.pin} /> : null}
                {Number.isFinite(session.updatedAt) ? <time dateTime={new Date(session.updatedAt).toISOString()}>{dateFormatter.format(session.updatedAt)}</time> : null}
              </button>
              {onOptions ? (
                <button className="wb-session-more" type="button" aria-label={`${text.sessionOptions} · ${session.title}`}
                  title={text.sessionOptions} onClick={() => onOptions(session)}>
                  <MoreHorizontal size={16} />
                </button>
              ) : null}
            </div>
          );
        })}
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        {!ordered.length ? <p className="wb-empty" role="status">{loading ? text.loadingSessions : text.noSessions}</p> : null}
      </div>
    </aside>
  );
}

export function WorkbenchSessionEditor({ session, text, close, save }: {
  session: WorkbenchSession;
  text: WorkbenchText;
  close: () => void;
  save: (patch: WorkbenchSessionPatch) => Promise<void>;
}) {
  const [title, setTitle] = useState(session.title);
  const [pinned, setPinned] = useState(session.pinned);
  const [archived, setArchived] = useState(session.archived);
  const [color, setColor] = useState<WorkbenchSessionColor | "">(session.color ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <WorkbenchDialog label={text.sessionOptions} close={close}>
      <form className="wb-session-editor" onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !title.trim()) return;
        setBusy(true);
        setError("");
        try {
          await save({ title: title.trim(), pinned, archived, color: color || null });
          close();
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure));
          setBusy(false);
        }
      }}>
        <h2>{text.sessionOptions}</h2>
        <label>{text.sessionTitle}<input autoFocus required maxLength={180} value={title} onChange={(event) => setTitle(event.currentTarget.value)} /></label>
        <label>{text.sessionColor}<select value={color} onChange={(event) => setColor(event.currentTarget.value as WorkbenchSessionColor | "")}>
          <option value="">{text.none}</option>
          {SESSION_COLORS.map((value) => <option key={value} value={value}>{text[value]}</option>)}
        </select></label>
        <label className="wb-check"><input type="checkbox" checked={pinned} onChange={(event) => setPinned(event.currentTarget.checked)} />{text.pin}</label>
        <label className="wb-check"><input type="checkbox" checked={archived} onChange={(event) => setArchived(event.currentTarget.checked)} />{text.archive}</label>
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        <div className="wb-modal-actions">
          <button type="button" onClick={close}>{text.cancel}</button>
          <button type="submit" disabled={busy || !title.trim()}>{text.save}</button>
        </div>
      </form>
    </WorkbenchDialog>
  );
}
