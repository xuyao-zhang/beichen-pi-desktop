import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, FileText, GitBranch, Plus, Trash2 } from "lucide-react";
import { WorkbenchDialog, WorkbenchIconButton } from "./WorkbenchControls";
import { missionText, type MissionText } from "./missionCopy";
import {
  canCancelMissionTask, canOpenMissionTask, missionDraftIssue, NEW_MISSION_EVENT, REFRESH_MISSIONS_EVENT, missionPlanProgress, missionThinkingLevels, missionWaitText, recallMissionView,
  rememberMissionView,
} from "./missionState";
import { MissionAnswerButton, MissionArtifactsDialog, MissionRunLog, MissionTelemetry, useMissionClock } from "./MissionDeck";
import { MissionTaskResultView } from "./MissionTaskResult";
import { MissionLiveOutput } from "./MissionLiveOutput";
import type { MissionModel, MissionRole, MissionTaskDraft, WorkbenchMission } from "./missionTypes";
import type { Locale, ModelInfo } from "./types";

const ROLES: MissionRole[] = ["planner", "executor", "reviewer"];
const LIVE = new Set(["starting", "running", "awaiting_input", "cancelling"]);
const errorText = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : String(error);
const modelKey = (provider: string, id: string) => JSON.stringify([provider, id]);
const newTask = (index: number): MissionTaskDraft => ({
  key: `task-${index}`, title: "", text: "", role: "executor", dependsOn: [], workspaceKey: "main",
});

