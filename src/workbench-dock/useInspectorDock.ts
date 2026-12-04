import { useCallback, useEffect, useRef, useState } from "react";
import {
  clampPaneWidth, setWorkbenchInspector, workbenchInspectorDock,
  type InspectorTab, type WorkbenchLayout, type WorkbenchPane,
} from "../workbenchState.ts";
import { dockPaneIds, groupForPane, type DockAxis, type DockLayout, type DockPaneSnapshot } from "./dockLayout.ts";
import { visibleDockPanes } from "./dockView.ts";
import { closeInspectorDockPane, minimizeInspectorDockPane } from "./inspectorDock.ts";
import type { DockSize } from "./dockGeometry.ts";

/** Conversation keeps at least this much width when a split asks the inspector to grow. */
const CONVERSATION_ROOM = 380;
/** Below this width the inspector overlays the conversation as a dismissible drawer with a scrim (P0-3). */
const NARROW_VIEWPORT_QUERY = "(max-width: 1023px)";
const NESTED_OVERLAY_SELECTOR = [
  "dialog[open]",
  ".wb-settings-layer",
  ".wb-first-run-layer",
  ".wb-rules-backdrop",
  ".pl-scrim",
  '[role="menu"]',
  ".wb-slash-menu",
  ".wb-mention-popup",
  ".shell-environment",
  ".wb-context-popover",
].join(", ");

export interface InspectorDockControls {
  layout: DockLayout;
  /** A pane of the group that fills the workbench while the inspector is maximized. */
  maximized?: InspectorTab;
  onLayout: (change: (layout: DockLayout) => DockLayout) => void;
  onClose: (pane: InspectorTab, snapshot: DockPaneSnapshot) => void;
  onMinimize: (pane: InspectorTab, snapshot: DockPaneSnapshot) => void;
  onRestoreMinimized: (pane: InspectorTab) => void;
  onMaximize: (pane: InspectorTab) => void;
  onReset: () => void;
  onFocusPane: (pane: InspectorTab) => void;
  onSplit: (axis: DockAxis, minimum: DockSize) => void;
}

/**
 * Inspector dock wiring for the workbench. The saved arrangement lives in the per-workspace layout;
 * maximize is a transient window state: while the inspector is the maximized workbench pane, the group
 * holding the current inspector tab fills it, so editor, browser and terminal content stays mounted.
 */
