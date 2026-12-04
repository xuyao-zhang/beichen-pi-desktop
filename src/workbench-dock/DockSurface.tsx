import {
  memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode,
} from "react";
import { ChevronDown, Columns2, Maximize2, Minimize2, Minus, MoreHorizontal, RotateCcw, Rows2, X } from "lucide-react";
import {
  dockNode, dockPane, dockPaneAtEdge, groupForPane, moveDockPaneToGroup, resizeDockSplit,
  type DockAxis, type DockGroup, type DockLayout, type DockPaneSnapshot,
} from "./dockLayout.ts";
import { dockDropSlot } from "./dockDrop.ts";
import { dockFrame, measureDock, paneDropPlacement, type DockBounds, type DockSize } from "./dockGeometry.ts";
import { dockViewLayout } from "./dockView.ts";
import type { DockText } from "./dockCopy.ts";
import { WorkbenchErrorBoundary } from "../WorkbenchErrorBoundary";
import { DOCK_LAYOUT_EVENT } from "./dockEvents.ts";
import "./dockSurface.css";

export interface DockPaneDefinition {
  id: string;
  title: string;
  content: ReactNode;
  /** Classes for the content host, which is also the pane's scroll container. */
  className?: string;
  minWidth?: number;
  minHeight?: number;
  /**
   * False keeps the content mounted (so its state survives) without offering a tab, e.g. a side chat
   * that is not open in this session.
   */
  offered?: boolean;
}

export interface DockSurfaceProps {
  layout: DockLayout;
  panes: readonly DockPaneDefinition[];
  text: DockText;
  /** Any pane of the group that fills the surface, when the host has maximized one. */
  maximized?: string;
  onActivate: (paneId: string) => void;
  onLayout: (change: (layout: DockLayout) => DockLayout) => void;
  onClose: (paneId: string, snapshot: DockPaneSnapshot) => void;
  onMinimize: (paneId: string, snapshot: DockPaneSnapshot) => void;
  onRestoreMinimized: (paneId: string) => void;
  onMaximize: (paneId: string) => void;
  onReset?: () => void;
  onFocusPane?: (paneId: string) => void;
  /** Called after a side-by-side or stacked split, with the minimum outer size the new arrangement needs. */
  onSplit?: (axis: DockAxis, minimum: DockSize) => void;
  /** Controls placed at the trailing end of the top-trailing group's tab rail. */
  cornerControls?: ReactNode;
  railClassName?: string;
  className?: string;
  label?: string;
}

type Side = "left" | "right" | "top" | "bottom";
type DropTarget =
  | { kind: "tab"; groupId: string; index: number; title: string }
  | { kind: "group"; groupId: string; title: string }
  | { kind: "split"; groupId: string; side: Side; title: string }
  | { kind: "edge"; side: Side; title: string };
interface DragState { pane: string; x: number; y: number; target?: DropTarget }
interface ResizeState { id: string; axis: DockAxis; start: number; travel: number; ratio: number; minimum: number; maximum: number; next: number }
interface HostHandle { snapshot(): DockPaneSnapshot; restore(snapshot: DockPaneSnapshot, focus: boolean): void }

export const DOCK_RAIL = 42;
const EDGE = 14;
const DRAG_THRESHOLD = 6;
/** Swallows only the click that Chromium synthesizes from a drag's own release. */
const CLICK_GUARD = 120;
const DEFAULT_MIN = { width: 200, height: 96 };
/** Slightly longer than the 160–180ms pane transition so the native preview follows the final frame. */
const MOTION_WINDOW = 240;
const KEY = /^[a-z\d][a-z\d._:-]{0,99}$/i;

function rounded(bounds: DockBounds): DockBounds {
  const left = Math.round(bounds.left);
  const top = Math.round(bounds.top);
  return { left, top, width: Math.max(0, Math.round(bounds.left + bounds.width) - left), height: Math.max(0, Math.round(bounds.top + bounds.height) - top) };
}

function boxStyle(bounds: DockBounds | undefined, inset = 0): CSSProperties | undefined {
  if (!bounds) return undefined;
  return { left: bounds.left, top: bounds.top + inset, width: bounds.width, height: Math.max(0, bounds.height - inset) };
}

const shortcut = (key: string) => (/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘⇧" : "Ctrl+Shift+") + key;

/** Native overlays (the Browser preview) follow pane geometry through this event. */
function announceLayout() {
  window.dispatchEvent(new Event(DOCK_LAYOUT_EVENT));
}

/** Stable keys let a pane's scroll offsets survive hiding, closing and an application restart. */
function elementKey(host: HTMLElement, element: Element, prefix: "p" | "f"): string | undefined {
  if (element === host) return prefix === "p" ? "pane" : "pane-focus";
  const named = element instanceof HTMLElement ? (prefix === "p" ? element.dataset.dockScroll : element.dataset.dockFocus) : undefined;
  if (named && KEY.test(named)) return named;
  const path: number[] = [];
  let node: Element | null = element;
  while (node && node !== host) {
    const parent: Element | null = node.parentElement;
    if (!parent) return undefined;
    path.unshift(Array.prototype.indexOf.call(parent.children, node));
    node = parent;
  }
  if (node !== host) return undefined;
  const key = prefix + path.join(".");
  return KEY.test(key) ? key : undefined;
}

function resolveKey(host: HTMLElement, key: string, focus: boolean): HTMLElement | null {
  if (key === "pane" || key === "pane-focus") return host;
  const attribute = focus ? "data-dock-focus" : "data-dock-scroll";
  const named = host.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(key)}"]`);
  if (named) return named;
  const match = /^[pf]((?:\d+\.)*\d+)$/.exec(key);
  if (!match) return null;
  let node: Element | null = host;
  for (const index of match[1].split(".").map(Number)) {
    node = node?.children[index] ?? null;
    if (!node) return null;
  }
  return node instanceof HTMLElement ? node : null;
}

