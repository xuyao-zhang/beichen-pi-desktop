import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, CalendarClock, ChevronRight, FolderOpen, GitBranch, Play, Plus, RefreshCw, RotateCcw, Square, Webhook, X } from "lucide-react";
import { MenuSelect } from "./design/MenuSelect";
import { WorkbenchDialog, WorkbenchIconButton } from "./WorkbenchControls";
import { automationCopy, type AutomationCopy } from "./automationPanelCopy";
import { Switch } from "./settings/controls/Switch";
import { automationTriggerDraft, automationTriggers, canApproveAutomation, canCancelAutomation, scheduleText } from "./automationPanelState";
import type { Locale, ModelInfo } from "./types";
import type {
  AutomationDefinition, AutomationEnable, AutomationJob, AutomationJobInput, AutomationReceipt, AutomationMerge, AutomationReview,
  AutomationRun, AutomationRunReceipt, AutomationSelection, AutomationSnapshot, AutomationTriage, AutomationUpdate, AutomationWebhookToken,
} from "../electron/automations/contracts";
import "./automationPanel.css";

export interface AutomationPanelActions {
  list(): Promise<AutomationSnapshot>;
  create(definition: AutomationDefinition): Promise<AutomationJob>;
  update(input: AutomationUpdate): Promise<AutomationJob>;
  enable(input: AutomationEnable): Promise<AutomationJob>;
  run(input: AutomationRun): Promise<AutomationRunReceipt>;
  cancel(input: { receiptId: string }): Promise<AutomationReceipt>;
  rotateWebhook(input: AutomationJobInput): Promise<AutomationWebhookToken>;
  review(input: AutomationReview): Promise<AutomationTriage>;
  /** r3-missions: apply an approved report's unchanged diff to the project. */
  merge?(input: AutomationMerge): Promise<AutomationTriage>;
  /** P1-8: re-queue a refined follow-up run with feedback notes. */
  replan?(input: { reportId: string; feedback: string }): Promise<{ ok: boolean; runId?: string }>;
  /** P1-8: promote an Inbox item's diff/context into an interactive Code session. */
  escalate?(input: { reportId: string }): Promise<{ ok: boolean; prompt: string; cwd?: string }>;
  onChange?(callback: () => void): () => void;
}

export interface AutomationPanelProps {
  api: AutomationPanelActions;
  projectRoot: string;
  locale: Locale;
  models: ModelInfo[];
  currentModel?: AutomationSelection;
  allowedThinkingLevels?: string[];
}

type Dialog =
  | { kind: "edit"; job?: AutomationJob }
  | { kind: "enable"; job: AutomationJob }
  | { kind: "webhook"; job: AutomationJob }
  | { kind: "review"; receiptId: string };

const EMPTY: AutomationSnapshot = { jobs: [], receipts: [], triage: [] };
const modelKey = (provider: string, id: string) => JSON.stringify([provider, id]);

const HOURS = Array.from({ length: 24 }, (_, hour) => { const value = String(hour).padStart(2, "0"); return { value, label: value }; });
/** Minutes in steps of five, plus the saved minute when it is not one of them. */
function minuteOptions(current: string) {
  const values = Array.from({ length: 12 }, (_, step) => String(step * 5).padStart(2, "0"));
  if (/^dd$/.test(current) && !values.includes(current)) values.push(current);
  return values.sort().map((value) => ({ value, label: value }));
}
/** Every IANA zone the runtime knows, this computer's own first, and the saved one when it is not listed. */
function timeZoneOptions(current: string) {
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const values = [...new Set([...(local ? [local] : []), ...(current ? [current] : []), ...all, "UTC"])];
  return values.map((value) => ({ value, label: value }));
}

function dateText(locale: Locale, time: number, timeZone?: string) {
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", ...(timeZone ? { timeZone } : {}),
  }).format(time);
}

function issueText(copy: AutomationCopy, value: unknown): string {
  const message = value instanceof Error ? value.message : typeof value === "string" ? value : "";
  const tokens = message.match(/\b[a-z][a-z_]{1,63}\b/g);
  const known = tokens?.reverse().find((token) => Object.hasOwn(copy.issues, token));
  return known ? copy.issues[known] : copy.error;
}

/** A Git ref in plain words: "Branch main", "Tag v1", or the current branch for HEAD. */
function refLabel(ref: string, copy: AutomationCopy) {
  if (ref.startsWith("refs/heads/")) return copy.branchMeta.replace("{name}", ref.slice(11));
  if (ref.startsWith("refs/tags/")) return copy.tagMeta.replace("{name}", ref.slice(10));
  return ref === "HEAD" ? copy.headMeta : ref;
}

