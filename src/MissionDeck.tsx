import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FileText } from "lucide-react";
import { WorkbenchDialog } from "./WorkbenchControls";
import { ArtifactDocument } from "./ArtifactDocument";
import { artifactText } from "./artifactCopy";
import { missionText, type MissionText } from "./missionCopy";
import { formatMissionElapsed, formatMissionTokens, missionSchedulerIssue } from "./missionState";
import type {
  MissionApproval, MissionApprovalReply, MissionEvent, MissionInboxItem, MissionRun, MissionSchedulerLimits,
} from "./missionTypes";
import type { ArtifactMetadata, ArtifactRecord } from "../electron/artifacts/contracts";
import type { Locale } from "./types";
import "./artifacts.css";

const errorText = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : String(error);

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

const plural = new Map<Locale, Intl.PluralRules>();
const count = (value: number, locale: Locale, one: string, other: string) => {
  if (!plural.has(locale)) plural.set(locale, new Intl.PluralRules(locale === "zh" ? "zh-CN" : "en"));
  return `${value} ${plural.get(locale)!.select(value) === "one" ? one : other}`;
};

export function MissionTelemetry({ run, state, activeTool, startedAt, finishedAt, now, locale, assignment = true }: {
  run?: MissionRun; state: string; activeTool?: string; startedAt?: number; finishedAt?: number; now: number; locale: Locale;
  /** Plan rows already show the assignment next to the task title. */
  assignment?: boolean;
}) {
  const text = missionText(locale);
  const live = state === "running" || state === "awaiting_input" || state === "cancelling";
  const elapsed = startedAt ? (finishedAt ?? (live ? now : undefined) ?? startedAt) - startedAt : undefined;
  return (
    <span className="wb-mission-telemetry" data-tool-calls={run?.toolCalls ?? 0} data-turns={run?.turns ?? 0}>
      {assignment && run?.model ? <span className="wb-mission-assignment" title={`${run.model.provider}/${run.model.modelId}`}>
        {run.role ? <b>{text[run.role]}</b> : null}{run.model.modelId}<em>{run.model.thinkingLevel}</em>
      </span> : null}
      {activeTool ? <span className="wb-mission-active-tool" title={text.activeTool}><i aria-hidden="true" />{activeTool}</span>
        : run?.lastTool ? <span className="wb-mission-last-tool" title={text.lastTool}>{run.lastTool}</span> : null}
      {run ? <span className="wb-mission-counters">
        {count(run.toolCalls, locale, text.toolCall, text.toolCalls)} · {count(run.turns, locale, text.turn, text.turns)}
        {run.tokens.input + run.tokens.output > 0 ? ` · ${formatMissionTokens(run.tokens.input + run.tokens.output, locale)} ${text.tokens}` : ""}
      </span> : null}
      {elapsed !== undefined && elapsed >= 0 ? <time className="wb-mission-elapsed" title={text.elapsed}>{formatMissionElapsed(elapsed)}</time> : null}
    </span>
  );
}

export function MissionApprovalDialog({ approval, text, close, send }: {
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
        {approval.method === "select" ? <fieldset className="wb-mission-choices">
          <legend>{text.response}</legend>
          {approval.options?.map((option, index) => <label key={index} className="wb-check">
            <input type="radio" name="mission-decision" autoFocus={index === 0} checked={value === option}
              onChange={() => setValue(option)} />{option}
          </label>)}
        </fieldset> : null}
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        <div className="wb-modal-actions">
          <button className="wb-btn" type="button" disabled={pending} onClick={close}>{text.close}</button>
          <button className="wb-btn" type="button" disabled={pending || approval.state !== "pending"} onClick={() => void submit(
            approval.method === "confirm" ? { confirmed: false } : { cancelled: true },
          )}>{approval.method === "confirm" ? text.deny : text.dismissRequest}</button>
          <button className="wb-btn wb-btn--primary" type="submit" disabled={pending || approval.state !== "pending" || (approval.method === "select" && !value)}>
            {approval.method === "confirm" ? text.approve : text.submit}
          </button>
        </div>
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
      <div className="wb-session-editor">
        <h2><FileText size={16} aria-hidden="true" />{text.artifacts} · {title}</h2>
        {items === null ? <p className="wb-empty" role="status">{text.loadingArtifacts}</p> : null}
        {items?.length === 0 && !error ? <p className="wb-empty" role="status">{text.noArtifacts}</p> : null}
        {items?.length ? <div className="wb-tabs wb-mission-artifact-tabs" role="tablist" aria-label={text.artifacts}>
          {items.map((item) => <button type="button" role="tab" className="wb-tab" key={item.id} aria-selected={item.id === selected}
            onClick={() => setSelected(item.id)}>
            {item.title}<small>{item.kind} · {text.artifactRevision} {item.revision}</small>
          </button>)}
        </div> : null}
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        {artifact ? <div className="wb-mission-artifact-body" role="tabpanel">
          <ArtifactDocument key={artifact.id + ":" + artifact.revision} artifact={artifact} text={artifactText(locale)} locale={locale} current />
        </div> : null}
        <div className="wb-modal-actions"><button className="wb-btn" type="button" onClick={close}>{text.close}</button></div>
      </div>
    </WorkbenchDialog>
  );
}

