import { useCallback, useEffect, useRef, useState } from "react";
import { FileCheck, GitBranch, Plus, RefreshCw } from "lucide-react";
import { WorkbenchIconButton } from "./WorkbenchControls";
import {
  WorkflowApprovalDialog, WorkflowArtifactDialog, WorkflowCreateDialog, WorkflowReviewDialog,
} from "./WorkbenchWorkflowDialogs";
import { workflowCopy, type WorkflowCopy } from "./workbenchWorkflowCopy";
import { workflowActions, workflowDecision } from "./workbenchWorkflowState";
import type { WorkflowDetails, WorkflowPanelActions } from "./workbenchWorkflowTypes";
import type { ArtifactMetadata } from "../electron/artifacts/contracts";
import type { Workflow, WorkflowCapabilities, WorkflowCommand, WorkflowModel } from "../electron/workflows/contracts";
import type { MissionApproval } from "./missionTypes";
import type { Locale, ModelInfo } from "./types";
import "./workbenchWorkflow.css";

export type { WorkflowPanelActions } from "./workbenchWorkflowTypes";

export interface WorkbenchWorkflowPanelProps {
  locale: Locale;
  projectRoot: string;
  models: ModelInfo[];
  currentModel?: WorkflowModel;
  allowedThinkingLevels?: string[];
  api: WorkflowPanelActions;
  intent?: WorkflowCommand & { requestId: string };
  /** Selects one workflow when another surface (for example Git publication) opens it. */
  focus?: { id: string; requestId: string };
  planArtifacts?: ArtifactMetadata<"plan">[];
}

type Dialog =
  | { kind: "create"; intent?: WorkflowCommand }
  | { kind: "review"; workflow: Workflow }
  | { kind: "adopt"; id: string; artifacts: ArtifactMetadata<"plan">[] }
  | { kind: "verify"; id: string; taskKey: string; artifacts: ArtifactMetadata<"verification">[] }
  | { kind: "approval"; id: string; approval: MissionApproval };

const UNAVAILABLE: WorkflowCapabilities = { plannerArtifacts: false, resume: false };

function issueText(copy: WorkflowCopy, error: unknown) {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const issue = raw.match(/workflow_[a-z_]+/g)?.reverse().find((key) => Object.hasOwn(copy.issues, key));
  return issue ? copy.issues[issue] : copy.networkFailure;
}

function statusIsLive(workflow: Workflow | undefined) {
  return Boolean(workflow && ["starting", "active", "awaiting_input", "cancelling"].includes(workflow.state));
}

export function WorkbenchWorkflowPanel(props: WorkbenchWorkflowPanelProps) {
  return <WorkflowProject key={props.projectRoot} {...props} />;
}

