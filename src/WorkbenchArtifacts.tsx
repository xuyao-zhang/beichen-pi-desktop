import { useCallback, useEffect, useMemo, useState } from "react";
import { PaneSelect } from "./design/MenuSelect";
import { ArrowLeft, ArrowRight, GitCompare, RefreshCw } from "lucide-react";
import type {
  ArtifactAnchor, ArtifactComment, ArtifactFeedback, ArtifactMetadata, ArtifactRecord, SourceLink,
} from "../electron/artifacts/contracts";
import { ArtifactDocument } from "./ArtifactDocument";
import { ArtifactCompare } from "./ArtifactRevisionCompare";
import { sessionArtifactSource, type ArtifactSnapshot, type ArtifactSource } from "./artifactSource";
import { artifactText, type ArtifactText } from "./artifactCopy";
import { artifactFeedbackComments } from "./artifactState";
import { WorkbenchDialog, WorkbenchIconButton } from "./WorkbenchControls";
import { describeBrowserStep } from "./WorkbenchBrowser";
import { browserText } from "./browserCopy";
import type { BrowserArtifactDetails } from "./browserTypes";
import type { Locale } from "./types";
import "./artifacts.css";

type Editable = Pick<ArtifactRecord, "id" | "revision" | "contentHash">;
type NoteDraft = { artifact: Editable; anchor: ArtifactAnchor; comment?: never } |
  { artifact: Editable; anchor?: never; comment: ArtifactComment };

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function ArtifactNote({ draft, text, close, submit, describe }: {
  draft: NoteDraft; text: ArtifactText; close: () => void; submit: (value: string) => Promise<void>; describe: (failure: unknown) => string;
}) {
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const label = draft.comment ? text.resolve : text.ask;
  const anchor = draft.comment?.anchor ?? draft.anchor;
  const quote = anchor?.kind === "lines" ? anchor.quote : undefined;
  return (
    <WorkbenchDialog className="wb-artifact-note-dialog" label={label} close={() => { if (!saving) close(); }}>
      <form className="wb-session-editor" onSubmit={(event) => {
        event.preventDefault();
        if (!value.trim() || saving || new TextEncoder().encode(value).length > 8192) return;
        setSaving(true);
        setError("");
        void submit(value).then(close, (failure) => { setError(describe(failure)); setSaving(false); });
      }}>
        <h2>{label}</h2>
        {quote ? <blockquote>{quote}</blockquote> : null}
        <label>{draft.comment ? text.resolution : text.commentText}
          <textarea rows={4} value={value} maxLength={8192} onChange={(event) => setValue(event.currentTarget.value)} />
        </label>
        {error ? <p className="wb-error" role="alert">{error}</p> : null}
        <div className="wb-modal-actions">
          <button className="wb-btn" type="button" onClick={close} disabled={saving}>{text.close}</button>
          <button className="wb-btn wb-btn--primary" type="submit" disabled={saving || !value.trim() || new TextEncoder().encode(value).length > 8192}>
            {draft.comment ? text.resolve : text.save}
          </button>
        </div>
      </form>
    </WorkbenchDialog>
  );
}

function ArtifactComments({ artifact, comments, capable, text, checked, onComment, onCheck, onResolve }: {
  artifact: ArtifactRecord; comments: ArtifactComment[]; capable: boolean; text: ArtifactText; checked: string[];
  onComment: (revision: number) => void; onCheck: (id: string) => void;
  onResolve?: (comment: ArtifactComment) => void;
}) {
  if (!comments.length) return null;
  return (
    <section className="wb-artifact-comments" aria-label={text.comments}>
      <h3>{text.comments}</h3>
      <ul>{comments.map((comment) => {
        const earlier = comment.revision !== artifact.revision;
        const lines = comment.anchor.kind === "lines" ? comment.anchor : null;
        const affordance = lines ? `${text.lines} ${lines.startLine}–${lines.endLine}` : comment.anchor.sectionId;
        return <li key={comment.id}>
          <header>
            {capable && !earlier && comment.state === "open" ? <label><input type="checkbox"
              checked={checked.includes(comment.id)} disabled={checked.length >= 24 && !checked.includes(comment.id)}
              onChange={() => onCheck(comment.id)} /><span>{affordance}</span></label> : <span>{affordance}</span>}
            <small>{text[comment.state]}</small>
            {comment.addressedRevision ? <small className="wb-artifact-addressed" data-addressed-revision={comment.addressedRevision}>
              {text.addressed.replace("{n}", String(comment.addressedRevision))}</small> : null}
            {earlier ? <button className="wb-btn" type="button" onClick={() => onComment(comment.revision)}>{text.previous} {comment.revision}</button> : null}
          </header>
          {lines ? <blockquote>{lines.quote}</blockquote> : null}
          <p>{comment.body}</p>
          {comment.resolution ? <p className="wb-artifact-muted">{text.resolution} · {comment.resolution.text}</p> : null}
          {onResolve && comment.state === "open" ? <button className="wb-btn" type="button" onClick={() => onResolve(comment)}>{text.resolve}</button> : null}
        </li>;
      })}</ul>
    </section>
  );
}

