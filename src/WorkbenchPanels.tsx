import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Activity, ArrowDownRight, PanelLeft, PanelRight } from "lucide-react";
import { PaneWindowControls, WorkbenchIconButton } from "./WorkbenchControls";
import { workspaceLabel } from "./uiUtils";
import type { Locale, SessionStats, WorkbenchTask } from "./types";
import type { WorkbenchText } from "./workbenchCopy";
import { WORKBENCH_PANE_DRAG, type InspectorTab } from "./workbenchState";
import { missionText } from "./missionCopy";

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
  text, locale, turns, stats, cwd, title, model, thinking, status, visible, tab, side, maximized, worktrees, review,
  onTab, onDock, onClose, onMaximize, onJump, onUsage,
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
  tab: InspectorTab;
  side: "start" | "end";
  maximized: boolean;
  worktrees?: ReactNode;
  review: Array<{ tab: Exclude<InspectorTab, "overview" | "details" | "worktrees">; label: string; panel: ReactNode }>;
  onTab: (tab: InspectorTab) => void;
  onDock: () => void;
  onClose: () => void;
  onMaximize: () => void;
  onJump: (id: string) => void;
  onUsage: () => void;
}) {
  const numbers = new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en");
  const tabs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const rail = tabs.current;
    const selected = rail?.querySelector('button[aria-pressed="true"]');
    if (!visible || !rail || !selected) return;
    const container = rail.getBoundingClientRect();
    const control = selected.getBoundingClientRect();
    if (control.left < container.left) rail.scrollLeft += control.left - container.left;
    else if (control.right > container.right) rail.scrollLeft += control.right - container.right;
  }, [tab, visible, locale]);
  return (
    <aside id="wb-inspector" className="wb-inspector wb-pane" data-workbench-pane="inspector" aria-label={text.inspector} hidden={!visible}>
      <div className="wb-pane-header wb-inspector-header" draggable
        onDragStart={(event) => {
          if ((event.target as Element).closest("button")) { event.preventDefault(); return; }
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData(WORKBENCH_PANE_DRAG, "inspector");
        }}>
        <div ref={tabs} className="wb-inspector-tabs" aria-label={text.inspector}>
          <button type="button" aria-pressed={tab === "overview"} onClick={() => onTab("overview")}>{text.overview}</button>
          <button type="button" aria-pressed={tab === "details"} onClick={() => onTab("details")}>{text.details}</button>
          {worktrees ? <button type="button" aria-pressed={tab === "worktrees"} onClick={() => onTab("worktrees")}>{text.worktrees}</button> : null}
          {review.map((entry) => <button type="button" key={entry.tab} aria-pressed={tab === entry.tab}
            onClick={() => onTab(entry.tab)}>{entry.label}</button>)}
        </div>
        <div className="wb-pane-controls">
          <WorkbenchIconButton label={side === "end" ? text.dockLeft : text.dockRight}
            onClick={onDock}>
            {side === "end" ? <PanelLeft size={14} /> : <PanelRight size={14} />}
          </WorkbenchIconButton>
          <PaneWindowControls text={text} maximized={maximized} onMaximize={onMaximize} onClose={onClose} />
        </div>
      </div>
      <div className="wb-pane-scroll wb-overview" hidden={tab !== "overview"}>
        <h3 title={title}>{title}</h3>
        {turns.length ? <WorkbenchTurns turns={turns} locale={locale} onJump={onJump} /> : <p className="wb-empty">{text.noTurns}</p>}
      </div>
      <div className="wb-pane-scroll wb-session-details" hidden={tab !== "details"}>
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
      </div>
      {worktrees ? <div className="wb-pane-scroll" hidden={tab !== "worktrees"}>{worktrees}</div> : null}
      {review.map((entry) => <div className="wb-pane-scroll wb-review-surface" key={entry.tab} hidden={tab !== entry.tab}>{entry.panel}</div>)}
    </aside>
  );
}

function taskLabel(task: WorkbenchTask, text: WorkbenchText) {
  return task.state === "awaiting_input" ? text.waiting : text[task.state];
}