function receiptLabel(receipt: AutomationReceipt, copy: AutomationCopy, locale: Locale) {
  const trigger = receipt.trigger;
  if (trigger.kind === "schedule") return copy.timeEvent + " · " + dateText(locale, trigger.scheduledAt);
  if (trigger.kind === "manual") return copy.manual;
  if (trigger.kind === "webhook") return copy.webhookEvent + " · " + trigger.eventId;
  if (trigger.kind === "git") return refLabel(trigger.target, copy) + " · " + trigger.before.slice(0, 7) + " → " + trigger.after.slice(0, 7);
  return copy.file + " · " + trigger.target;
}

function ReceiptState({ receipt, copy }: { receipt: AutomationReceipt; copy: AutomationCopy }) {
  return <span className="wb-automation-state" data-state={receipt.state}>
    {receipt.binding?.nativeState === "awaiting_input" && receipt.state === "running" ? copy.blocked : copy[receipt.state]}
  </span>;
}

/** The kit's dialog header: a title and a close button. */
function DialogHeader({ title, copy, close, disabled }: { title: ReactNode; copy: AutomationCopy; close: () => void; disabled?: boolean }) {
  return <header className="wb-form-header"><h2>{title}</h2>
    <button type="button" className="wb-icon-btn" aria-label={copy.close} title={copy.close} disabled={disabled} onClick={close}><X size={16} aria-hidden="true" /></button>
  </header>;
}

