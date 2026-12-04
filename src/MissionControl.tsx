import { useEffect, useMemo, useState, type ReactNode } from "react";
import { FileDiff, FileText, MoreHorizontal, Plus, RefreshCw } from "lucide-react";
import { workspaceLabel } from "./uiUtils";
import { missionText } from "./missionCopy";
import { formatMissionTokens, missionDeckSummary, NEW_MISSION_EVENT, recallMissionView, REFRESH_MISSIONS_EVENT, rememberMissionView } from "./missionState";
import { MissionAnswerButton, MissionArtifactsDialog, MissionSchedulerDialog, MissionTaskDiffDialog, useMissionClock, useMissionSchedulerLimits, isMissionFilter, inMissionFilter, MISSIONS_EMPTY_EVENT, MissionFilters, MissionRow, type MissionFilter, type MissionRowAction } from "./MissionDeck";
import { missionLevelText, missionUsageText } from "./missionRowText";
import { ShellMenuButton } from "./shell/ShellMenu";
import type { Locale, WorkbenchTask } from "./types";
import type { WorkbenchText } from "./workbenchCopy";

const TASK_ORDER: Record<WorkbenchTask["state"], number> = {
  awaiting_input: 0, running: 1, queued: 2, failed: 3, completed: 4, cancelled: 5, idle: 6,
};
const LIVE = new Set(["starting", "running", "awaiting_input", "cancelling"]);

/**
 * The Agents page, Missions tab: a quiet header (counters that are not zero, New mission, a ⋯ menu), the project's
 * missions as one list of human rows, and, from the ⋯ menu, the same rows for every background worker of every mission.
 * Questions a worker asks are answered on the worker's own row; "Needs you" in the sidebar is the one inbox.
 */