function WorkflowProject({ locale, projectRoot, api, models, currentModel, allowedThinkingLevels, intent, focus, planArtifacts = [] }: WorkbenchWorkflowPanelProps) {
  const copy = workflowCopy(locale);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [capabilities, setCapabilities] = useState(UNAVAILABLE);
  const [details, setDetails] = useState<WorkflowDetails>();
  const [approvals, setApprovals] = useState<MissionApproval[]>([]);
  const [dialog, setDialog] = useState<Dialog>();
  const [loaded, setLoaded] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState<string[]>([]);
  const selection = useRef("");
  const sequence = useRef(0);
  const seenIntent = useRef<string | undefined>(undefined);
  const seenFocus = useRef<string | undefined>(undefined);
  const locks = useRef(new Set<string>());
  const apiRef = useRef(api);
  apiRef.current = api;

  const refresh = useCallback(async () => {
    const cursor = ++sequence.current;
    const runtime = apiRef.current;
    try {
      const [list, available] = await Promise.all([runtime.list(), runtime.capabilities()]);
      if (cursor !== sequence.current) return;
      setWorkflows(list);
      setCapabilities(available);
      setLoaded(true);
      const picked = list.find((item) => item.id === selection.current) ?? list[0];
      if (!picked) { setDetails(undefined); setApprovals([]); return; }
      selection.current = picked.id;
      const next = await runtime.details({ id: picked.id });
      const requests = next.workflow.state === "awaiting_input" ? await runtime.approvals({ id: picked.id }) : [];
      if (cursor !== sequence.current || selection.current !== picked.id) return;
      setDetails(next);
      setApprovals(requests.filter(({ state }) => state === "pending"));
    } catch (failure) {
      if (cursor === sequence.current) setError(failure);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const remove = api.onChange?.(() => { void refresh(); });
    return () => { sequence.current++; remove?.(); };
  }, [api.onChange, refresh]);
  useEffect(() => {
    if (!statusIsLive(details?.workflow)) return;
    const timer = setInterval(() => { void refresh(); }, 1200);
    return () => clearInterval(timer);
  }, [details?.workflow.state, refresh]);
  useEffect(() => {
    if (!intent || seenIntent.current === intent.requestId) return;
    seenIntent.current = intent.requestId;
    setError(undefined);
    setDialog({ kind: "create", intent });
  }, [intent]);
  useEffect(() => {
    if (!focus || seenFocus.current === focus.requestId) return;
    seenFocus.current = focus.requestId;
    select(focus.id);
  }, [focus]);

  async function run<T>(type: string, operation: () => Promise<T>, after?: (result: T) => void) {
    if (locks.current.has(type)) return;
    locks.current.add(type);
    setBusy([...locks.current]);
    setError(undefined);
    try {
      const result = await operation();
      after?.(result);
      await refresh();
    } catch (failure) {
      setError(failure);
      await refresh();
    } finally {
      locks.current.delete(type);
      setBusy([...locks.current]);
    }
  }

  function select(id: string) {
    selection.current = id;
    setDetails(undefined);
    setApprovals([]);
    setNote("");
    setError(undefined);
    void refresh();
  }
  const body = details?.workflow;
  const controls = body ? workflowActions(body, capabilities) : undefined;
  const issue = error ? issueText(copy, error) : undefined;
  const close = () => { if (!locks.current.has("dialog")) { setDialog(undefined); setError(undefined); } };
  const draftSaved = (workflow: Workflow) => { selection.current = workflow.id; setDialog(undefined); };
  const canResume = controls?.resume && details?.resumeAvailable;
  const actionBusy = busy.some((item) => item === "start" || item === "dialog");

  return <section className="wb-workflow-panel" aria-label={copy.title}>
    <header className="wb-workflow-header">
      <div><h2>{copy.title}</h2><small title={projectRoot}>{projectRoot.split(/[\\/]/).filter(Boolean).at(-1)}</small></div>
      <div className="wb-workflow-actions">
        <WorkbenchIconButton label={copy.refresh} onClick={() => { setError(undefined); void refresh(); }}><RefreshCw size={15} /></WorkbenchIconButton>
        <button type="button" className="wb-workflow-primary" onClick={() => { setError(undefined); setDialog({ kind: "create" }); }}>
          <Plus size={14} />{copy.create}
        </button>
      </div>
    </header>
    {issue && !dialog ? <p className="wb-error" role="alert">{issue}</p> : null}
    {workflows.length ? <div className="wb-workflow-layout">
      <nav className="wb-workflow-nav" aria-label={copy.title}>
        {workflows.map((item) => <button type="button" key={item.id} aria-pressed={selection.current === item.id} onClick={() => select(item.id)}>
          <strong>{item.title}</strong><span data-state={item.state}>{copy[item.state]}</span>
        </button>)}
      </nav>
      {body && controls && details ? <div className="wb-workflow-body">
        <div className="wb-workflow-header"><h3>{body.title}</h3><span className="wb-workflow-status" data-state={body.state}>{copy[body.state]}</span></div>
        {body.origin.kind === "plan" ? <p className="wb-workflow-meta">{copy.sourceRevision} {body.origin.artifact.revision}
          <code className="wb-workflow-hash">{body.origin.artifact.contentHash.slice(0, 16)}</code></p> : null}
        {body.origin.kind === "planner" ? <p className="wb-workflow-meta">{body.origin.goal}</p> : null}
        {body.origin.kind === "ci-repair" ? <p className="wb-workflow-meta" data-ci-commit={body.origin.commit}>
          {copy.ciSource} · {body.origin.target.owner}/{body.origin.target.repo} · {body.origin.sourceRef.replace(/^refs\/heads\//, "")}
          <code className="wb-workflow-hash">{body.origin.commit}</code></p> : null}
        <div className="wb-workflow-actions">
          {controls.review ? <button type="button" onClick={() => { setError(undefined); setDialog({ kind: "review", workflow: body }); }}>{copy.approve}</button> : null}
          {controls.start || controls.recover ? <button className="wb-workflow-primary" type="button" disabled={actionBusy}
            onClick={() => void run("start", () => api.start(workflowDecision(body)))}>{controls.recover ? copy.recover : copy.start}</button> : null}
          {controls.cancel ? <button type="button" disabled={busy.includes("cancel")}
            onClick={() => void run("cancel", () => api.cancel({ id: body.id }))}>{copy.stop}</button> : null}
          {controls.retry ? <button type="button" disabled={actionBusy} onClick={() => void run("start", () => api.retry(workflowDecision(body)))}>{copy.retry}</button> : null}
          {canResume ? <button type="button" disabled={actionBusy} onClick={() => void run("start", () => api.resume(workflowDecision(body)))}>{copy.resume}</button> : null}
          {controls.adopt ? <button type="button" disabled={actionBusy}
            onClick={() => void run("dialog", () => api.plannerArtifacts({ id: body.id }), (artifacts) => setDialog({ kind: "adopt", id: body.id, artifacts }))}>
            <FileCheck size={14} />{copy.adopt}
          </button> : null}
        </div>
        {approvals.length ? <section aria-label={copy.approver} className="wb-workflow-approval">
          <h4>{copy.approver}</h4>
          {approvals.map((approval) => <button type="button" key={approval.id} onClick={() => setDialog({ kind: "approval", id: body.id, approval })}>
            {approval.title}
          </button>)}
        </section> : null}
        {controls.guardrail ? <section className="wb-workflow-approval">
          <h4>{copy.paused_for_decision}</h4><p>{copy.failureHelp}</p>
          <label>{copy.note}<input value={note} maxLength={1000} onChange={(event) => setNote(event.currentTarget.value)} /></label>
          <div className="wb-workflow-actions">
            {(["stop", "retry"] as const).map((decision) => <button key={decision} type="button" disabled={busy.includes("decision")}
              onClick={() => void run("decision", () => api.resolveGuardrail({ ...workflowDecision(body), decision, note: note.trim() || undefined }), () => setNote(""))}>
              {decision === "stop" ? copy.stopWork : copy.allowRetry}
            </button>)}
          </div>
        </section> : null}
        <WorkflowSteps copy={copy} details={details} link={(taskKey) => run("dialog", () => api.verificationArtifacts({ id: body.id, taskKey }),
          (artifacts) => setDialog({ kind: "verify", id: body.id, taskKey, artifacts }))} />
        {details.attempts.length ? <details className="wb-workflow-step">
          <summary>{copy.attempt} · {details.attempts.length}</summary>
          {details.attempts.map((attempt) => <p key={attempt.id}>{attempt.number} · {copy[attempt.state]}
            {attempt.carriedSteps?.length ? <span> · {copy.carried} {attempt.carriedSteps.join(", ")}</span> : null}</p>)}
        </details> : null}
      </div> : null}
    </div> : loaded ? <p className="wb-workflow-meta">{copy.empty}</p> : null}

    {dialog?.kind === "create" ? <WorkflowCreateDialog copy={copy} intent={dialog.intent} capabilities={capabilities}
      planArtifacts={planArtifacts} modelSettings={{ models, currentModel, allowedThinkingLevels }} busy={busy.includes("dialog")}
      issue={issue} close={close} save={async (draft) => {
        await run("dialog", () => draft.kind === "planner" ? api.createPlanner(draft.input) : api.create(draft.input), draftSaved);
      }} /> : null}
    {dialog?.kind === "review" ? <WorkflowReviewDialog copy={copy} workflow={dialog.workflow} busy={busy.includes("dialog")} issue={issue} close={close}
      approve={() => void run("dialog", () => api.approve(workflowDecision(dialog.workflow)), () => setDialog(undefined))} /> : null}
    {dialog?.kind === "adopt" ? <WorkflowArtifactDialog copy={copy} title={copy.adopt} empty={copy.noPlans} artifacts={dialog.artifacts}
      busy={busy.includes("dialog")} issue={issue} close={close} submit={async (artifact) => {
        await run("dialog", () => api.adoptPlan({ id: dialog.id, artifact }), draftSaved);
      }} /> : null}
    {dialog?.kind === "verify" ? <WorkflowArtifactDialog copy={copy} title={copy.link} empty={copy.noVerification} artifacts={dialog.artifacts}
      busy={busy.includes("dialog")} issue={issue} close={close} submit={async (artifact) => {
        await run("dialog", () => api.linkVerification({ id: dialog.id, taskKey: dialog.taskKey, artifact }), () => setDialog(undefined));
      }} /> : null}
    {dialog?.kind === "approval" ? <WorkflowApprovalDialog copy={copy} approval={dialog.approval} busy={busy.includes("dialog")} issue={issue} close={close}
      submit={(request) => void run("dialog", () => api.reply({ id: dialog.id, ...request }), () => setDialog(undefined))} /> : null}
  </section>;
}

function WorkflowSteps({ copy, details, link }: { copy: WorkflowCopy; details: WorkflowDetails; link: (key: string) => void }) {
  const native = new Map(details.mission?.tasks.map((step) => [step.key, step.task]) ?? []);
  return <>
    <h4>{copy.draftEvidence}</h4>
    <ul className="wb-workflow-tasks">
      {details.workflow.tasks.map((step) => {
        const task = native.get(step.key);
        const canLink = task?.sessionId && task.resource.worktreeId && !task.resourcesHeld &&
          ["completed", "failed", "cancelled", "interrupted"].includes(task.state);
        return <li key={step.key}>
          <div><strong>{step.title}</strong><small>{copy[step.role]} · {step.model.provider}/{step.model.modelId} · {step.model.thinkingLevel}</small>
            {step.dependsOn.length ? <code><GitBranch size={12} />{step.dependsOn.join(", ")}</code> : null}
          </div>
          {task ? <span className="wb-workflow-status" data-state={task.state}>{copy[task.state]}</span> : null}
          {canLink ? <button type="button" onClick={() => link(step.key)}>{copy.link}</button> : null}
        </li>;
      })}
    </ul>
    {details.verification.length ? <section className="wb-workflow-evidence">
      <h4>{copy.verification}</h4>
      {details.verification.map(({ id, summary, artifact }) => <p key={id}>
        <strong>{summary.title}</strong> · {copy.sourceRevision} {artifact.revision} · {copy.passed} {summary.passed} ·
        {" "}{copy.failed} {summary.failed} · {copy.skipped} {summary.skipped}
        {summary.recordings ? " · " + copy.recordings + " " + summary.recordings : ""}
      </p>)}
    </section> : null}
    {details.failures.length ? <details className="wb-workflow-step">
      <summary>{copy.failures} · {details.failures.length}</summary>
      {details.failures.map((failure) => <p key={failure.attemptId + failure.taskId}>
        <code>{failure.taskKey} · {failure.evidence.reason ?? failure.evidence.state}
          {failure.evidence.exitCode !== undefined ? " · " + failure.evidence.exitCode : ""} · {failure.signature.slice(0, 12)}</code>
      </p>)}
    </details> : null}
  </>;
}