function eventDetail(event: MissionEvent, text: MissionText, locale: Locale) {
  const data = event.data;
  if (!data) return "";
  if (event.kind === "started" && data.modelId) {
    return [data.role ? text[data.role] : "", `${data.provider}/${data.modelId}`, data.thinkingLevel].filter(Boolean).join(" · ");
  }
  if (event.kind === "tool" && data.activeTool) return `${data.activeTool}${data.toolCalls ? ` · #${data.toolCalls}` : ""}`;
  if (event.kind === "turn") return `#${data.turn ?? ""} · ${formatMissionTokens((data.input ?? 0) + (data.output ?? 0), locale)} ${text.tokens}`;
  if (data.exitCode !== undefined) return `exit ${data.exitCode}`;
  return "";
}

const RUN_LOG_LIMIT = 1200;

/** The native event log of one Mission, including each worker's actual role and model. */
export function MissionRunLog({ missionId, locale, revision }: { missionId: string; locale: Locale; revision: number }) {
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
    <details className="wb-mission-run-log" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{text.runLog}{events?.length ? ` · ${events.length}` : ""}</summary>
      {open && events === null && !error ? <p className="wb-empty" role="status">{text.loadingRunLog}</p> : null}
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {events?.length === 0 ? <p className="wb-empty">{text.runLogEmpty}</p> : null}
      {log?.missionId === missionId && log.truncated ? <p className="wb-empty">{text.runLogTruncated}</p> : null}
      {events?.length ? <ol>
        {events.map((event) => {
          const label = (text as Record<string, string>)[`event_${event.kind}`] ?? event.kind;
          return <li key={event.sequence} data-kind={event.kind}>
            <time>{clock.format(event.at)}</time><code>{event.taskKey}</code><span>{label}</span><small>{eventDetail(event, text, locale)}</small>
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
      <form className="wb-session-editor wb-mission-scheduler" onSubmit={async (event) => {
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
        <h2>{text.scheduler}</h2>
        <p className="wb-empty">{text.schedulerHelp}</p>
        <div className="wb-mission-form-row">
          <label>{text.concurrency}<input type="number" min={1} max={10} step={1} required value={draft.concurrency} disabled={loading}
            onChange={(event) => { const value = event.currentTarget.value; setDraft((current) => ({ ...current, concurrency: value })); }} /></label>
          <label>{text.localSlots}<input type="number" min={1} max={10} step={1} required value={draft.localModelConcurrency} disabled={loading}
            onChange={(event) => { const value = event.currentTarget.value; setDraft((current) => ({ ...current, localModelConcurrency: value })); }} /></label>
        </div>
        {loading ? <p className="wb-empty" role="status">{text.schedulerLoading}</p> : null}
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        {notice ? <p className="wb-empty" role="status">{notice}</p> : null}
        <div className="wb-modal-actions">
          <button className="wb-btn" type="button" disabled={busy} onClick={close}>{text.close}</button>
          <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || loading}>{text.apply}</button>
        </div>
      </form>
    </WorkbenchDialog>
  );
}
