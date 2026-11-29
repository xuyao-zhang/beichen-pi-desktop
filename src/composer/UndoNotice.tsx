import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import type { Locale } from "../types.ts";
import "./composer.css";

/**
 * "Undo" after a removal in the workbench (a composer attachment, a queued message). The notice stays
 * for six seconds, pauses while the pointer or focus is on it, and Ctrl/Cmd+Z outside text fields runs
 * the same undo (see the "undo" entry of src/keyboard/workbenchKeymap.ts). A newer removal replaces it.
 */
const COPY = {
  zh: { undo: "撤销", hint: (shortcut: string) => `按 ${shortcut} 撤销` },
  en: { undo: "Undo", hint: (shortcut: string) => `${shortcut} to undo` },
} as const;

export const UNDO_NOTICE_MS = 6_000;

export const undoNoticeCopy = (locale: Locale) => COPY[locale];

interface Offer { id: number; message: string; undo: () => void | Promise<void> }

export function useUndoNotice() {
  const [offer, setOffer] = useState<Offer | null>(null);
  const current = useRef<Offer | null>(null);
  current.current = offer;
  const next = useRef(0);
  /** Shows the notice and returns its id (for `dismissIf`). */
  const show = useCallback((message: string, undo: Offer["undo"]) => {
    const id = ++next.current;
    setOffer({ id, message, undo });
    return id;
  }, []);
  const dismiss = useCallback(() => setOffer(null), []);
  /** Closes the notice only if it is still the one with this id (its undo no longer applies). */
  const dismissIf = useCallback((id: number | undefined) => setOffer((offer) => offer && offer.id === id ? null : offer), []);
  /** Runs the pending undo; false when there is nothing to undo. */
  const take = useCallback(() => {
    const pending = current.current;
    if (!pending) return false;
    setOffer(null);
    void Promise.resolve().then(pending.undo).catch(() => undefined);
    return true;
  }, []);
  return { offer, show, dismiss, dismissIf, take, pending: Boolean(offer) };
}

export function UndoNotice({ offer, locale, shortcut, onUndo, onDismiss }: {
  offer: Offer | null;
  locale: Locale;
  shortcut: string;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  const text = COPY[locale];
  const [held, setHeld] = useState(false);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (!offer || held) return;
    const timer = window.setTimeout(() => dismiss.current(), UNDO_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [offer, held]);
  useEffect(() => setHeld(false), [offer?.id]);
  return (
    <div className="wb-undo-region" role="status" aria-live="polite" aria-atomic="true">
      {offer ? (
        <div className="wb-undo-notice" data-undo-id={offer.id} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}
          onFocusCapture={() => setHeld(true)} onBlurCapture={() => setHeld(false)}>
          <span>{offer.message}</span>
          <button type="button" className="wb-btn wb-btn--ghost" onClick={onUndo}>
            <RotateCcw size={13} aria-hidden="true" />{text.undo}
          </button>
          <small>{text.hint(shortcut)}</small>
        </div>
      ) : null}
    </div>
  );
}
