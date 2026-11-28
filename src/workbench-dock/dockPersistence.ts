import { dockRatio, initialDockLayout, validDockId, type DockLayout, type DockNode,
  type DockPaneSnapshot, type DockReturn } from "./dockLayout.ts";

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function snapshot(value: unknown): DockPaneSnapshot | undefined {
  const saved = object(value);
  if (!saved) return undefined;
  const scroll: DockPaneSnapshot["scroll"] = [];
  const seen = new Set();
  for (const raw of Array.isArray(saved.scroll) ? saved.scroll.slice(0, 30) : []) {
    const row = object(raw);
    if (!row || !validDockId(row.key) || seen.has(row.key) || typeof row.top !== "number" || typeof row.left !== "number" ||
      !Number.isFinite(row.top) || !Number.isFinite(row.left)) continue;
    seen.add(row.key);
    scroll.push({ key: row.key, top: row.top, left: row.left });
  }
  return { scroll, ...(validDockId(saved.focus) ? { focus: saved.focus } : {}) };
}

export function validateDockLayout(raw: unknown, panes: readonly string[]): DockLayout | undefined {
  const input = object(raw);
  if (input?.version !== 1) return undefined;
  const available = new Set(panes.filter(validDockId));
  const paneIds = new Set<string>();
  const nodeIds = new Set<string>();
  function receivePane(value: unknown): value is string {
    if (!validDockId(value) || !available.has(value) || paneIds.has(value)) return false;
    paneIds.add(value);
    return true;
  }
  function node(value: unknown, depth: number): DockNode | null {
    const row = object(value);
    if (!row || depth > available.size * 2 + 2 || !validDockId(row.id) || nodeIds.has(row.id)) return null;
    nodeIds.add(row.id);
    if (row.kind === "group") {
      const known = Array.isArray(row.panes) ? row.panes.slice(0, available.size * 2).filter(receivePane) : [];
      if (!known.length) return null;
      return { kind: "group", id: row.id, panes: known, active: typeof row.active === "string" && known.includes(row.active) ? row.active : known[0] };
    }
    if (row.kind !== "split" || (row.axis !== "inline" && row.axis !== "block")) return null;
    const first = node(row.first, depth + 1);
    const second = node(row.second, depth + 1);
    if (!first || !second) return first ?? second;
    const ratio = typeof row.ratio === "number" && Number.isFinite(row.ratio) ? dockRatio(row.ratio) : .5;
    return { kind: "split", id: row.id, axis: row.axis, ratio, first, second };
  }
  function hidden(value: unknown): DockReturn[] {
    const paneList: DockReturn[] = [];
    for (const rawEntry of Array.isArray(value) ? value.slice(0, available.size) : []) {
      const row = object(rawEntry);
      const placement = object(row?.placement);
      if (!row || !placement || !validDockId(placement.groupId) || !receivePane(row.paneId)) continue;
      const index = typeof placement.index === "number" && Number.isSafeInteger(placement.index) && placement.index >= 0 ? placement.index : 0;
      const split = object(placement.split);
      const previous: DockReturn["placement"]["split"] = split && validDockId(split.id) && validDockId(split.siblingId) &&
        (split.axis === "inline" || split.axis === "block") && typeof split.first === "boolean" &&
        typeof split.ratio === "number" && Number.isFinite(split.ratio)
        ? { id: split.id, siblingId: split.siblingId, axis: split.axis, ratio: dockRatio(split.ratio), first: split.first } : undefined;
      const saved = snapshot(row.snapshot);
      paneList.push({ paneId: row.paneId, placement: {
        groupId: placement.groupId, index, ...(previous ? { split: previous } : {}),
      }, ...(saved ? { snapshot: saved } : {}) });
    }
    return paneList;
  }
  const tree = node(input.tree, 0);
  const maximized = validDockId(input.maximized) && paneIds.has(input.maximized) ? input.maximized : undefined;
  const minimized = hidden(input.minimized);
  const closed = hidden(input.closed);
  if (!tree && !minimized.length && !closed.length && available.size) return undefined;
  return { ...initialDockLayout(tree), minimized, closed, ...(maximized ? { maximized } : {}) };
}

function storageKey(scope: string) { return "beichen-workbench-dock:" + scope; }

export function readDockLayout(scope: string, panes: readonly string[], fallback: DockNode | null): DockLayout {
  try {
    const serialized = localStorage.getItem(storageKey(scope));
    if (serialized && serialized.length <= 150_000) {
      const restored = validateDockLayout(JSON.parse(serialized), panes);
      if (restored) return restored;
    }
  } catch { /* A profile can disable storage. Keep the current layout usable. */ }
  return validateDockLayout(initialDockLayout(fallback), panes) ?? initialDockLayout(null);
}

export function writeDockLayout(scope: string, layout: DockLayout) {
  try { localStorage.setItem(storageKey(scope), JSON.stringify(layout)); }
  catch { /* The current workbench can continue when its profile is read-only. */ }
}