function AutomationEditor({ copy, models, currentModel, allowedThinkingLevels, job, busy, issue, close, onSave }: {
  copy: AutomationCopy; models: ModelInfo[]; currentModel?: AutomationSelection; allowedThinkingLevels?: string[];
  job?: AutomationJob; busy: boolean; issue?: string; close: () => void; onSave: (definition: AutomationDefinition) => Promise<boolean>;
}) {
  const [title, setTitle] = useState(job?.title ?? "");
  const [instructions, setInstructions] = useState(job?.instructions ?? "");
  const [role, setRole] = useState<AutomationDefinition["role"]>(job?.role ?? "executor");
  const [selection, setSelection] = useState(job?.selection ?? currentModel);
  const [triggers, setTriggers] = useState(() => automationTriggerDraft(job?.triggers));
  const [commandText, setCommandText] = useState((job?.commands ?? []).join("\n"));
  const [error, setError] = useState("");
  const configured = models.find((model) => model.provider === selection?.provider && model.id === selection?.modelId);
  const isCurrent = selection?.provider === currentModel?.provider && selection?.modelId === currentModel?.modelId;
  const levels = [...new Set(["off", ...(isCurrent ? allowedThinkingLevels ?? [] : []), ...(selection ? [selection.thinkingLevel] : [])])];
  const levelName = (level: string) => (copy.levels as Record<string, string>)[level] ?? level;
  const heading = job ? copy.edit : copy.create;

  return <WorkbenchDialog label={heading} close={() => { if (!busy) close(); }} className="wb-automation-dialog">
    <form className="wb-form wb-automation-form" aria-busy={busy || undefined} onSubmit={async (event) => {
      event.preventDefault();
      if (!selection || busy) return;
      setError("");
      try {
        const commands = role === "executor" ? [...new Set(commandText.split("\n").map((line) => line.trim()).filter(Boolean))] : [];
        await onSave({ title, instructions, role, selection, triggers: automationTriggers(triggers), ...(commands.length ? { commands } : {}) });
      } catch (failure) {
        setError(issueText(copy, failure));
      }
    }}>
      <DialogHeader title={heading} copy={copy} close={close} disabled={busy} />
      <div className="wb-form-body">
        <label className="wb-field">{copy.title}<input className="wb-input" data-field="title" data-autofocus required maxLength={120} value={title} onChange={(event) => setTitle(event.currentTarget.value)} /></label>
        <label className="wb-field">{copy.instructions}<textarea className="wb-textarea" data-field="instructions" required maxLength={32_000} value={instructions}
          onChange={(event) => setInstructions(event.currentTarget.value)} /></label>
        <div className="wb-form-row">
          <div className="wb-field wb-automation-role"><span>{copy.role}</span>
            <MenuSelect label={copy.role} field="role" value={role} onChange={(value) => setRole(value as AutomationDefinition["role"])}
              options={[{ value: "executor", label: copy.executor }, { value: "reviewer", label: copy.reviewer }]} />
          </div>
          <div className="wb-field"><span>{copy.model}</span>
            <MenuSelect label={copy.model} field="model" value={selection ? modelKey(selection.provider, selection.modelId) : ""} onChange={(value) => {
              const model = models.find((item) => modelKey(item.provider, item.id) === value);
              const level = model?.provider === currentModel?.provider && model?.id === currentModel?.modelId ? currentModel?.thinkingLevel : "off";
              setSelection(model ? { provider: model.provider, modelId: model.id, thinkingLevel: level ?? "off" } : undefined);
            }} options={[{ value: "", label: copy.chooseModel },
              ...(selection && !configured ? [{ value: modelKey(selection.provider, selection.modelId), label: selection.modelId, detail: selection.provider }] : []),
              ...models.map((model) => ({ value: modelKey(model.provider, model.id), label: model.name, detail: model.provider }))]} />
          </div>
          {selection && levels.length > 1 ? <div className="wb-field"><span>{copy.thinking}</span>
            <MenuSelect label={copy.thinking} field="thinking" value={selection.thinkingLevel} onChange={(level) => setSelection({ ...selection, thinkingLevel: level })}
              options={levels.map((level) => ({ value: level, label: levelName(level) }))} />
          </div> : null}
        </div>
        <fieldset className="wb-card wb-automation-triggers">
          <legend>{copy.triggerCount}</legend>
          <div className="wb-form-row">
            <div className="wb-field"><span>{copy.schedule}</span>
              <MenuSelect label={copy.schedule} field="schedule" value={triggers.scheduleMode} onChange={(value) => setTriggers({ ...triggers, scheduleMode: value as typeof triggers.scheduleMode })}
                options={[{ value: "none", label: copy.none }, { value: "calendar", label: copy.calendar }, { value: "interval", label: copy.interval }]} />
            </div>
            {triggers.scheduleMode === "calendar" ? <>
              {/* A 24-hour time from two menus (the OS clock field shows AM/PM and ignores the app language) and a zone picked from the real list. */}
              <div className="wb-field wb-automation-time" role="group" aria-label={copy.wallTime}><span>{copy.wallTime}</span>
                <div className="wb-automation-time-pair">
                  <MenuSelect label={copy.hour} field="hour" value={triggers.wallTime.slice(0, 2)} options={HOURS}
                    onChange={(hour) => setTriggers({ ...triggers, wallTime: hour + triggers.wallTime.slice(2) })} />
                  <span aria-hidden="true">:</span>
                  <MenuSelect label={copy.minute} field="minute" value={triggers.wallTime.slice(3, 5)} options={minuteOptions(triggers.wallTime.slice(3, 5))}
                    onChange={(minute) => setTriggers({ ...triggers, wallTime: triggers.wallTime.slice(0, 3) + minute })} />
                </div>
              </div>
              <div className="wb-field"><span>{copy.zone}</span>
                <MenuSelect label={copy.zone} field="zone" value={triggers.timeZone} options={timeZoneOptions(triggers.timeZone)}
                  onChange={(timeZone) => setTriggers({ ...triggers, timeZone })} />
              </div>
            </> : null}
            {triggers.scheduleMode === "interval" ? <label className="wb-field">{copy.frequency}<input className="wb-input" type="number" min={1} max={10_080} required
              value={triggers.interval} onChange={(event) => setTriggers({ ...triggers, interval: event.currentTarget.value })} /></label> : null}
          </div>
          {triggers.scheduleMode === "calendar" ? <fieldset className="wb-automation-days">
            <legend>{copy.weekdays}</legend>
            {copy.days.map((day, index) => <label key={day} className="wb-check-row">
              <input type="checkbox" checked={triggers.weekdays.includes(index)} onChange={(event) => {
                setTriggers({ ...triggers, weekdays: event.currentTarget.checked
                  ? [...triggers.weekdays, index] : triggers.weekdays.filter((selected) => selected !== index) });
              }} />{day}
            </label>)}
          </fieldset> : null}
        </fieldset>
        <details className="wb-disclosure wb-automation-advanced">
          <summary>{copy.advanced}</summary>
          <div className="wb-automation-advanced-body">
            {role === "executor" ? <label className="wb-field">{copy.commands}<textarea className="wb-textarea" data-field="commands" spellCheck={false} value={commandText} aria-describedby="wb-automation-commands-help"
              onChange={(event) => setCommandText(event.currentTarget.value)} /><small id="wb-automation-commands-help">{copy.commandsHelp}</small></label> : null}
            <label className="wb-field">{copy.gitRef}<input className="wb-input" data-field="git-ref" placeholder="HEAD" maxLength={256} value={triggers.gitRef}
              onChange={(event) => setTriggers({ ...triggers, gitRef: event.currentTarget.value })} /></label>
            <label className="wb-field">{copy.paths}<textarea className="wb-textarea" data-field="paths" maxLength={8_016} value={triggers.paths}
              onChange={(event) => setTriggers({ ...triggers, paths: event.currentTarget.value })} /></label>
            <label className="wb-check-row"><input type="checkbox" checked={triggers.webhook}
              onChange={(event) => setTriggers({ ...triggers, webhook: event.currentTarget.checked })} />{copy.webhook}</label>
          </div>
        </details>
        {error || issue ? <p className="wb-error" role="alert">{error || issue}</p> : null}
        <p className="wb-automation-meta">{copy.newHelp}</p>
      </div>
      <footer className="wb-form-footer"><button className="wb-btn" type="button" disabled={busy} onClick={close}>{copy.cancel}</button>
        <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || !selection}>{copy.save}</button></footer>
    </form>
  </WorkbenchDialog>;
}