export function useInspectorDock({ layout, update, available, current, maxPane, setMaxPane, activate }: {
  layout: WorkbenchLayout;
  update: (change: (layout: WorkbenchLayout) => WorkbenchLayout) => void;
  /** Whether the session currently offers a pane; unavailable panes keep their saved place. */
  available: (pane: InspectorTab) => boolean;
  /** The inspector tab the workbench considers current after availability fallback. */
  current: InspectorTab;
  maxPane: WorkbenchPane | null;
  setMaxPane: (pane: WorkbenchPane | null) => void;
  /** Activates a tab through the host so side chat and terminal keep their own open paths. */
  activate: (pane: InspectorTab) => void;
}) {
  const focused = useRef<InspectorTab | undefined>(undefined);
  const updateRef = useRef(update);
  updateRef.current = update;
  const maxPaneRef = useRef(maxPane);
  maxPaneRef.current = maxPane;
  const setMaxPaneRef = useRef(setMaxPane);
  setMaxPaneRef.current = setMaxPane;
  const [narrowViewport, setNarrowViewport] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(NARROW_VIEWPORT_QUERY).matches : false,
  );
  const dismissNarrowDrawer = useCallback((refocusToggle = false) => {
    if (maxPaneRef.current === "inspector") setMaxPaneRef.current(null);
    updateRef.current((saved) => saved.inspector ? { ...saved, inspector: null } : saved);
    if (refocusToggle) {
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLButtonElement>(".shell-titlebar-actions button[aria-pressed]")?.focus({ preventScroll: true });
      });
    }
  }, []);

  // P0-3: Entering a narrow viewport (<= 1023px) collapses any open inspector so the composer Send button
  // and Model picker stay unobstructed by default; the user can still open it explicitly as a scrim-backed drawer.
  const wasNarrow = useRef(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(NARROW_VIEWPORT_QUERY);
    const sync = (matches: boolean) => {
      setNarrowViewport(matches);
      if (matches && !wasNarrow.current) dismissNarrowDrawer(false);
      wasNarrow.current = matches;
    };
    sync(media.matches);
    const onChange = (event: MediaQueryListEvent) => sync(event.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [dismissNarrowDrawer]);

  // P0-3: While the inspector drawer is open at <= 1023px, render a scrim behind it and allow instant dismiss
  // via clicking outside (the scrim) or pressing Escape.
  const inspectorRequested = Boolean(layout.inspector);
  useEffect(() => {
    if (!narrowViewport || !inspectorRequested || typeof document === "undefined") return;
    const inspector = document.getElementById("wb-inspector");
    const host = inspector?.parentElement;
    if (!inspector || !host) return;
    let scrim: HTMLDivElement | null = null;
    const syncScrim = () => {
      const open = !inspector.hidden;
      if (open && !scrim) {
        const node = document.createElement("div");
        node.className = "wb-inspector-scrim";
        node.setAttribute("data-workbench-overlay", "");
        node.setAttribute("aria-hidden", "true");
        const dismissFromScrim = (event: Event) => {
          event.preventDefault();
          event.stopPropagation();
          dismissNarrowDrawer(false);
        };
        node.addEventListener("pointerdown", dismissFromScrim);
        node.addEventListener("click", dismissFromScrim);
        host.insertBefore(node, inspector);
        scrim = node;
      } else if (!open && scrim) {
        scrim.remove();
        scrim = null;
      }
    };
    syncScrim();
    const observer = new MutationObserver(syncScrim);
    observer.observe(inspector, { attributes: true, attributeFilter: ["hidden"] });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (inspector.hidden || document.querySelector(".app-shell[data-docked]")) return;
      if (document.querySelector(NESTED_OVERLAY_SELECTOR)) return;
      event.preventDefault();
      event.stopPropagation();
      dismissNarrowDrawer(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      observer.disconnect();
      window.removeEventListener("keydown", onKeyDown);
      scrim?.remove();
    };
  }, [dismissNarrowDrawer, inspectorRequested, narrowViewport]);

  const dock = workbenchInspectorDock(layout);
  const isAvailable = (pane: string) => available(pane as InspectorTab);
  const maximized = maxPane === "inspector" ? current : undefined;
  const shown = visibleDockPanes(dock, isAvailable, maximized) as Set<InspectorTab>;
  const placedPanes = new Set(dockPaneIds(dock.tree).filter(isAvailable)) as Set<InspectorTab>;
  const inGroupOf = (pane: string, other: string | undefined) => Boolean(other && groupForPane(dock.tree, pane)?.panes.includes(other));

  const withDock = (change: (state: WorkbenchLayout & { dock: DockLayout }) => WorkbenchLayout) =>
    update((saved) => change({ ...saved, dock: workbenchInspectorDock(saved) }));

  /** The dock pane that keyboard maximize should fill: the one last focused or pressed, else the current tab. */
  const focusedPane = () => {
    const pane = focused.current;
    const element = pane ? document.querySelector<HTMLElement>(`[data-dock-pane="${CSS.escape(pane)}"]`) : null;
    return pane && available(pane) && element && !element.hidden ? pane : current;
  };

  /** Maximize or restore one dock pane together with the inspector's workbench pane. */
  const toggleMaximized = (pane: InspectorTab = focusedPane()) => {
    if (maxPane === "inspector" && (pane === current || inGroupOf(pane, current))) {
      setMaxPane(null);
      return;
    }
    if (pane !== current) update((saved) => setWorkbenchInspector(saved, pane));
    setMaxPane("inspector");
  };

  const controls: InspectorDockControls = {
    layout: dock,
    maximized,
    onLayout: (change) => withDock((state) => ({ ...state, dock: change(state.dock) })),
    onClose: (pane, snapshot) => withDock((state) => closeInspectorDockPane(state, pane, snapshot, isAvailable)),
    onMinimize: (pane, snapshot) => {
      if (maximized && inGroupOf(pane, maximized)) setMaxPane(null);
      withDock((state) => minimizeInspectorDockPane(state, pane, snapshot, isAvailable));
    },
    onRestoreMinimized: (pane) => activate(pane),
    onMaximize: (pane) => toggleMaximized(pane),
    onReset: () => {
      if (maxPane === "inspector") setMaxPane(null);
      update((saved) => ({ ...saved, dock: undefined }));
    },
    onFocusPane: (pane) => { focused.current = pane; },
    onSplit: (axis, minimum) => {
      if (axis !== "inline") return;
      const inspector = document.getElementById("wb-inspector");
      const body = inspector?.parentElement;
      if (!inspector || !body) return;
      const navigation = document.getElementById("wb-navigation");
      const room = body.clientWidth - (navigation && !navigation.hidden ? navigation.getBoundingClientRect().width : 0) - CONVERSATION_ROOM;
      const wanted = Math.ceil(minimum.width + 2);
      update((saved) => {
        const width = clampPaneWidth("inspector", Math.min(Math.max(saved.inspectorWidth, wanted), Math.max(saved.inspectorWidth, room)));
        return width === saved.inspectorWidth ? saved : { ...saved, inspectorWidth: width };
      });
    },
  };

  return {
    controls,
    /** Whether a pane's content is on screen in the inspector right now. */
    shows: (pane: InspectorTab) => shown.has(pane),
    /** Whether a pane has a tab in the strip (the active tab of its group or one behind it): the launcher marks these. */
    isOpen: (pane: InspectorTab) => placedPanes.has(pane),
    toggleMaximized,
  };
}
