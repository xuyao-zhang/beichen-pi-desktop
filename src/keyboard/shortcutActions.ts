import type { ShortcutId } from "./workbenchKeymap.ts";
import { setPreference } from "../settings/usePreferences.ts";

/** What the shell hands the shortcuts that only read its state (sessions, zoom) or the page. */
export interface ShortcutContext<Session extends { id: string } = { id: string }> {
  event: { code?: string; key: string };
  busy: boolean;
  sessions: readonly Session[];
  sessionId?: string;
  select: (session: Session) => void;
  /** Opens the rename dialog for a session, when the host can rename. */
  rename?: (session: Session) => void;
  zoom: number;
}

/**
 * Window shortcuts that need no shell internals beyond ShortcutContext. They load with the keymap table (lazy), so
 * the entry bundle carries only the shell's own cases (src/App.tsx runShortcut). Returns false when it does not apply.
 */
export function runContextShortcut<Session extends { id: string }>(id: ShortcutId, context: ShortcutContext<Session>): boolean {
  const { sessions, sessionId } = context;
  switch (id) {
    case "close-pane": {
      // Ctrl+W closes the focused inspector panel and does nothing anywhere else (it never closes the window).
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement) || !focused.closest("[data-workbench-pane=inspector]")) return false;
      let node: HTMLElement | null = focused;
      while (node && !node.querySelector(".wb-dock-tab[data-active=true] .wb-dock-tab-close")) node = node.parentElement;
      const close = node?.querySelector<HTMLButtonElement>(".wb-dock-tab[data-active=true] .wb-dock-tab-close");
      if (!close) return false;
      close.click();
      return true;
    }
    case "session-next":
    case "session-previous": {
      if (context.busy || sessions.length < 2) return false;
      const index = sessions.findIndex((session) => session.id === sessionId);
      context.select(sessions[(index + (id === "session-next" ? 1 : -1) + sessions.length) % sessions.length]);
      return true;
    }
    case "go-to-session": {
      const target = sessions[Number(/^Digit([1-9])$/.exec(context.event.code ?? "")?.[1] ?? context.event.key) - 1];
      if (context.busy || !target) return false;
      if (target.id !== sessionId) context.select(target);
      return true;
    }
    case "model-menu": {
      const pill = document.querySelector<HTMLButtonElement>(".model-summary-pill:not(:disabled)");
      if (!pill) return false;
      pill.focus();
      if (pill.getAttribute("aria-expanded") !== "true") pill.click();
      return true;
    }
    case "rename-session": {
      const current = sessions.find((session) => session.id === sessionId);
      if (!current || !context.rename) return false;
      context.rename(current);
      return true;
    }
    case "zoom-in": setPreference("appearance.zoom", Math.min(4, context.zoom + 0.5)); return true;
    case "zoom-out": setPreference("appearance.zoom", Math.max(-3, context.zoom - 0.5)); return true;
    case "zoom-reset": setPreference("appearance.zoom", 0); return true;
    case "compute-hud":
    case "context-xray":
    case "arena": {
      window.dispatchEvent(new CustomEvent("beichen:wave4-command", { detail: { action: id } }));
      return true;
    }
    default: return false;
  }
}
