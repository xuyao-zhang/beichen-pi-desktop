import { useEffect, useRef } from "react";

export interface AmbientListenerHandlers {
  onOpenSession?: (sessionId: string) => void;
  onOpenSettings?: (tab?: string) => void;
  onOpenPlugin?: (pluginId: string) => void;
  onQuickChatPromote?: (payload: { prompt: string; reply?: string }) => void;
}

/**
 * Subscribes the main window to ambient desktop events (`beichen://` deep links
 * and Quick-Chat promote-to-main handoffs). Safe no-op when ambient IPC is inactive.
 * Kept minimal because `App.tsx` imports it on the entry path.
 */
export function useAmbientListeners(handlers: AmbientListenerHandlers) {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    const api = window.beichen?.ambient;
    if (!api) return;
    const offLink = api.onDeepLink?.((link) => {
      if (!link || typeof link !== "object") return;
      if (link.kind === "session" && link.sessionId) {
        ref.current.onOpenSession?.(link.sessionId);
      } else if (link.kind === "settings") {
        ref.current.onOpenSettings?.(link.tab);
      } else if (link.kind === "plugin" && link.pluginId) {
        ref.current.onOpenPlugin?.(link.pluginId);
        // Notify PluginManager (if mounted or once opened) which plugin id to select.
        try {
          window.sessionStorage.setItem("beichen.ambient.pendingPluginId", link.pluginId);
        } catch {
          // Ignore storage unavailability.
        }
        window.dispatchEvent(new CustomEvent("beichen:select-plugin", { detail: { pluginId: link.pluginId } }));
      }
    });
    const offPromote = api.onQuickChatPromote?.((payload) => {
      if (!payload || typeof payload.prompt !== "string") return;
      ref.current.onQuickChatPromote?.(payload);
    });
    return () => {
      offLink?.();
      offPromote?.();
    };
  }, []);
}
