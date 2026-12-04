import { Suspense, useCallback, useRef, useState } from "react";
import type { Locale } from "../types.ts";
import { eagerLazy } from "../app/eagerLazy.ts";
import { UNDO_NOTICE_MS, undoNoticeCopy, type UndoOffer } from "./undoNoticeCopy.ts";
import "./composer.css";

export { UNDO_NOTICE_MS, undoNoticeCopy };

/**
 * "Undo" after a removal in the workbench (a composer attachment, a queued message). The notice stays
 * for six seconds, pauses while the pointer or focus is on it, and Ctrl/Cmd+Z outside text fields runs
 * the same undo (see the "undo" entry of src/keyboard/workbenchKeymap.ts). A newer removal replaces it.
 */
const UndoNoticeCard = eagerLazy(() => import("./UndoNoticeCard.tsx").then((module) => module.default));
type Offer = UndoOffer;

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
  return (
    <div className="wb-undo-region" role="status" aria-live="polite" aria-atomic="true">
      {offer ? <Suspense fallback={null}><UndoNoticeCard offer={offer} locale={locale} shortcut={shortcut} onUndo={onUndo} onDismiss={onDismiss} /></Suspense> : null}
    </div>
  );
}
