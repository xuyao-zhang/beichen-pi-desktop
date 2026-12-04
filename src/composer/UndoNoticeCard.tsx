import { useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import type { Locale } from "../types.ts";
import { Keycaps } from "../design/Keycaps.tsx";
import { undoNoticeCopy, UNDO_NOTICE_MS, type UndoOffer } from "./undoNoticeCopy.ts";
import "./composer.css";

/** The notice itself: the entry keeps only the live region and the offer state; this card loads at once, in its own chunk. */
export default function UndoNoticeCard({ offer, locale, shortcut, onUndo, onDismiss }: {
  offer: UndoOffer;
  locale: Locale;
  shortcut: string;
  onUndo: () => void;
  onDismiss: () => void;
}) {
  const text = undoNoticeCopy(locale);
  const [held, setHeld] = useState(false);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => dismiss.current(), UNDO_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [offer.id, held]);
  useEffect(() => setHeld(false), [offer.id]);
  return (
    <div className="wb-undo-notice" data-undo-id={offer.id} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}
      onFocusCapture={() => setHeld(true)} onBlurCapture={() => setHeld(false)}>
      <span>{offer.message}</span>
      <button type="button" className="wb-btn wb-btn--ghost" onClick={onUndo}>
        <RotateCcw size={13} aria-hidden="true" />{text.undo}
      </button>
      <Keycaps chord={shortcut} />
    </div>
  );
}
