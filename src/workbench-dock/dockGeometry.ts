import { groupForPane, type DockAxis, type DockGroup, type DockLayout, type DockNode } from "./dockLayout.ts";

export const DOCK_GAP = 6;
export const DOCK_HEADER = 42;
export type DockSize = { width: number; height: number };
export interface DockBounds extends DockSize { left: number; top: number }
export interface DockGroupFrame {
  group: DockGroup;
  bounds: DockBounds;
}
export interface DockDividerFrame {
  id: string;
  axis: DockAxis;
  bounds: DockBounds;
  travel: number;
  minimum: number;
  maximum: number;
  ratio: number;
}

export const clampDockRatio = (value: number, minimum: number, maximum: number) => Math.min(maximum, Math.max(minimum, value));

/** Minimum outer size of a dock subtree, including tab rails and split gaps. */
export function measureDock(node: DockNode, sizes: ReadonlyMap<string, DockSize>, out?: Map<string, DockSize>): DockSize {
  let width = 0;
  let height = 0;
  if (node.kind === "group") {
    for (const pane of node.panes) {
      const hint = sizes.get(pane);
      width = Math.max(width, Number.isFinite(hint?.width) ? Math.max(1, hint!.width) : 140);
      height = Math.max(height, Number.isFinite(hint?.height) ? Math.max(1, hint!.height) : 52);
    }
    // Pane minimums describe content, with the tab rail above it.
    height += DOCK_HEADER;
  } else {
    const first = measureDock(node.first, sizes, out);
    const second = measureDock(node.second, sizes, out);
    if (node.axis === "inline") {
      width = first.width + DOCK_GAP + second.width;
      height = Math.max(first.height, second.height);
    } else {
      width = Math.max(first.width, second.width);
      height = first.height + DOCK_GAP + second.height;
    }
  }
  const result = { width, height };
  out?.set(node.id, result);
  return result;
}

export function dockFrame(layout: DockLayout, size: DockSize, sizes: ReadonlyMap<string, DockSize>) {
  const groups: DockGroupFrame[] = [];
  const dividers: DockDividerFrame[] = [];
  const root = { left: 0, top: 0, width: Math.max(0, size.width), height: Math.max(0, size.height) };
  const selected = layout.maximized && groupForPane(layout.tree, layout.maximized);
  if (selected) return { groups: [{ group: selected, bounds: root }], dividers };

  const minimum = new Map<string, DockSize>();
  const measure = (node: DockNode) => measureDock(node, sizes, minimum);

  function place(node: DockNode, bounds: DockBounds) {
    if (node.kind === "group") { groups.push({ group: node, bounds }); return; }
    const inline = node.axis === "inline";
    const dimension = inline ? "width" : "height";
    const gap = Math.min(DOCK_GAP, bounds[dimension]);
    const travel = bounds[dimension] - gap;
    const firstMin = minimum.get(node.first.id)![dimension];
    const secondMin = minimum.get(node.second.id)![dimension];
    const required = firstMin + secondMin;
    const low = travel >= required ? firstMin / travel : firstMin / required;
    const high = travel >= required ? 1 - secondMin / travel : low;
    const ratio = clampDockRatio(node.ratio, low, high);
    const firstLength = travel * ratio;
    const secondLength = travel - firstLength;
    const first = { ...bounds, [dimension]: firstLength };
    const separator = inline
      ? { ...bounds, left: bounds.left + firstLength, width: gap }
      : { ...bounds, top: bounds.top + firstLength, height: gap };
    const second = inline
      ? { ...bounds, left: separator.left + gap, width: secondLength }
      : { ...bounds, top: separator.top + gap, height: secondLength };
    dividers.push({ id: node.id, axis: node.axis, bounds: separator, travel, minimum: low, maximum: high, ratio });
    place(node.first, first);
    place(node.second, second);
  }

  if (layout.tree) { measure(layout.tree); place(layout.tree, root); }
  return { groups, dividers };
}

export function paneDropPlacement(bounds: DockBounds, x: number, y: number) {
  if (bounds.width <= 0 || bounds.height <= 0) return "after-tab";
  const horizontal = (x - bounds.left) / bounds.width;
  const vertical = (y - bounds.top) / bounds.height;
  const closest = Math.min(horizontal, 1 - horizontal, vertical, 1 - vertical);
  if (closest > .24) return "after-tab";
  if (closest === horizontal) return "left";
  if (closest === 1 - horizontal) return "right";
  if (closest === vertical) return "top";
  return "bottom";
}
