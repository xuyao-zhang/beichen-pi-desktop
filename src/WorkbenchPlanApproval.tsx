import { lazy, Suspense, useId, useRef, useState } from "react";
import { ClipboardCheck } from "lucide-react";
import type { ExtensionDialog, Locale } from "./types";
import { describePermissionError, parsePlanCard, permissionCopy } from "./permissionCopy";
import { permissionDetailsCopy } from "./permissionDetailsCopy";
import { Keycaps } from "./design/Keycaps.tsx";

const Markdown = lazy(() => import("./MarkdownRenderer"));

export type PlanDecision = "accept-edits" | "manual" | "keep-planning";

/**
 * The card for beichen_submit_plan: the agent's plan, read-only, with the
 * person's three answers. Approving switches the same Pi session out of Plan
 * (no restart) before the agent hears the answer; Keep planning sends the
 * feedback back into the same turn.
 */
export function WorkbenchPlanApproval({ dialog, locale, onDecide }: {
  dialog: ExtensionDialog;
  locale: Locale;
  onDecide: (decision: PlanDecision, feedback: string) => Promise<void>;
}) {
  const text = permissionDetailsCopy[locale].planCard;
  const titleId = useId();
  const planId = useId();
  const feedbackId = useId();
  const hintId = useId();
  const [feedback, setFeedback] = useState("");
  const [pending, setPending] = useState<PlanDecision | null>(null);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const plan = typeof dialog.prefill === "string" ? dialog.prefill : "";
  const artifact = parsePlanCard(dialog.title)?.artifact ?? null;


  const decide = async (decision: PlanDecision) => {
    if (submitting.current) return;
    submitting.current = true;
    setPending(decision);
    setError("");
    try {
      await onDecide(decision, decision === "keep-planning" ? feedback : "");
    } catch (failure) {
      setError(describePermissionError(failure, locale));
    } finally {
      submitting.current = false;
      setPending(null);
    }
  };

  return (
    <section className="wb-plan-card" role="group" aria-labelledby={titleId} aria-busy={pending !== null}
      data-plan-artifact={artifact ? `${artifact.id}#${artifact.revision}` : undefined}>
      <header>
        <ClipboardCheck size={16} aria-hidden="true" />
        <strong id={titleId}>{text.title}</strong>
        {artifact ? <span className="wb-plan-card-revision">{text.revision(artifact.revision)}</span> : null}
        <span className="wb-visually-hidden" aria-live="polite">{text.announce}</span>
      </header>
      <div id={planId} className="wb-plan-card-body" role="region" aria-label={text.region} tabIndex={0} data-plan-body>
        <Suspense fallback={<p className="wb-plan-card-plain">{plan}</p>}><Markdown>{plan}</Markdown></Suspense>
      </div>
      <label className="wb-plan-card-feedback" htmlFor={feedbackId}>
        <span>{text.feedbackLabel}</span>
        <textarea id={feedbackId} className="wb-textarea" value={feedback} rows={2} maxLength={8000} aria-describedby={hintId}
          placeholder={text.feedbackPlaceholder} disabled={pending !== null}
          onChange={(event) => setFeedback(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void decide("keep-planning");
            }
          }} />
        <small id={hintId}>{text.feedbackHint}</small>
      </label>
      {error ? <p className="wb-approval-error" role="alert">{error}</p> : null}
      <div className="wb-plan-card-actions">
        <button type="button" className="wb-btn" disabled={pending !== null} onClick={() => void decide("keep-planning")}>{text.keepPlanning}</button>
        <button type="button" className="wb-btn" disabled={pending !== null} title={text.approveManualHint} aria-describedby={`${planId}-manual`}
          onClick={() => void decide("manual")}>{text.approveManual}</button>
        <button type="button" className="wb-btn wb-btn--primary" disabled={pending !== null} title={text.approveEditsHint}
          aria-describedby={`${planId}-edits`} onClick={() => void decide("accept-edits")}>{text.approveEdits}</button>
        <span className="wb-plan-card-keys" aria-hidden="true"><Keycaps keys={["Ctrl", "Enter"]} />{text.keys}</span>
        <span id={`${planId}-manual`} className="wb-visually-hidden">{text.approveManualHint}</span>
        <span id={`${planId}-edits`} className="wb-visually-hidden">{text.approveEditsHint}</span>
      </div>
    </section>
  );
}