export function MissionControl({ text, locale, cwd, tasks, loading, error, onRetry, onOpen, planPanel }: {
  text: WorkbenchText;
  locale: Locale;
  cwd?: string;
  tasks: WorkbenchTask[];
  loading: boolean;
  error: string;
  onRetry: () => void;
  onOpen: (id: string) => Promise<void>;
  planPanel?: ReactNode;
  /** Kept so the shell can pass them; workflow and automation results are read on their own tabs. */
  onOpenWorkflow?: (workflowId: string) => void;
  onOpenAutomation?: () => void;
}) {
  const [filter, setFilterState] = useState<MissionFilter>(() => {
    const saved = cwd ? recallMissionView(cwd).filter : undefined;
    return isMissionFilter(saved) ? saved : "all";
  });
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState("");
  const [artifacts, setArtifacts] = useState<{ taskId: string; title: string } | null>(null);
  const [diffTask, setDiffTask] = useState<{ taskId: string; title: string } | null>(null);
  // The list of every background worker replaces the missions list when the ⋯ menu asks for it; without the plans panel it is the page.
  const [deckShown, setDeckState] = useState(() => (cwd ? recallMissionView(cwd).deck === true : false));
  const setDeckShown = (next: boolean) => { setDeckState(next); if (cwd) rememberMissionView(cwd, { deck: next }); };
  const [schedulerOpen, setSchedulerOpen] = useState(false);
  const [limitsRevision, setLimitsRevision] = useState(0);
  const [planless, setPlanless] = useState(false);
  const [askNew, setAskNew] = useState(0);
  const limits = useMissionSchedulerLimits(limitsRevision);
  const setFilter = (next: MissionFilter) => {
    setFilterState(next);
    if (cwd) rememberMissionView(cwd, { filter: next });
  };
  useEffect(() => {
    const saved = cwd ? recallMissionView(cwd).filter : undefined;
    setFilterState(isMissionFilter(saved) ? saved : "all");
  }, [cwd]);
  useEffect(() => {
    const listen = (event: Event) => setPlanless((event as CustomEvent<boolean>).detail === true);
    window.addEventListener(MISSIONS_EMPTY_EVENT, listen);
    return () => window.removeEventListener(MISSIONS_EMPTY_EVENT, listen);
  }, []);
  // New mission from the deck view first returns to the missions list, where its dialog lives.
  useEffect(() => {
    if (!askNew || deckShown) return;
    const timer = window.setTimeout(() => window.dispatchEvent(new CustomEvent(NEW_MISSION_EVENT)), 60);
    return () => window.clearTimeout(timer);
  }, [askNew, deckShown]);
  const stateOf = (task: WorkbenchTask) => task.missionState ?? task.state;
  const ordered = useMemo(() => [...tasks].sort((left, right) =>
    TASK_ORDER[left.state] - TASK_ORDER[right.state] || right.updatedAt - left.updatedAt), [tasks]);
  const visible = ordered.filter((task) => inMissionFilter(stateOf(task), filter));
  const copy = missionText(locale);
  const summary = missionDeckSummary(tasks);
  const deckVisible = deckShown || !planPanel;
  const canCreate = Boolean(planPanel && window.beichen.createWorkbenchMission);
  const live = tasks.some((task) => LIVE.has(task.missionState ?? task.state));
  const now = useMissionClock(live);
  const date = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <section className="wb-mission wb-mission-deck" aria-label={copy.plans}>
      <header className="wb-mission-deck-header">
        <h1>{copy.plans}</h1>
        <p className="wb-mission-deck-summary" role="status" aria-live="polite" data-running={summary.running}
          data-waiting={summary.waiting} data-queued={summary.queued}>
          {summary.running ? <span data-tone="running">{summary.running} {copy.runningCount}</span> : null}
          {summary.waiting ? <span data-tone="waiting">{summary.waiting} {copy.waitingCount}</span> : null}
          {summary.queued ? <span data-tone="queued">{summary.queued} {copy.queuedCount}</span> : null}
        </p>
        <div className="wb-mission-deck-actions">
          {canCreate && !(planless && !deckVisible) ? <button type="button" className="wb-btn wb-btn--primary wb-mission-new"
            onClick={() => { if (deckShown) { setDeckShown(false); setAskNew((value) => value + 1); } else window.dispatchEvent(new CustomEvent(NEW_MISSION_EVENT)); }}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />{copy.newPlan}</button> : null}
          {planless && !deckVisible ? null : <ShellMenuButton label={copy.more} className="wb-icon-btn wb-mission-more" align="end" items={() => [
            { id: "refresh", label: copy.refresh, icon: <RefreshCw size={14} strokeWidth={1.75} />, onSelect: () => {
              window.dispatchEvent(new CustomEvent(REFRESH_MISSIONS_EVENT));
              onRetry();
            } },
            ...(window.beichen.missionControl ? [{ id: "parallel", label: limits ? (limits.concurrency === 1 ? copy.parallelLimitOne : copy.parallelLimit.replace("{count}", String(limits.concurrency))) : copy.scheduler, onSelect: () => setSchedulerOpen(true) }] : []),
            ...(planPanel ? [{ id: "deck", label: deckShown ? copy.showMissions : copy.showAllTasks, separatorBefore: true, onSelect: () => setDeckShown(!deckShown) }] : []),
          ]}>
            <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
          </ShellMenuButton>}
        </div>
      </header>
      {deckVisible ? null : planPanel}
      {deckVisible ? <>
      {planPanel ? <h2 className="wb-mission-deck-title">{copy.allTasksTitle}</h2> : null}
      <MissionFilters text={copy} value={filter} onChange={setFilter} states={tasks.map(stateOf)} />
      {error || openError ? <p className="wb-error" role="alert">{error || openError}
        {error ? <button className="wb-btn" type="button" onClick={onRetry}>{text.retry}</button> : null}</p> : null}
      {visible.length ? (
        <ol className="wb-mission-tasks wb-mission-rows" aria-live="off">
          {visible.map((task) => {
            const native = Boolean(task.missionState);
            const state = stateOf(task);
            const ownedArtifacts = native && task.kind === "pi" && task.missionState !== "queued" && task.missionState !== "starting";
            const actions: MissionRowAction[] = [];
            if (ownedArtifacts && window.beichen.missionControl) {
              actions.push({ id: "documents", label: copy.openArtifacts, icon: <FileText size={14} />, onSelect: () => setArtifacts({ taskId: task.id, title: task.title }) });
              if (window.beichen.missionControl.taskDiff) {
                actions.push({ id: "diff", label: copy.openDiff, icon: <FileDiff size={14} />, onSelect: () => setDiffTask({ taskId: task.id, title: task.title }) });
              }
            }
            if (!native) {
              actions.push({ id: "open", label: copy.openTask, disabled: opening !== null, onSelect: () => void open(task.id) });
            }
            const assigned = task.run?.model;
            const tokens = task.run ? `${formatMissionTokens(task.run.tokens.input + task.run.tokens.output, locale)} ${copy.tokens}` : "";
            const usage = missionUsageText(copy, task.run, tokens);
            const details: Array<[string, ReactNode]> = [];
            if (task.missionTitle) details.push([copy.mission, task.missionTitle]);
            if (task.run?.role) details.push([copy.role, copy[task.run.role]]);
            if (assigned) details.push([copy.model, `${assigned.modelId} · ${missionLevelText(copy, assigned.thinkingLevel)}`]);
            details.push([copy.worktree, workspaceLabel(task.cwd)]);
            if (typeof task.artifactCount === "number" && task.artifactCount > 0) details.push([copy.artifacts, task.artifactCount]);
            if (usage) details.push([copy.usage, usage]);
            return (
              <li key={task.id} className="wb-mission-task" data-state={task.state} data-mission-state={task.missionState} data-task-id={task.id} data-kind={task.kind}
                data-tool-calls={task.run?.toolCalls ?? 0} data-turns={task.run?.turns ?? 0}>
                <MissionRow text={copy} locale={locale} state={state} title={task.title} now={now} startedAt={task.startedAt} finishedAt={task.finishedAt}
                  activeTool={task.activeTool} reason={task.reason} run={task.run}
                  when={Number.isFinite(task.updatedAt) ? date.format(task.updatedAt) : undefined}
                  onOpen={native ? undefined : () => void open(task.id)}
                  answer={native && task.state === "awaiting_input" ? <MissionAnswerButton taskId={task.id} locale={locale} /> : undefined}
                  actions={actions} details={details} />
              </li>
            );
          })}
        </ol>
      ) : <p className="wb-empty" role="status">{loading ? text.loadingTasks : text.noTasks}</p>}
      </> : null}
      {schedulerOpen ? <MissionSchedulerDialog locale={locale} close={() => setSchedulerOpen(false)} onApplied={() => setLimitsRevision((value) => value + 1)} /> : null}
      {artifacts ? <MissionArtifactsDialog taskId={artifacts.taskId} title={artifacts.title} locale={locale}
        close={() => setArtifacts(null)} /> : null}
      {diffTask ? <MissionTaskDiffDialog taskId={diffTask.taskId} title={diffTask.title} locale={locale}
        close={() => setDiffTask(null)} /> : null}
    </section>
  );

  async function open(id: string) {
    setOpening(id);
    setOpenError("");
    try {
      await onOpen(id);
    } catch (failure) {
      setOpenError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setOpening(null);
    }
  }
}
