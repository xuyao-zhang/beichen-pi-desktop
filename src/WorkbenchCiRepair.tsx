import { useCallback, useEffect, useRef, useState } from "react";
import { PaneSelect } from "./design/MenuSelect";
import type {
  ChecksPreview, CiCommittedSource, CiEvidenceHistory, CiEvidencePreview, CiRepairActions, CiWorkflowDraft, CiWorkflowObservation,
} from "../electron/git-publish/contracts";
import type { Locale } from "./types";
import { ciRepairCopy } from "./workbenchCiRepairCopy";
import { gitPublishCopy, publicationIssue } from "./workbenchGitPublishCopy";

type Models = CiWorkflowDraft["models"];
const LIVE = new Set<CiWorkflowObservation["state"]>(["starting", "active", "awaiting_input", "cancelling"]);
const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const approval = ({ id, fingerprint }: CiEvidencePreview) => ({ id, fingerprint });
const decision = ({ id, revision, contentHash }: CiWorkflowObservation) => ({ id, revision, contentHash });
const requestedPaths = (value: string) => [...new Set(value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))];
const modelLabel = ({ provider, modelId, thinkingLevel }: Models["executor"]) => provider + " / " + modelId + " · " + thinkingLevel;

export function WorkbenchCiRepair({ checks, locale, api, models, openWorkflow }: {
  checks: ChecksPreview; locale: Locale; api: CiRepairActions; models?: Models;
  openWorkflow?: (id: string) => void | Promise<void>;
}) {
  const failed = checks.receipt?.checks.filter((run) => run.status === "completed" && FAILED.has(run.conclusion ?? "")) ?? [];
  if (!failed.length) return null;
  return <ScopedRepair key={checks.id} checks={checks} failed={failed} locale={locale} api={api} models={models} openWorkflow={openWorkflow} />;
}

