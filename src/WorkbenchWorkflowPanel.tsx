import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FileCheck, Plus, RefreshCw, TrendingUp } from "lucide-react";
import { WorkbenchIconButton } from "./WorkbenchControls";
import {
  Digest, WorkflowArtifactDialog, WorkflowCreateDialog, WorkflowReviewDialog,
} from "./WorkbenchWorkflowDialogs";
import { workflowCopy, type WorkflowCopy } from "./workbenchWorkflowCopy";
import { workflowActions, workflowDecision } from "./workbenchWorkflowState";
import type { WorkflowDetails, WorkflowPanelActions } from "./workbenchWorkflowTypes";
import type { ArtifactMetadata } from "../electron/artifacts/contracts";
import type { Workflow, WorkflowCapabilities, WorkflowCommand, WorkflowModel } from "../electron/workflows/contracts";
import type { MissionApproval } from "./missionTypes";
import { useMissionClock, MissionRow, MissionApprovalDialog } from "./MissionDeck";
import { MissionTaskResultView } from "./MissionTaskResult";
import { missionText } from "./missionCopy";
import { missionLevelText } from "./missionRowText";
import { WorkflowIntegrationSection } from "./WorkbenchWorkflowIntegration";
import { WorkbenchArtifacts } from "./WorkbenchArtifacts";
import type { ArtifactSource } from "./artifactSource";
import type { Locale, ModelInfo } from "./types";
import "./workbenchWorkflow.css";

const STATUS_TONE: Record<string, string> = { draft: "wait", awaiting_input: "wait", paused_for_decision: "wait", cancelling: "wait", failed: "error", succeeded: "success", approved: "success" };

export type { WorkflowPanelActions } from "./workbenchWorkflowTypes";

export interface WorkbenchWorkflowPanelProps {
  locale: Locale;
  projectRoot: string;
  models: ModelInfo[];
  currentModel?: WorkflowModel;
  allowedThinkingLevels?: string[];
  api: WorkflowPanelActions;
  intent?: WorkflowCommand & { requestId: string };
  /** Selects one workflow when another surface (Git publication, a Mission Control decision) opens it. */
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

// r3-missions: the Planner's plan, read and commented in the Planner task's own scope.
function plannerArtifactSource(api: WorkflowPanelActions, id: string, copy: WorkflowCopy): ArtifactSource | undefined {
  const { plannerReview, plannerComment, plannerResolve, requestPlannerRevision } = api;
  if (!plannerReview) return undefined;
  const one = async (artifactId: string, revision?: number) => {
    const review = await plannerReview({ id, artifactId, revision });
    if (!review.artifact) throw new Error("workflow_plan_artifact_unavailable");
    return review;
  };
  return {
    list: async () => (await plannerReview({ id })).artifacts ?? [],
    async snapshot({ id: artifactId, revision }) {
      const review = await one(artifactId, revision);
      return { artifact: review.artifact!, comments: review.comments ?? [], feedback: review.feedback ?? [], revising: review.revising };
    },
    read: async ({ id: artifactId, revision }) => (await one(artifactId, revision)).artifact!,
    ...(plannerComment ? { addComment: (comment: Parameters<typeof plannerComment>[0]["comment"]) => plannerComment({ id, comment }) } : {}),
    ...(plannerResolve ? { resolveComment: (resolution: Parameters<typeof plannerResolve>[0]["resolution"]) => plannerResolve({ id, resolution }) } : {}),
    ...(requestPlannerRevision ? { requestRevision: (input: { artifact: { id: string; revision: number; contentHash: string }; commentIds: string[] }) =>
      requestPlannerRevision({ id, ...input }) } : {}),
    describeError: (error) => issueText(copy, error),
    evaluates: false,
    onChange: api.onChange,
  };
}

function revisingPlan(details: WorkflowDetails) {
  const last = [...details.events].reverse().find(({ kind }) => ["revision_requested", "succeeded", "failed", "cancelled"].includes(kind));
  return details.workflow.origin.kind === "planner" && statusIsLive(details.workflow) && last?.kind === "revision_requested";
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
  const [notice, setNotice] = useState("");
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
    setNotice("");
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
    setNotice("");
    setError(undefined);
    void refresh();
  }
  const body = details?.workflow;
  const controls = body ? workflowActions(body, capabilities) : undefined;
  const issue = error ? issueText(copy, error) : undefined;
  const close = () => { if (!locks.current.has("dialog")) { setDialog(undefined); setError(undefined); } };
  const draftSaved = (workflow: Workflow) => { selection.current = workflow.id; setDialog(undefined); };
  const canResume = controls?.resume && details?.resumeAvailable;
  const plannerTask = body?.origin.kind === "planner" ? details?.mission?.tasks.find(({ key }) => key === "plan")?.task : undefined;
  const plannerSource = useMemo(() => body?.origin.kind === "planner" ? plannerArtifactSource(api, body.id, copy) : undefined,
    [api, body?.id, body?.origin.kind, copy]);
  const revision = details ? revisingPlan(details) : false;
  const actionBusy = busy.some((item) => item === "start" || item === "dialog");

