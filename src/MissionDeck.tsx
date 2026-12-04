import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Ban, Check, ChevronRight, Clock, FileDiff, FileText, MoreHorizontal, Play, TriangleAlert, X } from "lucide-react";
import { ShellMenuButton, type ShellMenuItem } from "./shell/ShellMenu";
import { WorkbenchDialog } from "./WorkbenchControls";
import { ArtifactDocument } from "./ArtifactDocument";
import { artifactText } from "./artifactCopy";
import { missionText, type MissionText } from "./missionCopy";
import { missionSchedulerIssue } from "./missionState";
import { missionActivity, missionRowMeta, missionTone } from "./missionRowText";
import { MissionTaskDiffViewer } from "./MissionDagView";
import type {
  MissionApproval, MissionApprovalReply, MissionEvent, MissionInboxItem, MissionSchedulerLimits, MissionTaskResult, MissionWait, MissionRun,
} from "./missionTypes";
import type { ArtifactMetadata, ArtifactRecord } from "../electron/artifacts/contracts";
import type { Locale } from "./types";
import "./artifacts.css";

const errorText = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : String(error);

/** A modal dialog opens on its first control, not on the close button: the element marked data-autofocus takes focus once the dialog is shown. */
export function useDialogAutofocus() {
  useEffect(() => {
    const timer = window.setTimeout(() => document.querySelector<HTMLElement>("dialog[open] [data-autofocus]")?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, []);
}

/** A wall clock that only ticks while something on screen is running. */
export function useMissionClock(active: boolean, interval = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), interval);
    return () => window.clearInterval(timer);
  }, [active, interval]);
  return now;
}

