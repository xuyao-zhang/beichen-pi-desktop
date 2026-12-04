import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Keycaps } from "./design/Keycaps.tsx";
import { Archive, ChevronDown, FolderOpen, GitFork, LocateFixed, MoreHorizontal, Pencil, Pin, PinOff, Puzzle, Search,
  Settings, SquarePen, AppWindow, ArchiveRestore, ListFilter } from "lucide-react";
import type { WorkbenchText } from "./workbenchCopy";
import { arrangeWorkbenchSessions } from "./workbenchState";
import { sessionLineage } from "./sessionControlsState";
import { sessionControlsCopy } from "./sessionControlsCopy";
// Transcript search results load with the first query (entry bundle budget).
const WorkbenchHistoryHits = lazy(() => import("./WorkbenchHistoryHits").then((module) => ({ default: module.WorkbenchHistoryHits })));
import type { HistorySearchHit, HistorySearchSession } from "./sessionControlsTypes";
import { workspaceLabel } from "./uiUtils";
import { SessionStatusGlyph } from "./WorkbenchAttention";
import { dedupeSidebarSessions, type SessionAttention } from "./sessionAttention";
import type { Locale, WorkbenchSession, WorkbenchSessionPatch } from "./types";
import { ShellMenuButton, type ShellMenuItem } from "./shell/ShellMenu";
import { shellCopy } from "./shell/shellCopy";
import "./sidebar.css";

export interface NavigationView {
  id: string;
  label: string;
  icon: ReactNode;
  active: boolean;
  badge?: number;
  /** Not available right now (a running turn owns the backend): the item stays in place, says why in its tooltip and does nothing. */
  disabled?: boolean;
  onSelect: () => void;
}

type DateGroup = "pinned" | "today" | "yesterday" | "previous7" | "older";

/** Whole calendar days between a timestamp and today (0 = today), so a group and its row label can never disagree. */
function calendarDays(timestamp: number, now: number) {
  const startOf = (value: number) => { const date = new Date(value); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); };
  return Math.max(0, Math.round((startOf(now) - startOf(timestamp)) / 86_400_000));
}

function dateGroup(session: WorkbenchSession, now: Date): DateGroup {
  if (session.pinned) return "pinned";
  if (!Number.isFinite(session.updatedAt)) return "older";
  const days = calendarDays(session.updatedAt, now.getTime());
  return days === 0 ? "today" : days === 1 ? "yesterday" : days <= 7 ? "previous7" : "older";
}

function relativeTime(timestamp: number, locale: Locale, now: number) {
  if (!Number.isFinite(timestamp)) return "";
  const zh = locale === "zh";
  const days = calendarDays(timestamp, now);
  if (days > 7) return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(timestamp);
  const minutes = Math.max(0, Math.round((now - timestamp) / 60_000));
  const [count, zhUnit, unit] = days > 0 ? [days, " 天", "d"] : minutes < 60 ? [minutes, " 分钟", "m"] : [Math.round(minutes / 60), " 小时", "h"];
  return !days && !minutes ? (zh ? "刚刚" : "now") : count + (zh ? zhUnit : unit);
}

/**
 * The sidebar (spec §4.2): new session (split), search, views, project switcher, sessions grouped by
 * "Needs you" and date, and a quiet footer with Settings and Customize.
 */
