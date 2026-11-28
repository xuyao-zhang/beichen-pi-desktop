export type DockAxis = "inline" | "block";
export type DockPlacement = "before-tab" | "after-tab" | "left" | "right" | "top" | "bottom";

export interface DockGroup {
  kind: "group";
  id: string;
  panes: string[];
  active: string;
}

export interface DockSplit {
  kind: "split";
  id: string;
  axis: DockAxis;
  ratio: number;
  first: DockNode;
  second: DockNode;
}

export type DockNode = DockGroup | DockSplit;

export interface DockScrollPosition {
  key: string;
  top: number;
  left: number;
}

export interface DockPaneSnapshot {
  scroll: DockScrollPosition[];
  focus?: string;
}

interface ReturnPlacement {
  groupId: string;
  index: number;
  split?: Pick<DockSplit, "id" | "axis" | "ratio"> & { siblingId: string; first: boolean };
}

export interface DockReturn {
  paneId: string;
  placement: ReturnPlacement;
  snapshot?: DockPaneSnapshot;
}

export interface DockLayout {
  version: 1;
  tree: DockNode | null;
  minimized: DockReturn[];
  closed: DockReturn[];
  maximized?: string;
}

export const validDockId = (value: unknown): value is string => typeof value === "string" && /^[a-z\d][a-z\d._:-]{0,99}$/i.test(value);
export const dockRatio = (value: number) => Math.min(.98, Math.max(.02, value));
const nodeId = () => crypto.randomUUID();

export function dockGroup(id: string, panes: string[], active = panes[0]): DockGroup {
  return { kind: "group", id, panes, active };
}

export function initialDockLayout(tree: DockNode | null): DockLayout {
  return { version: 1, tree, minimized: [], closed: [] };
}

export function dockNode(tree: DockNode | null, id: string): DockNode | undefined {
  if (!tree) return undefined;
  if (tree.id === id) return tree;
  return tree.kind === "split" ? dockNode(tree.first, id) ?? dockNode(tree.second, id) : undefined;
}

export function groupForPane(tree: DockNode | null, paneId: string): DockGroup | undefined {
  if (!tree) return undefined;
  if (tree.kind === "group") return tree.panes.includes(paneId) ? tree : undefined;
  return groupForPane(tree.first, paneId) ?? groupForPane(tree.second, paneId);
}

