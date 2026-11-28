import { groupForPane, type DockLayout, type DockNode } from "./dockLayout.ts";

/**
 * The saved arrangement can name panels that the current session does not offer (a side chat that is
 * closed, a browser in a lighter route). The view hides those panes without editing the saved tree, so
 * the arrangement returns intact when they become available again.
 */
export function dockView(tree: DockNode | null, available: (paneId: string) => boolean): DockNode | null {
  if (!tree) return null;
  if (tree.kind === "group") {
    const panes = tree.panes.filter(available);
    if (!panes.length) return null;
    const active = panes.includes(tree.active) ? tree.active : panes[0];
    return panes.length === tree.panes.length && active === tree.active ? tree : { ...tree, panes, active };
  }
  const first = dockView(tree.first, available);
  const second = dockView(tree.second, available);
  if (!first || !second) return first ?? second;
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

/**
 * The visible view of a saved layout. `maximized` names any pane of the group that fills the surface;
 * it is honored only while that pane is available and docked.
 */
export function dockViewLayout(layout: DockLayout, available: (paneId: string) => boolean, maximized?: string): DockLayout {
  const tree = dockView(layout.tree, available);
  const selected = maximized && available(maximized) && groupForPane(tree, maximized) ? maximized : undefined;
  if (tree === layout.tree && selected === layout.maximized) return layout;
  return { ...layout, tree, maximized: selected };
}

/** Panes whose content is on screen: the current tab of every visible group, or of the maximized group only. */
export function visibleDockPanes(layout: DockLayout, available: (paneId: string) => boolean, maximized?: string): Set<string> {
  const view = dockViewLayout(layout, available, maximized);
  const filled = view.maximized ? groupForPane(view.tree, view.maximized) : undefined;
  if (filled) return new Set([filled.active]);
  const visible = new Set<string>();
  const visit = (node: DockNode | null) => {
    if (!node) return;
    if (node.kind === "group") visible.add(node.active);
    else { visit(node.first); visit(node.second); }
  };
  visit(view.tree);
  return visible;
}