function AutomationWebhookDialog({ copy, job, origin, busy, issue, rotate, close }: {
  copy: AutomationCopy; job: AutomationJob; origin?: string; busy: boolean; issue?: string;
  rotate: () => Promise<AutomationWebhookToken | undefined>; close: () => void;
}) {
  const [secret, setSecret] = useState<AutomationWebhookToken>();
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  const endpoint = secret?.url ?? (origin && job.enabled ? origin + "/v1/automations/" + job.id : undefined);
  return <WorkbenchDialog label={copy.rotateTitle} close={close} className="wb-automation-dialog">
    <div className="wb-form">
      <DialogHeader title={copy.rotateTitle} copy={copy} close={close} />
      <div className="wb-form-body">
      <p className="wb-automation-meta">{copy.rotateHelp}</p>
      {endpoint ? <label className="wb-field">{copy.endpoint}<code className="wb-automation-value">{endpoint}</code></label> : <p>{copy.endpointPending}</p>}
      {secret ? <>
        <p>{copy.tokenOnce}</p>
        {revealed ? <code className="wb-automation-value">{secret.token}</code> : null}
        <div className="wb-automation-actions">
          <button className="wb-btn" type="button" onClick={() => setRevealed((value) => !value)}>{revealed ? copy.conceal : copy.reveal}</button>
          {revealed ? <button className="wb-btn" type="button" onClick={async () => {
            setError(false);
            try { await navigator.clipboard.writeText(secret.token); setCopied(true); } catch { setError(true); }
          }}>{copied ? copy.copied : copy.copy}</button> : null}
        </div>
      </> : <button type="button" className="wb-btn wb-automation-token-create" disabled={busy} onClick={async () => {
        const result = await rotate();
        if (result) setSecret(result);
      }}>{copy.createToken}</button>}
      {error || issue ? <p className="wb-error" role="alert">{issue ?? copy.error}</p> : null}
      </div>
      <footer className="wb-form-footer"><button className="wb-btn" type="button" onClick={close}>{copy.close}</button></footer>
    </div>
  </WorkbenchDialog>;
}