  return <section className="wb-workflow-panel" aria-label={copy.title}>
    <header className="wb-workflow-header">
      <div><h2>{copy.title}</h2><small title={projectRoot}>{projectRoot.split(/[\\/]/).filter(Boolean).at(-1)}</small></div>
      <div className="wb-workflow-actions">
        <WorkbenchIconButton label={copy.refresh} onClick={() => { setError(undefined); void refresh(); }}><RefreshCw size={15} /></WorkbenchIconButton>
        <button type="button" className="wb-btn wb-btn--primary wb-workflow-primary" onClick={() => { setError(undefined); setDialog({ kind: "create" }); }}>
          <Plus size={14} />{copy.create}
        </button>
      </div>
    </header>
    {issue && !dialog ? <p className="wb-error" role="alert">{issue}</p> : null}
    {notice && !dialog ? <p className="wb-workflow-meta" role="status">{notice}</p> : null}
    {workflows.length ? <div className="wb-workflow-layout">
      <nav className="wb-workflow-nav" aria-label={copy.title}>
        {workflows.map((item) => <button type="button" className="wb-selectable wb-workflow-nav-item" key={item.id} aria-pressed={selection.current === item.id} onClick={() => select(item.id)}>
          <strong>{item.title}</strong><span data-state={item.state}>{copy[item.state]}</span>
        </button>)}
      </nav>
      {body && controls && details ? <div className="wb-workflow-body">
        <div className="wb-workflow-header"><h3>{body.title}</h3><span className={`wb-badge wb-workflow-status${STATUS_TONE[body.state] ? " wb-badge--" + STATUS_TONE[body.state] : ""}`} data-state={body.state}
          data-revising={revision || undefined}>{revision ? copy.revisingPlan : copy[body.state]}</span></div>
        {body.origin.kind === "plan" ? <p className="wb-workflow-meta" title={body.origin.artifact.contentHash}>{copy.sourceRevision} {body.origin.artifact.revision}</p> : null}
        {body.origin.kind === "planner" ? <p className="wb-workflow-meta">{body.origin.goal}</p> : null}
        {body.origin.kind === "ci-repair" ? <p className="wb-workflow-meta" data-ci-commit={body.origin.commit}>
          {copy.ciSource} · {body.origin.target.owner}/{body.origin.target.repo} · {body.origin.sourceRef.replace(/^refs\/heads\//, "")}
          {" · "}<Digest value={body.origin.commit} length={7} /></p> : null}
        <div className="wb-workflow-actions">
          {controls.review ? <button className="wb-btn wb-btn--primary wb-workflow-primary" type="button" onClick={() => { setError(undefined); setDialog({ kind: "review", workflow: body }); }}>{copy.approve}</button> : null}
          {controls.start || controls.recover ? <button className="wb-btn wb-btn--primary wb-workflow-primary" type="button" disabled={actionBusy}
            onClick={() => void run("start", () => api.start(workflowDecision(body)))}>{controls.recover ? copy.recover : copy.start}</button> : null}
          {controls.cancel ? <button className="wb-btn wb-btn--ghost" type="button" disabled={busy.includes("cancel")}
            onClick={() => void run("cancel", () => api.cancel({ id: body.id }))}>{copy.stop}</button> : null}
          {controls.retry ? <button className={canResume ? "wb-btn" : "wb-btn wb-btn--primary"} type="button" disabled={actionBusy} onClick={() => void run("start", () => api.retry(workflowDecision(body)))}>{copy.retry}</button> : null}
          {canResume ? <button className="wb-btn wb-btn--primary" type="button" disabled={actionBusy} onClick={() => void run("start", () => api.resume(workflowDecision(body)))}>{copy.resume}</button> : null}
          {controls.adopt ? <button className="wb-btn" type="button" disabled={actionBusy}
            onClick={() => void run("dialog", () => api.plannerArtifacts({ id: body.id }), (artifacts) => setDialog({ kind: "adopt", id: body.id, artifacts }))}>
            <FileCheck size={14} />{copy.adopt}
          </button> : null}
        </div>
        {approvals.length ? <section aria-label={copy.approver} className="wb-workflow-approval">
          <h4>{copy.approver}</h4>
          {approvals.map((approval) => <button className="wb-btn" type="button" key={approval.id} onClick={() => setDialog({ kind: "approval", id: body.id, approval })}>
            {approval.title}
          </button>)}
        </section> : null}
        {controls.guardrail ? <section className="wb-workflow-approval wb-workflow-guardrail" aria-label={copy.paused_for_decision}>
          <h4>{copy.paused_for_decision}</h4><p>{copy.failureHelp}</p>
          {details.guardrail ? <GuardrailSummary copy={copy} preview={details.guardrail} /> : null}
          <label className="wb-field">{copy.note}<input className="wb-input" value={note} maxLength={1000} onChange={(event) => setNote(event.currentTarget.value)} /></label>
          <div className="wb-workflow-actions">
            {details.guardrail?.canEscalate ? <button type="button" className="wb-btn wb-btn--primary wb-workflow-primary" disabled={busy.includes("decision")}
              onClick={() => void run("decision", () => api.resolveGuardrail({ ...workflowDecision(body), decision: "escalate", note: note.trim() || undefined }),
                () => { setNote(""); setNotice(copy.escalated); })}>
              <TrendingUp size={14} aria-hidden="true" />{copy.escalate}
            </button> : null}
            {(["stop", "retry"] as const).map((decision) => <button className="wb-btn" key={decision} type="button" disabled={busy.includes("decision")}
              onClick={() => void run("decision", () => api.resolveGuardrail({ ...workflowDecision(body), decision, note: note.trim() || undefined }), () => setNote(""))}>
              {decision === "stop" ? copy.stopWork : copy.allowRetry}
            </button>)}
          </div>
        </section> : null}
        {plannerSource && plannerTask?.sessionId && (body.state === "succeeded" || revision) ? <section className="wb-workflow-plan-review"
          aria-label={copy.planReview} data-revising={revision || undefined}>
          <p className="wb-workflow-meta">{copy.planReviewHelp}</p>
          <WorkbenchArtifacts key={body.id} active source={plannerSource} title={copy.planReview} canDeliver={false} locale={locale} />
        </section> : null}
        <WorkflowSteps copy={copy} locale={locale} details={details} models={models} link={(taskKey) => run("dialog", () => api.verificationArtifacts({ id: body.id, taskKey }),
          (artifacts) => setDialog({ kind: "verify", id: body.id, taskKey, artifacts }))} />
        {details.integrationAvailable || details.integration ? <WorkflowIntegrationSection copy={copy} locale={locale} integration={details.integration}
          available={Boolean(details.integrationAvailable)} busy={busy.includes("integration")}
          prepare={api.prepareIntegration ? () => void run("integration", () => api.prepareIntegration!({ id: body.id })) : undefined}
          apply={api.applyIntegration ? (current) => void run("integration", () => api.applyIntegration!({ id: body.id, integrationId: current.id, head: current.head! })) : undefined}
          discard={api.discardIntegration ? (current) => void run("integration", () => api.discardIntegration!({ id: body.id, integrationId: current.id })) : undefined} /> : null}
        {details.attempts.length ? <details className="wb-disclosure wb-workflow-step">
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
    {dialog?.kind === "approval" ? <MissionApprovalDialog approval={dialog.approval} text={missionText(locale)} close={close} send={async (reply) => {
      try { await api.reply({ id: dialog.id, ...reply }); } catch (failure) { throw new Error(issueText(copy, failure)); }
      setDialog(undefined);
      await refresh();
    }} /> : null}
  </section>;
}

function GuardrailSummary({ copy, preview }: { copy: WorkflowCopy; preview: NonNullable<WorkflowDetails["guardrail"]> }) {
  const { policy, steps } = preview;
  return <div className="wb-workflow-guardrail-policy" data-escalate={preview.canEscalate}>
    <p className="wb-workflow-meta">
      <strong>{copy.policy}</strong> · {policy.source ? copy.policySource : copy.policyDefault}
    </p>
    <p className="wb-workflow-meta">{copy.pauseAfter} {policy.pauseAfter} · {copy.policyCeiling} {(copy.levels as Record<string, string>)[policy.maxReasoning] ?? policy.maxReasoning}</p>
    {policy.ignored?.length ? <p className="wb-workflow-meta">{copy.policyIgnored} {policy.ignored.join(", ")}</p> : null}
    {steps.length ? <ul aria-label={copy.repeated}>
      {steps.map((step) => <li key={step.taskKey} data-task-key={step.taskKey}>
        <strong>{step.title}</strong>
        {step.streak ? <span> · {copy.streak} {step.streak}</span> : null}
        <span className="wb-workflow-meta">{step.from}{step.to ? " → " + step.to : ""}</span>
      </li>)}
    </ul> : null}
    {!preview.canEscalate ? <p className="wb-workflow-meta">{copy.escalateUnavailable}</p> : null}
  </div>;
}

function WorkflowSteps({ copy, locale, details, link, models }: { copy: WorkflowCopy; locale: Locale; details: WorkflowDetails; link: (key: string) => void; models: ModelInfo[] }) {
  const text = missionText(locale);
  const native = new Map(details.mission?.tasks.map((step) => [step.key, step.task]) ?? []);
  const titles = new Map(details.workflow.tasks.map((step) => [step.key, step.title]));
  const now = useMissionClock([...native.values()].some((task) => task && ["starting", "running", "awaiting_input", "cancelling"].includes(task.state)));
  return <>
    <h4>{copy.draftEvidence}</h4>
    <ol className="wb-workflow-tasks wb-mission-rows">
      {details.workflow.tasks.map((step) => {
        const task = native.get(step.key);
        const receipt = details.policyReceipts?.find((item) => item.taskKey === step.key);
        const policyState = !receipt ? undefined : receipt.rules === "changed" || receipt.hooks === "changed" ? "changed"
          : receipt.rules === "reviewed" && receipt.hooks === "reviewed" ? "reviewed" : "unrecorded";
        const canLink = task?.sessionId && task.resource.worktreeId && !task.resourcesHeld &&
          ["completed", "failed", "cancelled", "interrupted"].includes(task.state);
        // One row per step: the role, the state, the time and the next step in words. Everything else is behind the row.
        const facts: Array<[string, ReactNode]> = [[copy.model, `${models.find((item) => item.provider === step.model.provider && item.id === step.model.modelId)?.name ?? step.model.modelId} · ${locale === "zh" ? "思考" : "reasoning"} ${missionLevelText(text, step.model.thinkingLevel).toLowerCase()}`]];
        if (step.dependsOn.length) facts.push([text.waitsFor, step.dependsOn.map((key) => titles.get(key) ?? key).join(", ")]);
        if (step.fileScope.length) facts.push([copy.impact, step.fileScope.join(", ")]);
        if (step.verification?.length) facts.push([copy.checks, step.verification.join("; ")]);
        if (policyState) facts.push([copy.workerPolicy, <span className="wb-workflow-policy-receipt" data-policy={policyState}>
          {policyState === "reviewed" ? copy.workerPolicyReviewed : policyState === "changed" ? copy.workerPolicyChanged : copy.workerPolicyUnrecorded}</span>]);
        return <li key={step.key} className="wb-mission-task" data-task-key={step.key} data-native-state={task?.state}>
          <MissionRow text={text} locale={locale} state={task?.state ?? "idle"} lead={copy[step.role]} title={step.title} now={now}
            startedAt={task?.startedAt} finishedAt={task?.finishedAt} activeTool={task?.activeTool} wait={task?.wait} result={task?.result} reason={task?.reason}
            answer={canLink ? <button className="wb-btn wb-workflow-link" type="button" onClick={() => link(step.key)}>{copy.link}</button> : undefined}
            actions={[]} details={facts}
            extra={task ? <MissionTaskResultView result={task.result} state={task.state} locale={locale} /> : undefined} />
        </li>;
      })}
    </ol>
    {details.verification.length ? <section className="wb-workflow-evidence">
      {details.verification.length > 1 ? <h4>{copy.verification}</h4> : null}
      {(() => {
        // Newest result first (the list is oldest first); older results sit behind one disclosure so one workflow never shows two verdicts side by side.
        const items = [...details.verification].reverse();
        const render = ({ id, summary, artifact }: (typeof items)[number]) => <div key={id} className="wb-workflow-evidence-item">
          <p><strong>{copy.sourceRevision} {artifact.revision} · {summary.title}</strong> · {copy.checkSummary.replace("{passed}", String(summary.passed)).replace("{failed}", String(summary.failed))}
            {summary.contradicted ? " · " + copy.contradicted + " " + summary.contradicted : ""}</p>
          <details className="wb-disclosure">
            <summary>{copy.details}</summary>
            <p className="wb-workflow-meta">{copy.passed} {summary.passed} · {copy.failed} {summary.failed} · {copy.skipped} {summary.skipped}
              {summary.claimed ? " · " + copy.claimed + " " + summary.claimed : ""}
              {summary.recordings ? " · " + copy.recordings + " " + summary.recordings : ""}</p>
            {summary.checks?.length ? <ul className="wb-workflow-evidence-checks" aria-label={copy.evidenceChecks}>
              {summary.checks.map((check) => <li key={check.id} data-evidence={check.evidence} data-state={check.state}>
                <span>{check.label}</span>
                <small>{copy[check.state]} · {check.evidence === "bound" ? copy.verifiedBy : check.evidence === "contradicted" ? copy.contradicted : copy.unverified}</small>
              </li>)}
            </ul> : null}
          </details>
        </div>;
        return <>
          {render(items[0])}
          {items.length > 1 ? <details className="wb-disclosure wb-workflow-earlier">
            <summary>{copy.earlierChecks} · {items.length - 1}</summary>
            {items.slice(1).map(render)}
          </details> : null}
        </>;
      })()}
    </section> : null}
    {details.failures.length ? <details className="wb-disclosure wb-workflow-step">
      <summary>{copy.failures} · {details.failures.length}</summary>
      {details.failures.map((failure) => <p key={failure.attemptId + failure.taskId}>
        <code>{failure.taskKey} · {failure.evidence.reason ?? failure.evidence.state}
          {failure.evidence.exitCode !== undefined ? " · " + failure.evidence.exitCode : ""} · {failure.signature.slice(0, 12)}</code>
      </p>)}
    </details> : null}
  </>;
}