export function WorkbenchNavigation({
  text, locale, cwd, visible, sessions, sessionId, query, loading, error, archived, canArchive, busy,
  onQuery, onArchive, onNew, onNewManaged, onNewWindow, onWorkspace, onOpen, onOptions, onPatch, revision = 0, onOpenHit, onRestoreHit,
  statusFor, attention, excludeSessionIds, views, newShortcut, onSettings, onSettingsWarm, settingsShortcut, onCustomize, customizeActive, connection, page,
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
  /** Kept for callers of the earlier sidebar; pane maximize lives in the title bar overflow now. */
  maximized?: boolean;
  onMaximize?: () => void;
  onQuery: (query: string) => void;
  onArchive: () => void;
  onNew: () => void;
  onNewManaged?: () => void;
  onNewWindow?: () => void;
  onWorkspace: () => void;
  onOpen: (session: WorkbenchSession) => void;
  onOptions?: (session: WorkbenchSession) => void;
  onPatch?: (session: WorkbenchSession, patch: WorkbenchSessionPatch) => void;
  revision?: number;
  onOpenHit?: (session: HistorySearchSession, hit: HistorySearchHit) => void;
  onRestoreHit?: (session: HistorySearchSession) => void;
  /** Running / waiting / failed / unread status per session (sidebar attention). */
  statusFor?: (sessionId: string) => SessionAttention | undefined;
  /** The pinned "Needs you" list, shown above the session list. */
  attention?: ReactNode;
  /** Session IDs already rendered in "Needs you" so no session ID renders twice in the sidebar. */
  excludeSessionIds?: ReadonlySet<string>;
  views?: NavigationView[];
  newShortcut?: string;
  onSettings?: () => void;
  onSettingsWarm?: () => void;
  settingsShortcut?: string;
  onCustomize?: () => void;
  customizeActive?: boolean;
  connection?: { state: "none" | "starting" | "error"; label: string };
  /** A non-session page that is open (Settings, Customize, Agents): the sidebar carries no session context then. */
  page?: "settings" | "customize" | "agents";
}) {
  const copy = shellCopy(locale);
  const visibleSessions = dedupeSidebarSessions(sessions, attention ? excludeSessionIds : undefined);
  const ordered = arrangeWorkbenchSessions(visibleSessions);
  const controls = sessionControlsCopy(locale);
  const lineage = sessionLineage(visibleSessions, sessionId);
  const titles = new Map(sessions.map((session) => [session.id, session.title]));
  const list = useRef<HTMLDivElement>(null);
  const located = useRef<string | undefined>(undefined);
  const [now, setNow] = useState(() => Date.now());
  const [blockedHint, setBlockedHint] = useState(false);
  const sessionContext = !page;
  useEffect(() => { if (!busy) setBlockedHint(false); }, [busy]);
  // A running turn owns the one backend: switching sessions would end it, so those controls stay in place, say so and do nothing.
  const gate = (locked: unknown, action: () => void) => () => locked ? setBlockedHint(true) : action();
  const busyTitle = copy.busyHint;
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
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
  const today = new Date(now);
  const groupLabels: Record<DateGroup, string> = { pinned: copy.pin, today: copy.today, yesterday: copy.yesterday,
    previous7: copy.previous7, older: copy.older };
  // Children follow their root's group, so a fork stays under its parent.
  let rootGroup: DateGroup = "today";
  let lastGroup: DateGroup | undefined;
  const rows = ordered.map(({ session, depth }) => {
    if (depth === 0) rootGroup = dateGroup(session, today);
    const heading = rootGroup !== lastGroup ? groupLabels[rootGroup] : undefined;
    lastGroup = rootGroup;
    return { session, depth, heading };
  });

  const rowMenu = (session: WorkbenchSession): ShellMenuItem[] => [
    ...(onOptions ? [{ id: "rename", label: copy.rename, icon: <Pencil size={14} />, onSelect: () => onOptions(session) }] : []),
    ...(onPatch ? [
      { id: "pin", label: session.pinned ? copy.unpin : copy.pin, icon: session.pinned ? <PinOff size={14} /> : <Pin size={14} />,
        onSelect: () => onPatch(session, { pinned: !session.pinned }) },
      { id: "archive", label: session.archived ? copy.unarchive : copy.archive,
        icon: session.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />, onSelect: () => onPatch(session, { archived: !session.archived }) },
    ] : []),
    ...(onOptions ? [{ id: "details", label: copy.editDetails, separatorBefore: true, onSelect: () => onOptions(session) }] : []),
  ];

  return (
    <aside id="wb-navigation" className="wb-navigation wb-pane shell-sidebar" data-workbench-pane="navigation" aria-label={text.navigation} hidden={!visible}>
      <div className="shell-sidebar-top">
        <div className="shell-split shell-new-session">
          <button className="shell-row wb-new-session" type="button" aria-disabled={busy || undefined} onClick={gate(busy, onNew)}
            title={busy ? busyTitle : newShortcut ? `${copy.newSession} (${newShortcut})` : copy.newSession}>
            <SquarePen size={16} strokeWidth={1.75} aria-hidden="true" /><span>{text.newSession}</span>
            {newShortcut ? <Keycaps chord={newShortcut} className="shell-row-hint" hidden /> : null}
          </button>
          {onNewManaged || onNewWindow ? <ShellMenuButton label={copy.newSessionOptions} className="shell-split-toggle" align="end"
            items={() => [
              { id: "new", label: copy.newSession, icon: <SquarePen size={14} />, shortcut: newShortcut, disabled: busy, onSelect: onNew },
              ...(onNewManaged ? [{ id: "worktree", label: copy.newWorktreeSession, icon: <GitFork size={14} />, disabled: busy, onSelect: onNewManaged }] : []),
              ...(onNewWindow ? [{ id: "window", label: copy.newWindow, icon: <AppWindow size={14} />, onSelect: onNewWindow }] : []),
            ]}>
            <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
          </ShellMenuButton> : null}
        </div>
        <div className="shell-row wb-session-search" role="search">
          <Search size={16} strokeWidth={1.75} aria-hidden="true" />
          <input type="search" aria-label={text.search} placeholder={copy.search} value={query}
            onChange={(event) => onQuery(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === "Escape" && query) { event.preventDefault(); event.stopPropagation(); onQuery(""); } }} />
          <Keycaps chord="Ctrl+K" className="shell-row-hint" hidden />
        </div>
      </div>
      {views?.length ? <nav className="shell-views wb-view-switch" aria-label={copy.views}>
        {views.map((view) => <div className="shell-view" key={view.id} data-view={view.id}>
          <button type="button" className="shell-row wb-selectable" aria-pressed={view.active && (!page || (page === "agents" && view.id === "agents"))}
            aria-disabled={view.disabled} title={view.disabled ? busyTitle : undefined}
            onClick={gate(view.disabled, view.onSelect)}
            aria-describedby={view.badge ? `shell-view-badge-${view.id}` : undefined}>{view.icon}{view.label}</button>
          {view.badge ? <span className="wb-badge wb-badge--wait shell-badge" id={`shell-view-badge-${view.id}`}>{view.badge}</span> : null}
        </div>)}
      </nav> : null}
      {sessionContext ? <>
      <div className="shell-project">
        <ShellMenuButton label={`${copy.switchWorkspace} · ${workspaceLabel(cwd)}`} title={cwd} className="shell-project-button"
          items={() => [
            { id: "open", label: copy.openFolder, icon: <FolderOpen size={14} />, detail: busy ? busyTitle : cwd, disabled: busy, onSelect: onWorkspace },
          ]}>
          <strong>{workspaceLabel(cwd)}</strong>
          <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" />
        </ShellMenuButton>
        {canArchive || currentListed ? <ShellMenuButton label={copy.sessionsMenu} className="wb-icon-btn wb-archive-toggle" align="end"
          buttonProps={{ "aria-pressed": archived ? "true" : "false" }}
          items={() => [
            ...(canArchive ? [
              { id: "active", label: copy.showActive, checked: !archived, radio: true, onSelect: () => { if (archived) onArchive(); } },
              { id: "archived", label: copy.showArchived, checked: archived, radio: true, onSelect: () => { if (!archived) onArchive(); } },
            ] : []),
            ...(currentListed ? [{ id: "locate", label: controls.locateCurrent, icon: <LocateFixed size={14} />, separatorBefore: canArchive,
              onSelect: () => { locate(true); } }] : []),
          ]}>
          <ListFilter size={14} strokeWidth={1.75} aria-hidden="true" />
        </ShellMenuButton> : null}
      </div>
      {attention}
      {blockedHint ? <p className="wb-sidebar-hint" role="status">{busyTitle}</p> : null}
      <div className="wb-pane-scroll wb-session-list" ref={list}>
        {onOpenHit && query.trim() ? <Suspense fallback={<p className="wb-empty" role="status">{sessionControlsCopy(locale).historySearching}</p>}>
          <WorkbenchHistoryHits query={query} archived={archived} revision={revision} locale={locale}
            busy={busy} onOpen={onOpenHit} onRestore={onRestoreHit} />
        </Suspense> : null}
        {archived ? <h3 className="shell-group-heading shell-archived-heading">{text.archivedSessions}</h3> : null}
        {rows.map(({ session, depth, heading }) => {
          const current = session.id === sessionId && sessionContext;
          const onBranch = lineage.has(session.id);
          const parentTitle = session.parentSessionId ? titles.get(session.parentSessionId) : undefined;
          // The session whose turn is streaming shows the running dot even before its task row arrives (waiting still wins).
          // The currently focused session never displays an unread/failed dot or stale running dot once settled (G1-LIVE-1 / G2-LIVE-3).
          const rawStatus = statusFor?.(session.id);
          const known = current && (rawStatus === "unread" || rawStatus === "failed" || (!busy && rawStatus === "running")) ? undefined : rawStatus;
          const status = current && busy && known !== "waiting" ? "running" as const : known;
          const menu = rowMenu(session);
          const locked = busy && session.id !== sessionId;
          return <div key={session.id} className="shell-session-item">
            {heading ? <h3 className="shell-group-heading">{heading}</h3> : null}
            <div className={`wb-session-row wb-selectable ${current ? "current" : ""}${onBranch && !current ? " on-branch" : ""}`}
              style={{ paddingInlineStart: depth * 12 }} data-session-color={session.color}
              onContextMenu={(event) => {
                // Right-click offers the same actions as the row's ⋯ menu (P0-16).
                const more = event.currentTarget.querySelector<HTMLButtonElement>(".wb-session-more");
                if (!more) return;
                event.preventDefault();
                more.click();
              }}
              data-session-id={session.id} data-session-depth={depth} data-attention={status}>
              <button className="wb-session-open" type="button" aria-current={current ? "true" : undefined}
                aria-disabled={locked || undefined} onClick={gate(locked, () => onOpen(session))}
                title={`${session.title}\n${locked ? busyTitle : session.cwd}`}>
                {/* One 16 px status slot: attention status, else fork, else pinned, else empty (titles stay aligned). A pinned fork shows its pin after the title. */}
                <span className="wb-session-slot" aria-hidden={status ? undefined : "true"}>
                  {status ? <SessionStatusGlyph status={status} locale={locale} />
                    : session.parentSessionId ? <GitFork className="wb-session-fork" size={12} aria-hidden="true" />
                    : session.pinned ? <Pin className="wb-session-pin" size={12} aria-label={text.pin} /> : <i aria-hidden="true" />}
                </span>
                <span className="wb-session-title-text">{session.title}</span>
                {parentTitle ? <small className="wb-visually-hidden">{controls.forkOf(parentTitle)}</small> : null}
                {onBranch && !current ? <small className="wb-visually-hidden">{controls.currentBranch}</small> : null}
                {session.pinned && (status || session.parentSessionId) ? <Pin className="wb-session-pin wb-session-pin-after" size={12} aria-label={text.pin} /> : null}
                {Number.isFinite(session.updatedAt) ? <time dateTime={new Date(session.updatedAt).toISOString()}>{relativeTime(session.updatedAt, locale, now)}</time> : null}
              </button>
              {menu.length ? <ShellMenuButton label={`${text.sessionOptions} · ${session.title}`} title={text.sessionOptions}
                className="wb-session-more" align="end" items={() => rowMenu(session)}>
                <MoreHorizontal size={16} aria-hidden="true" />
              </ShellMenuButton> : null}
            </div>
          </div>;
        })}
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        {!ordered.length ? <p className="wb-empty" role="status">{loading ? text.loadingSessions : archived ? text.noArchived : text.noSessions}</p> : null}
      </div>
      </> : null}
      <footer className="shell-sidebar-footer">
        {onSettings ? <button type="button" className="shell-row wb-selectable" aria-pressed={page === "settings"} onClick={onSettings}
          onPointerEnter={onSettingsWarm} onFocus={onSettingsWarm}
          title={settingsShortcut ? `${copy.settings} (${settingsShortcut})` : copy.settings}>
          <Settings size={16} strokeWidth={1.75} aria-hidden="true" /><span>{copy.settings}</span>
          {connection ? <span className="shell-connection" data-state={connection.state} role="img"
            aria-label={connection.label} title={connection.label} /> : null}
        </button> : null}
        {onCustomize ? <button type="button" className="shell-row wb-selectable" aria-pressed={page === "customize"} onClick={onCustomize}>
          <Puzzle size={16} strokeWidth={1.75} aria-hidden="true" /><span>{copy.customize}</span>
        </button> : null}
      </footer>
    </aside>
  );
}
