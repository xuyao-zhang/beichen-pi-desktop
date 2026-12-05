import { lazy, memo, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Keycaps } from "./design/Keycaps.tsx";
import {
  Archive, ChevronDown, FolderOpen, GitFork, LocateFixed, MoreHorizontal, Pencil, Pin, PinOff, Puzzle, Search,
  Settings, SquarePen, AppWindow, ArchiveRestore, ListFilter, TriangleAlert,
} from "lucide-react";
import type { WorkbenchText } from "./workbenchCopy";
import { arrangeWorkbenchSessions } from "./app/hooks/workbenchLayoutLite";
import { sessionLineage } from "./app/hooks/steeringHelpers";
// Transcript search results load with the first query (entry bundle budget).
const WorkbenchHistoryHits = lazy(() => import("./WorkbenchHistoryHits").then((module) => ({ default: module.WorkbenchHistoryHits })));
const ShellMenuList = lazy(() => import("./shell/ShellMenuList").then((module) => ({ default: module.ShellMenuList })));
import type { HistorySearchHit, HistorySearchSession } from "./sessionControlsTypes";
import { workspaceLabel } from "./uiUtils";
import { attentionCopy } from "./sessionAttentionCopy";
import { dedupeSidebarSessions, type SessionAttention } from "./sessionAttention";
import type { Locale, WorkbenchSession, WorkbenchSessionPatch } from "./types";
import { ShellMenuButton, type ShellMenuItem } from "./shell/ShellMenu";
import type { ShellCopy } from "./shell/shellCopy";
import "./workbenchAttention.css";
import "./sidebar.css";

const NAV_CONTROLS_COPY = {
  zh: {
    locateCurrent: "定位当前会话",
    currentBranch: "当前分支",
    forkOf: (title: string) => `分叉自 ${title}`,
    historySearching: "正在检索历史正文…",
  },
  en: {
    locateCurrent: "Locate current session",
    currentBranch: "Current branch",
    forkOf: (title: string) => `Fork of ${title}`,
    historySearching: "Searching message history…",
  },
} as const;

function InlineSessionStatusGlyph({ status, locale }: { status?: SessionAttention; locale: Locale }) {
  if (!status) return null;
  return <>
    <span className="wb-session-status" data-status={status} aria-hidden="true">
      {status === "failed" ? <TriangleAlert size={12} strokeWidth={1.75} /> : <i />}
    </span>
    <span className="wb-visually-hidden">{attentionCopy(locale).status[status]}</span>
  </>;
}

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
 * Uses list-level event delegation and a single on-demand row menu to keep DOM listener density O(1).
 */