type TaskFilter = "all" | "active" | "waiting" | "finished";
const TASK_FILTERS: TaskFilter[] = ["all", "active", "waiting", "finished"];
const TASK_ORDER: Record<WorkbenchTask["state"], number> = {
  awaiting_input: 0, running: 1, queued: 2, failed: 3, completed: 4, cancelled: 5, idle: 6,
};

function inTaskFilter(task: WorkbenchTask, filter: TaskFilter) {
  if (filter === "all") return true;
  if (filter === "waiting") return task.state === "awaiting_input";
  if (filter === "active") return task.state === "running" || task.state === "queued";
  return task.state === "completed" || task.state === "failed" || task.state === "cancelled";
}

export function MissionControl({ text, locale, tasks, loading, error, onRetry, onOpen, planPanel }: {
  text: WorkbenchText;
  locale: Locale;
  tasks: WorkbenchTask[];
  loading: boolean;
  error: string;
  onRetry: () => void;
  onOpen: (id: string) => Promise<void>;
  planPanel?: ReactNode;
}) {
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState("");
  const ordered = useMemo(() => [...tasks].sort((left, right) =>
    TASK_ORDER[left.state] - TASK_ORDER[right.state] || right.updatedAt - left.updatedAt), [tasks]);
  const visible = ordered.filter((task) => inTaskFilter(task, filter));
  const labels = { all: text.allTasks, active: text.active, waiting: text.waiting, finished: text.finished };
  const missionLabels = missionText(locale);
  const date = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <section className="wb-mission" aria-label={text.mission}>
      <header><h1>{text.mission}</h1></header>
      {planPanel}
      <div className="wb-mission-filters" aria-label={text.tasks}>
        {TASK_FILTERS.map((category) => (
          <button type="button" key={category} aria-pressed={category === filter} onClick={() => setFilter(category)}>
            {labels[category]} <span>{tasks.filter((task) => inTaskFilter(task, category)).length}</span>
          </button>
        ))}
      </div>
      {error || openError ? <p className="wb-error" role="alert">{error || openError}
        {error ? <button type="button" onClick={onRetry}>{text.retry}</button> : null}</p> : null}
      {visible.length ? (
        <ol className="wb-mission-tasks">
          {visible.map((task) => {
            const TaskRow = task.missionState ? "div" : "button";
            return (
              <li key={task.id}>
                <TaskRow type={task.missionState ? undefined : "button"} className="wb-mission-task" data-state={task.state}
                  disabled={task.missionState ? undefined : opening !== null}
                  onClick={task.missionState ? undefined : async () => {
                    setOpening(task.id);
                    setOpenError("");
                    try {
                      await onOpen(task.id);
                    } catch (failure) {
                      setOpenError(failure instanceof Error ? failure.message : String(failure));
                    } finally {
                      setOpening(null);
                    }
                  }}>
                  <span className="wb-task-state"><i />{task.missionState ? missionLabels[task.missionState] : taskLabel(task, text)}</span>
                  <strong>{task.title}</strong>
                  <span className="wb-task-workspace" title={task.cwd}>{workspaceLabel(task.cwd)}</span>
                  {task.activeTool ? <code>{task.activeTool}</code> : null}
                  {task.progress && task.progress.total > 0 && task.progress.completed >= 0 && task.progress.completed <= task.progress.total ? (
                    <progress aria-label={task.title} value={task.progress.completed} max={task.progress.total} />
                  ) : null}
                  {typeof task.artifactCount === "number" && task.artifactCount > 0 ? (
                    <span className="wb-task-artifacts">{text.artifacts} {task.artifactCount}</span>
                  ) : null}
                  {Number.isFinite(task.updatedAt) ? <time>{date.format(task.updatedAt)}</time> : null}
                  {!task.missionState && <ArrowDownRight size={15} aria-hidden="true" />}
                </TaskRow>
              </li>
            );
          })}
        </ol>
      ) : <p className="wb-empty" role="status">{loading ? text.loadingTasks : text.noTasks}</p>}
    </section>
  );
}