export function MissionApprovalDialog({ approval, text, close, send }: {
  approval: MissionApproval;
  text: MissionText;
  close: () => void;
  send: (reply: MissionApprovalReply) => Promise<void>;
}) {
  useDialogAutofocus();
  const [value, setValue] = useState(approval.method === "select" ? approval.options?.[0] ?? "" : approval.prefill ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const submit = async (reply: Omit<MissionApprovalReply, "taskId" | "requestId">) => {
    if (pending || approval.state !== "pending") return;
    setPending(true);
    setError("");
    try {
      await send({ ...reply, taskId: approval.taskId, requestId: approval.id });
    } catch (failure) {
      setError(errorText(failure));
      setPending(false);
    }
  };
  return (
    <WorkbenchDialog label={approval.title} className="wb-mission-decision" close={() => { if (!pending) close(); }}>
      <form className="wb-form" onSubmit={(event) => {
        event.preventDefault();
        void submit(approval.method === "confirm" ? { confirmed: true } : { value });
      }}>
        <header className="wb-form-header">
          <h2>{approval.title}</h2>
          <button type="button" className="wb-icon-btn" aria-label={text.close} title={text.close} disabled={pending} onClick={close}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="wb-form-body">
          {approval.message ? <p className="wb-mission-request-text">{approval.message}</p> : null}
          {approval.method === "input" ? <label className="wb-field">{text.response}<input className="wb-input" data-autofocus value={value}
            onChange={(event) => setValue(event.currentTarget.value)} /></label> : null}
          {approval.method === "editor" ? <label className="wb-field">{text.response}<textarea className="wb-textarea" data-autofocus rows={6} value={value}
            onChange={(event) => setValue(event.currentTarget.value)} /></label> : null}
          {approval.method === "select" ? <fieldset className="wb-card wb-mission-choices">
            <legend>{text.response}</legend>
            {approval.options?.map((option, index) => <label key={index} className="wb-check-row">
              <input type="radio" name="mission-decision" data-autofocus={index === 0 ? "" : undefined} checked={value === option}
                onChange={() => setValue(option)} />{option}
            </label>)}
          </fieldset> : null}
          {error ? <p className="wb-error" role="alert">{error}</p> : null}
        </div>
        <footer className="wb-form-footer">
          <button className="wb-btn wb-btn--ghost" type="button" disabled={pending || approval.state !== "pending"} onClick={() => void submit(
            approval.method === "confirm" ? { confirmed: false } : { cancelled: true },
          )}>{approval.method === "confirm" ? text.deny : text.dismissRequest}</button>
          <button className="wb-btn wb-btn--primary" type="submit" disabled={pending || approval.state !== "pending" || (approval.method === "select" && !value)}>
            {approval.method === "confirm" ? text.approve : text.submit}
          </button>
        </footer>
      </form>
    </WorkbenchDialog>
  );
}

// A worker's question reaches the owner on the task's own row: "Needs you" in the sidebar is the only inbox, so the
// Agents page has no inbox of its own. One shared list (one IPC read, refreshed when tasks change) serves every row.
const questionListeners = new Set<() => void>();
let questionCache: MissionInboxItem[] = [];
let questionStop: (() => void) | undefined;
let questionTimer: number | undefined;
let questionSequence = 0;
const questionKey = (items: readonly MissionInboxItem[]) => items.map((item) => `${item.taskId}:${item.id}:${item.state}:${item.connected}`).join("|");

async function loadQuestions() {
  const cursor = ++questionSequence;
  const items = await (window.beichen.missionControl?.inbox() ?? Promise.resolve([] as MissionInboxItem[]));
  if (cursor !== questionSequence) return;
  if (questionKey(items) === questionKey(questionCache)) return;
  questionCache = items;
  for (const listener of questionListeners) listener();
}

function subscribeQuestions(listener: () => void) {
  questionListeners.add(listener);
  if (questionListeners.size === 1) {
    const schedule = () => {
      window.clearTimeout(questionTimer);
      questionTimer = window.setTimeout(() => { void loadQuestions().catch(() => undefined); }, 80);
    };
    const remove = window.beichen.onWorkbenchTasks?.(schedule);
    questionStop = () => { remove?.(); window.clearTimeout(questionTimer); };
    schedule();
  }
  return () => {
    questionListeners.delete(listener);
    if (!questionListeners.size) { questionSequence++; questionStop?.(); questionStop = undefined; questionCache = []; }
  };
}

const useMissionQuestions = () => useSyncExternalStore(subscribeQuestions, () => questionCache);

/** "Answer" on the row of a task that waits for a decision; it opens the worker's question. Nothing renders when there is none. */
export function MissionAnswerButton({ taskId, locale }: { taskId: string; locale: Locale }) {
  const text = missionText(locale);
  const question = useMissionQuestions().find((item) => item.taskId === taskId && item.state === "pending");
  const [asking, setAsking] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const live = asking && question?.id === asking ? question : undefined;
  if (!question && !notice) return null;
  return (
    <>
      {question ? (
        <button type="button" className="wb-btn wb-mission-answer" data-request={question.id}
          disabled={!question.connected || !window.beichen.replyWorkbenchMissionApproval}
          title={!question.connected ? text.answeredElsewhere : question.title} onClick={() => { setNotice(""); setAsking(question.id); }}>{text.answer}</button>
      ) : null}
      {notice ? <span className="wb-mission-answer-note" role="status">{notice}</span> : null}
      {live ? <MissionApprovalDialog approval={live} text={text} close={() => setAsking(null)} send={async (reply) => {
        const result = await window.beichen.replyWorkbenchMissionApproval?.(reply);
        if (result?.submitted !== true) throw new Error(text.waiting);
        setAsking(null);
        setNotice(text.responseSent);
        await loadQuestions();
      }} /> : null}
    </>
  );
}

/** Read-only view of the artifacts a worker published under its own task scope. */
export function MissionArtifactsDialog({ taskId, title, locale, close }: {
  taskId: string; title: string; locale: Locale; close: () => void;
}) {
  const text = missionText(locale);
  const [items, setItems] = useState<ArtifactMetadata[] | null>(null);
  const [selected, setSelected] = useState("");
  const [artifact, setArtifact] = useState<ArtifactRecord | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void window.beichen.missionControl?.taskArtifacts(taskId).then((list) => {
      if (!active) return;
      setItems(list);
      setSelected((current) => current || list[0]?.id || "");
    }, (failure) => { if (active) { setItems([]); setError(errorText(failure)); } });
    return () => { active = false; };
  }, [taskId]);
  useEffect(() => {
    if (!selected) { setArtifact(null); return; }
    let active = true;
    setArtifact(null);
    void window.beichen.missionControl?.taskArtifact({ taskId, id: selected }).then((record) => {
      if (active) setArtifact(record);
    }, (failure) => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, [selected, taskId]);
  return (
    <WorkbenchDialog label={`${text.artifacts} · ${title}`} className="wb-mission-artifacts" close={close}>
      <div className="wb-form">
        <header className="wb-form-header">
          <h2><FileText size={16} aria-hidden="true" />{text.artifacts} · {title}</h2>
          <button type="button" className="wb-icon-btn" aria-label={text.close} title={text.close} onClick={close}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="wb-form-body">
        {items === null ? <p className="wb-empty" role="status">{text.loadingArtifacts}</p> : null}
        {items?.length === 0 && !error ? <p className="wb-empty" role="status">{text.noArtifacts}</p> : null}
        {items?.length ? <div className="wb-tabs wb-mission-artifact-tabs" role="tablist" aria-label={text.artifacts}>
          {items.map((item) => <button type="button" role="tab" className="wb-tab" key={item.id} aria-selected={item.id === selected}
            onClick={() => setSelected(item.id)}>
            {item.title}
          </button>)}
        </div> : null}
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        {artifact ? <div className="wb-mission-artifact-body" role="tabpanel">
          <ArtifactDocument key={artifact.id + ":" + artifact.revision} artifact={artifact} text={artifactText(locale)} locale={locale} current />
        </div> : null}
        </div>
      </div>
    </WorkbenchDialog>
  );
}

/** Embedded Worktree Diff dialog for inspecting a task's real Git diff without leaving Mission Control. */
export function MissionTaskDiffDialog({ taskId, title, locale, close }: {
  taskId: string; title: string; locale: Locale; close: () => void;
}) {
  const text = missionText(locale);
  return (
    <WorkbenchDialog label={`${text.worktreeDiff} · ${title}`} className="wb-mission-artifacts" close={close}>
      <div className="wb-form">
        <header className="wb-form-header">
          <h2><FileDiff size={16} aria-hidden="true" />{text.worktreeDiff} · {title}</h2>
          <button type="button" className="wb-icon-btn" aria-label={text.close} title={text.close} onClick={close}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="wb-form-body">
          <MissionTaskDiffViewer taskId={taskId} locale={locale} />
        </div>
      </div>
    </WorkbenchDialog>
  );
}

/** The words after an event's label: the worker's role for a start, what it is doing for a tool; ids, models and exit codes stay out. */
function eventDetail(event: MissionEvent, text: MissionText, locale: Locale) {
  const data = event.data;
  if (!data) return "";
  if (event.kind === "started" && data.role) return text[data.role];
  if (event.kind === "tool" && data.activeTool) return missionActivity(text, locale, data.activeTool);
  return "";
}

const RUN_LOG_LIMIT = 1200;

/** The native event log of one Mission, including each worker's actual role and model. */
export function MissionRunLog({ missionId, locale, revision, titles = {} }: { missionId: string; locale: Locale; revision: number; titles?: Record<string, string> }) {
  const text = missionText(locale);
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<{ missionId: string; events: MissionEvent[]; truncated: boolean } | null>(null);
  const [error, setError] = useState("");
  const [again, setAgain] = useState(0);
  const cursor = useRef<{ missionId: string; after: number }>({ missionId, after: 0 });
  const loading = useRef(false);
  const queued = useRef(false);
  const mounted = useRef(true);
  const events = log?.missionId === missionId ? log.events : null;
  useEffect(() => () => { mounted.current = false; }, []);
  useEffect(() => {
    cursor.current = { missionId, after: 0 };
    setLog(null);
    setError("");
  }, [missionId]);
  useEffect(() => {
    const api = window.beichen.missionControl;
    if (!open || !api) return;
    if (loading.current) { queued.current = true; return; }
    loading.current = true;
    // Events are append-only, so the log reads only what follows its cursor.
    void (async () => {
      const owner = cursor.current.missionId;
      let after = cursor.current.after;
      const added: MissionEvent[] = [];
      for (let page = 0; page < 4; page++) {
        const batch = await api.events({ missionId: owner, after, limit: 400 });
        added.push(...batch);
        if (batch.length) after = batch.at(-1)!.sequence;
        if (batch.length < 400) break;
      }
      if (!mounted.current || cursor.current.missionId !== owner) return;
      cursor.current = { missionId: owner, after };
      setLog((current) => {
        const previous = current?.missionId === owner ? current.events : [];
        const combined = [...previous, ...added];
        return { missionId: owner, events: combined.slice(-RUN_LOG_LIMIT),
          truncated: Boolean(current?.missionId === owner && current.truncated) || combined.length > RUN_LOG_LIMIT };
      });
      setError("");
    })().catch((failure) => { if (mounted.current) setError(errorText(failure)); }).finally(() => {
      loading.current = false;
      if (queued.current && mounted.current) { queued.current = false; setAgain((value) => value + 1); }
    });
  }, [missionId, open, revision, again]);
  const clock = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { hour: "numeric", minute: "2-digit", second: "2-digit" });
  return (
    <details className="wb-disclosure wb-mission-run-log" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{text.runLog}{events?.length ? ` · ${events.length}` : ""}</summary>
      {open && events === null && !error ? <p className="wb-empty" role="status">{text.loadingRunLog}</p> : null}
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {events?.length === 0 ? <p className="wb-empty">{text.runLogEmpty}</p> : null}
      {log?.missionId === missionId && log.truncated ? <p className="wb-empty">{text.runLogTruncated}</p> : null}
      {events?.length ? <ol>
        {events.map((event) => {
          const label = (text as Record<string, string>)[`event_${event.kind}`] ?? event.kind;
          return <li key={event.sequence} data-kind={event.kind}>
            <time>{clock.format(event.at)}</time>
            <span className="wb-mission-run-what">{titles[event.taskKey] ? <b>{titles[event.taskKey]}</b> : null}<span>{label}</span>{eventDetail(event, text, locale) ? <small>{eventDetail(event, text, locale)}</small> : null}</span>
          </li>;
        })}
      </ol> : null}
    </details>
  );
}

