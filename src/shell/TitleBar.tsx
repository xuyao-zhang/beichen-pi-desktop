import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, MoreHorizontal, PanelLeft, PanelRight, Search, TriangleAlert } from "lucide-react";
import { Keycaps } from "../design/Keycaps.tsx";
import { BrandMark } from "./BrandMark";
import { ShellMenuButton, type ShellMenuItem } from "./ShellMenu";
import type { ShellCopy } from "./shellCopy";
import type { Locale } from "../types";

// The brand star is owner content with its own copy and flight; it loads as a chunk (src/shell/ShellStar.tsx), together with the hover hints (src/shell/ShellExtras.ts).
const ShellStar = lazy(() => import("./ShellExtras"));
const OpenInEditorMenu = lazy(() => import("../ambient/OpenInEditorMenu"));
const BranchDagPill = lazy(() => import("../branchDag/BranchDagPill"));
const LocalStatusDot = lazy(() => import("../computeHud/LocalStatusDot"));

export interface Breadcrumb {
  project: string;
  path: string;
  branch?: string;
  environment?: string;
  /** One short reason when the run context is unsafe or failed (tooltip and popover). */
  warning?: string;
  /** At most four Han characters / two words, shown inside the badge. */
  warningLabel?: string;
}

/**
 * The one title-bar row (spec §4.1): brand over the sidebar column, then the session title with its menu
 * and the project › branch · environment breadcrumb, then command center, changes, inspector, overflow
 * and the window controls. The whole row is a drag region; interactive children opt out.
 */