const DockPaneHost = memo(function DockPaneHost({ id, domId, labelledBy, className, visible, style, register, onFocusPane, loadingLabel, children }: {
  id: string;
  /** Shown by CSS while the pane renders nothing yet (its lazy panel is loading). */
  loadingLabel?: string;
  domId: string;
  labelledBy: string;
  className?: string;
  visible: boolean;
  style?: CSSProperties;
  register: (id: string, handle: HostHandle | null) => void;
  onFocusPane?: (id: string) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, { top: number; left: number }>());
  const pending = useRef<{ until: number; frame: number } | null>(null);
  const wasVisible = useRef(visible);

  /** True when every saved offset is in place, or cannot get closer because the content is shorter. */
  const apply = useCallback((scroll: DockPaneSnapshot["scroll"]) => {
    const host = ref.current;
    if (!host || host.hidden) return false;
    let settled = true;
    for (const { key, top, left } of scroll) {
      const element = resolveKey(host, key, false);
      if (!element) { settled = false; continue; }
      if (Math.abs(element.scrollTop - top) > .5) element.scrollTop = top;
      if (Math.abs(element.scrollLeft - left) > .5) element.scrollLeft = left;
      if (Math.abs(element.scrollTop - top) > 1 || Math.abs(element.scrollLeft - left) > 1) settled = false;
    }
    return settled;
  }, []);

  const cancelPending = useCallback(() => {
    if (pending.current) window.cancelAnimationFrame(pending.current.frame);
    pending.current = null;
  }, []);

  const schedule = useCallback((scroll: DockPaneSnapshot["scroll"], focus?: string) => {
    cancelPending();
    const host = ref.current;
    if (focus && host) resolveKey(host, focus, true)?.focus({ preventScroll: true });
    if (!scroll.length || apply(scroll)) return;
    // Lazy panels render their rows a few frames after they become visible; keep trying briefly,
    // and stop at once when the reader takes over by scrolling, clicking or typing.
    const state = { until: performance.now() + 1500, frame: 0 };
    pending.current = state;
    const step = () => {
      if (pending.current !== state) return;
      if (apply(scroll) || performance.now() > state.until) { pending.current = null; return; }
      state.frame = window.requestAnimationFrame(step);
    };
    state.frame = window.requestAnimationFrame(step);
  }, [apply, cancelPending]);

  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    const remember = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !host.contains(target) || host.hidden || pending.current) return;
      const key = elementKey(host, target, "p");
      if (!key) return;
      if (target.scrollTop || target.scrollLeft) positions.current.set(key, { top: target.scrollTop, left: target.scrollLeft });
      else positions.current.delete(key);
      if (positions.current.size > 30) positions.current.delete(positions.current.keys().next().value!);
    };
    const interrupt = () => cancelPending();
    host.addEventListener("scroll", remember, { capture: true, passive: true });
    host.addEventListener("wheel", interrupt, { passive: true });
    host.addEventListener("pointerdown", interrupt);
    host.addEventListener("keydown", interrupt);
    return () => {
      host.removeEventListener("scroll", remember, { capture: true });
      host.removeEventListener("wheel", interrupt);
      host.removeEventListener("pointerdown", interrupt);
      host.removeEventListener("keydown", interrupt);
      cancelPending();
    };
  }, [cancelPending]);

  useLayoutEffect(() => {
    if (visible && !wasVisible.current && positions.current.size) {
      // display:none drops scroll offsets; return the pane to where its reader left it.
      schedule([...positions.current].map(([key, value]) => ({ key, ...value })));
    }
    wasVisible.current = visible;
  }, [visible, schedule]);

  useEffect(() => {
    register(id, {
      snapshot() {
        const host = ref.current;
        if (!host) return { scroll: [] };
        const scroll = new Map(positions.current);
        if (!host.hidden) {
          for (const key of scroll.keys()) {
            const element = resolveKey(host, key, false);
            if (element) scroll.set(key, { top: element.scrollTop, left: element.scrollLeft });
          }
          if (host.scrollTop || host.scrollLeft) scroll.set("pane", { top: host.scrollTop, left: host.scrollLeft });
        }
        const active = document.activeElement;
        const focus = active && host.contains(active) ? elementKey(host, active, "f") : undefined;
        const kept = [...scroll].filter(([, value]) => value.top || value.left).slice(0, 30);
        return { scroll: kept.map(([key, value]) => ({ key, ...value })), ...(focus ? { focus } : {}) };
      },
      restore(snapshot, focus) {
        for (const { key, top, left } of snapshot.scroll) positions.current.set(key, { top, left });
        schedule(snapshot.scroll, focus ? snapshot.focus : undefined);
      },
    });
    return () => register(id, null);
  }, [id, register, schedule]);

  return <div ref={ref} id={domId} role="tabpanel" aria-labelledby={labelledBy} data-dock-pane={id} data-loading-label={loadingLabel}
    className={`wb-dock-pane ${className ?? ""}`} hidden={!visible} style={style}
    onFocusCapture={() => onFocusPane?.(id)} onPointerDownCapture={() => onFocusPane?.(id)}>
    {children}
  </div>;
});

