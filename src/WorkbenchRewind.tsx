import { useEffect, useMemo, useState } from "react";
import { History, RefreshCw } from "lucide-react";
import { WorkbenchDialog, WorkbenchIconButton } from "./WorkbenchControls";
import { rewindText } from "./rewindCopy";
import { canSummarizeCheckpoint, chronologicalCheckpoints, savedSummarySession } from "./rewindState";
import type { Locale, WorkbenchSession, WorkbenchSessionTree } from "./types";
import type { RewindMode, WorkbenchCheckpoint, WorkbenchCheckpointPreview, WorkbenchCheckpointRestore } from "./rewindTypes";

const explanation = (error: unknown) => error instanceof Error ? error.message : String(error);

export function WorkbenchRewind({ sessionId, tree, locale, active, busy, revision, onRestoring, onRestored, onSummarized }: {
  sessionId?: string;
  tree: WorkbenchSessionTree | null;
  locale: Locale;
  active: boolean;
  busy: boolean;
  revision: number;
  onRestoring: (active: boolean) => void;
  onRestored: (result: WorkbenchCheckpointRestore) => Promise<void>;
  onSummarized: (session: WorkbenchSession) => Promise<void>;
}) {
  const text = rewindText(locale);
  const clock = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" });
  const number = new Intl.NumberFormat(locale);
  const [listed, setListed] = useState<{ sessionId: string; items: WorkbenchCheckpoint[] } | null>(null);
  const [selection, setSelection] = useState<{ sessionId: string; id: string } | null>(null);
  const [shown, setShown] = useState<WorkbenchCheckpointPreview | null>(null);
  const [confirmation, setConfirmation] = useState<{ id: string; revision: string; mode: "code" | "both" } | null>(null);
  const [pending, setPending] = useState(false);
  const [summaryCapability, setSummaryCapability] = useState<{ sessionId: string; available: boolean } | null>(null);
  const [summaryRunning, setSummaryRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tick, setTick] = useState(0);
  const selectedId = selection?.sessionId === sessionId ? selection?.id : undefined;
  const checkpoints = useMemo(() => listed && listed.sessionId === sessionId
    ? chronologicalCheckpoints(listed.items, listed.sessionId) : [], [listed, sessionId]);
  const preview = shown?.checkpoint.sessionId === sessionId && shown?.checkpoint.id === selectedId ? shown : null;
  const checkpoint = preview?.checkpoint ?? checkpoints.find((item) => item.id === selectedId);
  const summaryEnabled = Boolean(summaryCapability?.sessionId === sessionId && summaryCapability?.available &&
    window.beichen.summarizeWorkbenchCheckpoint && window.beichen.cancelWorkbenchCheckpointSummary &&
    canSummarizeCheckpoint(tree, checkpoint));

  useEffect(() => {
    const read = window.beichen.getWorkbenchCapabilities;
    if (!active || !sessionId || !read) return;
    let current = true;
    void read().then((capability) => {
      if (current) setSummaryCapability({ sessionId, available: capability.checkpointSummary === true });
    }, () => { if (current) setSummaryCapability({ sessionId, available: false }); });
    return () => { current = false; };
  }, [active, revision, sessionId]);

  useEffect(() => {
    const list = window.beichen.listWorkbenchCheckpoints;
    if (!active || !list || !sessionId) return;
    let current = true;
    void list().then((items) => { if (current) setListed({ sessionId, items }); },
      (error) => { if (current) setError(explanation(error)); });
    return () => { current = false; };
  }, [active, revision, sessionId, tick]);

  useEffect(() => {
    const read = window.beichen.previewWorkbenchCheckpoint;
    if (!active || !read || !selectedId) return;
    let current = true;
    void read(selectedId).then((result) => { if (current) setShown(result); },
      (error) => { if (current) setError(explanation(error)); });
    return () => { current = false; };
  }, [active, revision, selectedId, tick]);

  const restore = async (mode: RewindMode) => {
    const change = window.beichen.restoreWorkbenchCheckpoint;
    if (!change || !checkpoint || pending || busy) return;
    if (mode !== "conversation" && (!preview || confirmation?.id !== checkpoint.id || confirmation.revision !== preview.revision)) {
      setConfirmation(null);
      setError(text.stale);
      return;
    }
    setPending(true);
    onRestoring(true);
    setError("");
    setNotice("");
    try {
      const result = await change({ id: checkpoint.id, mode, revision: mode === "conversation" ? undefined : preview?.revision });
      if (!result.cancelled) {
        await onRestored(result);
        setNotice(result.undoCheckpointId ? `${text.completed}. ${text.undo}` : text.completed);
      }
    } catch (error) {
      setError(explanation(error));
      setShown(null);
    } finally {
      setConfirmation(null);
      setPending(false);
      onRestoring(false);
      setTick((value) => value + 1);
    }
  };

  const summarize = async () => {
    const action = window.beichen.summarizeWorkbenchCheckpoint;
    if (!action || !checkpoint || !summaryEnabled || busy || pending || summaryRunning) return;
    setSummaryRunning(true);
    setCancelling(false);
    onRestoring(true);
    setNotice("");
    setError("");
    try {
      const result = await action(checkpoint.id);
      if (result.cancelled) {
        setNotice(text.summaryCancelled);
        return;
      }
      const session = savedSummarySession(result, checkpoint.id);
      if (!session) throw new Error(text.summaryIncomplete);
      await onSummarized(session);
      setNotice(text.summarySaved);
    } catch (error) {
      setError(explanation(error));
    } finally {
      setSummaryRunning(false);
      setCancelling(false);
      onRestoring(false);
      setTick((value) => value + 1);
    }
  };
  const cancelSummary = async () => {
    if (!summaryRunning || cancelling || !window.beichen.cancelWorkbenchCheckpointSummary) return;
    setCancelling(true);
    try {
      if (!await window.beichen.cancelWorkbenchCheckpointSummary()) {
        setNotice(text.cancellationUnavailable);
        setCancelling(false);
      }
    } catch (error) {
      setError(explanation(error));
      setCancelling(false);
    }
  };

  return (
    <section className="wb-review-panel wb-rewind" aria-label={text.title} aria-busy={pending || summaryRunning}>
      <div className="wb-review-toolbar">
        <History size={15} /><strong>{text.title}</strong>
        <WorkbenchIconButton label={text.refresh} onClick={() => {
          setNotice("");
          setError("");
          setShown(null);
          setTick((value) => value + 1);
        }}><RefreshCw size={14} /></WorkbenchIconButton>
      </div>
      <ol className="wb-checkpoint-list">
        {checkpoints.map((checkpoint) => (
          <li key={checkpoint.id}>
            <button className="wb-selectable" type="button" aria-current={checkpoint.id === selectedId ? "true" : undefined}
              disabled={pending || summaryRunning} onClick={() => {
                setError("");
                setNotice("");
                setSelection({ id: checkpoint.id, sessionId: checkpoint.sessionId });
              }}>
              <strong>{checkpoint.label || text[checkpoint.reason]}</strong>
              <time>{clock.format(checkpoint.createdAt)}</time>
              <small>{checkpoint.entryId === null ? text.start : text[checkpoint.reason]} · {number.format(checkpoint.fileCount)} {text.files}</small>
            </button>
          </li>
        ))}
      </ol>
      {!checkpoints.length && !error ? <p className="wb-empty">{sessionId && listed?.sessionId !== sessionId ? text.loading : text.noCheckpoints}</p> : null}
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {notice ? <p className="wb-empty" role="status">{notice}</p> : null}
      {summaryRunning ? <div className="wb-review-actions">
        <span role="status">{cancelling ? text.cancelling : text.summarizing}</span>
        <button className="wb-btn" type="button" disabled={cancelling} onClick={() => void cancelSummary()}>{text.cancelSummary}</button>
      </div> : null}
      {preview ? (
        <>
          <div className="wb-checkpoint-summary">
            <strong>{text.current}</strong>
            <span>+{number.format(preview.totals.addedLines)} −{number.format(preview.totals.removedLines)}</span>
            {preview.totals.unmeasuredFiles ? <small>{preview.totals.unmeasuredFiles} {text.unmeasured}</small> : null}
          </div>
          <ul className="wb-checkpoint-changes">
            {preview.changes.map((change) => (
              <li key={change.path}>
                <code title={change.path}>{change.path}</code>
                <small>{change.action === "add" ? text.create : change.action === "delete" ? text.remove : text.update}</small>
                <span>{number.format(change.bytesBefore)} → {number.format(change.bytesAfter)} {text.bytes}</span>
                <span>{change.lineStatus === "text"
                  ? `+${number.format(change.addedLines ?? 0)} −${number.format(change.removedLines ?? 0)}`
                  : change.lineStatus === "binary" ? text.binary : text.tooLarge}</span>
              </li>
            ))}
          </ul>
        </>
      ) : checkpoints.length && !error ? <p className="wb-empty">{selectedId ? text.loading : text.pick}</p> : null}
      {checkpoint ? <>
        <p className="wb-empty">{text.newBranch}</p>
        <div className="wb-review-actions">
          <button className="wb-btn" type="button" disabled={busy || pending} onClick={() => void restore("conversation")}>{text.conversation}</button>
          {preview ? (["code", "both"] as const).map((mode) => (
            <button className="wb-btn" type="button" disabled={busy || pending} key={mode} onClick={() =>
              setConfirmation({ id: preview.checkpoint.id, revision: preview.revision, mode })}>{text[mode]}</button>
          )) : null}
          {summaryEnabled ? <button className="wb-btn" type="button" disabled={busy || pending || summaryRunning}
            onClick={() => void summarize()}>{text.summarize}</button> : null}
        </div>
        {summaryEnabled && !summaryRunning ? <p className="wb-empty">{text.summaryHelp}</p> : null}
      </> : null}
      {confirmation ? <WorkbenchDialog label={text.confirm} close={() => { if (!pending) setConfirmation(null); }}>
        <div className="wb-session-editor">
          <h2>{text[confirmation.mode]}</h2>
          <p>{text.confirmCopy}</p>
          {preview ? <strong>{number.format(preview.changes.length)} {text.files}</strong> : null}
          <div className="wb-modal-actions">
            <button className="wb-btn" type="button" disabled={pending} onClick={() => setConfirmation(null)}>{text.cancel}</button>
            <button className="wb-btn" type="button" disabled={pending || busy} onClick={() => void restore(confirmation.mode)}>{text.confirm}</button>
          </div>
        </div>
      </WorkbenchDialog> : null}
    </section>
  );
}
