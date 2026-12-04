import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink, FileDiff, FileText, Plus, Radar, Sparkles, Trash2, X } from "lucide-react";
import { WorkbenchDialog } from "./WorkbenchControls";
import { MenuSelect } from "./design/MenuSelect";
import { missionText, type MissionText } from "./missionCopy";
import {
  canCancelMissionTask, canOpenMissionTask, missionDraftIssue, NEW_MISSION_EVENT, REFRESH_MISSIONS_EVENT, missionPlanProgress, missionThinkingLevels,
  recallMissionView, rememberMissionView,
} from "./missionState";
import { missionLevelText, missionReasonText, missionUsageText } from "./missionRowText";
import { useDialogAutofocus, MissionAnswerButton, MissionArtifactsDialog, MissionRunLog, MissionTaskDiffDialog, useMissionClock, isMissionFilter, inMissionFilter, MISSIONS_EMPTY_EVENT, MissionFilters, MissionRow, type MissionFilter, type MissionRowAction } from "./MissionDeck";
import { formatMissionTokens } from "./missionState";
import { MissionTaskResultView } from "./MissionTaskResult";
import { MissionLiveOutput } from "./MissionLiveOutput";
import { MissionDagView } from "./MissionDagView";
import { buildSwarmDraftFromGoal } from "./agents/agentMentionCommand";
import type { MissionModel, MissionRole, MissionTaskDraft, WorkbenchMission } from "./missionTypes";
import type { Locale, ModelInfo } from "./types";

const ROLES: MissionRole[] = ["planner", "executor", "reviewer"];
const LIVE = new Set(["starting", "running", "awaiting_input", "cancelling"]);
const errorText = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : String(error);
const modelKey = (provider: string, id: string) => JSON.stringify([provider, id]);
const fill = (template: string, values: Record<string, string | number>) => template.replace(/\{(\w+)\}/g, (match, key: string) => key in values ? String(values[key]) : match);
const newTask = (index: number): MissionTaskDraft => ({
  key: `task-${index}`, title: "", text: "", role: "executor", dependsOn: [], workspaceKey: "main",
});

function roleForProfile(profile: AgentProfile): MissionRole {
  const ceiling = profile.permissionCeiling ?? "manual";
  if (ceiling === "plan") return "planner";
  const tools = profile.allowedTools;
  const canWrite = !Array.isArray(tools) || tools.includes("apply_patch");
  return (ceiling === "accept-edits" || ceiling === "auto") && canWrite ? "executor" : "reviewer";
}

