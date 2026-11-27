import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { activateDockPane, dockGroup, dockPane, groupForPane, hideDockPane,
  resizeDockSplit, restoreDockPane, toggleDockMaximized, type DockLayout, type DockNode, type DockPlacement } from "./dockLayout.ts";
import { dockFrame, paneDropPlacement } from "./dockGeometry.ts";
import { readDockLayout, writeDockLayout } from "./dockPersistence.ts";
import "./dockWorkspace.css";

export interface DockPaneDefinition { id: string; title: string; content: React.ReactNode; minWidth?: number; minHeight?: number }
export interface DockWorkspaceProps { scope: string; panes: readonly DockPaneDefinition[]; initial: DockNode | null; className?: string }

const emptySizes = () => new Map<string, { width: number; height: number }>();
function snapshotPane(element: HTMLElement): { scroll: { key: string; top: number; left: number }[]; focus?: string } {
  const scroll = [...element.querySelectorAll<HTMLElement>("[data-dock-scroll]")].slice(0, 30).map((node, i) => ({
    key: node.dataset.dockScroll || `scroll-${i}`, top: node.scrollTop, left: node.scrollLeft,
  }));
  const active = element.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
  return { scroll, ...(active?.dataset.dockFocus ? { focus: active.dataset.dockFocus } : {}) };
}