function MissionDraftForm({ text, models, currentModel, allowedLevels, cancel, save }: {
  text: MissionText;
  models: ModelInfo[];
  currentModel?: MissionModel;
  allowedLevels: string[];
  cancel: () => void;
  save: (input: { title: string; tasks: MissionTaskDraft[] }) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [tasks, setTasks] = useState<MissionTaskDraft[]>(() => [newTask(1)]);
  // Executor command prefixes, edited as text and saved as a list.
  const [commands, setCommands] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nextKey = useRef(2);
  const change = (key: string, patch: Partial<MissionTaskDraft>) =>
    setTasks((current) => current.map((task) => task.key === key ? { ...task, ...patch } : task));
  const remove = (key: string) => setTasks((current) => current.filter((task) => task.key !== key)
    .map((task) => ({ ...task, dependsOn: task.dependsOn.filter((parent) => parent !== key) })));
  return (
    <WorkbenchDialog label={text.newPlan} className="wb-mission-draft" close={() => { if (!busy) cancel(); }}>
      <form className="wb-session-editor" aria-busy={busy || undefined} onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        const issue = missionDraftIssue(title, tasks);
        if (issue) {
          setError(text[issue]);
          return;
        }
        setBusy(true);
        setError("");
        try {
          await save({ title: title.trim(), tasks: tasks.map((task) => {
            const allowlist = task.role === "executor" ? [...new Set((commands[task.key] ?? "").split("\n").map((line) => line.trim()).filter(Boolean))] : [];
            return allowlist.length ? { ...task, commandAllowlist: allowlist } : task;
          }) });
        } catch (failure) {
          setError(errorText(failure));
          setBusy(false);
        }
      }}>
        <h2>{text.newPlan}</h2>
        <label>{text.title}<input autoFocus required maxLength={120} value={title} onChange={(event) => setTitle(event.currentTarget.value)} /></label>
        <p className="wb-empty">{text.checkoutHelp}</p>
        {tasks.map((task) => {
          const configured = task.model;
          const id = configured ? modelKey(configured.provider, configured.modelId) : "";
          const levels = configured ? missionThinkingLevels(configured, models, currentModel, allowedLevels) : [];
          return (
            <fieldset className="wb-mission-task-draft" key={task.key} data-task-key={task.key}>
              <legend>{task.title.trim() || text.task}</legend>
              <div className="wb-mission-form-row">
                <label>{text.taskTitle}
                  <input required maxLength={120} value={task.title} onChange={(event) => change(task.key, { title: event.currentTarget.value })} />
                </label>
                <label>{text.role}<select value={task.role} onChange={(event) => change(task.key, { role: event.currentTarget.value as MissionRole })}>
                  {ROLES.map((role) => <option key={role} value={role}>{text[role]}</option>)}
                </select></label>
                {tasks.length > 1 ? <WorkbenchIconButton label={text.remove} onClick={() => remove(task.key)}>
                  <Trash2 size={15} />
                </WorkbenchIconButton> : null}
              </div>
              <label>{text.instructions}<textarea required rows={3} maxLength={32_000} value={task.text}
                onChange={(event) => change(task.key, { text: event.currentTarget.value })} /></label>
              {task.role === "executor" ? <label>{text.commands}<textarea rows={2} spellCheck={false} value={commands[task.key] ?? ""}
                aria-describedby={`wb-mission-commands-${task.key}`}
                onChange={(event) => { const value = event.currentTarget.value; setCommands((current) => ({ ...current, [task.key]: value })); }} />
                <small id={`wb-mission-commands-${task.key}`}>{text.commandsHelp}</small></label> : null}
              <div className="wb-mission-form-row">
                <label>{text.checkout}<input required maxLength={128} value={task.workspaceKey}
                  onChange={(event) => change(task.key, { workspaceKey: event.currentTarget.value })} /></label>
                <label>{text.model}<select value={id} onChange={(event) => {
                  const selection = models.find((item) => modelKey(item.provider, item.id) === event.currentTarget.value);
                  const selectedLevel = selection?.provider === currentModel?.provider && selection?.id === currentModel?.modelId
                    ? currentModel?.thinkingLevel : "off";
                  change(task.key, { model: selection ? { provider: selection.provider, modelId: selection.id, thinkingLevel: selectedLevel || "off" } : undefined });
                }}>
                  <option value="">{text.inherited}</option>
                  {models.map((model) => <option key={modelKey(model.provider, model.id)} value={modelKey(model.provider, model.id)}>{model.name} · {model.provider}</option>)}
                </select></label>
                {configured && levels.length > 1 ? <label>{text.thinking}<select value={configured.thinkingLevel}
                  onChange={(event) => change(task.key, { model: { ...configured, thinkingLevel: event.currentTarget.value } })}>
                  {levels.map((level) => <option key={level} value={level}>{level}</option>)}
                </select></label> : null}
              </div>
              {tasks.length > 1 ? <details className="wb-mission-dependencies">
                <summary>{text.dependencies}{task.dependsOn.length ? ` · ${task.dependsOn.length}` : ""}</summary>
                {tasks.filter((option) => option.key !== task.key).map((option) => (
                  <label className="wb-check" key={option.key}>
                    <input type="checkbox" checked={task.dependsOn.includes(option.key)} onChange={(event) => {
                      change(task.key, { dependsOn: event.currentTarget.checked
                        ? [...task.dependsOn, option.key] : task.dependsOn.filter((value) => value !== option.key) });
                    }} />{option.title.trim() || option.key}
                  </label>
                ))}
              </details> : null}
            </fieldset>
          );
        })}
        <button type="button" className="wb-btn wb-usage-link" disabled={busy || tasks.length >= 50}
          onClick={() => { const task = newTask(nextKey.current++); setTasks((current) => [...current, task]); }}>
          <Plus size={15} />{text.add}
        </button>
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        <div className="wb-modal-actions">
          <button className="wb-btn" type="button" onClick={cancel} disabled={busy}>{text.close}</button>
          <button className="wb-btn wb-btn--primary" type="submit" disabled={busy}>{text.create}</button>
        </div>
      </form>
    </WorkbenchDialog>
  );
}

