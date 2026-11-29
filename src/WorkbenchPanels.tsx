import { lazy, memo, Suspense, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, PanelLeft, PanelRight, Plus, Search } from "lucide-react";
import { ShellMenuButton, type ShellMenuItem } from "./shell/ShellMenu";
import { shellCopy } from "./shell/shellCopy";
import { WorkbenchIconButton } from "./WorkbenchControls";
import type { DockPaneDefinition } from "./workbench-dock/DockSurface";
import { eagerLazy } from "./app/eagerLazy.ts";
import { dockText } from "./workbench-dock/dockCopy";
import type { InspectorDockControls } from "./workbench-dock/useInspectorDock";
import { workspaceLabel } from "./uiUtils";
import type { Locale, SessionStats } from "./types";
import type { WorkbenchText } from "./workbenchCopy";
import type { SessionTelemetry } from "./sessionDetails/sessionTelemetry.ts";
import type { InspectorTab } from "./workbenchState";
import type { WorkbenchPermissionMode } from "./permissionTypes";

// The dock surface is its own chunk, off the entry bundle (tests/entry-bundle-budget.test.mjs). It starts
// loading with this module, in parallel with the shell's first render, so the inspector rarely waits for it.
const DockSurface = eagerLazy(() => import("./workbench-dock/DockSurface").then((module) => module.DockSurface));
// Session Details (W08) loads when its pane is first shown.
const SessionDetails = lazy(() => import("./sessionDetails/SessionDetails").then((module) => ({ default: module.SessionDetails })));

export interface WorkbenchTurn {
  id: string;
  label: string;
  timestamp?: number;
}

const WorkbenchTurns = memo(function WorkbenchTurns({ turns, locale, onJump }: {
  turns: WorkbenchTurn[];
  locale: Locale;
  onJump: (id: string) => void;
}) {
  const clock = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { hour: "numeric", minute: "2-digit" });
  return <ol>
    {turns.map((turn) => <li key={turn.id}>
      <button type="button" onClick={() => onJump(turn.id)}>
        <span>{turn.label}</span>
        {turn.timestamp && Number.isFinite(turn.timestamp) ? <time>{clock.format(turn.timestamp)}</time> : null}
      </button>
    </li>)}
  </ol>;
});

export type LauncherGroup = "review" | "run" | "session" | "agent" | "configure";
export interface LauncherEntry {
  id: string;
  label: string;
  group: LauncherGroup;
  /** Shown with a check: the pane is open in the tab strip. */
  open?: boolean;
  onSelect: () => void;
}
// The launcher lists these six, then one "More panels…" row that discloses the rest (A-P1-6: at most seven rows).
const LAUNCHER_PRIMARY = ["changes", "files", "terminal", "browser", "details", "side-chat"];

/** The grouped, searchable "+" menu that opens inspector panes (spec §4.5). */
function InspectorLauncher({ locale, entries, side, onDock }: {
  locale: Locale; entries: LauncherEntry[]; side: "start" | "end"; onDock: () => void;
}) {
  const copy = shellCopy(locale);
  const [query, setQuery] = useState("");
  const [more, setMore] = useState(false);
  const terms = query.trim().toLocaleLowerCase();
  const items = (): ShellMenuItem[] => {
    const toItem = (entry: LauncherEntry): ShellMenuItem => ({ id: entry.id, label: entry.label, checked: entry.open ? true : undefined, onSelect: entry.onSelect });
    // Searching looks through every panel; otherwise the primary six, then the disclosure row and what it reveals.
    if (terms) return entries.filter((entry) => entry.label.toLocaleLowerCase().includes(terms)).map(toItem);
    const primary = entries.filter((entry) => LAUNCHER_PRIMARY.includes(entry.id)).sort((a, b) => LAUNCHER_PRIMARY.indexOf(a.id) - LAUNCHER_PRIMARY.indexOf(b.id));
    const rest = entries.filter((entry) => !LAUNCHER_PRIMARY.includes(entry.id));
    const result: ShellMenuItem[] = primary.map(toItem);
    result.push({ id: "more-panels", label: copy.morePanels, keepOpen: true, expanded: more, separatorBefore: primary.length > 0,
      icon: more ? <ChevronDown size={16} strokeWidth={1.75} /> : <ChevronRight size={16} strokeWidth={1.75} />, onSelect: () => setMore((value) => !value) });
    if (more) {
      result.push(...rest.map(toItem));
      result.push({ id: "dock-side", label: side === "end" ? copy.dockLeft : copy.dockRight, separatorBefore: true,
        icon: side === "end" ? <PanelLeft size={16} strokeWidth={1.75} /> : <PanelRight size={16} strokeWidth={1.75} />, onSelect: onDock });
    }
    return result;
  };
  return <ShellMenuButton label={copy.openPanel} className="wb-icon-btn wb-inspector-launcher" align="end" menuClassName="shell-launcher-menu"
    onOpenChange={(open) => { if (!open) { setQuery(""); setMore(false); } }}
    header={<label className="shell-menu-search"><Search size={14} aria-hidden="true" />
      <input autoFocus aria-label={copy.searchPanels} placeholder={copy.searchPanels} value={query}
        onChange={(event) => setQuery(event.currentTarget.value)} /></label>}
    items={items}>
    <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
  </ShellMenuButton>;
}

