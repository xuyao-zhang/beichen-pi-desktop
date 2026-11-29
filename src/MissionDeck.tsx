import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Gauge, Inbox } from "lucide-react";
import { WorkbenchDialog } from "./WorkbenchControls";
import { ArtifactDocument } from "./ArtifactDocument";
import { artifactText } from "./artifactCopy";
import { missionText, type MissionText } from "./missionCopy";
import {
  formatMissionElapsed, formatMissionTokens, missionInboxEntries, missionSchedulerIssue, type MissionInboxEntry,
} from "./missionState";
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

const INBOX_LABEL: Record<MissionInboxEntry["kind"], keyof MissionText> = {
  question: "inboxQuestion", "workflow-question": "inboxQuestion", "workflow-input": "inboxWorkflowInput",
  guardrail: "inboxGuardrail", review: "inboxReview", automation: "inboxAutomation",
};

/**
 * Pinned at the top of Mission Control. Every item that waits for the owner
 * appears here, and each one opens the surface that owns its answer channel.
 */
export function MissionDecisionInbox({ cwd, locale, onOpenWorkflow, onOpenAutomation }: {
  cwd: string;
  locale: Locale;
  onOpenWorkflow?: (workflowId: string) => void;
  onOpenAutomation?: () => void;
}) {
  const text = missionText(locale);
  const [entries, setEntries] = useState<MissionInboxEntry[]>([]);
  const [questions, setQuestions] = useState<MissionInboxItem[]>([]);
  const [answering, setAnswering] = useState<{ taskId: string; requestId: string } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const cursor = ++sequence.current;
    const [inbox, workflows, automations] = await Promise.allSettled([
      window.beichen.missionControl?.inbox() ?? Promise.resolve([]),
      window.beichen.workflows?.list() ?? Promise.resolve([]),
      window.beichen.automations?.list() ?? Promise.resolve(undefined),
    ]);
    if (cursor !== sequence.current) return;
    const asked = inbox.status === "fulfilled" ? inbox.value : [];
    setQuestions(asked);
    setEntries(missionInboxEntries({
      questions: asked,
      workflows: workflows.status === "fulfilled" ? workflows.value : [],
      triage: automations.status === "fulfilled" ? automations.value?.triage ?? [] : [],
    }));
    setError(inbox.status === "rejected" ? text.inboxFailed : "");
  }, [text.inboxFailed]);

  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void load().catch(() => setError(text.inboxFailed)); }, 80);
    };
    const subscriptions = [
      window.beichen.onWorkbenchTasks?.(schedule),
      window.beichen.workflows?.onChange?.(schedule),
      window.beichen.automations?.onChange?.(schedule),
    ];
    schedule();
    return () => {
      sequence.current++;
      window.clearTimeout(timer);
      for (const remove of subscriptions) remove?.();
    };
  }, [cwd, load, text.inboxFailed]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const live = answering ? questions.find((item) => item.taskId === answering.taskId && item.id === answering.requestId) : undefined;
  const date = new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { hour: "numeric", minute: "2-digit" });
  return (
    <aside className="wb-mission-inbox" aria-label={text.inbox} data-count={entries.length}>
      <header>
        <Inbox size={15} aria-hidden="true" />
        <h2>{text.inbox}</h2>
        <span className="wb-mission-inbox-count" role="status" aria-live="polite">
          {entries.length ? `${entries.length} ${text.inboxCount}` : text.inboxEmpty}
        </span>
      </header>
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {notice ? <p className="wb-empty" role="status">{notice}</p> : null}
      {entries.length ? <ol>
        {entries.map((entry) => {
          const action = entry.kind === "question" ? text.answer : entry.kind === "automation" ? text.openAutomation : text.openWorkflow;
          const disabled = entry.kind === "question" ? !entry.connected || !window.beichen.replyWorkbenchMissionApproval
            : entry.kind === "automation" ? !onOpenAutomation : !onOpenWorkflow;
          return (
            <li key={entry.id} data-kind={entry.kind}>
              <span className="wb-mission-inbox-kind">{text[INBOX_LABEL[entry.kind]]}</span>
              <span className="wb-mission-inbox-title"><strong>{entry.title}</strong>{entry.detail ? <small>{entry.detail}</small> : null}</span>
              {Number.isFinite(entry.createdAt) ? <time dateTime={new Date(entry.createdAt).toISOString()}>
                {text.since} {date.format(entry.createdAt)}</time> : null}
              <button type="button" disabled={disabled} title={entry.kind === "question" && !entry.connected ? text.answeredElsewhere : undefined}
                onClick={() => {
                  setNotice("");
                  if (entry.kind === "question") setAnswering({ taskId: entry.taskId, requestId: entry.requestId });
                  else if (entry.kind === "automation") onOpenAutomation?.();
                  else onOpenWorkflow?.(entry.workflowId);
                }}>{action}</button>
            </li>
          );
        })}
      </ol> : null}
      {live ? <MissionApprovalDialog approval={live} text={text} close={() => setAnswering(null)} send={async (reply) => {
        const result = await window.beichen.replyWorkbenchMissionApproval?.(reply);
        if (result?.submitted !== true) throw new Error(text.waiting);
        setAnswering(null);
        setNotice(text.responseSent);
        await load();
      }} /> : null}
    </aside>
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
        {items?.length ? <div className="wb-mission-artifact-tabs" role="tablist" aria-label={text.artifacts}>
          {items.map((item) => <button type="button" role="tab" key={item.id} aria-selected={item.id === selected}
            onClick={() => setSelected(item.id)}>
            <strong>{item.title}</strong><small>{item.kind} · {text.artifactRevision} {item.revision}</small>
          </button>)}
        </div> : null}
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        {artifact ? <div className="wb-mission-artifact-body" role="tabpanel">
          <ArtifactDocument key={artifact.id + ":" + artifact.revision} artifact={artifact} text={artifactText(locale)} locale={locale} current />
        </div> : null}
        <div className="wb-modal-actions"><button type="button" onClick={close}>{text.close}</button></div>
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

/** App-wide dispatcher limits, applied at the next claim decision. */
export function MissionSchedulerControl({ locale }: { locale: Locale }) {
  const text = missionText(locale);
  const [open, setOpen] = useState(false);
  const [limits, setLimits] = useState<MissionSchedulerLimits | null>(null);
  const [draft, setDraft] = useState({ concurrency: "", localModelConcurrency: "" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const api = window.beichen.missionControl;
  useEffect(() => {
    if (!api) return;
    let active = true;
    // The form stays read-only until the current limits arrive, so a reply
    // cannot overwrite what the owner has already typed.
    void api.scheduler().then((value) => {
      if (!active) return;
      setLimits(value);
      if (open) setDraft({ concurrency: String(value.concurrency), localModelConcurrency: String(value.localModelConcurrency) });
    }, () => { if (active && open) setError(text.schedulerUnavailable); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, open, text.schedulerUnavailable]);
  if (!api) return null;
  return (
    <>
      <button type="button" className="wb-mission-scheduler-button" aria-haspopup="dialog"
        onClick={() => { setNotice(""); setError(""); setLoading(true); setOpen(true); }}>
        <Gauge size={14} aria-hidden="true" />{text.scheduler}
        {limits ? <span>{locale === "zh" ? `${limits.concurrency} 并行 · ${limits.localModelConcurrency} 本地` : `${limits.concurrency} parallel · ${limits.localModelConcurrency} local`}</span> : null}
      </button>
      {open ? <WorkbenchDialog label={text.scheduler} close={() => { if (!busy) setOpen(false); }}>
        <form className="wb-session-editor wb-mission-scheduler" onSubmit={async (event) => {
          event.preventDefault();
          const next = { concurrency: Number(draft.concurrency), localModelConcurrency: Number(draft.localModelConcurrency) };
          const issue = missionSchedulerIssue(next);
          if (issue) { setError(text[issue]); return; }
          setBusy(true);
          setError("");
          try {
            setLimits(await api.configureScheduler(next));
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
            <button type="button" disabled={busy} onClick={() => setOpen(false)}>{text.close}</button>
            <button type="submit" disabled={busy || loading}>{text.apply}</button>
          </div>
        </form>
      </WorkbenchDialog> : null}
    </>
  );
}