export function WorkbenchMissions({ cwd, locale, models, currentModel, allowedLevels, onOpenTask }: {
  cwd: string;
  locale: Locale;
  models: ModelInfo[];
  currentModel?: MissionModel;
  allowedLevels: string[];
  onOpenTask: (id: string) => Promise<void>;
}) {
  const text = missionText(locale);
  const [plans, setPlans] = useState<WorkbenchMission[]>([]);
  const [selected, setSelectedState] = useState(() => recallMissionView(cwd).plan ?? "");
  const [draftOpen, setDraftOpen] = useState(false);
  const [artifacts, setArtifacts] = useState<{ taskId: string; title: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const loadSequence = useRef(0);
  const plan = plans.find((item) => item.id === selected) ?? plans[0];
  const setSelected = useCallback((id: string) => {
    setSelectedState(id);
    rememberMissionView(cwd, { plan: id });
  }, [cwd]);
  const refresh = useCallback(async () => {
    const seq = ++loadSequence.current;
    const list = await window.beichen.listWorkbenchMissions?.();
    if (loadSequence.current !== seq) return;
    setPlans(list ?? []);
    setLoaded(true);
    setRevision((value) => value + 1);
  }, []);

  useEffect(() => {
    setSelectedState(recallMissionView(cwd).plan ?? "");
    setPlans([]);
    setLoaded(false);
    setDraftOpen(false);
    setArtifacts(null);
  }, [cwd]);

  useEffect(() => {
    let timer: ReturnType<typeof window.setTimeout>;
    const load = () => { void refresh().then(() => setError(""), (failure) => setError(errorText(failure))); };
    const remove = window.beichen.onWorkbenchTasks?.(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 70);
    });
    load();
    return () => {
      loadSequence.current += 1;
      window.clearTimeout(timer);
      remove?.();
    };
  }, [cwd, refresh]);

  const action = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try { await work(); await refresh(); }
    catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  };
  // The page header owns New mission and Refresh; they arrive as window events.
  useEffect(() => {
    const create = () => { if (window.beichen.createWorkbenchMission) setDraftOpen(true); };
    const reload = () => { void action(refresh); };
    window.addEventListener(NEW_MISSION_EVENT, create);
    window.addEventListener(REFRESH_MISSIONS_EVENT, reload);
    return () => { window.removeEventListener(NEW_MISSION_EVENT, create); window.removeEventListener(REFRESH_MISSIONS_EVENT, reload); };
  });
  const progress = plan ? missionPlanProgress(plan.tasks) : undefined;
  const now = useMissionClock(Boolean(plan?.tasks.some(({ task }) => task && LIVE.has(task.state))));
  return (
    <section className="wb-project-missions" aria-label={text.plans} aria-busy={busy || undefined}>
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {notice ? <p className="wb-empty" role="status">{notice}</p> : null}
      {plan ? (
        <>
          <div className="wb-mission-plan-picker">
            <select aria-label={text.selectPlan} value={plan.id} onChange={(event) => setSelected(event.currentTarget.value)}>
              {plans.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
            <span>{text[plan.state]} · {plan.tasks.length} {text.tasks}</span>
            <div className="wb-review-actions">
              {plan.state === "draft" && window.beichen.startWorkbenchMission ? (
                <button className="wb-btn" type="button" disabled={busy} onClick={() => void action(async () => window.beichen.startWorkbenchMission?.(plan.id))}>{text.start}</button>
              ) : null}
              {plan.state !== "cancelled" && (plan.state !== "active" || plan.tasks.some(({ task }) => task && canCancelMissionTask(task))) &&
                window.beichen.cancelWorkbenchMission ? (
                <button className="wb-btn" type="button" disabled={busy} onClick={() => void action(async () => window.beichen.cancelWorkbenchMission?.(plan.id))}>{text.cancel}</button>
              ) : null}
            </div>
          </div>
          {progress && plan.state !== "draft" ? <div className="wb-mission-plan-progress" data-completed={progress.completed}
            data-failed={progress.failed} data-active={progress.active}>
            <progress aria-label={`${text.progress} · ${plan.title}`} value={progress.completed} max={progress.total} />
            <span>{progress.completed}/{progress.total} {text.done}{progress.failed ? ` · ${progress.failed} ${text.failed}` : ""}</span>
          </div> : null}
          <ol className="wb-mission-plan-tasks">
            {plan.tasks.map((row) => {
              const observed = row.task;
              const assigned = observed?.run?.model ?? row.model;
              return (
                <li key={row.key} data-state={observed?.state} data-task-key={row.key}>
                  <div>
                    <strong>{row.title}</strong>
                    <span className="wb-mission-role" data-role={row.role}>{text[row.role]}</span>
                    {assigned ? <span className="wb-mission-assigned" title={`${assigned.provider}/${assigned.modelId}`}>
                      {assigned.modelId}<em>{assigned.thinkingLevel}</em></span> : <span>{text.inherited}</span>}
                    <code title={observed?.cwd}><GitBranch size={13} aria-hidden="true" />{row.workspaceKey}</code>
                    {row.dependsOn.length ? <span>{text.dependencies} {row.dependsOn.map((id) => plan.tasks.find((task) => task.key === id)?.title || id).join(", ")}</span> : null}
                  </div>
                  {observed ? <div className="wb-mission-observed">
                    <span className="wb-mission-observed-state">{text[observed.state]}</span>
                    <MissionTelemetry run={observed.run} state={observed.state} activeTool={observed.activeTool} assignment={false}
                      startedAt={observed.startedAt} finishedAt={observed.finishedAt} now={now} locale={locale} />
                    {observed.reason ? <span className="wb-mission-reason">{observed.reason}</span> : null}
                    {observed.state === "queued" && observed.wait ? <span className="wb-mission-wait" data-wait={observed.wait.kind}>{missionWaitText(text, observed.wait)}</span> : null}
                    {observed.state === "awaiting_input" ? <MissionAnswerButton taskId={observed.id} locale={locale} /> : null}
                    {observed.sessionId && window.beichen.missionControl ? (
                      <WorkbenchIconButton label={`${text.openArtifacts} · ${row.title}`}
                        onClick={() => setArtifacts({ taskId: observed.id, title: row.title })}><FileText size={14} /></WorkbenchIconButton>
                    ) : null}
                    {canOpenMissionTask(observed) && window.beichen.openWorkbenchTask ? (
                      <WorkbenchIconButton label={text.openTask} onClick={() => void action(() => onOpenTask(observed.id))}><ExternalLink size={14} /></WorkbenchIconButton>
                    ) : null}
                    {canCancelMissionTask(observed) && window.beichen.cancelWorkbenchMissionTask ? (
                      <button className="wb-btn" type="button" disabled={busy} onClick={() => void action(async () => window.beichen.cancelWorkbenchMissionTask?.(observed.id))}>{text.stopTask}</button>
                    ) : null}
                  </div> : null}
                  {observed?.state === "running" ? <MissionLiveOutput taskId={observed.id} title={row.title} locale={locale} /> : null}
                  {observed ? <MissionTaskResultView result={observed.result} state={observed.state} locale={locale} /> : null}
                </li>
              );
            })}
          </ol>
          {plan.state !== "draft" && window.beichen.missionControl ? <MissionRunLog missionId={plan.id} locale={locale} revision={revision} /> : null}
        </>
      ) : !error ? <p className="wb-empty" role="status">{loaded ? text.none : text.loading}</p> : null}
      {draftOpen ? <MissionDraftForm text={text} models={models} currentModel={currentModel} allowedLevels={allowedLevels}
        cancel={() => setDraftOpen(false)} save={async (input) => {
          const created = await window.beichen.createWorkbenchMission?.(input);
          if (!created) throw new Error(text.fields);
          setPlans((current) => [created, ...current.filter((item) => item.id !== created.id)]);
          setSelected(created.id);
          setDraftOpen(false);
          setNotice(text.draftSaved);
        }} /> : null}
      {artifacts ? <MissionArtifactsDialog taskId={artifacts.taskId} title={artifacts.title} locale={locale}
        close={() => setArtifacts(null)} /> : null}
    </section>
  );
}
