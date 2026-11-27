import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, RotateCw, Square, X } from "lucide-react";
import type { SideChatEvent, SideChatQuestion, SideChatStatus, SideChatTarget } from "../electron/side-chat/contracts";
import { WorkbenchIconButton } from "./WorkbenchControls";
import { acceptSideChatStatus, applySideChatEvent } from "./sideChatState";
import { sideChatText } from "./sideChatCopy";
import type { Locale } from "./types";
import "./sideChat.css";

const Markdown = lazy(() => import("./MarkdownRenderer"));
const MAX_QUESTION_BYTES = 32_000;

export interface SideChatApi {
  open(): Promise<SideChatStatus>;
  status(): Promise<SideChatStatus | undefined>;
  ask(input: SideChatQuestion): Promise<SideChatStatus>;
  stop(input: SideChatTarget): Promise<SideChatStatus>;
  close(input: SideChatTarget): Promise<void>;
  onEvent(listener: (event: SideChatEvent) => void): () => void;
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const busy = (state?: SideChatStatus["state"]) => state === "starting" || state === "streaming" || state === "stopping";

export function SideChatPane({ api, open, visible, scope, locale, initialQuestion, dismiss }: {
  api: SideChatApi;
  open: boolean;
  visible: boolean;
  scope: string;
  locale: Locale;
  initialQuestion?: string;
  dismiss: () => void;
}) {
  const text = sideChatText(locale);
  const [snapshot, setSnapshot] = useState<{ scope: string; status: SideChatStatus } | null>(null);
  const [draft, setDraft] = useState("");
  const [failure, setFailure] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [closing, setClosing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const context = useRef<{ scope: string; status?: SideChatStatus; closed?: boolean } | undefined>(undefined);
  const fence = useRef<Promise<void>>(Promise.resolve());
  const editor = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const followEnd = useRef(true);
  const status = snapshot?.scope === scope ? snapshot.status : undefined;
  const state = status?.state ?? (failure ? "failed" : "opening");

  useEffect(() => setDraft(open ? initialQuestion ?? "" : ""), [initialQuestion, open, scope]);
  useEffect(() => {
    setSnapshot(null);
    setFailure("");
    setSending(false);
    setStopping(false);
    setClosing(false);
    followEnd.current = true;
    if (!open) return;
    const owner: NonNullable<typeof context.current> = { scope };
    context.current = owner;
    const accept = (next: SideChatStatus, initial = false) => {
      if (context.current !== owner) return;
      const previous = owner.status;
      const value = previous ? acceptSideChatStatus(previous, next) : initial ? next : undefined;
      if (!value || value === previous) return;
      owner.status = value;
      setSnapshot({ scope, status: value });
    };
    let recovering: Promise<void> | undefined;
    const unsubscribe = api.onEvent((event) => {
      if (context.current !== owner || !owner.status) return;
      const result = applySideChatEvent(owner.status, event);
      accept(result.status);
      if (result.refresh && !recovering) {
        recovering = api.status().then((next) => { if (next) accept(next); }, () => undefined).finally(() => { recovering = undefined; });
      }
    });
    const opening = fence.current.then(() => context.current === owner ? api.open() : undefined);
    void opening.then((native) => { if (native) accept(native, true); }, (error) => {
      if (context.current === owner) setFailure(message(error));
    });
    return () => {
      unsubscribe();
      if (context.current === owner) context.current = undefined;
      fence.current = opening.then((native) => native && !owner.closed ?
        api.close({ id: native.id }) : undefined, () => undefined).catch(() => undefined);
    };
  }, [api, open, scope, attempt]);

  useLayoutEffect(() => {
    const scroll = transcript.current;
    if (visible && scroll && followEnd.current) scroll.scrollTop = scroll.scrollHeight;
  }, [status?.sequence, visible]);
  useEffect(() => {
    if (visible && state === "ready" && !status?.turns.length) editor.current?.focus({ preventScroll: true });
  }, [visible, state, status?.turns.length]);

  const applyReceipt = (owner: NonNullable<typeof context.current>, next: SideChatStatus) => {
    if (context.current !== owner || !owner.status) return;
    const receipt = acceptSideChatStatus(owner.status, next);
    owner.status = receipt;
    setSnapshot({ scope: owner.scope, status: receipt });
  };

  const send = async () => {
    const owner = context.current;
    const saved = draft;
    if (!owner?.status || owner.scope !== scope || owner.status.state !== "ready" || sending || closing ||
      !saved.trim() || new TextEncoder().encode(saved).length > MAX_QUESTION_BYTES) return;
    setSending(true);
    setFailure("");
    followEnd.current = true;
    try {
      const receipt = await api.ask({ id: owner.status.id, text: saved.trim() });
      applyReceipt(owner, receipt);
      if (context.current === owner) setDraft((current) => current === saved ? "" : current);
    } catch (error) {
      if (context.current === owner) setFailure(message(error));
    } finally {
      if (context.current === owner) setSending(false);
    }
  };

  const stop = async () => {
    const owner = context.current;
    if (!owner?.status || owner.scope !== scope || !busy(owner.status.state) || stopping) return;
    setStopping(true);
    try { applyReceipt(owner, await api.stop({ id: owner.status.id })); }
    catch (error) { if (context.current === owner) setFailure(message(error)); }
    finally { if (context.current === owner) setStopping(false); }
  };

  const close = async () => {
    const owner = context.current;
    if (closing) return;
    if (!owner?.status) { dismiss(); return; }
    setClosing(true);
    setFailure("");
    try {
      await api.close({ id: owner.status.id });
      owner.closed = true;
      if (context.current === owner) dismiss();
    } catch (error) {
      if (context.current === owner) setFailure(message(error));
    } finally {
      if (context.current === owner) setClosing(false);
    }
  };

  if (!open) return null;
  const issue = failure || status?.issue;
  const issueKey = issue?.match(/side_chat_[a-z_]+/)?.[0];
  const reason = issueKey ? text.issue[issueKey] ?? text.failed : issue ? text.failed : undefined;
  return (
    <section className="wb-sidechat" aria-label={text.title}>
      <header>
        <div><strong>{text.title}</strong><span role="status">{closing ? text.closing : text[state]}</span></div>
        <WorkbenchIconButton label={text.close} onClick={() => void close()}><X size={15} /></WorkbenchIconButton>
      </header>
      {status?.model ? <p className="wb-sidechat-context">
        <code>{status.model.modelId}</code>
        {typeof status.inheritedMessageCount === "number" ? <span>{text.inherited(status.inheritedMessageCount)}</span> : null}
        {status.omittedUnsettledToolBatch ? <span>{text.settled}</span> : null}
      </p> : null}
      <div ref={transcript} className="wb-sidechat-transcript" onScroll={(event) => {
        const target = event.currentTarget;
        followEnd.current = target.scrollHeight - target.clientHeight - target.scrollTop < 32;
      }}>
        {status?.turns.map((turn) => <article key={turn.id}>
          <p className="wb-sidechat-question">{turn.question}</p>
          {turn.answer ? <div className="wb-sidechat-answer">
            <Suspense fallback={<p>{turn.answer}</p>}><Markdown>{turn.answer}</Markdown></Suspense>
          </div> : null}
          {turn.tool ? <p className="wb-sidechat-meta"><code>{turn.tool}</code></p> : null}
          {turn.issue ? <p className="wb-error" role="alert">{text.issue[turn.issue] ?? text.failed}</p> : null}
          {turn.state === "stopped" ? <p className="wb-sidechat-meta">{text.stopped}</p> : null}
          {turn.truncated ? <p className="wb-sidechat-meta">{text.truncated}</p> : null}
        </article>)}
      </div>
      {reason ? <p className="wb-error" role="alert">{reason}</p> : null}
      {state === "failed" || state === "closed" ? (
        <button type="button" className="wb-sidechat-retry" onClick={() => setAttempt((value) => value + 1)}>
          <RotateCw size={14} />{text.retry}
        </button>
      ) : (
        <form className="wb-sidechat-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
          <textarea ref={editor} aria-label={text.question} rows={2} value={draft} maxLength={MAX_QUESTION_BYTES}
            onChange={(event) => setDraft(event.currentTarget.value)} onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }} />
          {busy(state) ? <button type="button" aria-label={text.stop} disabled={closing || stopping || state === "stopping"} onClick={() => void stop()}>
            <Square size={14} />
          </button> : <button type="submit" aria-label={text.ask} disabled={closing || sending || state !== "ready" || !draft.trim() ||
            new TextEncoder().encode(draft).length > MAX_QUESTION_BYTES}><ArrowUp size={16} /></button>}
        </form>
      )}
    </section>
  );
}
