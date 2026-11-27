import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, GitBranch, Plus, RefreshCw, Trash2 } from "lucide-react";
import { WorkbenchDialog, WorkbenchIconButton } from "./WorkbenchControls";
import { missionText, type MissionText } from "./missionCopy";
import { canCancelMissionTask, canOpenMissionTask, missionDraftIssue } from "./missionState";
import type { MissionApproval, MissionApprovalReply, MissionModel, MissionRole, MissionTaskDraft, WorkbenchMission } from "./missionTypes";
import type { Locale, ModelInfo } from "./types";

const ROLES: MissionRole[] = ["planner", "executor", "reviewer"];
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nextKey = useRef(2);
  const change = (key: string, patch: Partial<MissionTaskDraft>) =>
    setTasks((current) => current.map((task) => task.key === key ? { ...task, ...patch } : task));
  const remove = (key: string) => setTasks((current) => current.filter((task) => task.key !== key)
    .map((task) => ({ ...task, dependsOn: task.dependsOn.filter((parent) => parent !== key) })));
  return (
    <WorkbenchDialog label={text.newPlan} className="wb-mission-draft" close={() => { if (!busy) cancel(); }}>
      <form className="wb-session-editor" onSubmit={async (event) => {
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
          await save({ title: title.trim(), tasks });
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
          const usesCurrent = configured && currentModel?.provider === configured.provider && currentModel.modelId === configured.modelId;
          const levels = usesCurrent ? [...new Set(["off", ...allowedLevels])] : ["off"];
          return (
            <fieldset className="wb-mission-task-draft" key={task.key}>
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
                  {levels.map((level) => <option key={level}>{level}</option>)}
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
        <button type="button" className="wb-usage-link" disabled={busy || tasks.length >= 50}
          onClick={() => { const task = newTask(nextKey.current++); setTasks((current) => [...current, task]); }}>
          <Plus size={15} />{text.add}
        </button>
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        <div className="wb-modal-actions">
          <button type="button" onClick={cancel} disabled={busy}>{text.close}</button>
          <button type="submit" disabled={busy}>{text.create}</button>
        </div>
      </form>
    </WorkbenchDialog>
  );
}

function MissionApprovalDialog({ approval, text, close, send }: {
  approval: MissionApproval;
  text: MissionText;
  close: () => void;
  send: (reply: MissionApprovalReply) => Promise<void>;
}) {
  const [value, setValue] = useState(approval.method === "select" ? approval.options?.[0] ?? "" : approval.prefill ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const submit = async (reply: Omit<MissionApprovalReply, "taskId" | "requestId">) => {
    if (pending || approval.state !== "pending") return;
    setPending(true);
    try {
      await send({ ...reply, taskId: approval.taskId, requestId: approval.id });
    } catch (failure) {
      setError(errorText(failure));
      setPending(false);
    }
  };
  return (
    <WorkbenchDialog label={approval.title} close={() => { if (!pending) close(); }}>
      <form className="wb-session-editor" onSubmit={(event) => {
        event.preventDefault();
        void submit(approval.method === "confirm" ? { confirmed: true } : { value });
      }}>
        <h2>{approval.title}</h2>
        {approval.message ? <p className="wb-mission-request-text">{approval.message}</p> : null}
        {approval.method === "input" ? <label>{text.response}<input autoFocus value={value}
          onChange={(event) => setValue(event.currentTarget.value)} /></label> : null}
        {approval.method === "editor" ? <label>{text.response}<textarea autoFocus rows={6} value={value}
          onChange={(event) => setValue(event.currentTarget.value)} /></label> : null}
        {approval.method === "select" ? <label>{text.response}<select value={value}
          onChange={(event) => setValue(event.currentTarget.value)}>
          {approval.options?.map((option, index) => <option key={index}>{option}</option>)}
        </select></label> : null}
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        <div className="wb-modal-actions">
          <button type="button" disabled={pending} onClick={close}>{text.close}</button>
          <button type="button" disabled={pending || approval.state !== "pending"} onClick={() => void submit(
            approval.method === "confirm" ? { confirmed: false } : { cancelled: true },
          )}>{approval.method === "confirm" ? text.deny : text.dismissRequest}</button>
          <button type="submit" disabled={pending || approval.state !== "pending" || (approval.method === "select" && !value)}>
            {approval.method === "confirm" ? text.approve : text.submit}
          </button>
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
  const [selected, setSelected] = useState("");
  const [approvalSnapshot, setApprovalSnapshot] = useState<{ planId?: string; items: MissionApproval[] }>({ items: [] });
  const [draftOpen, setDraftOpen] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<MissionApproval | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const loadSequence = useRef(0);
  const plan = plans.find((item) => item.id === selected) ?? plans[0];
  const planId = plan?.id;
  const approvals = approvalSnapshot.planId === planId ? approvalSnapshot.items : [];
  const refresh = useCallback(async () => {
    const seq = ++loadSequence.current;
    const [list, requests] = await Promise.all([
      window.beichen.listWorkbenchMissions?.(),
      planId ? window.beichen.listWorkbenchMissionApprovals?.(planId) : undefined,
    ]);
    if (loadSequence.current !== seq) return;
    setPlans(list ?? []);
    setApprovalSnapshot({ planId, items: requests ?? [] });
  }, [planId]);

  useEffect(() => {
    setSelected("");
    setApprovalSnapshot({ items: [] });
    setPlans([]);
    setDraftOpen(false);
    setPendingApproval(null);
  }, [cwd]);

  useEffect(() => {
    let timer: ReturnType<typeof window.setTimeout>;
    const load = () => { void refresh().catch((failure) => setError(errorText(failure))); };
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
  const activeRequests = approvals.filter((item) => item.state === "pending" || item.state === "sending");
  const liveApproval = pendingApproval && approvals.find((item) => item.id === pendingApproval.id && item.taskId === pendingApproval.taskId);
  return (
    <section className="wb-project-missions" aria-label={text.plans}>
      <div className="wb-review-toolbar">
        <strong>{text.plans}</strong>
        <WorkbenchIconButton label={text.refresh} onClick={() => void action(refresh)}><RefreshCw size={14} /></WorkbenchIconButton>
        {window.beichen.createWorkbenchMission ? (
          <button type="button" onClick={() => setDraftOpen(true)}>{text.newPlan}</button>
        ) : null}
      </div>
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {notice ? <p className="wb-empty" role="status">{notice}</p> : null}
      {plan ? (
        <>
          <div className="wb-mission-plan-picker">
            <select aria-label={text.selectPlan} value={plan.id}
              onChange={(event) => { setApprovalSnapshot({ items: [] }); setPendingApproval(null); setSelected(event.currentTarget.value); }}>
              {plans.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
            <span>{text[plan.state]} · {plan.tasks.length} {text.tasks}</span>
            <div className="wb-review-actions">
              {plan.state === "draft" && window.beichen.startWorkbenchMission ? (
                <button type="button" disabled={busy} onClick={() => void action(async () => window.beichen.startWorkbenchMission?.(plan.id))}>{text.start}</button>
              ) : null}
              {plan.state !== "cancelled" && (plan.state !== "active" || plan.tasks.some(({ task }) => task && canCancelMissionTask(task))) &&
                window.beichen.cancelWorkbenchMission ? (
                <button type="button" disabled={busy} onClick={() => void action(async () => window.beichen.cancelWorkbenchMission?.(plan.id))}>{text.cancel}</button>
              ) : null}
            </div>
          </div>
          {activeRequests.length ? <div className="wb-mission-approval-inbox">
            <h2>{text.waitingInputs}</h2>
            {activeRequests.map((request) => (
              <button type="button" key={`${request.taskId}-${request.id}`}
                disabled={request.state !== "pending" || !window.beichen.replyWorkbenchMissionApproval}
                onClick={() => setPendingApproval(request)}>
                <strong>{request.title}</strong><span>{plan.tasks.find(({ task }) => task?.id === request.taskId)?.title}</span>
                <span>{text.reviewApproval}</span>
              </button>
            ))}
          </div> : null}
          <ol className="wb-mission-plan-tasks">
            {plan.tasks.map((row) => (
              <li key={row.key} data-state={row.task?.state}>
                <div>
                  <strong>{row.title}</strong>
                  <span>{text[row.role]}{row.model ? ` · ${row.model.provider}/${row.model.modelId}` : ""}</span>
                  <code title={row.task?.cwd}><GitBranch size={13} />{row.workspaceKey}</code>
                  {row.dependsOn.length ? <span>{text.dependencies} {row.dependsOn.map((id) => plan.tasks.find((task) => task.key === id)?.title || id).join(", ")}</span> : null}
                </div>
                {row.task ? <div className="wb-mission-observed">
                  <span>{text[row.task.state]}{row.task.activeTool ? ` · ${row.task.activeTool}` : ""}</span>
                  {row.task.reason ? <span>{row.task.reason}</span> : null}
                  {canOpenMissionTask(row.task) && window.beichen.openWorkbenchTask ? (
                    <WorkbenchIconButton label={text.openTask} onClick={() => void action(() => onOpenTask(row.task!.id))}><ExternalLink size={14} /></WorkbenchIconButton>
                  ) : null}
                  {canCancelMissionTask(row.task) && window.beichen.cancelWorkbenchMissionTask ? (
                    <button type="button" disabled={busy} onClick={() => void action(async () => window.beichen.cancelWorkbenchMissionTask?.(row.task!.id))}>{text.stopTask}</button>
                  ) : null}
                </div> : null}
              </li>
            ))}
          </ol>
        </>
      ) : !error ? <p className="wb-empty">{text.none}</p> : null}
      {draftOpen ? <MissionDraftForm text={text} models={models} currentModel={currentModel} allowedLevels={allowedLevels}
        cancel={() => setDraftOpen(false)} save={async (input) => {
          const created = await window.beichen.createWorkbenchMission?.(input);
          if (!created) throw new Error(text.fields);
          setPlans((current) => [created, ...current.filter((item) => item.id !== created.id)]);
          setSelected(created.id);
          setDraftOpen(false);
        }} /> : null}
      {liveApproval && window.beichen.replyWorkbenchMissionApproval ? (
        <MissionApprovalDialog approval={liveApproval} text={text} close={() => setPendingApproval(null)} send={async (reply) => {
          const result = await window.beichen.replyWorkbenchMissionApproval?.(reply);
          if (result?.submitted !== true) throw new Error(text.waiting);
          setPendingApproval(null);
          setNotice(text.responseSent);
          await refresh();
        }} />
      ) : null}
    </section>
  );
}