export function DockWorkspace({ scope, panes, initial, className }: DockWorkspaceProps) {
  const paneIds = useMemo(() => panes.map((pane) => pane.id), [panes]);
  const [stored, setStored] = useState(() => ({ scope, layout: readDockLayout(scope, paneIds, initial) }));
  const layout = stored.scope === scope ? stored.layout : readDockLayout(scope, paneIds, initial);
  const setLayout = useCallback((update: DockLayout | ((current: DockLayout) => DockLayout)) => {
    setStored((current) => {
      const base = current.scope === scope ? current.layout : readDockLayout(scope, paneIds, initial);
      return { scope, layout: typeof update === "function" ? update(base) : update };
    });
  }, [scope, paneIds, initial]);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const root = useRef<HTMLDivElement>(null);
  const pendingRestore = useRef<ReturnType<typeof restoreDockPane>["entry"]>(undefined);
  const groupsRef = useRef(new Map<string, HTMLElement>());
  const paneMap = useMemo(() => new Map(panes.map((pane) => [pane.id, pane])), [panes]);
  useEffect(() => { if (stored.scope === scope) writeDockLayout(scope, layout); }, [scope, layout, stored.scope]);
  useLayoutEffect(() => {
    const entry = pendingRestore.current;
    if (!entry) return;
    pendingRestore.current = undefined;
    const host = [...(root.current?.querySelectorAll<HTMLElement>(".dock-group") ?? [])].find((item) => item.dataset.panes?.split(" ").includes(entry.paneId));
    if (!host) return;
    if (entry.snapshot?.focus) host.querySelector<HTMLElement>(`[data-dock-focus="${CSS.escape(entry.snapshot.focus)}"]`)?.focus();
    for (const position of entry.snapshot?.scroll ?? []) { const element = host.querySelector<HTMLElement>(`[data-dock-scroll="${CSS.escape(position.key)}"]`); if (element) { element.scrollTop = position.top; element.scrollLeft = position.left; } }
  }, [layout]);
  useEffect(() => { const node = root.current; if (!node) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(node); return () => observer.disconnect();
  }, []);
  const frame = useMemo(() => dockFrame(layout, size, new Map(panes.map((pane) => [pane.id, { width: pane.minWidth ?? 140, height: pane.minHeight ?? 52 }]))), [layout, size, panes]);
  const resize = useCallback((id: string, axis: "inline" | "block", start: number, travel: number, ratio: number, min: number, max: number) => {
    const move = (event: PointerEvent) => { const delta = axis === "inline" ? event.clientX : event.clientY;
      const next = Math.min(max, Math.max(min, ratio + (delta - start) / Math.max(1, travel)));
      setLayout((current) => resizeDockSplit(current, id, next)); };
    const done = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", done); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", done, { once: true });
  }, []);
  const restore = (source: "closed" | "minimized", id?: string) => setLayout((current) => {
    const result = restoreDockPane(current, source, id);
    pendingRestore.current = result.entry;
    return result.layout;
  });
  const movePane = (pane: string, target: string, placement: DockPlacement) => setLayout((current) => dockPane(current, pane, target, placement));
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, id: string, ratio: number, min: number, max: number) => {
    const step = event.shiftKey ? .08 : .02;
    const delta = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -step : event.key === "ArrowRight" || event.key === "ArrowDown" ? step : 0;
    if (!delta) return; event.preventDefault(); setLayout((current) => resizeDockSplit(current, id, Math.max(min, Math.min(max, ratio + delta))));
  };
  return <div className={`dock-workspace ${className ?? ""}`} ref={root} tabIndex={-1}>
    {frame.groups.map(({ group, bounds }) => <section key={group.id} className="dock-group" data-panes={group.panes.join(" ")} ref={(node) => { if (node) groupsRef.current.set(group.id, node); else groupsRef.current.delete(group.id); }} style={{ left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height }} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); const pane = event.dataTransfer.getData("application/x-beichen-dock-pane"); const rect = event.currentTarget.getBoundingClientRect(); if (pane && group.panes[0]) movePane(pane, group.panes[0], paneDropPlacement({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }, event.clientX, event.clientY)); }}>
      <header className="dock-tabs">{group.panes.map((id) => { const pane = paneMap.get(id); return pane && <div key={id} className={`dock-tab ${group.active === id ? "active" : ""}`} draggable onDragStart={(event) => event.dataTransfer.setData("application/x-beichen-dock-pane", id)}>
        <button role="tab" aria-selected={group.active === id} onClick={() => setLayout((current) => activateDockPane(current, id))}>{pane.title}</button>
        <button aria-label={`Maximize ${pane.title}`} onClick={() => setLayout((current) => toggleDockMaximized(current, id))}>□</button>
        <button aria-label={`Minimize ${pane.title}`} onClick={() => setLayout((current) => { const host = groupsRef.current.get(group.id); return hideDockPane(current, id, "minimized", host ? snapshotPane(host) : undefined); })}>−</button>
        <button aria-label={`Close ${pane.title}`} onClick={() => setLayout((current) => { const host = groupsRef.current.get(group.id); return hideDockPane(current, id, "closed", host ? snapshotPane(host) : undefined); })}>×</button>
      </div>; })}</header>
      {group.panes.map((id) => { const pane = paneMap.get(id); return pane && <div key={id} role="tabpanel" className="dock-pane-content" hidden={group.active !== id}>{pane.content}</div>; })}
    </section>)}
    {frame.dividers.map((divider) => <div key={divider.id} className={`dock-divider ${divider.axis}`} role="separator" aria-orientation={divider.axis === "inline" ? "vertical" : "horizontal"} aria-valuemin={Math.round(divider.minimum * 100)} aria-valuemax={Math.round(divider.maximum * 100)} aria-valuenow={Math.round(divider.ratio * 100)} tabIndex={0} style={{ left: divider.bounds.left, top: divider.bounds.top, width: divider.bounds.width, height: divider.bounds.height }} onPointerDown={(event) => { event.preventDefault(); resize(divider.id, divider.axis, divider.axis === "inline" ? event.clientX : event.clientY, divider.travel, divider.ratio, divider.minimum, divider.maximum); }} onKeyDown={(event) => onKeyDown(event, divider.id, divider.ratio, divider.minimum, divider.maximum)} />)}
    {(layout.minimized.length > 0 || layout.closed.length > 0) && <aside className="dock-restore">{layout.minimized.map((item) => <button key={`m-${item.paneId}`} onClick={() => restore("minimized", item.paneId)}>Reopen {paneMap.get(item.paneId)?.title ?? item.paneId}</button>)}{layout.closed.map((item) => <button key={`c-${item.paneId}`} onClick={() => restore("closed", item.paneId)}>Reopen {paneMap.get(item.paneId)?.title ?? item.paneId}</button>)}</aside>}
  </div>;
}

export function createDockGroup(id: string, panes: string[]) { return dockGroup(id, panes); }
export function createDockSplit(id: string, axis: "inline" | "block", ratio: number, first: DockNode, second: DockNode): DockNode { return { kind: "split", id, axis, ratio, first, second }; }
