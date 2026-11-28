import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowDownRight, FileText } from "lucide-react";
import { workspaceLabel } from "./uiUtils";
import { missionText } from "./missionCopy";
import { missionDeckSummary, recallMissionView, rememberMissionView } from "./missionState";
import { MissionArtifactsDialog, MissionDecisionInbox, MissionSchedulerControl, MissionTelemetry, useMissionClock } from "./MissionDeck";
import type { Locale, WorkbenchTask } from "./types";
import type { WorkbenchText } from "./workbenchCopy";

type TaskFilter = "all" | "active" | "waiting" | "finished";
const TASK_FILTERS: TaskFilter[] = ["all", "active", "waiting", "finished"];
const TASK_ORDER: Record<WorkbenchTask["state"], number> = {
  awaiting_input: 0, running: 1, queued: 2, failed: 3, completed: 4, cancelled: 5, idle: 6,
};
const LIVE = new Set(["starting", "running", "awaiting_input", "cancelling"]);

function inTaskFilter(task: WorkbenchTask, filter: TaskFilter) {
  if (filter === "all") return true;
  if (filter === "waiting") return task.state === "awaiting_input";
  if (filter === "active") return task.state === "running" || task.state === "queued";
  return task.state === "completed" || task.state === "failed" || task.state === "cancelled";
}

const isFilter = (value: unknown): value is TaskFilter => TASK_FILTERS.includes(value as TaskFilter);

/**
 * Mission Control: a pinned decision inbox, the project's mission plans and a
 * live deck of every background worker with its actual role, model and tool.
 */
export function MissionControl({ text, locale, cwd, tasks, loading, error, onRetry, onOpen, planPanel, onOpenWorkflow, onOpenAutomation }: {
  text: WorkbenchText;
  locale: Locale;
  cwd?: string;
  tasks: WorkbenchTask[];
  loading: boolean;
  error: string;
  onRetry: () => void;
  onOpen: (id: string) => Promise<void>;
  planPanel?: ReactNode;
  onOpenWorkflow?: (workflowId: string) => void;
  onOpenAutomation?: () => void;
}) {
  const [filter, setFilterState] = useState<TaskFilter>(() => {
    const saved = cwd ? recallMissionView(cwd).filter : undefined;
    return isFilter(saved) ? saved : "all";
  });
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState("");
  const [artifacts, setArtifacts] = useState<{ taskId: string; title: string } | null>(null);
  const setFilter = (next: TaskFilter) => {
    setFilterState(next);
    if (cwd) rememberMissionView(cwd, { filter: next });
  };
  useEffect(() => {
    const saved = cwd ? recallMissionView(cwd).filter : undefined;
    setFilterState(isFilter(saved) ? saved : "all");
  }, [cwd]);
  const ordered = useMemo(() => [...tasks].sort((left, right) =>
    TASK_ORDER[left.state] - TASK_ORDER[right.state] || right.updatedAt - left.updatedAt), [tasks]);
  const visible = ordered.filter((task) => inTaskFilter(task, filter));
  const labels = { all: text.allTasks, active: text.active, waiting: text.waiting, finished: text.finished };
  const copy = missionText(locale);
  const summary = missionDeckSummary(tasks);
  const live = tasks.some((task) => LIVE.has(task.missionState ?? task.state));
  const now = useMissionClock(live);
  const date = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <section className="wb-mission wb-mission-deck" aria-label={text.mission}>
      <header className="wb-mission-deck-header">
        <h1>{text.mission}</h1>
        <p className="wb-mission-deck-summary" role="status" aria-live="polite" data-running={summary.running}
          data-waiting={summary.waiting} data-queued={summary.queued}>
          <span data-tone="running">{summary.running} {copy.runningCount}</span>
          <span data-tone="waiting">{summary.waiting} {copy.waitingCount}</span>
          <span data-tone="queued">{summary.queued} {copy.queuedCount}</span>
        </p>
        <MissionSchedulerControl locale={locale} />
      </header>
      {cwd ? <MissionDecisionInbox cwd={cwd} locale={locale} onOpenWorkflow={onOpenWorkflow} onOpenAutomation={onOpenAutomation} /> : null}
      {planPanel}
      <h2 className="wb-mission-deck-title">{copy.deck}</h2>
      <div className="wb-mission-filters" role="group" aria-label={text.tasks}>
        {TASK_FILTERS.map((category) => (
          <button type="button" key={category} aria-pressed={category === filter} onClick={() => setFilter(category)}>
            {labels[category]} <span>{tasks.filter((task) => inTaskFilter(task, category)).length}</span>
          </button>
        ))}
      </div>
      {error || openError ? <p className="wb-error" role="alert">{error || openError}
        {error ? <button type="button" onClick={onRetry}>{text.retry}</button> : null}</p> : null}
      {visible.length ? (
        <ol className="wb-mission-tasks" aria-live="off">
          {visible.map((task) => {
            const native = Boolean(task.missionState);
            const TaskRow = native ? "div" : "button";
            const label = task.missionState ? copy[task.missionState] : task.state === "awaiting_input" ? text.waiting : text[task.state];
            const ownedArtifacts = native && task.kind === "pi" && task.missionState !== "queued" && task.missionState !== "starting";
            return (
              <li key={task.id}>
                <TaskRow type={native ? undefined : "button"} className="wb-mission-task" data-state={task.state}
                  data-mission-state={task.missionState} data-task-id={task.id} data-kind={task.kind}
                  disabled={native ? undefined : opening !== null}
                  onClick={native ? undefined : async () => {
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
                  <span className="wb-task-state"><i />{label}</span>
                  <strong title={task.title}>{task.title}</strong>
                  {task.kind && task.kind !== "pi" && native ? <span className="wb-mission-kind">{copy.automationKind}</span> : null}
                  <span className="wb-task-workspace" title={task.cwd}>{native && task.missionTitle ? task.missionTitle : workspaceLabel(task.cwd)}</span>
                  {native ? <MissionTelemetry run={task.run} state={task.missionState ?? task.state} activeTool={task.activeTool}
                    startedAt={task.startedAt} finishedAt={task.finishedAt} now={now} locale={locale} />
                    : task.activeTool ? <code>{task.activeTool}</code> : null}
                  {task.progress && task.progress.total > 0 && task.progress.completed >= 0 && task.progress.completed <= task.progress.total ? (
                    <progress aria-label={task.title} value={task.progress.completed} max={task.progress.total} />
                  ) : null}
                  {typeof task.artifactCount === "number" && task.artifactCount > 0 ? (
                    <span className="wb-task-artifacts">{text.artifacts} {task.artifactCount}</span>
                  ) : null}
                  {Number.isFinite(task.updatedAt) ? <time dateTime={new Date(task.updatedAt).toISOString()}>{date.format(task.updatedAt)}</time> : null}
                  {ownedArtifacts && window.beichen.missionControl ? (
                    <button type="button" className="wb-mission-artifacts-button" aria-label={`${copy.openArtifacts} · ${task.title}`}
                      title={copy.openArtifacts} onClick={() => setArtifacts({ taskId: task.id, title: task.title })}>
                      <FileText size={14} aria-hidden="true" />
                    </button>
                  ) : null}
                  {!native && <ArrowDownRight size={15} aria-hidden="true" />}
                </TaskRow>
              </li>
            );
          })}
        </ol>
      ) : <p className="wb-empty" role="status">{loading ? text.loadingTasks : text.noTasks}</p>}
      {artifacts ? <MissionArtifactsDialog taskId={artifacts.taskId} title={artifacts.title} locale={locale}
        close={() => setArtifacts(null)} /> : null}
    </section>
  );
}