function DockMenu({ text, title, canSplit, filled, onSplit, onMaximize, onMinimize, onClose, onReset, onDismiss }: {
  text: DockText; title: string; canSplit: boolean; filled: boolean;
  onSplit: (side: "right" | "bottom") => void; onMaximize: () => void; onMinimize: () => void; onClose: () => void; onReset?: () => void;
  onDismiss: (refocus: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    announceLayout();
    const outside = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) dismiss.current(false); };
    window.addEventListener("pointerdown", outside, true);
    return () => { window.removeEventListener("pointerdown", outside, true); window.requestAnimationFrame(announceLayout); };
  }, []);
  const choose = (action: () => void) => () => { dismiss.current(true); action(); };
  return <div ref={ref} className="wb-menu wb-dock-menu" role="menu" aria-label={text.more(title)} data-workbench-overlay=""
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return;
      const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); dismiss.current(true); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        items[(index + items.length + (event.key === "ArrowDown" ? 1 : -1)) % items.length]?.focus();
      } else if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        items[event.key === "Home" ? 0 : items.length - 1]?.focus();
      }
    }}>
    <button type="button" role="menuitem" className="wb-menu-item" disabled={!canSplit} onClick={choose(() => onSplit("right"))}><span className="wb-menu-icon"><Columns2 size={14} aria-hidden="true" /></span><span className="wb-menu-label">{text.splitRight}</span></button>
    <button type="button" role="menuitem" className="wb-menu-item" disabled={!canSplit} onClick={choose(() => onSplit("bottom"))}><span className="wb-menu-icon"><Rows2 size={14} aria-hidden="true" /></span><span className="wb-menu-label">{text.splitDown}</span></button>
    <button type="button" role="menuitem" className="wb-menu-item" onClick={choose(onMaximize)}><span className="wb-menu-icon">{filled ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}</span><span className="wb-menu-label">{filled ? text.restore(title) : text.maximize(title)}</span></button>
    <button type="button" role="menuitem" className="wb-menu-item" onClick={choose(onMinimize)}><span className="wb-menu-icon"><Minus size={14} aria-hidden="true" /></span><span className="wb-menu-label">{text.minimizeTab}</span></button>
    <button type="button" role="menuitem" className="wb-menu-item" onClick={choose(onClose)}><span className="wb-menu-icon"><X size={14} aria-hidden="true" /></span><span className="wb-menu-label">{text.closeTab}</span></button>
    {onReset ? <>
      <hr className="wb-menu-separator" />
      <button type="button" role="menuitem" className="wb-menu-item" onClick={choose(onReset)}><span className="wb-menu-icon"><RotateCcw size={14} aria-hidden="true" /></span><span className="wb-menu-label">{text.resetLayout}</span></button>
    </> : null}
  </div>;
}