export function WorkbenchArtifacts({ active, canDeliver, streaming = false, locale, onSource, source: given, title }: {
  active: boolean;
  /** Defaults to the window's own session; a Planner review passes its task's source. */
  source?: ArtifactSource;
  title?: string;
  /** The owning session can receive feedback now (idle) or after its current turn (streaming). */
  canDeliver: boolean;
  streaming?: boolean;
  locale: Locale;
  onSource?: (source: SourceLink) => void;
}) {
  const text = artifactText(locale);
  const source = useMemo(() => given ?? sessionArtifactSource(), [given]);
  const describe = (failure: unknown) => source.describeError?.(failure) ?? errorText(failure);
  const [previous, setPrevious] = useState<ArtifactRecord | null>(null);
  const [comparing, setComparing] = useState(false);
  const [items, setItems] = useState<ArtifactMetadata[]>([]);
  const [selected, setSelected] = useState("");
  const [version, setVersion] = useState<number | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [snapshot, setSnapshot] = useState<ArtifactSnapshot | null>(null);
  const [draft, setDraft] = useState<NoteDraft | null>(null);
  const [recording, setRecording] = useState<BrowserArtifactDetails | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [refreshIndex, setRefreshIndex] = useState(0);
  const refresh = useCallback(() => setRefreshIndex((value) => value + 1), []);
  const chosen = items.find(({ id }) => id === selected) ?? items[0];
  const requestedVersion = version ?? chosen?.revision;
  const visible = snapshot?.artifact.id === chosen?.id && snapshot?.artifact.revision === requestedVersion ? snapshot : null;
  const artifact = visible?.artifact;
  const isLatest = artifact?.revision === chosen?.revision;

  const revising = Boolean(visible?.revising);

  useEffect(() => {
    if (!active) return;
    return source.onChange?.(refresh);
  }, [active, refresh, source]);
  // A Planner revision publishes from a background worker: follow it until it settles.
  useEffect(() => {
    if (!active || !revising) return;
    const timer = window.setInterval(refresh, 1200);
    return () => window.clearInterval(timer);
  }, [active, revising, refresh]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void source.list().then((next) => {
      if (!live) return;
      setItems(next);
      setLoading(false);
    }, (failure) => {
      if (!live) return;
      setError(describe(failure));
      setLoading(false);
    });
    return () => { live = false; };
  }, [active, refreshIndex, source]);
  useEffect(() => {
    if (!active || !chosen) return;
    const id = chosen.id;
    let live = true;
    void source.snapshot({ id, revision: requestedVersion }).then((next) => {
      if (live) setSnapshot(next);
    }, (failure) => { if (live) setError(describe(failure)); });
    return () => { live = false; };
  }, [active, chosen?.id, requestedVersion, refreshIndex, source]);
  // Revision N-1 for the comparison view.
  const compareFrom = comparing && artifact && artifact.revision > 1 ? artifact.revision - 1 : 0;
  useEffect(() => {
    if (!active || !artifact || !compareFrom) return;
    if (previous?.id === artifact.id && previous.revision === compareFrom) return;
    let live = true;
    void source.read({ id: artifact.id, revision: compareFrom }).then((next) => { if (live) setPrevious(next); },
      (failure) => { if (live) setError(describe(failure)); });
    return () => { live = false; };
  }, [active, artifact?.id, compareFrom, previous, source]);

  const openVersion = (number: number | null) => { setVersion(number); setSelection([]); setError(""); };
  const action = async (run: () => Promise<unknown>) => {
    setWorking(true);
    setError("");
    try { await run(); }
    catch (failure) { setError(describe(failure)); }
    finally { setWorking(false); refresh(); }
  };
  const saveNote = async (value: string) => {
    if (!draft) return;
    const { id: artifactId, revision, contentHash } = draft.artifact;
    if (draft.comment) {
      await source.resolveComment?.({
        artifactId, revision, contentHash, id: draft.comment.id, expectedVersion: draft.comment.version, resolution: value,
      });
    } else if (draft.anchor) {
      await source.addComment?.({ artifactId, revision, contentHash, anchor: draft.anchor, body: value });
    }
    refresh();
  };
  const queue = source.queue;
  const deliver = source.deliver;
  const requestRevision = source.requestRevision;
  const readRecording = source.readRecording;
  const browser = browserText(locale);
  const checked = artifact && visible ? artifactFeedbackComments(artifact, selection, visible.comments) : [];
  return (
    <section className="wb-review-panel wb-artifact-panel" aria-label={text.title}>
      <div className="wb-review-toolbar">
        <strong>{title ?? text.title}</strong>
        <WorkbenchIconButton label={text.refresh} onClick={() => { setError(""); refresh(); }}><RefreshCw size={14} /></WorkbenchIconButton>
      </div>
      {items.length ? <PaneSelect className="wb-artifact-picker" label={text.title} value={chosen?.id ?? ""}
        onChange={(next) => { setSelected(next); openVersion(null); }}>
        {items.map((item) => <option key={item.id} value={item.id}>{item.title} · {text[item.kind]}</option>)}
      </PaneSelect> : null}
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {!error && (loading || (chosen && !artifact)) ? <p className="wb-empty" role="status">{text.loading}</p> : null}
      {!loading && !items.length && !error ? <p className="wb-empty">{text.empty}</p> : null}
      {artifact && chosen && visible ? <>
        <div className="wb-artifact-version">
          <span>{text.revision} {artifact.revision}</span>
          <button className="wb-icon-btn" type="button" aria-label={text.previousRevision} title={text.previousRevision} disabled={artifact.revision <= 1}
            onClick={() => openVersion(artifact.revision - 1)}><ArrowLeft size={14} /></button>
          <button className="wb-icon-btn" type="button" aria-label={text.nextRevision} title={text.nextRevision} disabled={isLatest}
            onClick={() => openVersion(artifact.revision + 1)}><ArrowRight size={14} /></button>
          {!isLatest ? <button className="wb-btn" type="button" onClick={() => openVersion(null)}>{text.currentRevision}</button> : null}
          {artifact.revision > 1 ? <button type="button" className="wb-btn wb-artifact-compare-toggle" aria-pressed={comparing}
            onClick={() => setComparing((value) => !value)}><GitCompare size={13} aria-hidden="true" />
            {text.compare.replace("{n}", String(artifact.revision - 1))}</button> : null}
        </div>
        {revising ? <p className="wb-artifact-revising" role="status">{text.revising}</p> : null}
        {comparing && previous && previous.id === artifact.id && previous.revision === artifact.revision - 1 ?
          <ArtifactCompare previous={previous} current={artifact} text={text} /> : null}
        {!isLatest ? <p className="wb-artifact-muted">{text.revisionChanged}</p> : null}
        <ArtifactDocument key={artifact.id + ":" + artifact.revision} artifact={artifact} text={text} locale={locale} current={isLatest}
          onSource={onSource} onRecording={readRecording ? (id) => void action(async () => {
            setRecording(await readRecording({ artifactId: id }));
          }) : undefined}
          evaluates={source.evaluates !== false}
          onAnchor={isLatest && !revising && source.addComment ? (anchor) => setDraft({ artifact, anchor }) : undefined} />
        <ArtifactComments artifact={artifact} comments={visible.comments} text={text} checked={checked}
          capable={Boolean(isLatest && !revising && (queue || requestRevision))} onComment={openVersion}
          onCheck={(id) => setSelection((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])}
          onResolve={isLatest && !revising && source.resolveComment ? (comment) => setDraft({ artifact, comment }) : undefined} />
        {checked.length && isLatest && !revising && requestRevision ? <button type="button" className="wb-btn wb-artifact-send" disabled={working}
          onClick={() => void action(async () => {
            await requestRevision({ artifact: { id: artifact.id, revision: artifact.revision, contentHash: artifact.contentHash }, commentIds: checked });
            setSelection([]);
          })}>{text.requestRevision}</button> : null}
        {checked.length && isLatest && !requestRevision && queue ? <button type="button" className="wb-btn wb-artifact-send" disabled={working} onClick={() => void action(async () => {
          const queued = await queue({ artifactId: artifact.id, revision: artifact.revision, contentHash: artifact.contentHash, commentIds: checked });
          setSelection([]);
          // One action: queued feedback goes to an idle session now, or after the running turn.
          if (canDeliver && deliver) await deliver(queued.id);
        })}>{canDeliver && deliver ? text.send : text.queue}</button> : null}
        {visible.feedback.length ? <section className="wb-artifact-feedback" aria-label={text.feedback}>
          <h3>{text.feedback}</h3>
          <ul>{visible.feedback.map((item) => <li key={item.id}>
            <span role="status" data-feedback-state={item.waiting ? "waiting" : item.state}>{item.waiting ? text.waiting : text[item.state]}</span>
            <small>{text.revision} {item.revision} · {item.commentIds.length} {text.comments}</small>
            {canDeliver && isLatest && deliver && item.state === "queued" && !item.waiting && item.revision === artifact.revision ?
              <button className="wb-btn" type="button" disabled={working} onClick={() => void action(() => deliver(item.id))}>{streaming ? text.deliverLater : text.deliver}</button> : null}
          </li>)}</ul>
        </section> : null}
      </> : null}
      {draft && active ? <ArtifactNote draft={draft} text={text} close={() => setDraft(null)} submit={saveNote} describe={describe} /> : null}
      {recording && active ? <WorkbenchDialog label={text.inspect} close={() => setRecording(null)}>
        <h2>{browser.recording}</h2>
        <p>{recording.artifact.origin} · {recording.steps.length} {browser.steps}</p>
        <ol className="wb-preview-trail">{recording.steps.map((step, index) => <li key={index}>
          <span>{browser.action[step.type]}</span><code>{describeBrowserStep(step)}</code>
        </li>)}</ol>
        <div className="wb-modal-actions"><button className="wb-btn" type="button" onClick={() => setRecording(null)}>{text.close}</button></div>
      </WorkbenchDialog> : null}
    </section>
  );
}