/** The scheduler's current limits (null until read, or when the app has no scheduler); re-read when `revision` changes. */
export function useMissionSchedulerLimits(revision = 0) {
  const [limits, setLimits] = useState<MissionSchedulerLimits | null>(null);
  useEffect(() => {
    const api = window.beichen.missionControl;
    if (!api) return;
    let active = true;
    void api.scheduler().then((value) => { if (active) setLimits(value); }, () => undefined);
    return () => { active = false; };
  }, [revision]);
  return limits;
}

/** App-wide dispatcher limits, applied at the next claim decision. Opened from the Agents header menu. */
export function MissionSchedulerDialog({ locale, close, onApplied }: { locale: Locale; close: () => void; onApplied?: (limits: MissionSchedulerLimits) => void }) {
  const text = missionText(locale);
  const [draft, setDraft] = useState({ concurrency: "", localModelConcurrency: "" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const api = window.beichen.missionControl;
  useEffect(() => {
    if (!api) return;
    let active = true;
    // The form stays read-only until the current limits arrive, so a reply cannot overwrite what the owner has already typed.
    void api.scheduler().then((value) => {
      if (active) setDraft({ concurrency: String(value.concurrency), localModelConcurrency: String(value.localModelConcurrency) });
    }, () => { if (active) setError(text.schedulerUnavailable); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, text.schedulerUnavailable]);
  if (!api) return null;
  return (
    <WorkbenchDialog label={text.scheduler} close={() => { if (!busy) close(); }}>
      <form className="wb-form wb-mission-scheduler" onSubmit={async (event) => {
        event.preventDefault();
        const next = { concurrency: Number(draft.concurrency), localModelConcurrency: Number(draft.localModelConcurrency) };
        const issue = missionSchedulerIssue(next);
        if (issue) { setError(text[issue]); return; }
        setBusy(true);
        setError("");
        try {
          const applied = await api.configureScheduler(next);
          onApplied?.(applied);
          setNotice(text.schedulerSaved);
        } catch (failure) { setError(errorText(failure)); }
        finally { setBusy(false); }
      }}>
        <header className="wb-form-header">
          <h2>{text.scheduler}</h2>
          <button type="button" className="wb-icon-btn" aria-label={text.close} title={text.close} disabled={busy} onClick={close}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="wb-form-body">
        <p className="wb-mission-help">{text.schedulerHelp}</p>
        <div className="wb-form-row">
          <label className="wb-field">{text.concurrency}<input className="wb-input" type="number" min={1} max={10} step={1} required value={draft.concurrency} disabled={loading}
            onChange={(event) => { const value = event.currentTarget.value; setDraft((current) => ({ ...current, concurrency: value })); }} /></label>
          <label className="wb-field">{text.localSlots}<input className="wb-input" type="number" min={1} max={10} step={1} required value={draft.localModelConcurrency} disabled={loading}
            onChange={(event) => { const value = event.currentTarget.value; setDraft((current) => ({ ...current, localModelConcurrency: value })); }} /></label>
        </div>
        {loading ? <p className="wb-empty" role="status">{text.schedulerLoading}</p> : null}
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        {notice ? <p className="wb-empty" role="status">{notice}</p> : null}
        </div>
        <footer className="wb-form-footer">
          <button className="wb-btn" type="button" disabled={busy} onClick={close}>{text.close}</button>
          <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || loading}>{text.apply}</button>
        </footer>
      </form>
    </WorkbenchDialog>
  );
}

// ---- Rows, filters and the status line of the Agents page (one module with the dialogs, so the page loads one shared chunk) ----

/** The 16 px status slot of a row: a pulsing dot while it runs, a tick, a warning, a clock; colour is never the only signal. */
function StatusGlyph({ state }: { state: string }) {
  const tone = missionTone(state);
  return <span className="wb-mission-glyph" data-tone={tone} aria-hidden="true">
    {tone === "done" ? <Check size={14} strokeWidth={2} />
      : tone === "fail" ? <TriangleAlert size={14} strokeWidth={1.75} />
      : tone === "running" ? <i />
      : tone === "wait" ? <i />
      : state === "cancelled" ? <Ban size={14} strokeWidth={1.75} />
      : <Clock size={14} strokeWidth={1.75} />}
  </span>;
}

export interface MissionRowAction { id: string; label: string; icon?: ReactNode; danger?: boolean; disabled?: boolean; onSelect: () => void }

/**
 * One task of a mission, as a human row (kit `.wb-row`): a status glyph, the title, one meta line, and on the right the
 * single action that needs you plus a ⋯ menu. Role, model, worktree and counters sit behind a collapsed "Details".
 */
export function MissionRow({ text, locale, state, title, now, startedAt, finishedAt, activeTool, wait, result, reason, run, answer,
  actions, details, live, extra, onOpen, when, lead }: {
  text: MissionText;
  locale: Locale;
  state: string;
  title: string;
  now: number;
  startedAt?: number;
  finishedAt?: number;
  activeTool?: string;
  wait?: MissionWait;
  result?: MissionTaskResult;
  reason?: string;
  run?: MissionRun;
  /** The Answer button, when the task waits for a decision. */
  answer?: ReactNode;
  actions: MissionRowAction[];
  /** [label, value] pairs for the Details disclosure; the usage line and the reason are added from the task. */
  details: Array<[string, ReactNode]>;
  /** Live output (running tasks) rendered under the row. */
  live?: ReactNode;
  /** Extra content inside Details, such as the structured result. */
  extra?: ReactNode;
  /** Makes the title a button (a saved session that opens on click). */
  onOpen?: () => void;
  /** A date to show when the task has no run time of its own (a saved session). */
  when?: string;
  /** A first word of the meta line, such as the worker's role. */
  lead?: string;
}) {
  const [open, setOpen] = useState(false);
  const liveState = state === "running" || state === "awaiting_input" || state === "cancelling";
  const elapsed = startedAt ? (finishedAt ?? (liveState ? now : undefined) ?? startedAt) - startedAt : undefined;
  const meta = missionRowMeta({ text, locale, state, elapsed, activeTool, wait, result, reason });
  const items: ShellMenuItem[] = actions.map((action) => ({ id: action.id, label: action.label, icon: action.icon, danger: action.danger,
    disabled: action.disabled, onSelect: action.onSelect }));
  const metaParts: ReactNode[] = [];
  const add = (node: ReactNode) => { if (metaParts.length) metaParts.push(" · "); metaParts.push(node); };
  if (lead) add(<span key="lead" className="wb-mission-lead">{lead}</span>);
  if (meta.label) add(<span key="state" className="wb-mission-state" data-tone={missionTone(state)}>{meta.label}</span>);
  if (meta.time || when) add(<time key="time">{meta.time || when}</time>);
  if (meta.next) add(<span key="next" className={state === "running" ? "wb-mission-active-tool" : "wb-mission-next"}>{meta.next}</span>);
  const expandable = details.length > 0 || Boolean(live) || Boolean(extra);
  const rowBody = (
    <>
        <StatusGlyph state={state} />
        <div className="wb-row-text">
          {onOpen ? <button type="button" className="wb-row-title wb-mission-title-button" title={title} onClick={onOpen}>{title}</button>
            : <span className="wb-row-title" title={title}>{title}</span>}
          <span className="wb-row-meta wb-mission-meta" data-tool-calls={run?.toolCalls ?? 0} data-turns={run?.turns ?? 0}>
            {metaParts}
          </span>
        </div>
        <div className="wb-row-control">
          {answer}
          {items.length ? <ShellMenuButton label={`${text.rowActions} · ${title}`} className="wb-icon-btn wb-mission-row-menu" align="end" items={() => items}>
            <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
          </ShellMenuButton> : null}
          {expandable ? <ChevronRight className="wb-mission-chevron" size={14} strokeWidth={1.75} aria-hidden="true" /> : null}
        </div>
    </>
  );
  // The row is the disclosure: a collapsed task is one 56 px row, and its facts, live output and result open under it.
  if (!expandable) return <div className="wb-row wb-selectable wb-mission-task-main">{rowBody}</div>;
  return (
    <details className="wb-mission-details wb-mission-item" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="wb-row wb-selectable wb-mission-task-main" data-selected={open ? "true" : undefined}>{rowBody}</summary>
      <div className="wb-mission-body">
        {live}
        <dl className="wb-mission-facts">
          {details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
        {extra}
      </div>
    </details>
  );
}

/** Sent by the missions panel while the project has no mission yet: its empty state then carries New mission, and the header does not. */
export const MISSIONS_EMPTY_EVENT = "beichen:missions-empty";

export type MissionFilter = "all" | "active" | "waiting" | "finished";
export const MISSION_FILTERS: MissionFilter[] = ["all", "active", "waiting", "finished"];
export const isMissionFilter = (value: unknown): value is MissionFilter => MISSION_FILTERS.includes(value as MissionFilter);

/** Whether a task in `state` belongs to a filter of the segmented control above the list. */
export function inMissionFilter(state: string, filter: MissionFilter) {
  if (filter === "all") return true;
  if (filter === "waiting") return state === "awaiting_input";
  if (filter === "active") return state === "running" || state === "queued" || state === "starting" || state === "cancelling";
  return state === "completed" || state === "failed" || state === "cancelled" || state === "blocked" || state === "interrupted";
}

const fillCopy = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));

/** Surfaces interrupted missions persisted across restarts and resumes only unfinished steps. */
export function MissionResumeBanner({ text }: { text: MissionText }) {
  const [items, setItems] = useState<ResumableMission[]>([]);
  const [resumingId, setResumingId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const api = window.beichen.missionControl;
    if (!api?.resumable) return;
    let active = true;
    let timer: number | undefined;
    const load = () => {
      void api.resumable?.().then(
        (list) => { if (active) setItems(Array.isArray(list) ? list : []); },
        () => { if (active) setItems([]); },
      );
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 80);
    };
    const off = window.beichen.onWorkbenchTasks?.(schedule);
    load();
    return () => {
      active = false;
      window.clearTimeout(timer);
      off?.();
    };
  }, []);

  if (!items.length && !notice && !error) return null;

  return (
    <div className="wb-card wb-mission-resume-banner" role="region" aria-label={text.resumableHeading}
      style={{ display: "grid", gap: "8px", marginBottom: "12px", padding: "10px 12px" }}>
      {items.length ? (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 600, fontSize: "13px" }}>
            <TriangleAlert size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{text.resumableHeading}</span>
          </div>
          {items.map((item) => {
            const busy = resumingId === item.missionId;
            return (
              <div key={item.missionId} data-resumable-mission={item.missionId}
                style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                <div style={{ display: "grid", gap: "2px", minWidth: 0 }}>
                  <strong style={{ fontSize: "13px", fontWeight: 600 }}>{item.title}</strong>
                  <span style={{ fontSize: "12px", color: "var(--wb-meta)" }}>
                    {fillCopy(text.resumableMeta, { completed: item.completedTasks, total: item.totalTasks, pending: item.pendingTasks })}
                  </span>
                </div>
                <button type="button" className="wb-btn wb-btn--primary" disabled={Boolean(resumingId) || !window.beichen.missionControl?.resume}
                  onClick={async () => {
                    if (!window.beichen.missionControl?.resume) return;
                    setResumingId(item.missionId);
                    setError("");
                    setNotice("");
                    try {
                      const result = await window.beichen.missionControl.resume(item.missionId);
                      if (result.ok) {
                        setItems((current) => current.filter((entry) => entry.missionId !== item.missionId));
                        setNotice(fillCopy(text.resumedNotice, { n: result.resumedTasks }));
                      }
                    } catch (failure) {
                      setError(errorText(failure));
                    } finally {
                      setResumingId(null);
                    }
                  }}>
                  <Play size={13} strokeWidth={1.75} aria-hidden="true" />
                  {busy ? text.resumingAction : text.resumeAction}
                </button>
              </div>
            );
          })}
        </>
      ) : null}
      {notice ? <p className="wb-empty" role="status" style={{ margin: 0 }}>{notice}</p> : null}
      {error ? <p className="wb-error" role="alert" style={{ margin: 0 }}>{error}</p> : null}
    </div>
  );
}