export function DockSurface({
  layout, panes, text, maximized, onActivate, onLayout, onClose, onMinimize, onRestoreMinimized, onMaximize, onReset,
  onFocusPane, onSplit, cornerControls, railClassName, className, label,
}: DockSurfaceProps) {
  const ids = useId().replace(/[^a-z\d]/gi, "");
  const area = useRef<HTMLDivElement>(null);
  const hosts = useRef(new Map<string, HostHandle>());
  const [size, setSize] = useState<DockSize>({ width: 0, height: 0 });
  const [resizing, setResizing] = useState<ResizeState | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [menu, setMenu] = useState<{ groupId: string; pane: string } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [focusTab, setFocusTab] = useState<string>();
  const [overflow, setOverflow] = useState<Record<string, string[]>>({});
  const [tabList, setTabList] = useState<{ groupId: string; right: number } | null>(null);
  // B9-03: when every tab fits again the open "More tabs" menu goes away for good; it must not reopen on its own later.
  useLayoutEffect(() => { if (tabList && !overflow[tabList.groupId]?.length) setTabList(null); }, [overflow, tabList]);
  const pendingDrag = useRef<{ pane: string; pointerId: number; x: number; y: number } | null>(null);
  const dragging = useRef(false);
  const clickGuard = useRef(0);
  const committedSize = useRef(size);
  const previousLayout = useRef(layout);

  const paneMap = useMemo(() => new Map(panes.map((pane) => [pane.id, pane])), [panes]);
  const available = useCallback((pane: string) => {
    const entry = paneMap.get(pane);
    return Boolean(entry) && entry!.offered !== false;
  }, [paneMap]);
  const sizes = useMemo(() => new Map(panes.map((pane) => [pane.id, {
    width: pane.minWidth ?? DEFAULT_MIN.width, height: pane.minHeight ?? DEFAULT_MIN.height }])), [panes]);
  const view = useMemo(() => {
    const visibleLayout = dockViewLayout(layout, available, maximized);
    return resizing ? resizeDockSplit(visibleLayout, resizing.id, resizing.next) : visibleLayout;
  }, [layout, available, maximized, resizing]);
  const frame = useMemo(() => {
    const raw = dockFrame(view, size, sizes);
    return { groups: raw.groups.map((entry) => ({ ...entry, bounds: rounded(entry.bounds) })),
      dividers: raw.dividers.map((entry) => ({ ...entry, bounds: rounded(entry.bounds) })) };
  }, [view, size, sizes]);
  const placement = useMemo(() => {
    const map = new Map<string, { group: DockGroup; bounds: DockBounds }>();
    for (const entry of frame.groups) for (const pane of entry.group.panes) map.set(pane, entry);
    return map;
  }, [frame]);
  // In the maximized view only the filling group is framed, so its current tab is the one visible pane.
  const visible = useMemo(() => new Set(frame.groups.map(({ group }) => group.active)), [frame]);
  const corner = useMemo(() => {
    let selected: string | undefined;
    let edge = -Infinity;
    for (const { group, bounds } of frame.groups) {
      if (bounds.top <= 1 && bounds.left + bounds.width > edge) { edge = bounds.left + bounds.width; selected = group.id; }
    }
    return selected;
  }, [frame]);
  const resizedThisRender = committedSize.current.width !== size.width || committedSize.current.height !== size.height;
  const tabDomId = (pane: string) => `wb-dock-${ids}-tab-${pane}`;
  const paneDomId = (pane: string) => `wb-dock-${ids}-pane-${pane}`;
  const title = (pane: string) => paneMap.get(pane)?.title ?? pane;

  useLayoutEffect(() => { committedSize.current = size; }, [size]);
  useLayoutEffect(() => {
    const node = area.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      setSize((current) => Math.abs(current.width - rect.width) < .5 && Math.abs(current.height - rect.height) < .5
        ? current : { width: rect.width, height: rect.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const register = useCallback((id: string, handle: HostHandle | null) => {
    if (handle) hosts.current.set(id, handle); else hosts.current.delete(id);
  }, []);
  const snapshot = (pane: string): DockPaneSnapshot => hosts.current.get(pane)?.snapshot() ?? { scroll: [] };

  // Panels returning from the tray or the closed history get their saved scroll and focus back.
  useLayoutEffect(() => {
    const before = previousLayout.current;
    previousLayout.current = layout;
    if (before === layout) return;
    for (const source of ["closed", "minimized"] as const) {
      for (const entry of before[source]) {
        if (layout[source].some((item) => item.paneId === entry.paneId) || !groupForPane(layout.tree, entry.paneId)) continue;
        if (entry.snapshot) hosts.current.get(entry.paneId)?.restore(entry.snapshot, source === "closed");
        if (!entry.snapshot?.focus) setFocusTab(entry.paneId);
      }
    }
  }, [layout]);

  const frameKey = JSON.stringify(frame.groups.map(({ group, bounds }) => [group.id, group.active, bounds]));
  useEffect(() => {
    announceLayout();
    if (resizedThisRender) return;
    let frameId = 0;
    const until = performance.now() + MOTION_WINDOW;
    const tick = () => { announceLayout(); if (performance.now() < until) frameId = window.requestAnimationFrame(tick); };
    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameKey]);

  // Every rail shows only tabs that fit whole. The rest wait in the "More tabs" menu, and the current tab is always shown.
  // A rail re-fits when the layout changes, when it or any of its tabs changes size (a resize, a late font, a new label),
  // and once the fonts have loaded.
  const observer = useRef<ResizeObserver | null>(null);
  const overflowRef = useRef(overflow);
  overflowRef.current = overflow;
  const fitter = useRef<() => void>(() => {});
  fitter.current = () => {
    const node = area.current;
    if (!node) return;
    const next: Record<string, string[]> = {};
    for (const group of node.querySelectorAll<HTMLElement>("[data-dock-group]")) {
      const rail = group.querySelector<HTMLElement>(".wb-dock-tabs");
      if (!rail) continue;
      const id = group.dataset.dockGroup!;
      const hidden = fitRail(rail);
      // A rail that is not laid out (the inspector is closed) has no widths to fit: keep what it showed.
      if (!hidden) { if (overflowRef.current[id]) next[id] = overflowRef.current[id]; continue; }
      if (hidden.length) next[id] = hidden;
      observer.current?.observe(rail);
      for (const tab of rail.children) observer.current?.observe(tab);
    }
    setOverflow((current) => sameOverflow(current, next) ? current : next);
  };
  useLayoutEffect(() => {
    let frameId = 0;
    const observed = new ResizeObserver(() => {
      window.cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(() => fitter.current());
    });
    observer.current = observed;
    let live = true;
    void document.fonts?.ready.then(() => { if (live) fitter.current(); });
    return () => { live = false; window.cancelAnimationFrame(frameId); observed.disconnect(); observer.current = null; };
  }, []);
  useLayoutEffect(() => { fitter.current(); }, [frameKey, panes, text]);

  useEffect(() => {
    if (!focusTab) return;
    const button = document.getElementById(tabDomId(focusTab));
    const current = document.activeElement;
    // Keep the reader's place when focus is elsewhere (the composer, a dialog); otherwise follow the moved tab.
    if (button && (!current || current === document.body || area.current?.contains(current))) button.focus({ preventScroll: true });
    setFocusTab(undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTab, frameKey]);

  const dragActive = Boolean(drag);
  useEffect(() => {
    if (!dragActive) return;
    const body = document.body;
    body.dataset.dockDragging = "true";
    announceLayout();
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      pendingDrag.current = null;
      dragging.current = false;
      clickGuard.current = performance.now() + CLICK_GUARD;
      setDrag(null);
      setAnnouncement("");
    };
    window.addEventListener("keydown", cancel, true);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      delete body.dataset.dockDragging;
      announceLayout();
    };
  }, [dragActive]);

  const groupPanes = (groupId: string) => frame.groups.find(({ group }) => group.id === groupId)?.group.panes ?? [];

  const dropTarget = (pane: string, clientX: number, clientY: number): DropTarget | undefined => {
    const node = area.current;
    if (!node) return undefined;
    const rect = node.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return undefined;
    const name = title(pane);
    const source = placement.get(pane)?.group;
    if (frame.groups.length > 1 && !view.maximized) {
      const side: Side | undefined = x < EDGE ? "left" : x > rect.width - EDGE ? "right" : y > rect.height - EDGE ? "bottom" : undefined;
      if (side) return { kind: "edge", side, title: name };
    }
    const hit = frame.groups.find(({ bounds }) => x >= bounds.left && x <= bounds.left + bounds.width && y >= bounds.top && y <= bounds.top + bounds.height);
    if (!hit) return undefined;
    const { group, bounds } = hit;
    if (view.maximized && y - bounds.top >= DOCK_RAIL) return undefined;
    if (y - bounds.top < DOCK_RAIL) {
      const tabs = [...node.querySelectorAll<HTMLElement>(`[data-dock-group="${CSS.escape(group.id)}"] [role=tab]`)];
      // Past the end of the visible strip (over the More tabs or action buttons) means "after every tab", hidden ones included.
      const railRight = node.querySelector<HTMLElement>(`[data-dock-group="${CSS.escape(group.id)}"] .wb-dock-tabs`)?.getBoundingClientRect().right;
      const index = railRight !== undefined && clientX >= railRight ? tabs.length
        : tabs.filter((tab) => { const box = tab.getBoundingClientRect(); return box.left + box.width / 2 < clientX; }).length;
      return { kind: "tab", groupId: group.id, index, title: name };
    }
    if (group.panes.length === 1 && group.panes[0] === pane) return undefined;
    const where = paneDropPlacement({ ...bounds, top: bounds.top + DOCK_RAIL, height: bounds.height - DOCK_RAIL }, x, y);
    if (where === "after-tab") return source?.id === group.id ? undefined : { kind: "group", groupId: group.id, title: name };
    return { kind: "split", groupId: group.id, side: where, title: name };
  };

  const describe = (target?: DropTarget) => !target ? "" : target.kind === "split" || target.kind === "edge"
    ? text.dropSplit(target.title, target.side) : text.dropTab(target.title);

  const requestSize = (axis: DockAxis) => {
    if (!onSplit) return;
    window.requestAnimationFrame(() => {
      const tree = dockViewLayout(previousLayout.current, available).tree;
      if (tree) onSplit(axis, measureDock(tree, sizes));
    });
  };

  const commit = (pane: string, target: DropTarget) => {
    if (target.kind === "edge") {
      onLayout((current) => dockPaneAtEdge(current, pane, target.side));
      requestSize(target.side === "left" || target.side === "right" ? "inline" : "block");
    } else if (target.kind === "split") {
      onLayout((current) => {
        const group = dockNode(current.tree, target.groupId);
        const anchor = group?.kind === "group" ? group.panes.find((item) => item !== pane && available(item)) : undefined;
        return anchor ? dockPane(current, pane, anchor, target.side) : current;
      });
      requestSize(target.side === "left" || target.side === "right" ? "inline" : "block");
    } else {
      // The tab index counts the tabs on screen, the dragged one included when it moves inside its own group;
      // moveDockPaneToGroup already takes the dragged tab out of the count, so it is not subtracted here.
      const visible = groupPanes(target.groupId);
      onLayout((current) => {
        const group = dockNode(current.tree, target.groupId);
        if (group?.kind !== "group") return current;
        const index = target.kind === "group" ? group.panes.length : dockDropSlot(group.panes, visible, target.index);
        return moveDockPaneToGroup(current, pane, target.groupId, index);
      });
    }
    onActivate(pane);
    setAnnouncement(text.moved(title(pane)));
    setFocusTab(pane);
  };

  const splitOut = (pane: string, side: Side) => {
    const group = placement.get(pane)?.group;
    if (!group || !group.panes.some((item) => item !== pane)) return;
    commit(pane, { kind: "split", groupId: group.id, side, title: title(pane) });
  };

  const moveByKeyboard = (pane: string, key: string) => {
    const entry = placement.get(pane);
    if (!entry) return;
    const side: Side = key === "ArrowLeft" ? "left" : key === "ArrowRight" ? "right" : key === "ArrowUp" ? "top" : "bottom";
    if (entry.group.panes.length > 1) { splitOut(pane, side); return; }
    const { bounds } = entry;
    const centerX = bounds.left + bounds.width / 2;
    const centerY = bounds.top + bounds.height / 2;
    const candidates = frame.groups.filter(({ group, bounds: other }) => group.id !== entry.group.id && (
      side === "left" ? other.left + other.width <= bounds.left + 1 && other.top < bounds.top + bounds.height && other.top + other.height > bounds.top
        : side === "right" ? other.left >= bounds.left + bounds.width - 1 && other.top < bounds.top + bounds.height && other.top + other.height > bounds.top
          : side === "top" ? other.top + other.height <= bounds.top + 1 && other.left < bounds.left + bounds.width && other.left + other.width > bounds.left
            : other.top >= bounds.top + bounds.height - 1 && other.left < bounds.left + bounds.width && other.left + other.width > bounds.left));
    const nearest = candidates.sort((one, two) =>
      Math.hypot(one.bounds.left + one.bounds.width / 2 - centerX, one.bounds.top + one.bounds.height / 2 - centerY) -
      Math.hypot(two.bounds.left + two.bounds.width / 2 - centerX, two.bounds.top + two.bounds.height / 2 - centerY))[0];
    if (nearest) commit(pane, { kind: "group", groupId: nearest.group.id, title: title(pane) });
  };

  /** Moves focus along a strip; a tab waiting in the "More tabs" menu is opened, which brings it into view first. */
  const goToTab = (tab?: HTMLButtonElement) => {
    const pane = tab?.dataset.dockTab;
    if (!tab || !pane) return;
    if (tab.closest("[data-overflow]")) { onActivate(pane); setFocusTab(pane); } else tab.focus();
  };

  const tabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, pane: string) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const rail = event.currentTarget.closest('[role="tablist"]');
    const tabs = [...(rail?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
    const index = tabs.indexOf(event.currentTarget);
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey;
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.key.startsWith("Arrow")) {
      event.preventDefault();
      moveByKeyboard(pane, event.key);
    } else if (plain && !event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      goToTab(tabs[(index + tabs.length + (event.key === "ArrowRight" ? 1 : -1)) % tabs.length]);
    } else if (plain && !event.shiftKey && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      goToTab(tabs[event.key === "Home" ? 0 : tabs.length - 1]);
    } else if (plain && !event.shiftKey && event.key === "Delete") {
      event.preventDefault();
      closeTab(pane, event.currentTarget);
    } else if ((event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      const group = placement.get(pane)?.group;
      if (group) setMenu({ groupId: group.id, pane });
    }
  };

  /** Closes a tab and, when focus was in this dock, hands it to the neighbouring tab of the same rail. */
  const closeTab = (pane: string, from?: HTMLElement | null) => {
    const rail = from?.closest('[role="tablist"]');
    const tabs = [...(rail?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
    const index = tabs.findIndex((tab) => tab.dataset.dockTab === pane);
    const next = index < 0 ? undefined : tabs[index + 1] ?? tabs[index - 1];
    const focused = area.current?.contains(document.activeElement ?? null);
    onClose(pane, snapshot(pane));
    if (focused && next?.dataset.dockTab) setFocusTab(next.dataset.dockTab);
  };

  const endDrag = () => {
    pendingDrag.current = null;
    if (dragging.current) clickGuard.current = performance.now() + CLICK_GUARD;
    dragging.current = false;
    setDrag(null);
  };
  const tabPointerDown = (event: ReactPointerEvent<HTMLButtonElement>, pane: string) => {
    if (event.button !== 0 || !event.isPrimary) return;
    pendingDrag.current = { pane, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    dragging.current = false;
    clickGuard.current = 0; // A new press is a new gesture; its click must never be swallowed.
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* A detached tab cannot capture. */ }
  };
  const tabPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const pending = pendingDrag.current;
    if (!pending || pending.pointerId !== event.pointerId) return;
    if (!dragging.current && Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < DRAG_THRESHOLD) return;
    dragging.current = true;
    const target = dropTarget(pending.pane, event.clientX, event.clientY);
    setDrag((current) => {
      const same = current && current.x === event.clientX && current.y === event.clientY && JSON.stringify(current.target) === JSON.stringify(target);
      return same ? current : { pane: pending.pane, x: event.clientX, y: event.clientY, target };
    });
    setAnnouncement(describe(target));
  };
  const tabPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const pending = pendingDrag.current;
    const moved = dragging.current;
    endDrag();
    if (!pending || !moved || pending.pointerId !== event.pointerId) return;
    const target = dropTarget(pending.pane, event.clientX, event.clientY);
    if (target) commit(pending.pane, target);
    else setAnnouncement("");
  };

  const dividerDown = (event: ReactPointerEvent<HTMLDivElement>, divider: (typeof frame.dividers)[number]) => {
    if (event.button !== 0) return;
    // preventDefault keeps text from being selected, which also cancels focus-on-press; focus explicitly
    // so the arrow keys continue the adjustment the pointer started.
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Ignore detached separators. */ }
    const start = divider.axis === "inline" ? event.clientX : event.clientY;
    setResizing({ id: divider.id, axis: divider.axis, start, travel: Math.max(1, divider.travel), ratio: divider.ratio,
      minimum: divider.minimum, maximum: divider.maximum, next: divider.ratio });
  };
  const dividerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!resizing) return;
    const position = resizing.axis === "inline" ? event.clientX : event.clientY;
    const next = Math.min(resizing.maximum, Math.max(resizing.minimum, resizing.ratio + (position - resizing.start) / resizing.travel));
    if (Math.abs(next - resizing.next) > 1e-4) setResizing({ ...resizing, next });
  };
  const dividerEnd = (commitRatio: boolean) => {
    if (!resizing) return;
    const { id, next, ratio } = resizing;
    setResizing(null);
    if (commitRatio && Math.abs(next - ratio) > 1e-4) onLayout((current) => resizeDockSplit(current, id, next));
  };
  const dividerKey = (event: ReactKeyboardEvent<HTMLDivElement>, divider: (typeof frame.dividers)[number]) => {
    const step = event.shiftKey ? .08 : .02;
    const back = divider.axis === "inline" ? "ArrowLeft" : "ArrowUp";
    const forward = divider.axis === "inline" ? "ArrowRight" : "ArrowDown";
    const next = event.key === back ? divider.ratio - step : event.key === forward ? divider.ratio + step
      : event.key === "Home" ? divider.minimum : event.key === "End" ? divider.maximum : undefined;
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const bounded = Math.min(divider.maximum, Math.max(divider.minimum, next));
    onLayout((current) => resizeDockSplit(current, divider.id, bounded));
  };

  const dropOverlay = (() => {
    const target = drag?.target;
    if (!target) return undefined;
    if (target.kind === "edge") {
      const third = { width: size.width / 3, height: size.height / 3 };
      return target.side === "left" ? { left: 0, top: 0, width: third.width, height: size.height }
        : target.side === "right" ? { left: size.width - third.width, top: 0, width: third.width, height: size.height }
          : target.side === "top" ? { left: 0, top: 0, width: size.width, height: third.height }
            : { left: 0, top: size.height - third.height, width: size.width, height: third.height };
    }
    const entry = frame.groups.find(({ group }) => group.id === target.groupId);
    if (!entry) return undefined;
    const { bounds } = entry;
    const content = { ...bounds, top: bounds.top + DOCK_RAIL, height: Math.max(0, bounds.height - DOCK_RAIL) };
    if (target.kind === "tab") return { ...bounds, height: DOCK_RAIL };
    if (target.kind === "group") return content;
    const half = { width: content.width / 2, height: content.height / 2 };
    return target.side === "left" ? { ...content, width: half.width }
      : target.side === "right" ? { ...content, left: content.left + half.width, width: half.width }
        : target.side === "top" ? { ...content, height: half.height }
          : { ...content, top: content.top + half.height, height: half.height };
  })();
  const insertion = (() => {
    const target = drag?.target;
    const node = area.current;
    if (target?.kind !== "tab" || !node) return undefined;
    const rect = node.getBoundingClientRect();
    const tabs = [...node.querySelectorAll<HTMLElement>(`[data-dock-group="${CSS.escape(target.groupId)}"] .wb-dock-tab`)];
    const anchor = tabs[target.index];
    const previous = tabs[target.index - 1];
    const rail = node.querySelector<HTMLElement>(`[data-dock-group="${CSS.escape(target.groupId)}"] .wb-dock-tabs`)?.getBoundingClientRect();
    const raw = anchor ? anchor.getBoundingClientRect().left : previous ? previous.getBoundingClientRect().right : undefined;
    const x = raw === undefined || !rail ? raw : Math.min(rail.right, Math.max(rail.left, raw));
    const group = frame.groups.find(({ group: item }) => item.id === target.groupId)?.bounds;
    return x === undefined || !group ? undefined : { left: Math.max(group.left, x - rect.left - 1), top: group.top + 6, height: DOCK_RAIL - 12 };
  })();

  const minimized = layout.minimized.filter((entry) => available(entry.paneId));
  const reopenable = [...layout.closed].reverse().filter((entry) => available(entry.paneId));
  const origin = area.current?.getBoundingClientRect();

  return <div className={`wb-dock-surface ${className ?? ""}`}>
    <div ref={area} className={`wb-dock${resizing || resizedThisRender ? " is-static" : ""}${drag ? " is-dragging" : ""}`}
      data-dock-maximized={view.maximized ? "true" : undefined} data-workbench-overlay={drag ? "" : undefined}>
      {frame.groups.map(({ group, bounds }) => {
        const activeTitle = title(group.active);
        const filled = Boolean(view.maximized);
        return <section key={group.id} className="wb-dock-group" data-dock-group={group.id}
          aria-label={activeTitle}
          data-dock-target={drag?.target && "groupId" in drag.target && drag.target.groupId === group.id ? "true" : undefined}
          style={boxStyle(bounds)}>
          <div className="wb-dock-rail">
            <div role="tablist" aria-label={label ?? text.panels} aria-orientation="horizontal" className={`wb-dock-tabs ${railClassName ?? ""}`}
              >
              {group.panes.map((pane) => {
                const active = pane === group.active;
                const name = title(pane);
                return <div key={pane} className="wb-dock-tab wb-tab" data-active={active ? "true" : undefined}
                  data-dragging={drag?.pane === pane ? "true" : undefined}>
                  <button type="button" role="tab" id={tabDomId(pane)} data-dock-tab={pane} aria-selected={active}
                    aria-controls={paneDomId(pane)} tabIndex={active ? 0 : -1} title={`${name} · ${text.dragHint}`}
                    onPointerDown={(event) => tabPointerDown(event, pane)} onPointerMove={tabPointerMove}
                    onPointerUp={tabPointerUp} onPointerCancel={endDrag}
                    onLostPointerCapture={() => { if (dragging.current || pendingDrag.current) endDrag(); }}
                    onClick={() => { if (performance.now() < clickGuard.current) return; onActivate(pane); }}
                    onDoubleClick={() => { if (performance.now() >= clickGuard.current) onMaximize(pane); }}
                    onContextMenu={(event) => { event.preventDefault(); setMenu({ groupId: group.id, pane }); }}
                    onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); closeTab(pane, event.currentTarget); } }}
                    onFocus={() => onFocusPane?.(pane)} onKeyDown={(event) => tabKeyDown(event, pane)}>{name}</button>
                  <button type="button" className="wb-dock-tab-close" tabIndex={-1} aria-label={text.close(name)} title={text.close(name)}
                    onClick={(event) => closeTab(pane, event.currentTarget)}><X size={12} aria-hidden="true" /></button>
                </div>;
              })}
            </div>
            {overflow[group.id]?.length ? <button type="button" className="wb-icon-btn wb-dock-overflow" aria-label={text.moreTabs}
              title={text.moreTabs} aria-haspopup="menu" aria-expanded={tabList?.groupId === group.id}
              onClick={(event) => {
                const section = event.currentTarget.closest<HTMLElement>("[data-dock-group]");
                const right = section ? section.getBoundingClientRect().right - event.currentTarget.getBoundingClientRect().right : 6;
                setTabList((current) => current?.groupId === group.id ? null : { groupId: group.id, right });
              }}><ChevronDown size={14} aria-hidden="true" /></button> : null}
            <div className="wb-dock-actions">
              {corner === group.id ? cornerControls : null}
              <button type="button" className="wb-dock-action" aria-label={text.more(activeTitle)} title={text.more(activeTitle)}
                aria-haspopup="menu" aria-expanded={menu?.groupId === group.id}
                onClick={() => setMenu((current) => current?.groupId === group.id ? null : { groupId: group.id, pane: group.active })}>
                <MoreHorizontal size={14} aria-hidden="true" />
              </button>
              {/* Maximize lives in ⋯; the Restore control shows only while maximized, so the way out is always visible. */}
              {filled ? <button type="button" className="wb-dock-action wb-dock-maximize" aria-label={text.restore(activeTitle)}
                title={`${text.restore(activeTitle)} · ${shortcut("M")}`} aria-pressed={filled}
                onClick={() => onMaximize(group.active)}>
                <Minimize2 size={13} aria-hidden="true" />
              </button> : null}
            </div>
          </div>
          {tabList?.groupId === group.id && overflow[group.id]?.length ? <TabListMenu label={text.moreTabs} right={tabList.right}
            items={overflow[group.id].map((pane) => ({ pane, title: title(pane) }))}
            onPick={(pane) => { setTabList(null); onActivate(pane); setFocusTab(pane); }}
            onDismiss={(refocus) => {
              setTabList(null);
              if (refocus) window.requestAnimationFrame(() => area.current?.querySelector<HTMLElement>(
                `[data-dock-group="${CSS.escape(group.id)}"] .wb-dock-overflow`)?.focus());
            }} /> : null}
          {menu?.groupId === group.id ? <DockMenu text={text} title={title(menu.pane)} canSplit={group.panes.length > 1 && !filled}
            filled={filled} onMaximize={() => onMaximize(menu.pane)}
            onSplit={(side) => splitOut(menu.pane, side)} onMinimize={() => onMinimize(menu.pane, snapshot(menu.pane))}
            onClose={() => onClose(menu.pane, snapshot(menu.pane))} onReset={onReset}
            onDismiss={(refocus) => {
              setMenu(null);
              if (refocus) window.requestAnimationFrame(() => area.current?.querySelector<HTMLElement>(
                `[data-dock-group="${CSS.escape(group.id)}"] .wb-dock-actions [aria-haspopup]`)?.focus());
            }} /> : null}
        </section>;
      })}
      {view.maximized ? null : frame.dividers.map((divider) => {
        const active = resizing?.id === divider.id;
        return <div key={divider.id} className={`wb-dock-divider ${divider.axis}`} role="separator" tabIndex={0}
          aria-label={text.resize} aria-orientation={divider.axis === "inline" ? "vertical" : "horizontal"}
          aria-valuemin={Math.round(divider.minimum * 100)} aria-valuemax={Math.round(divider.maximum * 100)}
          aria-valuenow={Math.round(divider.ratio * 100)} data-active={active ? "true" : undefined}
          data-dock-divider={divider.id} style={boxStyle(divider.bounds)}
          onPointerDown={(event) => dividerDown(event, divider)} onPointerMove={dividerMove}
          onPointerUp={() => dividerEnd(true)} onPointerCancel={() => dividerEnd(true)} onLostPointerCapture={() => dividerEnd(true)}
          onDoubleClick={() => onLayout((current) => resizeDockSplit(current, divider.id, Math.min(divider.maximum, Math.max(divider.minimum, .5))))}
          onKeyDown={(event) => dividerKey(event, divider)} />;
      })}
      {panes.map((pane) => {
        const entry = placement.get(pane.id);
        const shown = visible.has(pane.id) && Boolean(entry);
        return <DockPaneHost key={pane.id} id={pane.id} domId={paneDomId(pane.id)} labelledBy={tabDomId(pane.id)}
          className={pane.className} visible={shown} register={register} onFocusPane={onFocusPane} loadingLabel={text.loading}
          style={entry ? boxStyle(entry.bounds, DOCK_RAIL) : undefined}>
          <WorkbenchErrorBoundary scope={"inspector:" + pane.id} variant="pane">{pane.content}</WorkbenchErrorBoundary>
        </DockPaneHost>;
      })}
      {!view.tree ? <div className="wb-dock-empty" role="status">
        <p>{text.empty}</p>
        <div>{[...minimized, ...reopenable].slice(0, 6).map((entry) => <button type="button" key={entry.paneId}
          onClick={() => onActivate(entry.paneId)}>{text.reopen(title(entry.paneId))}</button>)}
        {onReset ? <button type="button" onClick={onReset}><RotateCcw size={13} aria-hidden="true" />{text.resetLayout}</button> : null}</div>
      </div> : null}
      {dropOverlay ? <div className="wb-dock-drop" aria-hidden="true" style={boxStyle(dropOverlay)} /> : null}
      {insertion ? <div className="wb-dock-insertion" aria-hidden="true" style={{ left: insertion.left, top: insertion.top, height: insertion.height }} /> : null}
      {drag ? <div className="wb-dock-ghost" aria-hidden="true" data-droppable={drag.target ? "true" : undefined}
        style={{ left: drag.x - (origin?.left ?? 0) + 12, top: drag.y - (origin?.top ?? 0) + 10 }}>
        {title(drag.pane)}</div> : null}
    </div>
    {minimized.length ? <div className="wb-dock-tray" role="toolbar" aria-label={text.minimized}>
      {minimized.map((entry) => <button type="button" key={entry.paneId} aria-label={text.reopen(title(entry.paneId))}
        title={text.reopen(title(entry.paneId))} data-dock-restore={entry.paneId} onClick={() => onRestoreMinimized(entry.paneId)}>
        <Minus size={12} aria-hidden="true" /><span>{title(entry.paneId)}</span>
      </button>)}
    </div> : null}
    <p className="wb-dock-status" role="status" aria-live="polite">{announcement}</p>
  </div>;
}

