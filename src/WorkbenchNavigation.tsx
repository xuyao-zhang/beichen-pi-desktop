import { useState } from "react";
import { Archive, Folder, GitFork, MoreHorizontal, Pin, Plus, Search } from "lucide-react";
import { WorkbenchDialog, PaneWindowControls } from "./WorkbenchControls";
import type { WorkbenchText } from "./workbenchCopy";
import { arrangeWorkbenchSessions } from "./workbenchState";
import { workspaceLabel } from "./uiUtils";
import type { Locale, WorkbenchSession, WorkbenchSessionColor, WorkbenchSessionPatch } from "./types";

const SESSION_COLORS: WorkbenchSessionColor[] = ["clay", "olive", "ochre", "slate"];

export function WorkbenchNavigation({
  text, locale, cwd, visible, sessions, sessionId, query, loading, error, archived, canArchive, busy, maximized,
  onQuery, onArchive, onNew, onNewManaged, onWorkspace, onOpen, onOptions, onMaximize,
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
}) {
  const ordered = arrangeWorkbenchSessions(sessions);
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
      </div>
      {canArchive ? (
        <button className="wb-archive-toggle" type="button" aria-pressed={archived} onClick={onArchive}>
          <Archive size={14} />{archived ? text.allSessions : text.archivedSessions}
        </button>
      ) : null}
      <div className="wb-pane-scroll wb-session-list">
        {ordered.map(({ session, depth }) => {
          const current = session.id === sessionId;
          return (
            <div className={`wb-session-row ${current ? "current" : ""}`}
              key={session.id} style={{ paddingInlineStart: depth * 12 }} data-session-color={session.color}>
              <button className="wb-session-open" type="button" aria-current={current ? "true" : undefined}
                disabled={busy} onClick={() => onOpen(session)} title={`${session.title}\n${session.cwd}`}>
                {session.parentSessionId ? <GitFork className="wb-session-fork" size={13} aria-hidden="true" /> : <i aria-hidden="true" />}
                <span>{session.title}</span>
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
