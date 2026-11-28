import { useEffect, useRef } from "react";

/**
 * Keeps the composer's unsent text across a renderer reload or crash.
 *
 * The draft lives in this window's sessionStorage, which outlives its renderer
 * process but not the window: closing a window or quitting the app forgets it.
 * Writes are debounced; an emptied composer (for example after sending) is
 * cleared at once so a crash right after sending never brings the text back.
 */
export const DRAFT_RECOVERY_KEY = "beichen-draft-recovery-v1";
const WRITE_DELAY_MS = 250;
const MAX_DRAFT = 200_000;

export function readRecoveredDraft(storage: Pick<Storage, "getItem"> | undefined) {
  try {
    const value = storage?.getItem(DRAFT_RECOVERY_KEY);
    return typeof value === "string" && value.trim() && value.length <= MAX_DRAFT ? value : undefined;
  } catch {
    return undefined;
  }
}

export function writeRecoveredDraft(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, text: string) {
  try {
    if (!text.trim() || text.length > MAX_DRAFT) storage?.removeItem(DRAFT_RECOVERY_KEY);
    else storage?.setItem(DRAFT_RECOVERY_KEY, text);
  } catch { /* Storage can be unavailable; the draft then simply is not recovered. */ }
}

function sessionStore() {
  try { return window.sessionStorage; } catch { return undefined; }
}

export function useDraftRecovery(text: string, restore: (text: string) => void, ready: boolean) {
  const restored = useRef(false);
  useEffect(() => {
    if (!ready || restored.current) return;
    restored.current = true;
    const draft = readRecoveredDraft(sessionStore());
    if (draft && !text) restore(draft);
    // Restoring runs once, when the composer first becomes available.
  }, [ready]);
  useEffect(() => {
    if (!restored.current) return;
    if (!text.trim()) {
      writeRecoveredDraft(sessionStore(), "");
      return;
    }
    const timer = window.setTimeout(() => writeRecoveredDraft(sessionStore(), text), WRITE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [text]);
}
