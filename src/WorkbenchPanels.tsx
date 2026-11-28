import { lazy, memo, Suspense, useMemo, useState, type ReactNode } from "react";
import { Activity, ArrowDownRight, PanelLeft, PanelRight, X } from "lucide-react";
import { WorkbenchIconButton } from "./WorkbenchControls";
import type { DockPaneDefinition } from "./workbench-dock/DockSurface";
import { dockText } from "./workbench-dock/dockCopy";
import type { InspectorDockControls } from "./workbench-dock/useInspectorDock";
import { workspaceLabel } from "./uiUtils";
import type { Locale, SessionStats } from "./types";
import type { WorkbenchText } from "./workbenchCopy";
import { WORKBENCH_PANE_DRAG, type InspectorTab } from "./workbenchState";

// The dock surface is its own chunk, off the entry bundle (tests/entry-bundle-budget.test.mjs). It starts
// loading with this module, in parallel with the shell's first render, so the inspector rarely waits for it.
const dockSurfaceModule = import("./workbench-dock/DockSurface");
const DockSurface = lazy(() => dockSurfaceModule.then((module) => ({ default: module.DockSurface })));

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

export function WorkbenchInspector({
  text, locale, turns, stats, cwd, title, model, thinking, status, visible, side, worktrees, review, dock,
  onTab, onDock, onClose, onJump, onUsage,
}: {
  text: WorkbenchText;
  locale: Locale;
  turns: WorkbenchTurn[];
  stats: SessionStats | null;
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
  onTab: (tab: InspectorTab) => void;
  onDock: () => void;
  onClose: () => void;
  onJump: (id: string) => void;
  onUsage: () => void;
}) {
  const numbers = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en");
  const panes: DockPaneDefinition[] = [
    { id: "overview", title: text.overview, className: "wb-pane-scroll wb-overview", content: <>
      <h3 title={title}>{title}</h3>
      {turns.length ? <WorkbenchTurns turns={turns} locale={locale} onJump={onJump} /> : <p className="wb-empty">{text.noTurns}</p>}
    </> },
    { id: "details", title: text.details, className: "wb-pane-scroll wb-session-details", content: <>
      <h3 title={title}>{title}</h3>
      <dl>
        <div><dt>{text.status}</dt><dd>{status}</dd></div>
        <div><dt>{text.workspace}</dt><dd title={cwd}>{workspaceLabel(cwd)}</dd></div>
        {model ? <div><dt>{text.model}</dt><dd>{model}</dd></div> : null}
        <div><dt>{text.thinking}</dt><dd>{thinking}</dd></div>
        {stats ? <>
          <div><dt>{text.prompts}</dt><dd>{numbers.format(stats.userMessages)}</dd></div>
          <div><dt>{text.toolCalls}</dt><dd>{numbers.format(stats.toolCalls)}</dd></div>
          <div><dt>{text.tokens}</dt><dd>{numbers.format(stats.tokens.total)}</dd></div>
          <div><dt>{text.sessionId}</dt><dd title={stats.sessionId}>{stats.sessionId}</dd></div>
        </> : null}
      </dl>
      <button className="wb-usage-link" type="button" onClick={onUsage}><Activity size={15} />{text.openUsage}</button>
    </> },
    ...(worktrees ? [{ id: "worktrees", title: text.worktrees, className: "wb-pane-scroll", content: worktrees }] : []),
    ...review.map((entry) => ({ id: entry.tab, title: entry.label, className: "wb-pane-scroll wb-review-surface",
      content: entry.panel, offered: entry.offered, minWidth: entry.minWidth ?? 236 })),
  ];
  const corner = <div className="wb-pane-controls">
    <button type="button" className="wb-icon-button" draggable aria-label={side === "end" ? text.dockLeft : text.dockRight}
      title={side === "end" ? text.dockLeft : text.dockRight} onClick={onDock}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(WORKBENCH_PANE_DRAG, "inspector");
      }}>
      {side === "end" ? <PanelLeft size={14} /> : <PanelRight size={14} />}
    </button>
    <WorkbenchIconButton label={text.hideInspector} onClick={onClose}><X size={15} /></WorkbenchIconButton>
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