/** All / In progress / Needs input / Finished: one segmented control over the one list; counts show only when not zero. */
export function MissionFilters({ text, value, onChange, states }: {
  text: MissionText; value: MissionFilter; onChange: (filter: MissionFilter) => void; states: string[];
}) {
  const labels: Record<MissionFilter, string> = { all: text.filterAll, active: text.filterActive, waiting: text.filterWaiting, finished: text.filterFinished };
  return <>
    <MissionResumeBanner text={text} />
    <div className="wb-segmented wb-mission-filters" role="group" aria-label={text.tasks}>
      {MISSION_FILTERS.map((filter) => {
        const count = states.filter((state) => inMissionFilter(state, filter)).length;
        return <button type="button" className="wb-segment" key={filter} aria-pressed={filter === value} onClick={() => onChange(filter)}>
          {labels[filter]}{count ? <span>{count}</span> : null}
        </button>;
      })}
    </div>
  </>;
}

/** The state word, elapsed time and next step of one task as a single plain line (the workflow steps use it). */
export function MissionStatusLine({ text, locale, state, now, startedAt, finishedAt, activeTool, wait, result, reason }: {
  text: MissionText; locale: Locale; state: string; now: number; startedAt?: number; finishedAt?: number; activeTool?: string;
  wait?: MissionWait; result?: MissionTaskResult; reason?: string;
}) {
  const liveState = state === "running" || state === "awaiting_input" || state === "cancelling";
  const elapsed = startedAt ? (finishedAt ?? (liveState ? now : undefined) ?? startedAt) - startedAt : undefined;
  const meta = missionRowMeta({ text, locale, state, elapsed, activeTool, wait, result, reason });
  return <span className="wb-mission-statusline">{[meta.label, meta.time, meta.next].filter(Boolean).join(" · ")}</span>;
}
