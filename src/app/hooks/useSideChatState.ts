import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { setWorkbenchInspector, type WorkbenchLayout, type WorkbenchPane, type WorkbenchView } from "./workbenchLayoutLite";
import type { WindowConfig } from "../../types";

export function useSideChatState({
  config,
  sessionId,
  sideChatApi,
  setWorkbenchView,
  setMaxPane,
  updateWorkbenchLayout,
}: {
  config: WindowConfig | null;
  sessionId?: string;
  sideChatApi?: typeof window.beichen.sideChat;
  setWorkbenchView: Dispatch<SetStateAction<WorkbenchView>>;
  setMaxPane: Dispatch<SetStateAction<WorkbenchPane | null>>;
  updateWorkbenchLayout: (updater: (layout: WorkbenchLayout) => WorkbenchLayout) => void;
}) {
  const [sideChatContext, setSideChatContext] = useState<{ scope: string; question?: string }>();
  const sideScope = JSON.stringify([config?.cwd, sessionId, config?.provider, config?.modelId, config?.thinkingLevel]);
  const sideScopeRef = useRef(sideScope);
  sideScopeRef.current = sideScope;
  const pendingSideAskRef = useRef<{ scope: string; question: string } | undefined>(undefined);
  const sideChatOpen = Boolean(sideChatApi && sideChatContext?.scope === sideScope);

  useEffect(() => {
    setSideChatContext((current) => current?.scope === sideScope ? current : undefined);
    if (pendingSideAskRef.current?.scope !== sideScope) pendingSideAskRef.current = undefined;
  }, [sideScope]);

  const sideChatPaneApi = useMemo(() => {
    if (!sideChatApi) return undefined;
    return {
      ...sideChatApi,
      open: async () => {
        const opened = await sideChatApi.open();
        const pending = pendingSideAskRef.current;
        if (pending && pending.scope === sideScopeRef.current && opened.state === "ready") {
          pendingSideAskRef.current = undefined;
          try { return await sideChatApi.ask({ id: opened.id, text: pending.question }); }
          catch {
            setSideChatContext((current) => current?.scope === pending.scope ? { scope: current.scope, question: pending.question } : current);
            return opened;
          }
        }
        return opened;
      },
    };
  }, [sideChatApi]);

  const showRewind = useCallback(() => {
    setWorkbenchView("code");
    setMaxPane(null);
    updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, "rewind"));
  }, [setMaxPane, setWorkbenchView, updateWorkbenchLayout]);

  const showSideChat = useCallback((question?: string, autoSubmit = false) => {
    if (!sideChatApi) return;
    const trimmed = question?.trim();
    if (trimmed && autoSubmit) {
      if (sideChatOpen) {
        void sideChatApi.status().then((status) => {
          if (status?.state === "ready") {
            return sideChatApi.ask({ id: status.id, text: trimmed }).catch(() => {
              setSideChatContext((current) => current?.scope === sideScope ? { scope: sideScope, question: trimmed } : current);
            });
          }
          setSideChatContext({ scope: sideScope, question: trimmed });
          return undefined;
        }, () => { setSideChatContext({ scope: sideScope, question: trimmed }); });
      } else {
        pendingSideAskRef.current = { scope: sideScope, question: trimmed };
        setSideChatContext({ scope: sideScope });
      }
    } else {
      pendingSideAskRef.current = undefined;
      setSideChatContext((previous) => previous?.scope === sideScope && !trimmed ? previous : { scope: sideScope, question: trimmed });
    }
    setWorkbenchView("code");
    setMaxPane(null);
    updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, "side-chat"));
  }, [setMaxPane, setWorkbenchView, sideChatApi, sideChatOpen, sideScope, updateWorkbenchLayout]);

  const dismissSideChat = useCallback(() => {
    pendingSideAskRef.current = undefined;
    setSideChatContext(undefined);
    updateWorkbenchLayout((layout) => layout.inspector === "side-chat" ? setWorkbenchInspector(layout, "details") : layout);
  }, [updateWorkbenchLayout]);

  return {
    sideScope,
    sideChatContext,
    sideChatOpen,
    sideChatPaneApi,
    showRewind,
    showSideChat,
    dismissSideChat,
  };
}