function AutomationReportView({ copy, locale, item, busy, issue, close, review, merge, replan, escalate }: {
  copy: AutomationCopy; locale: Locale; item: AutomationTriage; busy: boolean; issue?: string; close: () => void;
  review: (decision: AutomationReview["decision"]) => Promise<boolean>;
  merge?: () => Promise<boolean>;
  replan?: (feedback: string) => Promise<{ ok: boolean; runId?: string } | undefined>;
  escalate?: () => Promise<{ ok: boolean; prompt: string; cwd?: string } | undefined>;
}) {
  const merged = item.report.merge;
  const [replanOpen, setReplanOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [replanNotice, setReplanNotice] = useState("");
  const [escalated, setEscalated] = useState<{ prompt: string; cwd?: string } | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  return <WorkbenchDialog label={copy.details} close={close} className="wb-automation-dialog wb-automation-report">
    <div className="wb-form">
      <DialogHeader title={<>{item.receipt.jobTitle} <ReceiptState receipt={item.receipt} copy={copy} /></>} copy={copy} close={close} />
      <div className="wb-form-body">
      <p className="wb-automation-meta">{copy[item.state]}</p>
      {issue ? <p className="wb-error" role="alert">{issue}</p> : null}
      {replanNotice ? <p className="wb-automation-meta" role="status">{replanNotice}</p> : null}
      <dl className="wb-automation-evidence">
        {item.receipt.finishedAt ? <div><dt>{copy.terminated}</dt><dd>{dateText(locale, item.receipt.finishedAt)}</dd></div> : null}
        {item.receipt.binding?.branch ? <div><dt>{copy.git}</dt><dd>{refLabel(item.receipt.binding.branch, copy)}</dd></div> : null}
        {item.report.result?.exitCode !== undefined ? <div><dt>{copy.processExit}</dt><dd>{item.report.result.exitCode}</dd></div> : null}
        {item.report.result?.stdoutBytes !== undefined ? <div><dt>{copy.output}</dt><dd>{item.report.result.stdoutBytes}</dd></div> : null}
      </dl>
      {item.report.diffIssue ? <p className="wb-error">{issueText(copy, item.report.diffIssue)}</p> : null}
      {item.diff ? <section className="wb-automation-diff">
        <h3>{copy.diff} <span>{item.diff.changes} {copy.changes}</span></h3>
        {item.diff.preview ? <pre tabIndex={0}>{item.diff.preview}</pre> : <p className="wb-automation-meta">{copy.noChanges}</p>}
        {item.diff.binary ? <p className="wb-automation-meta">{copy.binary}</p> : null}
        {item.diff.truncated ? <p className="wb-automation-meta">{copy.truncated}</p> : null}
      </section> : null}
      {merged ? <section className="wb-automation-merge" aria-label={copy.mergeTitle}>
        <h3>{copy.mergeTitle}</h3>
        {merged.applied ? <p role="status">{copy.mergedInto.replace("{n}", String(merged.files.length))} · {dateText(locale, merged.appliedAt)}</p>
          : <><p className="wb-error" role="alert">{copy.mergeBlocked}</p>
            <ul>{merged.blocked.map((file) => <li key={file}><code>{file}</code></li>)}</ul></>}
        {merged.applied ? <ul>{merged.files.map((file) => <li key={file.path}><code>{file.path}</code> <span>+{file.added} −{file.removed}</span></li>)}</ul> : null}
      </section> : null}
      {replanOpen && replan ? <section className="wb-automation-followup" aria-label={copy.replanTitle}>
        <h3>{copy.replanTitle}</h3>
        <label className="wb-field">{copy.replanLabel}
          <textarea className="wb-textarea" data-field="replan-feedback" rows={3} maxLength={16_000}
            placeholder={copy.replanPlaceholder} value={feedback} onChange={(event) => setFeedback(event.currentTarget.value)} />
        </label>
        <div className="wb-automation-followup-actions">
          <button className="wb-btn wb-btn--ghost" type="button" disabled={busy} onClick={() => setReplanOpen(false)}>{copy.cancel}</button>
          <button className="wb-btn wb-btn--primary" type="button" disabled={busy || !feedback.trim()} onClick={async () => {
            const reply = await replan(feedback.trim());
            if (reply?.ok) {
              setFeedback("");
              setReplanOpen(false);
              setReplanNotice(copy.replanQueued);
            }
          }}>{copy.replanSubmit}</button>
        </div>
      </section> : null}
      {escalated ? <section className="wb-automation-followup" aria-label={copy.escalateTitle}>
        <h3>{copy.escalateTitle}</h3>
        <p className="wb-automation-meta" role="status">{copy.escalateDone}</p>
        {escalated.cwd ? <p className="wb-automation-meta">{copy.escalateCwd}: <code>{escalated.cwd}</code></p> : null}
        <pre tabIndex={0}>{escalated.prompt}</pre>
        <div className="wb-automation-followup-actions">
          <button className="wb-btn" type="button" onClick={async () => {
            try { await navigator.clipboard.writeText(escalated.prompt); setCopiedPrompt(true); } catch { /* clipboard optional */ }
          }}>{copiedPrompt ? copy.copied : copy.copyPrompt}</button>
        </div>
      </section> : null}
      </div>
      <footer className="wb-form-footer">
        <button className="wb-btn" type="button" onClick={close}>{copy.close}</button>
        {replan ? <button className="wb-btn wb-btn--ghost" type="button" data-action="replan" disabled={busy}
          onClick={() => { setReplanNotice(""); setReplanOpen((open) => !open); }}>
          <RotateCcw size={14} aria-hidden="true" />{copy.replan}
        </button> : null}
        {escalate ? <button className="wb-btn wb-btn--ghost" type="button" data-action="escalate" disabled={busy}
          onClick={async () => {
            const result = await escalate();
            if (result?.ok) {
              setEscalated({ prompt: result.prompt, cwd: result.cwd });
              setCopiedPrompt(false);
              try { await navigator.clipboard.writeText(result.prompt); setCopiedPrompt(true); } catch { /* clipboard optional */ }
              window.dispatchEvent(new CustomEvent("beichen:escalate-automation", { detail: result }));
            }
          }}>
          <ArrowUpRight size={14} aria-hidden="true" />{copy.escalate}
        </button> : null}
        {item.state === "pending" ? <button className="wb-btn wb-btn--ghost" type="button" disabled={busy} onClick={() => void review("dismissed")}>{copy.dismiss}</button> : null}
        {canApproveAutomation(item) ? <button className="wb-btn wb-btn--primary" type="button" disabled={busy} onClick={() => void review("approved")}>{copy.approve}</button> : null}
        {merge && item.state === "approved" && item.diff && !item.diff.truncated && item.diff.changes > 0
          ? <button className="wb-btn wb-btn--primary" type="button" disabled={busy} onClick={() => void merge()}>{copy.merge}</button> : null}
      </footer>
    </div>
  </WorkbenchDialog>;
}

export function AutomationPanel(props: AutomationPanelProps) {
  return <AutomationProjectPanel key={props.projectRoot} {...props} />;
}

function AutomationProjectPanel({ api, locale, projectRoot, models, currentModel, allowedThinkingLevels }: AutomationPanelProps) {
  const copy = automationCopy(locale);
  const [snapshot, setSnapshot] = useState(EMPTY);
  const [tab, setTab] = useState<"jobs" | "runs" | "inbox">("jobs");
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<unknown>();
  const lock = useRef(false);
  const sequence = useRef(0);
  const requests = useRef(new Map<string, string>());
  const refresh = useCallback(async () => {
    const token = ++sequence.current;
    try {
      const next = await api.list();
      if (sequence.current === token) { setSnapshot(next); setLoaded(true); }
    } catch (failure) {
      if (sequence.current === token) setError(failure);
    }
  }, [api]);
  useEffect(() => {
    void refresh();
    const unsubscribe = api.onChange?.(() => { void refresh(); });
    return () => { sequence.current++; unsubscribe?.(); };
  }, [api, refresh]);

  async function action<T>(operation: () => Promise<T>): Promise<T | undefined> {
    if (lock.current) return undefined;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const result = await operation();
      await refresh();
      return result;
    } catch (failure) {
      setError(failure);
      await refresh();
      return undefined;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const close = () => { if (!lock.current) { setDialog(undefined); setError(undefined); } };
  const startNow = (job: AutomationJob) => action(async () => {
    const requestId = requests.current.get(job.id) ?? crypto.randomUUID();
    requests.current.set(job.id, requestId);
    const result = await api.run({ id: job.id, revision: job.revision, requestId });
    requests.current.delete(job.id);
    setTab("runs");
    return result;
  });
  const pending = snapshot.triage.filter((item) => item.state === "pending").length;
  const tabCounts = { jobs: snapshot.jobs.length, runs: snapshot.receipts.length, inbox: pending };
  const inspected = dialog?.kind === "review" ? snapshot.triage.find((item) => item.receipt.id === dialog.receiptId) : undefined;
  const issue = error ? issueText(copy, error) : undefined;
  const inspectionError = issue ? <p className="wb-error" role="alert">{issue}</p> : null;
  const dialogJob = dialog && "job" in dialog && dialog.job ? snapshot.jobs.find((job) => job.id === dialog.job?.id) ?? dialog.job : undefined;

  return <section className="wb-automation-panel" aria-label={copy.heading}>
    <header className="wb-automation-header">
      <div>
        <h2>{copy.heading}</h2>
        <p title={projectRoot}>{projectRoot.split(/[\\/]/).filter(Boolean).at(-1) ?? projectRoot}
          {loaded ? " · " + snapshot.jobs.filter((job) => job.enabled).length + " " + copy.activeCount : ""}</p>
      </div>
      <div className="wb-automation-actions">
        <WorkbenchIconButton label={copy.refresh} onClick={() => { setError(undefined); void refresh(); }}><RefreshCw size={15} /></WorkbenchIconButton>
        <button type="button" className="wb-btn wb-btn--primary wb-automation-primary" onClick={() => { setError(undefined); setDialog({ kind: "edit" }); }}>
          <Plus size={15} />{copy.create}
        </button>
      </div>
    </header>
    <nav aria-label={copy.heading} className="wb-segmented wb-automation-tabs">
      {(["jobs", "runs", "inbox"] as const).map((key) => <button type="button" className="wb-segment" key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>
        {copy[key]}{tabCounts[key] ? <span>{tabCounts[key]}</span> : null}
      </button>)}
    </nav>
    {!dialog ? inspectionError : null}
    {snapshot.webhookIssue ? <p className="wb-automation-meta">{copy.webhookIssue}</p> : null}
    {tab === "jobs" ? <ul className="wb-automation-list">
      {snapshot.jobs.map((job) => <li key={job.id}>
        <div className="wb-automation-job">
          <div className="wb-automation-title-row">
            <strong>{job.title}</strong><span data-state={job.enabled ? "succeeded" : "idle"} className="wb-automation-state">
              {job.enabled ? copy.enabled : copy.paused}
            </span>
          </div>
          <div className="wb-automation-sources">
            {job.triggers.schedule ? <span><CalendarClock size={13} />{job.nextDueAt
              ? copy.next + " " + dateText(locale, job.nextDueAt, job.triggers.schedule.kind === "calendar" ? job.triggers.schedule.timeZone : undefined)
              : scheduleText(copy, job.triggers.schedule)}</span> : null}
            {job.triggers.gitRef ? <span><GitBranch size={13} />{refLabel(job.triggers.gitRef, copy)}</span> : null}
            {job.triggers.paths?.length ? <span><FolderOpen size={13} />{(job.triggers.paths.length === 1 ? copy.fileOne : copy.fileMany).replace("{n}", String(job.triggers.paths.length))}</span> : null}
            {job.triggers.webhook ? <span><Webhook size={13} />{copy.webhookEvent}</span> : null}
            {!Object.keys(job.triggers).length ? <span>{copy.manual}</span> : null}
          </div>
          {job.watchIssues?.map((code) => <p className="wb-automation-meta" key={code}>{issueText(copy, code)}</p>)}
        </div>
        <div className="wb-automation-actions">
          <button className="wb-btn" type="button" disabled={busy} onClick={() => { setError(undefined); setDialog({ kind: "edit", job }); }}>{copy.edit}</button>
          {job.triggers.webhook ? <WorkbenchIconButton label={copy.rotate} onClick={() => { setError(undefined); setDialog({ kind: "webhook", job }); }}>
            <Webhook size={15} /></WorkbenchIconButton> : null}
          {job.enabled ? <button className="wb-btn" type="button" disabled={busy} onClick={() => void startNow(job)}><Play size={13} />{copy.run}</button> : null}
          {/* The one state of a job is a switch at the right edge: turning it on asks first (background runs need an explicit yes). */}
          <Switch checked={job.enabled} disabled={busy} label={(job.enabled ? copy.pause : copy.enable) + " · " + job.title}
            onChange={(on) => { if (on) { setError(undefined); setDialog({ kind: "enable", job }); } else void action(() => api.enable({ id: job.id, revision: job.revision, enabled: false })); }} />
        </div>
      </li>)}
      {loaded && !snapshot.jobs.length ? <li className="wb-automation-empty">{copy.emptyJobs}</li> : null}
    </ul> : null}
    {tab === "runs" ? <ul className="wb-automation-list">
      {snapshot.receipts.map((receipt) => <li key={receipt.id}>
        <div className="wb-automation-job">
          <div className="wb-automation-title-row"><strong>{receipt.jobTitle}</strong><ReceiptState receipt={receipt} copy={copy} /></div>
          <div className="wb-automation-sources">
            <span>{receiptLabel(receipt, copy, locale)}</span><span>{dateText(locale, receipt.receivedAt)}</span>
          </div>
          {receipt.issue ? <p className="wb-automation-meta">{issueText(copy, receipt.issue)}</p> : null}
          {receipt.trigger.kind === "schedule" && receipt.trigger.coalescedFrom ? <p className="wb-automation-meta">{copy.restored}</p> : null}
        </div>
        <div className="wb-automation-actions">
          {canCancelAutomation(receipt) ? <button type="button" className="wb-icon-btn" title={copy.stop} aria-label={copy.stop} disabled={busy}
            onClick={() => void action(() => api.cancel({ receiptId: receipt.id }))}><Square size={15} /></button> : null}
          {snapshot.triage.some((item) => item.receipt.id === receipt.id) ? <button className="wb-btn" type="button"
            onClick={() => { setError(undefined); setDialog({ kind: "review", receiptId: receipt.id }); }}>{copy.details}<ChevronRight size={15} /></button> : null}
        </div>
      </li>)}
      {loaded && !snapshot.receipts.length ? <li className="wb-automation-empty">{copy.emptyRuns}</li> : null}
    </ul> : null}
    {tab === "inbox" ? <ul className="wb-automation-list">
      {snapshot.triage.map((item) => <li key={item.receipt.id}>
        <div className="wb-automation-job">
          <div className="wb-automation-title-row"><strong>{item.receipt.jobTitle}</strong><ReceiptState receipt={item.receipt} copy={copy} /></div>
          <div className="wb-automation-sources"><span>{copy[item.state]}</span>
            {item.diff ? <span>{item.diff.changes} {copy.changes}</span> : null}</div>
        </div>
        <button className="wb-btn" type="button" onClick={() => { setError(undefined); setDialog({ kind: "review", receiptId: item.receipt.id }); }}>
          {copy.details}<ChevronRight size={15} /></button>
      </li>)}
      {loaded && !snapshot.triage.length ? <li className="wb-automation-empty">{copy.emptyInbox}</li> : null}
    </ul> : null}
    {dialog?.kind === "edit" ? <AutomationEditor copy={copy} models={models} currentModel={currentModel}
      allowedThinkingLevels={allowedThinkingLevels} job={dialog.job} busy={busy} issue={issue} close={close} onSave={async (definition) => {
        const job = dialog.job;
        const reply = await action(() => job ? api.update({ id: job.id, revision: job.revision, definition }) : api.create(definition));
        if (reply) close();
        return Boolean(reply);
      }} /> : null}
    {dialog?.kind === "enable" ? <WorkbenchDialog label={copy.enableTitle} close={close} className="wb-automation-dialog">
      <div className="wb-form">
        <DialogHeader title={copy.enableTitle} copy={copy} close={close} />
        <div className="wb-form-body">
          <p className="wb-automation-meta">{copy.enableHelp}</p>
          <p className="wb-automation-meta">{models.find((item) => item.provider === dialog.job.selection.provider && item.id === dialog.job.selection.modelId)?.name ?? dialog.job.selection.modelId} · {copy.thinking} {((copy.levels as Record<string, string>)[dialog.job.selection.thinkingLevel] ?? dialog.job.selection.thinkingLevel).toLowerCase()}</p>
          {inspectionError}
        </div>
        <footer className="wb-form-footer"><button className="wb-btn" type="button" onClick={close}>{copy.cancel}</button>
          <button className="wb-btn wb-btn--primary" type="button" disabled={busy} onClick={async () => {
            if (await action(() => api.enable({ id: dialog.job.id, revision: dialog.job.revision, enabled: true }))) close();
          }}>{copy.enable}</button></footer>
      </div>
    </WorkbenchDialog> : null}
    {dialog?.kind === "webhook" && dialogJob ? <AutomationWebhookDialog copy={copy} job={dialogJob}
      origin={snapshot.webhookOrigin} busy={busy} issue={issue} close={close} rotate={() => action(() => api.rotateWebhook({ id: dialogJob.id, revision: dialogJob.revision }))} /> : null}
    {inspected ? <AutomationReportView copy={copy} locale={locale} item={inspected} busy={busy} issue={issue} close={close}
      review={async (decision) => {
        const reply = await action(() => api.review({ receiptId: inspected.receipt.id, revision: inspected.revision, decision }));
        return Boolean(reply);
      }}
      merge={api.merge ? async () => Boolean(await action(() => api.merge!({ receiptId: inspected.receipt.id, revision: inspected.revision }))) : undefined}
      replan={api.replan ? (notes) => action(() => api.replan!({ reportId: inspected.receipt.id, feedback: notes })) : undefined}
      escalate={api.escalate ? () => action(() => api.escalate!({ reportId: inspected.receipt.id })) : undefined} /> : null}
  </section>;
}
