import { dockGroup, ensureDockPanes, groupForPane, hideDockPane, initialDockLayout, revealDockPane,
  type DockLayout, type DockPaneSnapshot } from "./dockLayout.ts";
import { validateDockLayout } from "./dockPersistence.ts";

/** The workbench inspector keeps every known panel in one tabbed group until the user rearranges it. */
export const INSPECTOR_DOCK_GROUP = "inspector-primary";

export function defaultInspectorDock(panes: readonly string[], active?: string): DockLayout {
  const selected = active && panes.includes(active) ? active : panes[0];
  return initialDockLayout(panes.length ? dockGroup(INSPECTOR_DOCK_GROUP, [...panes], selected) : null);
}

/**
 * Restores a saved inspector arrangement. Maximize is a transient window state, so a saved value is dropped;
 * panels introduced after the layout was saved join the first group.
 */
export function parseInspectorDock(raw: unknown, panes: readonly string[], active?: string, ensure: readonly string[] = panes): DockLayout {
  const restored = raw === undefined || raw === null ? undefined : validateDockLayout(raw, panes);
  const layout = restored ? { ...restored, maximized: undefined } : defaultInspectorDock([...ensure], active);
  const complete = ensureDockPanes(layout, ensure, INSPECTOR_DOCK_GROUP);
  return active && groupForPane(complete.tree, active) ? revealDockPane(complete, active).layout : complete;
}

export interface InspectorDockState<Pane extends string> {
  inspector: Pane | null;
  closed: Array<string>;
  dock: DockLayout;
}

/** The pane that should own the inspector focus after `removed` left the tree. */
function successor<Pane extends string>(dock: DockLayout, previous: DockLayout, removed: string, available: (pane: string) => boolean): Pane | null {
  const group = groupForPane(previous.tree, removed);
  const sibling = group?.panes.filter((pane) => pane !== removed && available(pane));
  const index = group ? group.panes.indexOf(removed) : -1;
  const near = sibling?.length ? sibling[Math.min(Math.max(0, index), sibling.length - 1)] : undefined;
  if (near && groupForPane(dock.tree, near)) return near as Pane;
  const visit = (node: DockLayout["tree"]): string | undefined => !node ? undefined
    : node.kind === "group" ? (available(node.active) ? node.active : node.panes.find(available))
      : visit(node.first) ?? visit(node.second);
  return (visit(dock.tree) ?? null) as Pane | null;
}

/**
 * Closing a panel tab records its saved position and scroll in the dock and its order in the shared
 * closed-panel history, so Ctrl/Cmd+Shift+T can reopen whichever panel closed last.
 */
export function closeInspectorDockPane<State extends InspectorDockState<string>>(
  state: State, pane: string, snapshot: DockPaneSnapshot | undefined, available: (pane: string) => boolean = () => true,
): State {
  if (!groupForPane(state.dock.tree, pane)) return state;
  const dock = hideDockPane(state.dock, pane, "closed", snapshot);
  const closed = [...state.closed.filter((item) => item !== pane), pane];
  const inspector = state.inspector === pane || !state.inspector ? successor(dock, state.dock, pane, available) : state.inspector;
  return { ...state, dock, closed, inspector };
}

/** Minimizing keeps a panel one click away in the dock tray; it does not enter the closed-panel history. */
export function minimizeInspectorDockPane<State extends InspectorDockState<string>>(
  state: State, pane: string, snapshot: DockPaneSnapshot | undefined, available: (pane: string) => boolean = () => true,
): State {
  if (!groupForPane(state.dock.tree, pane)) return state;
  const dock = hideDockPane(state.dock, pane, "minimized", snapshot);
  const inspector = state.inspector === pane || !state.inspector ? successor(dock, state.dock, pane, available) : state.inspector;
  return { ...state, dock, inspector };
}