function ScopedRepair({ checks, failed, locale, api, models, openWorkflow }: {
  checks: ChecksPreview; failed: NonNullable<ChecksPreview["receipt"]>["checks"]; locale: Locale; api: CiRepairActions; models?: Models;
  openWorkflow?: (id: string) => void | Promise<void>;
}) {
  const copy = ciRepairCopy(locale);
  const common = gitPublishCopy(locale);
  const [checkIds, setCheckIds] = useState(() => failed.length === 1 ? [failed[0].id] : []);
  const [history, setHistory] = useState<CiEvidenceHistory[]>([]);
  const [evidence, setEvidence] = useState<CiEvidencePreview>();
  const [workflow, setWorkflow] = useState<CiWorkflowObservation>();
  const [source, setSource] = useState<CiCommittedSource>();
  const [scopeText, setScopeText] = useState("");
  const [focus, setFocus] = useState("");
  const [busy, setBusy] = useState<string[]>([]);
  const [error, setError] = useState<unknown>();
  const active = useRef(false);
  const epoch = useRef(0);
  const chosen = useRef("");
  const operations = useRef(new Set<string>());
  const apiRef = useRef(api);
  apiRef.current = api;

  const saveWorkflow = useCallback((view: CiWorkflowObservation | null) => {
    if (view) setWorkflow((prior) => prior?.id === view.id && prior.revision > view.revision ? prior : view);
  }, []);

  const openEvidence = useCallback(async (id: string) => {
    const key = ++epoch.current;
    chosen.current = id;
    setEvidence(undefined);
    setWorkflow(undefined);
    setSource(undefined);
    setError(undefined);
    const client = apiRef.current;
    const current = () => active.current && key === epoch.current;
    try {
      const selected = await client.details({ id });
      if (!current()) return;
      setEvidence(selected);
      setCheckIds(selected.checkIds);
      if (selected.receipt) {
        setScopeText([...new Set(selected.receipt.data.groups.flatMap((group) => group.annotations.map(({ path }) => path)))].join("\n"));
        const observed = await client.workflow({ id });
        if (current()) saveWorkflow(observed);
      }
    } catch (failure) {
      if (current()) setError(failure);
    }
  }, [saveWorkflow]);

  const refreshHistory = useCallback(async (restore: boolean) => {
    const key = epoch.current;
    try {
      const rows = await apiRef.current.history({ checksId: checks.id });
      if (!active.current) return;
      setHistory(rows);
      if (restore && !chosen.current && key === epoch.current && rows[0]) await openEvidence(rows[0].id);
    } catch (failure) {
      if (active.current && key === epoch.current) setError(failure);
    }
  }, [checks.id, openEvidence]);

  useEffect(() => {
    active.current = true;
    void refreshHistory(true);
    return () => { active.current = false; epoch.current++; };
  }, [refreshHistory]);

  const working = Boolean(workflow && LIVE.has(workflow.state)) || busy.includes("start");
  useEffect(() => {
    if (!working || !evidence) return;
    const id = evidence.id;
    const refresh = () => {
      void apiRef.current.workflow({ id }).then((observed) => {
        if (active.current && chosen.current === id) saveWorkflow(observed);
      }, (failure) => {
        if (active.current && chosen.current === id) setError(failure);
      });
    };
    refresh();
    const timer = setInterval(refresh, 1400);
    return () => clearInterval(timer);
  }, [evidence?.id, working, saveWorkflow]);

  async function run<T>(name: string, operation: () => Promise<T>, result: (value: T) => void) {
    if (operations.current.has(name)) return;
    const key = epoch.current;
    operations.current.add(name);
    setBusy([...operations.current]);
    setError(undefined);
    try {
      const value = await operation();
      if (active.current && key === epoch.current) result(value);
    } catch (failure) {
      if (active.current && key === epoch.current) setError(failure);
    } finally {
      operations.current.delete(name);
      if (active.current) { setBusy([...operations.current]); void refreshHistory(false); }
    }
  }

  function picked(value: CiEvidencePreview) {
    chosen.current = value.id;
    setEvidence(value);
    setSource(undefined);
    if (!value.receipt) { setWorkflow(undefined); return; }
    setScopeText([...new Set(value.receipt.data.groups.flatMap((group) => group.annotations.map(({ path }) => path)))].join("\n"));
  }

  const selectedPaths = requestedPaths(scopeText);
  const aligned = evidence?.checkIds.length === checkIds.length && evidence.checkIds.every((id) => checkIds.includes(id));
  const primary = (name: string, label: string, action: () => void) => <button type="button" className="wb-btn wb-btn--primary wb-git-publish-primary"
    disabled={busy.includes(name)} onClick={action}>{label}</button>;
  const submittedSource = workflow?.issue === "workflow_ci_base_changed" ? "git_publish_ci_base_changed" : workflow?.issue;

  return <section className="wb-ci-repair" aria-label={copy.title}>
    <h3>{copy.title}</h3>
    {error ? <p role="alert" className="wb-git-publish-error">{publicationIssue(common, error)}</p> : null}
    {history.length ? <label>{copy.evidenceHistory}<PaneSelect label={copy.evidenceHistory} value={evidence?.id ?? ""} onChange={(next) => {
      if (next) void openEvidence(next);
    }}><option value="">{copy.chooseEvidence}</option>
      {history.map((item) => <option key={item.id} value={item.id}>{
        common.states[item.status] + " · " + new Date(item.createdAt).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")
      }</option>)}
    </PaneSelect></label> : null}
    <fieldset><legend>{copy.failedChecks}</legend>
      {failed.map((check) => <label className="wb-git-publish-checkbox" key={check.id}>
        <input type="checkbox" checked={checkIds.includes(check.id)} disabled={!checkIds.includes(check.id) && checkIds.length >= 4}
          onChange={(event) => setCheckIds(event.currentTarget.checked ? [...checkIds, check.id] : checkIds.filter((id) => id !== check.id))} />
        <span>{check.name}</span>
      </label>)}
    </fieldset>
    <button className="wb-btn" type="button" disabled={!checkIds.length || busy.includes("preview")} onClick={() => void run("preview",
      () => api.preview({ checksId: checks.id, checksFingerprint: checks.fingerprint, checkIds }), picked)}>{copy.review}</button>
    {evidence ? <article className="wb-git-publish-record">
      <header><h3>{copy.evidence}</h3><span role="status" data-state={evidence.status}>{common.states[evidence.status]}</span></header>
      <div className="wb-ci-fact"><span>{copy.sha}</span><code>{evidence.commit}</code></div>
      <div className="wb-ci-fact"><span>{copy.sourceRef}</span><code>{evidence.sourceRef}</code></div>
      {evidence.issue ? <p className="wb-git-publish-error" role="alert">{publicationIssue(common, evidence.issue)}</p> : null}
      {evidence.status === "preview" ? <button type="button" className="wb-btn wb-btn--primary wb-git-publish-primary"
        disabled={!aligned || busy.includes("confirm")} onClick={() => void run("confirm", () => api.confirm(approval(evidence)), picked)}>{copy.collect}</button> : null}
      {evidence.receipt ? <>
        {evidence.receipt.data.groups.map(({ check, annotations, discarded }) => <section key={check.id} className="wb-ci-annotations">
          <h4>{check.name}</h4>
          {discarded ? <small>{copy.discarded(discarded)}</small> : null}
          {annotations.length ? <ul>{annotations.map((line, index) => <li key={line.path + ":" + line.startLine + ":" + index}>
            <button className="wb-btn" type="button" onClick={() => void run("source", () => api.source({
              ...approval(evidence), checkId: check.id, path: line.path, line: line.startLine,
            }), setSource)}><code>{line.path}:{line.startLine}</code></button>
            <p>{line.message}</p>
          </li>)}</ul> : <p>{copy.noAnchors}</p>}
        </section>)}
        {source ? <section className="wb-ci-source">
          <header><h4>{copy.source}</h4><button className="wb-btn" type="button" onClick={() => setSource(undefined)}>{copy.closeSource}</button></header>
          <code>{source.path}:{source.line} · {source.commit}</code>
          <pre>{source.lines.map((line) => <span key={line.line} data-anchor={line.line === source.line}>
            {line.line} {" "}{line.text}{line.truncated ? "…" : ""}{"\n"}
          </span>)}</pre>
        </section> : null}
        {!workflow && models ? <form onSubmit={(event) => {
          event.preventDefault();
          void run("draft", async () => {
            const draft = await api.draft({ ...approval(evidence), fileScope: selectedPaths, models, focus });
            return api.workflow({ id: draft.id });
          }, saveWorkflow);
        }}>
          <label>{copy.writeScope}<textarea aria-label={copy.writeScope} rows={2} maxLength={12000} placeholder={copy.pathHint}
            value={scopeText} onChange={(event) => setScopeText(event.currentTarget.value)} /></label>
          <label>{copy.focus}<input value={focus} maxLength={1200} placeholder={copy.optional} onChange={(event) => setFocus(event.currentTarget.value)} /></label>
          <small>{copy.role.executor} · {modelLabel(models.executor)}</small>
          <small>{copy.role.reviewer} · {modelLabel(models.reviewer)}</small>
          <button className="wb-btn wb-btn--primary" type="submit" disabled={!selectedPaths.length || busy.includes("draft")}>{copy.repairDraft}</button>
        </form> : null}
      </> : null}
    </article> : null}
    {workflow ? <article className="wb-git-publish-record wb-ci-workflow">
      <header><h3>{workflow.title}</h3><span role="status" data-workflow-state={workflow.state}>{copy.workflow[workflow.state]}</span></header>
      {submittedSource ? <p className="wb-git-publish-error" role="alert">{publicationIssue(common, submittedSource)}</p> : null}
      <ul>{workflow.tasks.map((task) => {
        const native = task.nativeState;
        return <li key={task.key}>
          <strong>{task.title}</strong><small>{copy.role[task.role]} · {modelLabel(task.model)}</small>
          {task.fileScope.length ? <code>{task.fileScope.join(", ")}</code> : null}
          {native ? <span data-native-state={native}>{copy.native[native as keyof typeof copy.native] ?? native}</span> : null}
        </li>;
      })}</ul>
      <div className="wb-git-publish-actions">
        {workflow.state === "draft" ? primary("approve", copy.approve, () => void run("approve", () => api.approve(decision(workflow)), saveWorkflow)) : null}
        {workflow.state === "approved" ? primary("start", copy.start, () => void run("start", () => api.start(decision(workflow)), saveWorkflow)) : null}
        {["starting", "active", "awaiting_input"].includes(workflow.state) ? <button className="wb-btn" type="button" disabled={busy.includes("cancel")}
          onClick={() => void run("cancel", () => api.cancel(decision(workflow)), saveWorkflow)}>{copy.cancel}</button> : null}
        {openWorkflow ? <button className="wb-btn" type="button" onClick={() => void run("open-workflow", async () => openWorkflow(workflow.id), () => {})}>{copy.open}</button> : null}
      </div>
    </article> : null}
  </section>;
}
