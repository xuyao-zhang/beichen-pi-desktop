import { useEffect, useId, useMemo, useRef, useState } from "react";
import { FileWarning, ShieldAlert } from "lucide-react";
import type { ExtensionDialog, Locale } from "./types";
import type { WorkbenchPermissionMode } from "./permissionTypes";
import { Keycaps } from "./design/Keycaps.tsx";
import { describePermissionError, parseApprovalRequest, permissionCopy } from "./permissionCopy";

/** The docked approval card (its own chunk; prefetched with the session so it shows at once). */
// The exact change, as a scrollable unified diff the keyboard can reach.
function ApprovalDiff({ diff, locale }: { diff: NonNullable<ReturnType<typeof parseApprovalRequest>["diff"]>; locale: Locale }) {
  const text = permissionCopy[locale];
  const labelId = useId();
  const rows = useMemo(() => diff.text.split("\n").map((line, index) => {
    const kind = line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git") || line.startsWith("index ") ||
      line.startsWith("new file") || line.startsWith("deleted file") || line.startsWith("rename ") || line.startsWith("similarity") ? "meta"
      : line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "context";
    return <span key={index} className="wb-approval-diff-line" data-kind={kind}>{line || " "}</span>;
  }), [diff.text]);
  return <div className="wb-approval-diff">
    <div className="wb-approval-diff-head">
      <strong id={labelId}>{text.diff}</strong>
      <span className="wb-approval-diff-stat"><ins>+{diff.additions}</ins> <del>−{diff.deletions}</del></span>
    </div>
    <pre role="region" aria-labelledby={labelId} tabIndex={0}>{rows}</pre>
    {diff.truncatedLines ? <small>{text.diffTruncated(diff.truncatedLines)}</small> : null}
  </div>;
}

export function WorkbenchApprovalDock({ dialog, locale, mode, onRespond, onDenyWithNote }: {
  dialog: ExtensionDialog;
  locale: Locale;
  mode?: WorkbenchPermissionMode;
  onRespond: (response: { confirmed: boolean }) => Promise<void>;
  /** r3-safety: deny with a note the model receives with the refusal. */
  onDenyWithNote?: (note: string) => Promise<void>;
}) {
  const text = permissionCopy[locale];
  const titleId = useId();
  const noteId = useId();
  const noteHintId = useId();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState("");
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState("");
  const submitting = useRef(false);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const card = useRef<HTMLElement>(null);
  // P1-24: the card takes focus when it appears, unless the person is typing in the composer.
  useEffect(() => {
    const active = document.activeElement;
    const typing = active instanceof HTMLTextAreaElement && active.value.trim().length > 0;
    if (!typing) card.current?.focus({ preventScroll: true });
  }, []);
  const request = useMemo(() => parseApprovalRequest(dialog.title, dialog.message, locale), [dialog.title, dialog.message, locale]);
  const respond = async (confirmed: boolean) => {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setFailed("");
    try {
      await onRespond({ confirmed });
    } catch {
      setFailed(text.retry);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };
  const denyWithNote = async () => {
    if (submitting.current || !onDenyWithNote) return;
    if (!note.trim()) { noteField.current?.focus(); return; }
    submitting.current = true;
    setPending(true);
    setFailed("");
    try {
      await onDenyWithNote(note);
    } catch (error) {
      setFailed(describePermissionError(error, locale));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };
  return (
    <section ref={card} tabIndex={-1} className="wb-approval-dock" role="group" aria-labelledby={titleId} aria-busy={pending}
      data-tool={request.tool || undefined} data-sensitive={request.sensitive.length ? "true" : undefined}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        // Enter allows only while focus is inside the card and not on a button or the note (they handle Enter themselves).
        if (event.target instanceof HTMLTextAreaElement) return;
        if (event.key === "Enter" && !event.shiftKey && !(event.target instanceof HTMLButtonElement)) {
          event.preventDefault();
          void respond(true);
          return;
        }
        if (event.key !== "Escape") return;
        event.preventDefault();
        void respond(false);
      }}>
      <header className="wb-approval-head">
        <ShieldAlert size={16} strokeWidth={1.75} aria-hidden="true" />
        <strong id={titleId}>{request.label}</strong>
        {mode ? <span className="wb-approval-mode">{text.modeNeedsConfirmation(text[mode])}</span> : null}
      </header>
      <div className="wb-approval-body">
        <span className="wb-visually-hidden" aria-live="polite">{`${text.announce} ${request.label}`}</span>
        {request.summary ? <pre className="wb-approval-command">{request.summary.split("\n").map((line, index, lines) =>
          <span key={index} data-line={index ? "rest" : "first"}>{line}{index < lines.length - 1 ? "\n" : ""}</span>)}</pre> : null}
        {request.sensitive.length ? <ul className="wb-approval-sensitive" aria-label={text.sensitive}>
          {request.sensitive.map((item) => <li key={item.path}>
            <FileWarning size={12} aria-hidden="true" /><code>{item.path}</code><span>{item.label}</span>
          </li>)}
        </ul> : null}
        {request.network ? <p className="wb-approval-network">{request.network}</p> : null}
        {request.rule ? <p className="wb-approval-rule">{text.askedByRule(request.rule)}</p> : null}
        {request.notes?.map((item) => <p key={item.note} className="wb-approval-note" data-note={item.note}>
          <FileWarning size={12} aria-hidden="true" />{item.label}</p>)}
        {request.diff ? <ApprovalDiff diff={request.diff} locale={locale} /> : null}
        {noting ? <div className="wb-approval-note-field">
          <label htmlFor={noteId}>{text.denyNoteLabel}</label>
          <textarea id={noteId} ref={noteField} rows={2} maxLength={2000} value={note} disabled={pending} aria-describedby={noteHintId}
            placeholder={text.denyNotePlaceholder} onChange={(event) => setNote(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setNoting(false); return; }
              if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void denyWithNote(); }
            }} />
          <small id={noteHintId}>{text.denyNoteHint}</small>
        </div> : null}
        {failed ? <p className="wb-approval-error" role="alert">{failed}</p> : null}
      </div>
      <footer className="wb-approval-foot">
        <span className="wb-approval-keys" aria-label={text.keys}><Keycaps chord="Enter" /><span aria-hidden="true">·</span><Keycaps chord="Esc" /></span>
        <div className="wb-review-actions">
        {onDenyWithNote && noting ? (
          <>
            <button type="button" className="wb-btn wb-btn--ghost" disabled={pending} onClick={() => setNoting(false)}>{text.denyNoteCancel}</button>
            <button type="button" className="wb-btn" disabled={pending} onClick={() => void denyWithNote()}>{text.denyNoteSend}</button>
          </>
        ) : (
          <>
            {onDenyWithNote ? <button type="button" className="wb-btn wb-btn--ghost" disabled={pending}
              onClick={() => { setNoting(true); window.requestAnimationFrame(() => noteField.current?.focus()); }}>{text.denyNote}</button> : null}
            <button type="button" className="wb-btn" disabled={pending} title={text.shortcut} onClick={() => void respond(false)}>{text.deny}</button>
          </>
        )}
        <button type="button" className="wb-btn wb-btn--primary" disabled={pending} onClick={() => void respond(true)}>{text.approve}</button>
        </div>
      </footer>
    </section>
  );
}