function updateNode(tree: DockNode, id: string, replace: (node: DockNode) => DockNode): DockNode {
  if (tree.id === id) return replace(tree);
  if (tree.kind === "group") return tree;
  const first = updateNode(tree.first, id, replace);
  const second = first === tree.first ? updateNode(tree.second, id, replace) : tree.second;
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

function withoutPane(tree: DockNode, paneId: string): { tree: DockNode | null; placement: ReturnPlacement } | undefined {
  if (tree.kind === "group") {
    const index = tree.panes.indexOf(paneId);
    if (index < 0) return undefined;
    const placement = { groupId: tree.id, index };
    const panes = tree.panes.filter((pane) => pane !== paneId);
    const active = tree.active === paneId ? panes[Math.min(index, panes.length - 1)] : tree.active;
    return { tree: panes.length ? { ...tree, panes, active } : null, placement };
  }
  const first = withoutPane(tree.first, paneId);
  const removed = first ?? withoutPane(tree.second, paneId);
  if (!removed) return undefined;
  const sibling = first ? tree.second : tree.first;
  if (removed.tree) {
    return { tree: { ...tree, first: first ? removed.tree : sibling, second: first ? sibling : removed.tree },
      placement: removed.placement };
  }
  const { id, axis, ratio } = tree;
  return { tree: sibling, placement: { ...removed.placement, split: { id, axis, ratio, siblingId: sibling.id, first: Boolean(first) } } };
}

function insertTab(group: DockGroup, paneId: string, index: number): DockGroup {
  const panes = [...group.panes];
  panes.splice(Math.min(panes.length, index), 0, paneId);
  return { ...group, panes, active: paneId };
}

export function activateDockPane(layout: DockLayout, paneId: string): DockLayout {
  const group = groupForPane(layout.tree, paneId);
  if (!group || !layout.tree || group.active === paneId) return layout;
  const tree = updateNode(layout.tree, group.id, () => ({ ...group, active: paneId }));
  const maximized = group.panes.includes(layout.maximized ?? "") ? paneId : layout.maximized;
  return { ...layout, tree, maximized };
}

export function toggleDockMaximized(layout: DockLayout, paneId: string): DockLayout {
  if (!groupForPane(layout.tree, paneId)) return layout;
  return layout.maximized === paneId ? { ...layout, maximized: undefined } : { ...activateDockPane(layout, paneId), maximized: paneId };
}

export function resizeDockSplit(layout: DockLayout, id: string, ratio: number): DockLayout {
  if (!layout.tree || !Number.isFinite(ratio)) return layout;
  const next = dockRatio(ratio);
  const tree = updateNode(layout.tree, id, (node) => node.kind === "split" && node.ratio !== next ? { ...node, ratio: next } : node);
  return tree === layout.tree ? layout : { ...layout, tree };
}

export function dockPane(layout: DockLayout, paneId: string, target: string, placement: DockPlacement): DockLayout {
  if (paneId === target || !layout.tree) return layout;
  const removed = withoutPane(layout.tree, paneId);
  const group = groupForPane(removed?.tree ?? null, target);
  if (!removed?.tree || !group) return layout;
  if (placement === "before-tab" || placement === "after-tab") {
    const index = group.panes.indexOf(target) + (placement === "after-tab" ? 1 : 0);
    return { ...layout, tree: updateNode(removed.tree, group.id, () => insertTab(group, paneId, index)), maximized: undefined };
  }
  const axis = placement === "left" || placement === "right" ? "inline" : "block";
  const forward = placement === "left" || placement === "top";
  const single = dockGroup(nodeId(), [paneId]);
  const split: DockSplit = { kind: "split", id: nodeId(), axis, ratio: .5,
    first: forward ? single : group, second: forward ? group : single };
  return { ...layout, tree: updateNode(removed.tree, group.id, () => split), maximized: undefined };
}

export function hideDockPane(layout: DockLayout, paneId: string, destination: "minimized" | "closed", snapshot?: DockPaneSnapshot): DockLayout {
  if (!layout.tree) return layout;
  const removed = withoutPane(layout.tree, paneId);
  if (!removed) return layout;
  const entry = { paneId, placement: removed.placement, snapshot };
  return { ...layout, tree: removed.tree, [destination]: [...layout[destination], entry],
    maximized: layout.maximized === paneId ? undefined : layout.maximized };
}

function restorePosition(tree: DockNode | null, entry: DockReturn): DockNode {
  const { paneId, placement } = entry;
  const sameGroup = dockNode(tree, placement.groupId);
  if (tree && sameGroup?.kind === "group") return updateNode(tree, sameGroup.id, () => insertTab(sameGroup, paneId, placement.index));
  const single = dockGroup(sameGroup ? nodeId() : placement.groupId, [paneId]);
  if (!tree) return single;
  const split = placement.split;
  const sibling = split && dockNode(tree, split.siblingId);
  if (split && sibling) {
    const rebuilt: DockSplit = { kind: "split", id: dockNode(tree, split.id) ? nodeId() : split.id,
      axis: split.axis, ratio: split.ratio, first: split.first ? single : sibling, second: split.first ? sibling : single };
    return updateNode(tree, sibling.id, () => rebuilt);
  }
  return { kind: "split", id: nodeId(), axis: split?.axis ?? "inline", ratio: split?.ratio ?? .65,
    first: split?.first ? single : tree, second: split?.first ? tree : single };
}

export function restoreDockPane(layout: DockLayout, source: "minimized" | "closed", paneId?: string) {
  const list = layout[source];
  const entry = paneId === undefined ? list.at(-1) : list.find((item) => item.paneId === paneId);
  if (!entry) return { layout };
  const restored: DockLayout = { ...layout, tree: restorePosition(layout.tree, entry), maximized: undefined,
    [source]: list.filter((item) => item !== entry) };
  return { layout: restored, entry };
}

export function dockPaneIds(tree: DockNode | null): string[] {
  if (!tree) return [];
  return tree.kind === "group" ? [...tree.panes] : [...dockPaneIds(tree.first), ...dockPaneIds(tree.second)];
}

export function firstDockGroup(tree: DockNode | null): DockGroup | undefined {
  if (!tree) return undefined;
  return tree.kind === "group" ? tree : firstDockGroup(tree.first);
}

/** Adds supplied panes that the saved arrangement has never placed, so new panels appear without resetting a layout. */
export function ensureDockPanes(layout: DockLayout, panes: readonly string[], groupId = "dock-primary"): DockLayout {
  const placed = new Set([...dockPaneIds(layout.tree), ...layout.minimized.map((entry) => entry.paneId),
    ...layout.closed.map((entry) => entry.paneId)]);
  const missing = [...new Set(panes)].filter((pane) => validDockId(pane) && !placed.has(pane));
  if (!missing.length) return layout;
  const target = firstDockGroup(layout.tree);
  if (!layout.tree || !target) {
    const id = dockNode(layout.tree, groupId) ? nodeId() : groupId;
    return { ...layout, tree: dockGroup(id, missing) };
  }
  const tree = updateNode(layout.tree, target.id, () => ({ ...target, panes: [...target.panes, ...missing] }));
  return { ...layout, tree };
}

/**
 * Makes one pane current. A pane that was minimized or closed returns to its saved position and the
 * removed entry is returned so the renderer can apply its saved scroll and focus.
 */
export function revealDockPane(layout: DockLayout, paneId: string): { layout: DockLayout; entry?: DockReturn } {
  if (!validDockId(paneId)) return { layout };
  if (groupForPane(layout.tree, paneId)) return { layout: activateDockPane(layout, paneId) };
  for (const source of ["closed", "minimized"] as const) {
    if (layout[source].some((entry) => entry.paneId === paneId)) {
      const restored = restoreDockPane(layout, source, paneId);
      return { layout: activateDockPane(restored.layout, paneId), entry: restored.entry };
    }
  }
  return { layout: activateDockPane(ensureDockPanes(layout, [paneId]), paneId) };
}

/** Moves a pane into an existing group at a tab index. */
export function moveDockPaneToGroup(layout: DockLayout, paneId: string, groupId: string, index: number): DockLayout {
  const target = dockNode(layout.tree, groupId);
  if (!layout.tree || target?.kind !== "group" || !groupForPane(layout.tree, paneId)) return layout;
  const current = target.panes.indexOf(paneId);
  const bounded = Math.max(0, Math.min(target.panes.length, Number.isSafeInteger(index) ? index : target.panes.length));
  if (current >= 0) {
    const panes = target.panes.filter((pane) => pane !== paneId);
    const position = Math.min(panes.length, bounded > current ? bounded - 1 : bounded);
    panes.splice(position, 0, paneId);
    if (panes.every((pane, i) => pane === target.panes[i]) && target.active === paneId) return layout;
    return { ...layout, tree: updateNode(layout.tree, groupId, () => ({ ...target, panes, active: paneId })) };
  }
  const removed = withoutPane(layout.tree, paneId);
  const group = removed?.tree && dockNode(removed.tree, groupId);
  if (!removed?.tree || group?.kind !== "group") return layout;
  return { ...layout, tree: updateNode(removed.tree, groupId, () => insertTab(group, paneId, bounded)), maximized: undefined };
}

/** Places a pane along one outer edge of the whole dock, spanning every existing group. */
export function dockPaneAtEdge(layout: DockLayout, paneId: string, placement: Exclude<DockPlacement, "before-tab" | "after-tab">): DockLayout {
  if (!layout.tree) return layout;
  const removed = withoutPane(layout.tree, paneId);
  if (!removed?.tree) return layout;
  const axis = placement === "left" || placement === "right" ? "inline" : "block";
  const forward = placement === "left" || placement === "top";
  const single = dockGroup(nodeId(), [paneId]);
  const split: DockSplit = { kind: "split", id: nodeId(), axis, ratio: forward ? 1 / 3 : 2 / 3,
    first: forward ? single : removed.tree, second: forward ? removed.tree : single };
  return { ...layout, tree: split, maximized: undefined };
}