export const WorkbenchNavigation = memo(function WorkbenchNavigation({
  text, shell, locale, cwd, visible, sessions, sessionId, query, loading, error, archived, canArchive, busy,
  onQuery, onArchive, onNew, onNewManaged, onNewWindow, onWorkspace, onOpen, onOptions, onPatch, revision = 0, onOpenHit, onRestoreHit,
  statusFor, attention, excludeSessionIds, views, newShortcut, onSettings, onSettingsWarm, settingsShortcut, onCustomize, customizeActive, connection, page,
}: {
  text: WorkbenchText;
  shell: ShellCopy;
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
  statusFor?: (sessionId: string) => SessionAttention | undefined;
  attention?: ReactNode;
  excludeSessionIds?: ReadonlySet<string>;
  views?: NavigationView[];
  newShortcut?: string;
  onSettings?: () => void;
  onSettingsWarm?: () => void;
  settingsShortcut?: string;
  onCustomize?: () => void;
  customizeActive?: boolean;
  connection?: { state: "none" | "starting" | "error"; label: string };
  page?: "settings" | "customize" | "agents";
}) {
  const copy = shell;
  const controls = NAV_CONTROLS_COPY[locale];
  const list = useRef<HTMLDivElement>(null);
  const located = useRef<string | undefined>(undefined);
  const [now, setNow] = useState(() => Date.now());
  const [blockedHint, setBlockedHint] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const menuAnchorId = useId();
  const sessionContext = !page;

  useEffect(() => { if (!busy) setBlockedHint(false); }, [busy]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const visibleSessions = useMemo(
    () => dedupeSidebarSessions(sessions, attention ? excludeSessionIds : undefined),
    [sessions, attention, excludeSessionIds],
  );
  const ordered = useMemo(() => arrangeWorkbenchSessions(visibleSessions), [visibleSessions]);
  const lineage = useMemo(() => sessionLineage(visibleSessions, sessionId), [visibleSessions, sessionId]);
  const titles = useMemo(() => new Map(sessions.map((session) => [session.id, session.title])), [sessions]);
  const sessionById = useMemo(() => new Map(visibleSessions.map((session) => [session.id, session])), [visibleSessions]);

  const gate = useCallback((locked: unknown, action: () => void) => () => locked ? setBlockedHint(true) : action(), []);
  const busyTitle = copy.busyHint;
  const currentListed = Boolean(sessionId && ordered.some(({ session }) => session.id === sessionId));

  const locate = useCallback((focus: boolean) => {
    const row = list.current?.querySelector<HTMLElement>(".wb-session-row.current");
    if (!row) return false;
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (focus) row.querySelector<HTMLButtonElement>(".wb-session-open")?.focus({ preventScroll: true });
    return true;
  }, []);

  useEffect(() => {
    if (!visible || !currentListed || located.current === sessionId) return;
    if (locate(false)) located.current = sessionId;
  }, [currentListed, locate, sessionId, visible]);

  const rows = useMemo(() => {
    const today = new Date(now);
    const groupLabels: Record<DateGroup, string> = {
      pinned: copy.pin, today: copy.today, yesterday: copy.yesterday,
      previous7: copy.previous7, older: copy.older,
    };
    let rootGroup: DateGroup = "today";
    let lastGroup: DateGroup | undefined;
    return ordered.map(({ session, depth }) => {
      if (depth === 0) rootGroup = dateGroup(session, today);
      const heading = rootGroup !== lastGroup ? groupLabels[rootGroup] : undefined;
      lastGroup = rootGroup;
      return { session, depth, heading };
    });
  }, [copy.older, copy.pin, copy.previous7, copy.today, copy.yesterday, now, ordered]);

  const hasRowMenu = Boolean(onOptions || onPatch);
  const rowMenu = useCallback((session: WorkbenchSession): ShellMenuItem[] => [
    ...(onOptions ? [{ id: "rename", label: copy.rename, icon: <Pencil size={14} />, onSelect: () => onOptions(session) }] : []),
    ...(onPatch ? [
      { id: "pin", label: session.pinned ? copy.unpin : copy.pin, icon: session.pinned ? <PinOff size={14} /> : <Pin size={14} />,
        onSelect: () => onPatch(session, { pinned: !session.pinned }) },
      { id: "archive", label: session.archived ? copy.unarchive : copy.archive,
        icon: session.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />, onSelect: () => onPatch(session, { archived: !session.archived }) },
    ] : []),
    ...(onOptions ? [{ id: "details", label: copy.editDetails, separatorBefore: true, onSelect: () => onOptions(session) }] : []),
  ], [copy.archive, copy.editDetails, copy.pin, copy.rename, copy.unarchive, copy.unpin, onOptions, onPatch]);

  // Delegated click & contextmenu handlers on .wb-session-list eliminate per-row listeners.
  const handleListClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const moreBtn = target.closest<HTMLButtonElement>(".wb-session-more");
    if (moreBtn) {
      const id = moreBtn.closest<HTMLElement>(".wb-session-row")?.dataset.sessionId;
      if (!id) return;
      setOpenMenuId((current) => {
        const next = current === id ? null : id;
        if (!next && event.detail > 0) moreBtn.blur();
        return next;
      });
      return;
    }
    const openBtn = target.closest<HTMLButtonElement>(".wb-session-open");
    if (!openBtn) return;
    const id = openBtn.closest<HTMLElement>(".wb-session-row")?.dataset.sessionId;
    if (!id) return;
    const session = sessionById.get(id);
    if (!session) return;
    if (busy && session.id !== sessionId) setBlockedHint(true);
    else onOpen(session);
  }, [busy, onOpen, sessionById, sessionId]);

  const handleListContextMenu = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (!hasRowMenu) return;
    const row = (event.target as HTMLElement).closest<HTMLElement>(".wb-session-row");
    const id = row?.dataset.sessionId;
    if (!id || !row?.querySelector(".wb-session-more")) return;
    event.preventDefault();
    setOpenMenuId(id);
  }, [hasRowMenu]);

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
      <div className="wb-pane-scroll wb-session-list" ref={list} onClick={handleListClick} onContextMenu={handleListContextMenu}>
        {onOpenHit && query.trim() ? <Suspense fallback={<p className="wb-empty" role="status">{controls.historySearching}</p>}>
          <WorkbenchHistoryHits query={query} archived={archived} revision={revision} locale={locale}
            busy={busy} onOpen={onOpenHit} onRestore={onRestoreHit} />
        </Suspense> : null}
        {archived ? <h3 className="shell-group-heading shell-archived-heading">{text.archivedSessions}</h3> : null}
        {rows.map(({ session, depth, heading }) => {
          const current = session.id === sessionId && sessionContext;
          const onBranch = lineage.has(session.id);
          const parentTitle = session.parentSessionId ? titles.get(session.parentSessionId) : undefined;
          const rawStatus = statusFor?.(session.id);
          const known = current && (rawStatus === "unread" || rawStatus === "failed" || (!busy && rawStatus === "running")) ? undefined : rawStatus;
          const status = current && busy && known !== "waiting" ? "running" as const : known;
          const locked = busy && session.id !== sessionId;
          const menuOpen = openMenuId === session.id;
          return <div key={session.id} className="shell-session-item">
            {heading ? <h3 className="shell-group-heading">{heading}</h3> : null}
            <div className={`wb-session-row wb-selectable ${current ? "current" : ""}${onBranch && !current ? " on-branch" : ""}`}
              style={{ paddingInlineStart: depth * 12 }} data-session-color={session.color}
              data-session-id={session.id} data-session-depth={depth} data-attention={status}>
              <button className="wb-session-open" type="button" aria-current={current ? "true" : undefined}
                aria-disabled={locked || undefined}
                title={`${session.title}\n${locked ? busyTitle : session.cwd}`}>
                <span className="wb-session-slot" aria-hidden={status ? undefined : "true"}>
                  {status ? <InlineSessionStatusGlyph status={status} locale={locale} />
                    : session.parentSessionId ? <GitFork className="wb-session-fork" size={12} aria-hidden="true" />
                    : session.pinned ? <Pin className="wb-session-pin" size={12} aria-label={text.pin} /> : <i aria-hidden="true" />}
                </span>
                <span className="wb-session-title-text">{session.title}</span>
                {parentTitle ? <small className="wb-visually-hidden">{controls.forkOf(parentTitle)}</small> : null}
                {onBranch && !current ? <small className="wb-visually-hidden">{controls.currentBranch}</small> : null}
                {session.pinned && (status || session.parentSessionId) ? <Pin className="wb-session-pin wb-session-pin-after" size={12} aria-label={text.pin} /> : null}
                {Number.isFinite(session.updatedAt) ? <time dateTime={new Date(session.updatedAt).toISOString()}>{relativeTime(session.updatedAt, locale, now)}</time> : null}
              </button>
              {hasRowMenu ? <span className="shell-menu-host" data-align="end" data-side="below">
                <button type="button" className="wb-session-more" aria-label={`${text.sessionOptions} · ${session.title}`}
                  title={text.sessionOptions} aria-haspopup="menu" aria-expanded={menuOpen} aria-controls={menuOpen ? menuAnchorId : undefined}>
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>
                {menuOpen ? <div id={menuAnchorId} className="shell-menu-anchor"><Suspense fallback={null}>
                  <ShellMenuList items={rowMenu(session)} label={`${text.sessionOptions} · ${session.title}`}
                    onClose={(refocus) => {
                      setOpenMenuId(null);
                      if (refocus) list.current?.querySelector<HTMLButtonElement>(`.wb-session-row[data-session-id="${CSS.escape(session.id)}"] .wb-session-more`)?.focus({ preventScroll: true });
                    }} />
                </Suspense></div> : null}
              </span> : null}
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
});