export function WorkbenchInspector({
  text, locale, turns, stats, telemetry, summary, cwd, title, model, thinking, status, visible, side, worktrees, review, dock, launcher = [],
  onTab, onDock, onClose, onJump, onUsage,
}: {
  text: WorkbenchText;
  locale: Locale;
  turns: WorkbenchTurn[];
  stats: SessionStats | null;
  /** Real activity and usage of the session for the Details pane. */
  telemetry: SessionTelemetry;
  /** Mode, worktree and change counts for the Details summary. */
  summary: { mode: WorkbenchPermissionMode; worktree?: string; changes?: { files: number; added: number; removed: number } | null };
  cwd: string;
  title: string;
  model?: string;
  thinking: string;
  status: string;
  visible: boolean;
  side: "start" | "end";
  worktrees?: ReactNode;
  review: Array<{ tab: Exclude<InspectorTab, "overview" | "details" | "worktrees">; label: string; panel: ReactNode; offered?: boolean; minWidth?: number }>;
  dock: InspectorDockControls;
  /** Entries of the "+" launcher, including the Configure links that open Customize or Settings. */
  launcher?: LauncherEntry[];
  onTab: (tab: InspectorTab) => void;
  onDock: () => void;
  onClose: () => void;
  onJump: (id: string) => void;
  onUsage: () => void;
}) {
  const panes: DockPaneDefinition[] = [
    // Session details holds the prompt list that the Overview tab used to show (spec §4.5).
    { id: "details", title: text.details, className: "wb-pane-scroll wb-session-details", content: <>
      <Suspense fallback={null}>
        <SessionDetails locale={locale} title={title} status={status} workspace={workspaceLabel(cwd)} cwd={cwd} model={model} thinking={thinking}
          sessionId={stats?.sessionId} telemetry={telemetry} summary={summary} onUsage={onUsage}
          labels={{ status: text.status, workspace: text.workspace, model: text.model, thinking: text.thinking, sessionId: text.sessionId, openUsage: text.openUsage }} />
      </Suspense>
      <section className="wb-overview" aria-label={text.overview}>
        <h3>{text.overview}</h3>
        {turns.length ? <WorkbenchTurns turns={turns} locale={locale} onJump={onJump} /> : <p className="wb-empty">{text.noTurns}</p>}
      </section>
    </> },
    ...(worktrees ? [{ id: "worktrees", title: text.worktrees, className: "wb-pane-scroll", content: worktrees }] : []),
    ...review.map((entry) => ({ id: entry.tab, title: entry.label, className: "wb-pane-scroll wb-review-surface",
      content: entry.panel, offered: entry.offered, minWidth: entry.minWidth ?? 236 })),
  ];
  const corner = <div className="wb-pane-controls">
    <InspectorLauncher locale={locale} entries={launcher} side={side} onDock={onDock} />
  </div>;
  return (
    <aside id="wb-inspector" className="wb-inspector wb-pane" data-workbench-pane="inspector" aria-label={text.inspector} hidden={!visible}>
      <Suspense fallback={<div className="wb-dock-surface-loading" data-loading-label={dockText(locale).loading} />}>
      <DockSurface layout={dock.layout} panes={panes} text={dockText(locale)} maximized={dock.maximized}
        label={text.inspector} railClassName="wb-inspector-tabs" cornerControls={corner}
        onActivate={(pane) => onTab(pane as InspectorTab)} onLayout={dock.onLayout}
        onClose={(pane, snapshot) => dock.onClose(pane as InspectorTab, snapshot)}
        onMinimize={(pane, snapshot) => dock.onMinimize(pane as InspectorTab, snapshot)}
        onRestoreMinimized={(pane) => dock.onRestoreMinimized(pane as InspectorTab)}
        onMaximize={(pane) => dock.onMaximize(pane as InspectorTab)} onReset={dock.onReset}
        onFocusPane={(pane) => dock.onFocusPane(pane as InspectorTab)} onSplit={dock.onSplit} />
      </Suspense>
    </aside>
  );
}