function MissionDraftForm({ text, locale, models, currentModel, allowedLevels, cancel, save }: {
  text: MissionText;
  locale: Locale;
  models: ModelInfo[];
  currentModel?: MissionModel;
  allowedLevels: string[];
  cancel: () => void;
  save: (input: { title: string; tasks: MissionTaskDraft[] }) => Promise<void>;
}) {
  useDialogAutofocus();
  const [title, setTitle] = useState("");
  const [tasks, setTasks] = useState<MissionTaskDraft[]>(() => [newTask(1)]);
  const [profiles, setProfiles] = useState<AgentProfile[]>([]);
  const [swarmGoal, setSwarmGoal] = useState("");
  const [swarmAgentIds, setSwarmAgentIds] = useState<string[]>([]);
  // Executor command prefixes, edited as text and saved as a list.
  const [commands, setCommands] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nextKey = useRef(2);
  useEffect(() => {
    const api = window.beichen.agentStudio;
    if (!api) return;
    let active = true;
    void api.list().then((list) => {
      if (!active || !Array.isArray(list)) return;
      setProfiles(list);
      setSwarmAgentIds((prev) => prev.length ? prev : list.slice(0, 3).map((item) => item.id));
    }, () => undefined);
    return () => { active = false; };
  }, []);
  const change = (key: string, patch: Partial<MissionTaskDraft>) =>
    setTasks((current) => current.map((task) => task.key === key ? { ...task, ...patch } : task));
  const remove = (key: string) => setTasks((current) => current.filter((task) => task.key !== key)
    .map((task) => ({ ...task, dependsOn: task.dependsOn.filter((parent) => parent !== key) })));
  const roleHint: Record<MissionRole, string> = { planner: text.plannerHint, executor: text.executorHint, reviewer: text.reviewerHint };
  const roleOptions = [
    ...ROLES.map((role) => ({ value: role, label: text[role], detail: roleHint[role] })),
    ...profiles.map((profile) => ({
      value: `agent:${profile.id}`,
      label: `${locale === "zh" && profile.nameZh ? profile.nameZh : profile.name} (@agent:${profile.id})`,
      detail: locale === "zh" && profile.descriptionZh ? profile.descriptionZh : profile.description,
    })),
  ];
  return (
    <WorkbenchDialog label={text.newMissionTitle} className="wb-mission-draft" close={() => { if (!busy) cancel(); }}>
      <form className="wb-form" aria-busy={busy || undefined} onSubmit={async (event) => {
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
        <header className="wb-form-header">
          <h2>{text.newMissionTitle}</h2>
          <button type="button" className="wb-icon-btn" aria-label={text.close} title={text.close} disabled={busy} onClick={cancel}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="wb-form-body">
          {profiles.length > 0 ? (
            <details className="wb-disclosure wb-swarm-compose">
              <summary><Sparkles size={13} aria-hidden="true" />{text.swarmComposeTitle}</summary>
              <div className="wb-swarm-compose-body">
                <input
                  className="wb-input"
                  data-field="swarm-goal"
                  value={swarmGoal}
                  placeholder={text.swarmGoalPlaceholder}
                  onChange={(event) => setSwarmGoal(event.currentTarget.value)}
                />
                <div className="wb-swarm-persona-picks">
                  {profiles.map((profile) => {
                    const picked = swarmAgentIds.includes(profile.id);
                    const label = locale === "zh" && profile.nameZh ? profile.nameZh : profile.name;
                    return (
                      <label key={profile.id} className="wb-check-row">
                        <input
                          type="checkbox"
                          checked={picked}
                          onChange={(event) => {
                            const checked = event.currentTarget.checked;
                            setSwarmAgentIds((current) => checked
                              ? [...new Set([...current, profile.id])]
                              : current.filter((item) => item !== profile.id));
                          }}
                        />
                        <span>{label}</span>
                      </label>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="wb-btn"
                  data-action="generate-swarm"
                  disabled={!swarmGoal.trim()}
                  onClick={() => {
                    const generated = buildSwarmDraftFromGoal(swarmGoal, profiles, locale, swarmAgentIds);
                    setTitle(generated.title);
                    setTasks(generated.tasks);
                    nextKey.current = generated.tasks.length + 1;
                    setError("");
                  }}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  {text.swarmGenerate}
                </button>
              </div>
            </details>
          ) : null}
          <label className="wb-field">{text.missionName}
            <input className="wb-input" data-field="mission-title" data-autofocus required maxLength={120} placeholder={text.missionNameHint} value={title}
              onChange={(event) => setTitle(event.currentTarget.value)} />
          </label>
          {tasks.map((task, index) => {
            const configured = task.model;
            const id = configured ? modelKey(configured.provider, configured.modelId) : "";
            const levels = configured ? missionThinkingLevels(configured, models, currentModel, allowedLevels) : [];
            const roleValue = task.agentId ? `agent:${task.agentId}` : task.role;
            return (
              <fieldset className="wb-card wb-mission-task-draft" key={task.key} data-task-key={task.key}>
                <legend>{task.title.trim() || fill(text.taskHeading, { n: index + 1 })}</legend>
                <div className="wb-form-row">
                  <label className="wb-field">{text.taskTitle}
                    <input className="wb-input" data-field="title" required maxLength={120} value={task.title} onChange={(event) => change(task.key, { title: event.currentTarget.value })} />
                  </label>
                  <div className="wb-field wb-mission-role-field">
                    <span>{text.persona}</span>
                    <MenuSelect label={text.role} field="role" value={roleValue} onChange={(value) => {
                      if (value.startsWith("agent:")) {
                        const agentId = value.slice("agent:".length);
                        const profile = profiles.find((item) => item.id === agentId);
                        if (profile) {
                          change(task.key, {
                            role: roleForProfile(profile),
                            agentId: profile.id,
                            agentName: profile.name,
                            agentNameZh: profile.nameZh,
                            ...(profile.model?.provider && profile.model?.modelId
                              ? { model: { provider: profile.model.provider, modelId: profile.model.modelId, thinkingLevel: profile.model.thinkingLevel ?? "off" } }
                              : {}),
                          });
                        }
                      } else {
                        change(task.key, { role: value as MissionRole, agentId: undefined, agentName: undefined, agentNameZh: undefined });
                      }
                    }} options={roleOptions} />
                  </div>
                  {tasks.length > 1 ? <button type="button" className="wb-icon-btn" aria-label={text.remove} title={text.remove}
                    onClick={() => remove(task.key)}><Trash2 size={16} aria-hidden="true" /></button> : null}
                </div>
                <label className="wb-field">{text.instructions}
                  <textarea className="wb-textarea" data-field="text" required maxLength={32_000} value={task.text}
                    onChange={(event) => change(task.key, { text: event.currentTarget.value })} />
                </label>
                <div className="wb-form-row">
                  <div className="wb-field">
                    <span>{text.model}</span>
                    <MenuSelect label={text.model} field="model" value={id} onChange={(value) => {
                      const selection = models.find((item) => modelKey(item.provider, item.id) === value);
                      const selectedLevel = selection?.provider === currentModel?.provider && selection?.id === currentModel?.modelId
                        ? currentModel?.thinkingLevel : "off";
                      change(task.key, { model: selection ? { provider: selection.provider, modelId: selection.id, thinkingLevel: selectedLevel || "off" } : undefined });
                    }} options={[{ value: "", label: text.inherited },
                      ...models.map((model) => ({ value: modelKey(model.provider, model.id), label: model.name }))]} />
                  </div>
                  {configured && levels.length > 1 ? <div className="wb-field">
                    <span>{text.thinking}</span>
                    <MenuSelect label={text.thinking} field="thinking" value={configured.thinkingLevel}
                      onChange={(value) => change(task.key, { model: { ...configured, thinkingLevel: value } })}
                      options={levels.map((level) => ({ value: level, label: missionLevelText(text, level) }))} />
                  </div> : null}
                </div>
                <details className="wb-disclosure wb-mission-advanced">
                  <summary>{text.advanced}</summary>
                  <div className="wb-mission-advanced-body">
                    {task.role === "executor" ? <label className="wb-field">{text.commands}
                      <textarea className="wb-textarea" data-field="commands" spellCheck={false} value={commands[task.key] ?? ""}
                        aria-describedby={`wb-mission-commands-${task.key}`}
                        onChange={(event) => { const value = event.currentTarget.value; setCommands((current) => ({ ...current, [task.key]: value })); }} />
                      <small id={`wb-mission-commands-${task.key}`}>{text.commandsHelp}</small></label> : null}
                    <label className="wb-field">{text.checkout}
                      <input className="wb-input" data-field="checkout" required maxLength={128} value={task.workspaceKey}
                        onChange={(event) => change(task.key, { workspaceKey: event.currentTarget.value })} />
                      <small>{text.checkoutHelp}</small>
                    </label>
                    {tasks.length > 1 ? <fieldset className="wb-mission-dependencies">
                      <legend>{text.dependencies}{task.dependsOn.length ? ` · ${task.dependsOn.length}` : ""}</legend>
                      {tasks.filter((option) => option.key !== task.key).map((option) => (
                        <label className="wb-check-row" key={option.key}>
                          <input type="checkbox" checked={task.dependsOn.includes(option.key)} onChange={(event) => {
                            change(task.key, { dependsOn: event.currentTarget.checked
                              ? [...task.dependsOn, option.key] : task.dependsOn.filter((value) => value !== option.key) });
                          }} />{option.title.trim() || fill(text.taskHeading, { n: tasks.findIndex((item) => item.key === option.key) + 1 })}
                        </label>
                      ))}
                    </fieldset> : null}
                  </div>
                </details>
              </fieldset>
            );
          })}
          <button type="button" className="wb-btn wb-btn--ghost wb-mission-add" disabled={busy || tasks.length >= 50}
            onClick={() => { const task = newTask(nextKey.current++); setTasks((current) => [...current, task]); }}>
            <Plus size={16} aria-hidden="true" />{text.addTask}
          </button>
          {error ? <p className="wb-error" role="alert">{error}</p> : null}
        </div>
        <footer className="wb-form-footer">
          <button className="wb-btn" type="button" onClick={cancel} disabled={busy}>{text.cancelDialog}</button>
          <button className="wb-btn wb-btn--primary" type="submit" disabled={busy}>{text.create}</button>
        </footer>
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
  const [filter, setFilterState] = useState<MissionFilter>(() => { const saved = recallMissionView(cwd).filter; return isMissionFilter(saved) ? saved : "all"; });
  const [draftOpen, setDraftOpen] = useState(false);
  const [artifacts, setArtifacts] = useState<{ taskId: string; title: string } | null>(null);
  const [diffTask, setDiffTask] = useState<{ taskId: string; title: string } | null>(null);
  const [dagExpanded, setDagExpanded] = useState(true);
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
  const setFilter = (next: MissionFilter) => { setFilterState(next); rememberMissionView(cwd, { filter: next }); };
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
    const saved = recallMissionView(cwd).filter;
    setFilterState(isMissionFilter(saved) ? saved : "all");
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
  const creatable = Boolean(window.beichen.createWorkbenchMission);
  // The page header owns New mission and Refresh; they arrive as window events.
  useEffect(() => {
    const create = () => { if (creatable) setDraftOpen(true); };
    const reload = () => { void action(refresh); };
    window.addEventListener(NEW_MISSION_EVENT, create);
    window.addEventListener(REFRESH_MISSIONS_EVENT, reload);
    return () => { window.removeEventListener(NEW_MISSION_EVENT, create); window.removeEventListener(REFRESH_MISSIONS_EVENT, reload); };
  });
  const empty = loaded && !plan && !error;
  // With no mission yet the empty state carries the one primary action, so the page header gives its own up.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(MISSIONS_EMPTY_EVENT, { detail: empty }));
    return () => { window.dispatchEvent(new CustomEvent(MISSIONS_EMPTY_EVENT, { detail: false })); };
  }, [empty]);
  const progress = plan ? missionPlanProgress(plan.tasks) : undefined;
  const now = useMissionClock(Boolean(plan?.tasks.some(({ task }) => task && LIVE.has(task.state))));
  const rowState = (row: WorkbenchMission["tasks"][number]) => row.task?.state ?? "draft";
  const visibleRows = plan ? plan.tasks.filter((row) => inMissionFilter(rowState(row), filter)) : [];
  const titles = plan ? Object.fromEntries(plan.tasks.map((row) => [row.key, row.title])) : {};
  return (
    <section className="wb-project-missions" aria-label={text.plans} aria-busy={busy || undefined}>
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {notice ? <p className="wb-empty" role="status">{notice}</p> : null}
      {plan ? (
        <>
          <div className="wb-mission-plan-picker">
            <MenuSelect label={text.selectPlan} field="plan" value={plan.id} onChange={setSelected} className="wb-mission-plan-select"
              options={plans.map((item) => ({ value: item.id, label: item.title }))} />
            <span className="wb-mission-plan-meta">{[text[plan.state], plan.tasks.length === 1 ? text.oneTask : fill(text.taskCount, { n: plan.tasks.length })].join(" · ")}</span>
            <div className="wb-mission-plan-actions">
              {plan.state === "draft" && window.beichen.startWorkbenchMission ? (
                <button className="wb-btn" type="button" disabled={busy} onClick={() => void action(async () => window.beichen.startWorkbenchMission?.(plan.id))}>{text.start}</button>
              ) : null}
              {plan.state !== "cancelled" && (plan.state !== "active" || plan.tasks.some(({ task }) => task && canCancelMissionTask(task))) &&
                window.beichen.cancelWorkbenchMission ? (
                <button className="wb-btn wb-btn--ghost" type="button" disabled={busy} onClick={() => void action(async () => window.beichen.cancelWorkbenchMission?.(plan.id))}>{text.cancel}</button>
              ) : null}
            </div>
          </div>
          {progress && plan.state !== "draft" ? <div className="wb-mission-plan-progress" data-completed={progress.completed}
            data-failed={progress.failed} data-active={progress.active}>
            <progress aria-label={`${text.progress} · ${plan.title}`} value={progress.completed} max={progress.total} />
            <span>{progress.completed}/{progress.total} {text.done}{progress.failed ? ` · ${progress.failed}${locale === "zh" ? "" : " "}${text.notFinished}` : ""}</span>
            <button type="button" className="wb-btn wb-btn--ghost" onClick={() => setDagExpanded((value) => !value)}>
              {dagExpanded ? text.viewList : text.viewDag}
            </button>
          </div> : null}
          {dagExpanded ? <MissionDagView mission={plan} locale={locale} revision={revision} now={now} /> : null}
          {plan.state !== "draft" ? <MissionFilters text={text} value={filter} onChange={setFilter} states={plan.tasks.map(rowState)} /> : null}
          <ol className="wb-mission-plan-tasks wb-mission-rows">
            {visibleRows.map((row) => {
              const observed = row.task;
              const assigned = observed?.run?.model ?? row.model;
              const state = observed?.state ?? "draft";
              const actions: MissionRowAction[] = [];
              if (observed && window.beichen.missionControl?.taskDiff) {
                actions.push({ id: "diff", label: text.openDiff, icon: <FileDiff size={14} />, onSelect: () => setDiffTask({ taskId: observed.id, title: row.title }) });
              }
              if (observed?.sessionId && window.beichen.missionControl) {
                actions.push({ id: "documents", label: text.openArtifacts, icon: <FileText size={14} />, onSelect: () => setArtifacts({ taskId: observed.id, title: row.title }) });
              }
              if (observed && canOpenMissionTask(observed) && window.beichen.openWorkbenchTask) {
                actions.push({ id: "open", label: text.openTask, icon: <ExternalLink size={14} />, onSelect: () => void action(() => onOpenTask(observed.id)) });
              }
              if (observed && canCancelMissionTask(observed) && window.beichen.cancelWorkbenchMissionTask) {
                actions.push({ id: "cancel", label: text.stopTask, danger: true, disabled: busy, onSelect: () => void action(async () => window.beichen.cancelWorkbenchMissionTask?.(observed.id)) });
              }
              const tokens = observed?.run ? `${formatMissionTokens(observed.run.tokens.input + observed.run.tokens.output, locale)} ${text.tokens}` : "";
              const usage = missionUsageText(text, observed?.run, tokens);
              const reason = observed?.state === "failed" || observed?.state === "blocked" || observed?.state === "interrupted" ? missionReasonText(text, observed.reason) : "";
              const roleLabel = row.agentName
                ? `${locale === "zh" && row.agentNameZh ? row.agentNameZh : row.agentName} (@agent:${row.agentId})`
                : text[row.role];
              const details: Array<[string, ReactNode]> = [
                [text.role, roleLabel],
                [text.model, assigned ? `${assigned.modelId} · ${missionLevelText(text, assigned.thinkingLevel)}` : text.inherited],
                [text.worktree, row.workspaceKey],
              ];
              if (row.dependsOn.length) details.push([text.waitsFor, row.dependsOn.map((id) => titles[id] || id).join(", ")]);
              if (usage) details.push([text.usage, usage]);
              if (reason) details.push([text.why, reason]);
              return (
                <li key={row.key} className="wb-mission-task" data-state={observed?.state} data-mission-state={observed?.state} data-task-key={row.key} data-task-id={observed?.id}
                  data-tool-calls={observed?.run?.toolCalls ?? 0} data-turns={observed?.run?.turns ?? 0}>
                  <MissionRow text={text} locale={locale} state={state} title={row.title} now={now} startedAt={observed?.startedAt} finishedAt={observed?.finishedAt}
                    activeTool={observed?.activeTool} wait={observed?.wait} result={observed?.result} reason={observed?.reason} run={observed?.run}
                    answer={observed?.state === "awaiting_input" ? <MissionAnswerButton taskId={observed.id} locale={locale} /> : undefined}
                    actions={actions} details={details}
                    live={observed?.state === "running" ? <MissionLiveOutput taskId={observed.id} title={row.title} locale={locale} /> : undefined}
                    extra={observed ? <MissionTaskResultView result={observed.result} state={observed.state} locale={locale} /> : undefined} />
                </li>
              );
            })}
          </ol>
          {visibleRows.length === 0 ? <p className="wb-empty" role="status">{text.noMatches}</p> : null}
          {plan.state !== "draft" && window.beichen.missionControl ? <MissionRunLog missionId={plan.id} locale={locale} revision={revision} titles={titles} /> : null}
        </>
      ) : empty ? (
        <div className="wb-mission-empty" role="status">
          <Radar size={20} strokeWidth={1.5} aria-hidden="true" />
          <h2>{text.emptyTitle}</h2>
          <p>{text.emptyBody}</p>
          {creatable ? <button type="button" className="wb-btn wb-btn--primary wb-mission-new" onClick={() => setDraftOpen(true)}>
            <Plus size={16} aria-hidden="true" />{text.newPlan}</button> : null}
        </div>
      ) : !error ? <p className="wb-empty" role="status">{text.loading}</p> : null}
      {draftOpen ? <MissionDraftForm text={text} locale={locale} models={models} currentModel={currentModel} allowedLevels={allowedLevels}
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
      {diffTask ? <MissionTaskDiffDialog taskId={diffTask.taskId} title={diffTask.title} locale={locale}
        close={() => setDiffTask(null)} /> : null}
    </section>
  );
}