const OVERFLOW_SLOT = 30; // The "More tabs" button (28 px) and the rail's gap.

function sameOverflow(one: Record<string, string[]>, two: Record<string, string[]>) {
  const keys = Object.keys(one);
  return keys.length === Object.keys(two).length && keys.every((key) => one[key].join("\n") === two[key]?.join("\n"));
}

/**
 * Lays out a tab rail so no tab is ever partly visible. The rail shows a run of whole tabs that always includes the
 * current one; the others are marked `data-overflow` (hidden, out of the tab order) and returned so the caller can
 * list them in the "More tabs" menu. The first shown tab is remembered so the run only moves when the current tab
 * needs it to. Positions come from each tab's own width, so the result does not depend on the rail's scroll offset.
 */
function fitRail(rail: HTMLElement): string[] | null {
  if (!rail.getClientRects().length || !rail.clientWidth) return null;
  const tabs = Array.from(rail.children).filter((child): child is HTMLElement => child.classList.contains("wb-dock-tab"));
  const gap = parseFloat(getComputedStyle(rail).columnGap) || 0;
  const overflowButton = rail.parentElement?.querySelector<HTMLElement>(".wb-dock-overflow");
  const railGap = rail.parentElement ? parseFloat(getComputedStyle(rail.parentElement).columnGap) || 0 : 0;
  const slot = overflowButton ? overflowButton.getBoundingClientRect().width + railGap : 0;
  const full = rail.clientWidth + slot;
  const widths = tabs.map((tab) => tab.getBoundingClientRect().width);
  const start: number[] = [];
  let offset = 0;
  widths.forEach((width, index) => { start[index] = offset; offset += width + gap; });
  const total = offset - gap;
  const ids = tabs.map((tab) => tab.querySelector<HTMLElement>('[role="tab"]')?.dataset.dockTab ?? "");
  const mark = (first: number, last: number) => {
    tabs.forEach((tab, index) => {
      const out = index < first || index > last;
      if (out !== tab.hasAttribute("data-overflow")) tab.toggleAttribute("data-overflow", out);
    });
    const scroll = tabs[first] ? Math.round(start[first]) : 0;
    if (Math.abs(rail.scrollLeft - scroll) > .5) rail.scrollLeft = scroll;
    if (tabs[first]) rail.dataset.first = ids[first]; else delete rail.dataset.first;
    return ids.filter((_, index) => index < first || index > last);
  };
  if (!tabs.length || total <= full + .5) return mark(0, tabs.length - 1);
  const room = Math.max(0, full - OVERFLOW_SLOT);
  const active = Math.max(0, tabs.findIndex((tab) => tab.querySelector('[role="tab"]')?.getAttribute("aria-selected") === "true"));
  let first = Math.min(Math.max(0, ids.indexOf(rail.dataset.first ?? "")), active);
  const span = (from: number, to: number) => start[to] + widths[to] - start[from];
  while (first < active && span(first, active) > room + .5) first++;
  let last = first;
  while (last + 1 < tabs.length && span(first, last + 1) <= room + .5) last++;
  while (first > 0 && span(first - 1, last) <= room + .5) first--;
  return mark(first, last);
}

function TabListMenu({ label, right, items, onPick, onDismiss }: {
  label: string; right: number; items: { pane: string; title: string }[];
  onPick: (pane: string) => void; onDismiss: (refocus: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!ref.current?.contains(target) && !target?.closest?.(".wb-dock-overflow")) dismiss.current(false);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, []);
  return <div ref={ref} className="wb-menu wb-dock-menu wb-dock-tab-list" role="menu" aria-label={label} data-workbench-overlay=""
    style={{ right }}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing) return;
      const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); dismiss.current(true); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        buttons[(index + buttons.length + (event.key === "ArrowDown" ? 1 : -1)) % buttons.length]?.focus();
      } else if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        buttons[event.key === "Home" ? 0 : buttons.length - 1]?.focus();
      }
    }}>
    {items.map((item) => <button type="button" key={item.pane} role="menuitem" className="wb-menu-item" data-dock-overflow-item={item.pane}
      onClick={() => onPick(item.pane)}><span className="wb-menu-label">{item.title}</span></button>)}
  </div>;
}