export function TitleBar({
  locale, shell, navigation, onToggleNavigation, title, editable, onRename, sessionMenu,
  breadcrumb, environmentOpen, onBreadcrumb, environment, onCommands, commandShortcut, changes, onChanges, inspector, onToggleInspector,
  overflow,
}: {
  locale: Locale;
  shell: ShellCopy;
  navigation: boolean;
  onToggleNavigation: () => void;
  title: string;
  editable: boolean;
  onRename?: (title: string) => Promise<void>;
  sessionMenu?: () => ShellMenuItem[];
  breadcrumb?: Breadcrumb | null;
  environmentOpen: boolean;
  onBreadcrumb?: () => void;
  /** The environment popover, rendered under the breadcrumb while open. */
  environment?: ReactNode;
  onCommands?: () => void;
  commandShortcut: string;
  changes?: { added: number; removed: number; files: number } | null;
  onChanges?: () => void;
  /** Undefined hides the toggle (Chat, pages without an inspector). */
  inspector?: boolean;
  onToggleInspector?: () => void;
  overflow: () => ShellMenuItem[];
}) {
  const text = shell;
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(title);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!renaming) setDraft(title); }, [renaming, title]);
  useEffect(() => { if (renaming) field.current?.select(); }, [renaming]);
  const commit = async () => {
    const next = draft.trim();
    setRenaming(false);
    if (next && next !== title) await onRename?.(next).catch(() => undefined);
  };
  return <header className="shell-titlebar" data-renaming={renaming ? "true" : undefined}>
    <div className="shell-titlebar-brand">
      <button type="button" className="wb-icon-btn" aria-label={navigation ? text.hideSidebar : text.showSidebar}
        title={navigation ? text.hideSidebar : text.showSidebar} aria-pressed={navigation} onClick={onToggleNavigation}>
        <PanelLeft size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <span className="shell-brand-mark"><BrandMark size={18} /><span>北辰 Pi</span></span>
      <Suspense><ShellStar locale={locale} /></Suspense>
    </div>
    <div className="shell-titlebar-main">
      <div className="shell-session-title">
        {renaming ? <input ref={field} className="shell-title-input" aria-label={text.renameSession} value={draft} maxLength={180}
          onChange={(event) => setDraft(event.currentTarget.value)} onBlur={() => void commit()}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") { event.preventDefault(); void commit(); }
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setRenaming(false); }
          }} />
          : !title ? null : <h1 className="wb-session-title" title={title}>
            {editable && onRename ? <button type="button" className="shell-title-text" title={text.renameHint}
              onClick={() => setRenaming(true)}>{title}</button> : <span className="shell-title-text">{title}</span>}
          </h1>}
        {sessionMenu && !renaming && title ? <ShellMenuButton label={text.sessionMenu} className="wb-icon-btn shell-title-menu"
          items={() => sessionMenu().map((item) => item.id === "rename" ? { ...item, onSelect: () => setRenaming(true) } : item)}>
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
        </ShellMenuButton> : null}
      </div>
      {breadcrumb ? <div className="shell-breadcrumb-host">
        <button type="button" className="shell-breadcrumb" aria-haspopup="dialog" aria-expanded={environmentOpen} title={breadcrumb.path}
          aria-label={`${text.environment}: ${[breadcrumb.project, breadcrumb.branch, breadcrumb.environment].filter(Boolean).join(" · ")}${breadcrumb.warning ? ` · ${breadcrumb.warning}` : ""}`}
          onClick={onBreadcrumb} disabled={!onBreadcrumb}>
          <span className="shell-breadcrumb-project">{breadcrumb.project}</span>
          {breadcrumb.branch ? <><span className="shell-breadcrumb-sep" aria-hidden="true">›</span><span>{breadcrumb.branch}</span></> : null}
          {breadcrumb.environment ? <><span className="shell-breadcrumb-sep" aria-hidden="true">·</span><span>{breadcrumb.environment}</span></> : null}
          {breadcrumb.warning ? <span className="wb-badge wb-badge--wait shell-breadcrumb-warning" data-warning="true" title={breadcrumb.warning}>
            <TriangleAlert size={12} strokeWidth={2} aria-hidden="true" /><span>{breadcrumb.warningLabel ?? breadcrumb.warning}</span></span> : null}
        </button>
        {environmentOpen ? environment : null}
      </div> : null}
      <Suspense fallback={null}>
        <BranchDagPill locale={locale} onOpen={() => window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "branch-dag" } }))} />
      </Suspense>
    </div>
    <div className="shell-titlebar-actions">
      <Suspense fallback={null}>
        <LocalStatusDot locale={locale} onOpenHud={() => window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: "compute-hud" } }))} />
      </Suspense>
      {breadcrumb?.path ? <Suspense fallback={null}><OpenInEditorMenu locale={locale} path={breadcrumb.path} /></Suspense> : null}
      {onCommands ? <button type="button" className="wb-icon-btn shell-command-button" aria-label={text.commandCenter}
        title={`${text.commandCenter} (${commandShortcut})`} aria-keyshortcuts="Control+K" onClick={onCommands}>
        <Search size={16} strokeWidth={1.75} aria-hidden="true" /><Keycaps chord={commandShortcut} />
      </button> : null}
      {changes && changes.files > 0 ? <button type="button" className="shell-changes" onClick={onChanges}
        aria-label={text.changes(changes.files, changes.added, changes.removed)} title={text.changes(changes.files, changes.added, changes.removed)}>
        <ins>+{changes.added}</ins><del>−{changes.removed}</del>
      </button> : null}
      {inspector !== undefined ? <button type="button" className="wb-icon-btn" aria-pressed={inspector}
        aria-label={inspector ? text.hideInspector : text.showInspector} title={inspector ? text.hideInspector : text.showInspector}
        onClick={onToggleInspector}>
        <PanelRight size={16} strokeWidth={1.75} aria-hidden="true" />
      </button> : null}
      <ShellMenuButton label={text.more} className="wb-icon-btn" align="end" items={overflow}>
        <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
      </ShellMenuButton>
    </div>
    {window.beichen.titleBarOverlay ? <div className="shell-caption-space" aria-hidden="true" />
      : <div className="window-controls shell-window-controls">
        <button type="button" aria-label={text.minimize} title={text.minimize} onClick={() => window.beichen.minimize()}><span aria-hidden="true">{"\uE921"}</span></button>
        <button type="button" aria-label={text.maximize} title={text.maximize} onClick={() => window.beichen.toggleMaximize()}><span aria-hidden="true">{"\uE922"}</span></button>
        <button type="button" className="close-button" aria-label={text.close} title={text.close} onClick={() => window.beichen.close()}><span aria-hidden="true">{"\uE8BB"}</span></button>
      </div>}
  </header>;
}
