import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Send } from "lucide-react";
import type { MissionLiveOutput as LiveOutput } from "./missionTypes";
import type { Locale } from "./types";

// r3-missions: a running Mission worker's live output tail (what it streamed,
// the tools it started, the owner's messages as they reach it) and a message
// box that steers the run; Pi delivers a message at the worker's next step.
const copy = {
  en: {
    output: "Live output", empty: "Waiting for the worker's first output.", message: "Message the worker", send: "Send",
    queued: "Sent. The worker reads it at its next step.", pending: "{n} message waiting for the worker", stopped: "The worker is no longer running.",
    failed: "The message could not be sent.",
  },
  zh: {
    output: "实时输出", empty: "等待工作进程的第一段输出。", message: "给工作进程发消息", send: "发送",
    queued: "已发送。工作进程会在下一步读取。", pending: "{n} 条消息等待工作进程读取", stopped: "工作进程已不在运行。",
    failed: "消息未能发送。",
  },
} satisfies Record<Locale, Record<string, string>>;

const POLL_MS = 600;

export function MissionLiveOutput({ taskId, title, locale, defaultOpen = false }: { taskId: string; title: string; locale: Locale; defaultOpen?: boolean }) {
  const text = copy[locale];
  const [open, setOpen] = useState(defaultOpen);
  const [live, setLive] = useState<LiveOutput | null>(null);
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);
  const tail = useRef<HTMLPreElement>(null);
  const inputId = useId();
  const read = window.beichen.readWorkbenchMissionOutput;
  const message = window.beichen.messageWorkbenchMissionWorker;

  useEffect(() => {
    if (!open || !read) return;
    let active = true;
    const poll = () => void read(taskId).then((value) => { if (active) setLive(value); }, () => undefined);
    poll();
    const timer = window.setInterval(poll, POLL_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, [open, read, taskId]);
  useEffect(() => {
    if (tail.current) tail.current.scrollTop = tail.current.scrollHeight;
  }, [live?.text]);

  if (!read) return null;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = draft.trim();
    if (!value || !message || sending) return;
    setSending(true);
    try {
      await message({ taskId, text: value });
      setDraft("");
      setNotice(text.queued);
    } catch {
      setNotice(text.failed);
    } finally {
      setSending(false);
    }
  };
  return <details className="wb-disclosure wb-mission-live" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{text.output}</summary>
    <pre ref={tail} className="wb-mission-live-tail" tabIndex={0} aria-label={`${text.output} · ${title}`} aria-live="polite">
      {live?.text ? live.text : text.empty}</pre>
    {live && !live.running ? <p className="wb-mission-live-note" role="status">{text.stopped}</p> : null}
    {message && live?.running !== false ? <form className="wb-mission-live-message" onSubmit={(event) => void submit(event)}>
      <label htmlFor={inputId}>{text.message}</label>
      <input id={inputId} className="wb-input" value={draft} maxLength={2000} onChange={(event) => setDraft(event.currentTarget.value)} />
      <button className="wb-btn wb-btn--primary" type="submit" disabled={sending || !draft.trim()}><Send size={13} aria-hidden="true" />{text.send}</button>
    </form> : null}
    {live?.pending ? <p className="wb-mission-live-note" role="status">{text.pending.replace("{n}", String(live.pending))}</p>
      : notice ? <p className="wb-mission-live-note" role="status">{notice}</p> : null}
  </details>;
}
