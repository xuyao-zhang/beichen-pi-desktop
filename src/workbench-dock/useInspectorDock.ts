import { useRef } from "react";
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
