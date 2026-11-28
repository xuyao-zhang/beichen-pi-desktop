import {
  memo, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState,
  type ReactNode, type Ref,
} from "react";
import { TranscriptLayout, type TranscriptAnchor, type TranscriptRowSize } from "./transcriptLayout";
import { TranscriptDisclosureRow, type TranscriptDisclosures } from "./TranscriptDisclosure";
import "./workbenchTranscript.css";
import { WorkbenchErrorBoundary } from "../WorkbenchErrorBoundary";

export { useTranscriptDisclosure } from "./TranscriptDisclosure";

export interface TranscriptRow<T> extends TranscriptRowSize {
  value: T;
}

export interface TranscriptPosition {
  following: boolean;
  anchor?: TranscriptAnchor;
}

export interface TranscriptViewportHandle {
  readonly viewportId: symbol;
  capture(): TranscriptPosition;
  restore(position: TranscriptPosition): void;
  reveal(id: string, options?: { align?: "start" | "center"; focus?: boolean }): boolean;
  setFollowing(following: boolean): void;
}

interface TranscriptViewportProps<T> {
  rows: readonly TranscriptRow<T>[];
  live?: TranscriptRow<T>;
  trailing?: readonly TranscriptRow<T>[];
  renderRow(row: TranscriptRow<T>): ReactNode;
  apiRef?: Ref<TranscriptViewportHandle>;
  disclosures?: TranscriptDisclosures;
  empty?: ReactNode;
  initialPosition?: TranscriptPosition;
  onPositionChange?(value: TranscriptPosition): void;
  onFollowChange?(value: boolean): void;
  className?: string;
  contentClassName?: string;
  label: string;
  overscan?: number;
}

interface MeasuredRowProps<T> {
  row: TranscriptRow<T>;
  index: number;
  count: number;
  disclosures: TranscriptDisclosures;
  bind(id: string, element: HTMLDivElement | null): void;
  renderRow(row: TranscriptRow<T>): ReactNode;
}

function MeasuredTranscriptRow<T>({ row, index, count, disclosures, bind, renderRow }: MeasuredRowProps<T>) {
  const context = useMemo(() => ({ id: row.id, store: disclosures }), [row.id, disclosures]);
  const bindElement = useCallback((node: HTMLDivElement | null) => bind(row.id, node), [bind, row.id]);
  return <div className="wb-transcript-slot" ref={bindElement} data-transcript-row={row.id}
    role="listitem" aria-posinset={index + 1} aria-setsize={count} tabIndex={-1}>
    <TranscriptDisclosureRow.Provider value={context}>
      <WorkbenchErrorBoundary scope="transcript-row" variant="row" resetKeys={[row.value]}>{renderRow(row)}</WorkbenchErrorBoundary>
    </TranscriptDisclosureRow.Provider>
  </div>;
}

const MeasuredRow = memo(MeasuredTranscriptRow) as typeof MeasuredTranscriptRow;
const FOLLOW_DISTANCE = 24;
const DEFAULT_FRAME = { height: 600, width: 0, inset: 0 };
const EMPTY_TRAILING_ROWS: readonly never[] = [];

function insetOf(port: HTMLElement, list: HTMLElement) {
  return list.getBoundingClientRect().top - port.getBoundingClientRect().top + port.scrollTop - port.clientTop;
}

function scrollLimit(port: HTMLElement) {
  return Math.max(0, port.scrollHeight - port.clientHeight);
}

function anchoredTop(port: HTMLElement, row: HTMLElement, offset: number) {
  const box = row.getBoundingClientRect();
  return port.scrollTop + box.top - port.getBoundingClientRect().top - port.clientTop + Math.min(offset, box.height - 0.5);
}

function visibleAnchor(port: HTMLElement, layout: TranscriptLayout, rows: ReadonlyMap<string, HTMLElement>, inset: number) {
  const viewportTop = port.getBoundingClientRect().top + port.clientTop;
  let first: { id: string; top: number } | undefined;
  for (const [id, row] of rows) {
    const box = row.getBoundingClientRect();
    if (box.bottom <= viewportTop + 0.75 || box.top >= viewportTop + port.clientHeight) continue;
    if (!first || box.top < first.top) first = { id, top: box.top };
  }
  if (first) {
    const offset = viewportTop - first.top;
    return { id: first.id, index: layout.index(first.id), offset: Math.abs(offset) <= 0.75 ? 0 : offset };
  }
  return layout.anchor(port.scrollTop - inset);
}

export function WorkbenchTranscriptViewport<T>({
  rows, live, trailing = EMPTY_TRAILING_ROWS, renderRow, apiRef, disclosures, empty, initialPosition, onPositionChange,
  onFollowChange, className, contentClassName, label, overscan = 640,
}: TranscriptViewportProps<T>) {
  const port = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rowElements = useRef(new Map<string, HTMLDivElement>());
  const rowSizes = useRef(new Map<string, number>());
  const ownDisclosures = useRef<TranscriptDisclosures>(new Map());
  const visibleDisclosures = disclosures ?? ownDisclosures.current;
  const observer = useRef<ResizeObserver | undefined>(undefined);
  const expectedScroll = useRef<number | undefined>(undefined);
  const lastScroll = useRef(0);
  const interactiveUntil = useRef(0);
  const draggingPointer = useRef<number | null>(null);
  const touching = useRef(false);
  const viewportId = useRef(Symbol("transcript viewport"));
  const pendingFocus = useRef<string | undefined>(undefined);
  const [focused, setFocused] = useState<string>();
  const [frame, setFrame] = useState(DEFAULT_FRAME);
  const currentFrame = useRef(frame);
  const [position, setPosition] = useState<TranscriptPosition>(initialPosition ?? { following: true });
  const [measurements, didMeasure] = useReducer((count: number) => count + 1, 0);
  const liveId = live?.id;
  const liveEstimate = live?.estimatedHeight;
  const layout = useMemo(() => {
    const tail = liveId === undefined ? trailing : [{ id: liveId, estimatedHeight: liveEstimate ?? 80 }, ...trailing];
    return new TranscriptLayout(tail.length ? [...rows, ...tail] : rows, rowSizes.current);
  }, [rows, liveId, liveEstimate, trailing, frame.width]);
  const currentLayout = useRef(layout);
  const currentPosition = useRef(position);
  const localTop = position.following ? Math.max(0, layout.totalHeight - frame.height) : layout.offset(position.anchor);
  const range = layout.visible(localTop, frame.height, overscan);

  const bind = useCallback((id: string, node: HTMLDivElement | null) => {
    const previous = rowElements.current.get(id);
    if (previous) observer.current?.unobserve(previous);
    if (node) {
      rowElements.current.set(id, node);
      observer.current?.observe(node, { box: "border-box" });
    } else rowElements.current.delete(id);
  }, []);

  const correctScroll = useCallback(() => {
    const element = port.current;
    const body = list.current;
    if (!element || !body || !element.clientHeight || draggingPointer.current !== null || touching.current) return;
    const { anchor, following } = currentPosition.current;
    const maximum = scrollLimit(element);
    let requested = maximum;
    if (!following) {
      const row = anchor && rowElements.current.get(anchor.id);
      const anchored = anchor && row ? anchoredTop(element, row, anchor.offset) :
        insetOf(element, body) + currentLayout.current.offset(anchor);
      requested = Math.max(0, Math.min(maximum, anchored));
    }
    if (Math.abs(element.scrollTop - requested) > 0.5) {
      element.scrollTo({ top: requested, behavior: "instant" });
      expectedScroll.current = element.scrollTop;
    }
    lastScroll.current = element.scrollTop;
  }, []);

  const changePosition = (next: TranscriptPosition) => {
    const prior = currentPosition.current;
    currentPosition.current = next;
    setPosition(next);
    onPositionChange?.(next);
    if (prior.following !== next.following) onFollowChange?.(next.following);
  };

  const capture = (): TranscriptPosition => ({
    following: currentPosition.current.following,
    anchor: port.current && list.current ? visibleAnchor(port.current, currentLayout.current, rowElements.current, insetOf(port.current, list.current)) :
      currentPosition.current.anchor,
  });

  useImperativeHandle(apiRef, () => ({
    viewportId: viewportId.current,
    capture,
    restore(next) { interactiveUntil.current = 0; changePosition(next); },
    reveal(id, options) {
      const index = layout.index(id);
      if (index < 0) return false;
      const centered = options?.align === "center" && frame.height > layout.height(index)
        ? (frame.height - layout.height(index)) / 2 : 0;
      pendingFocus.current = options?.focus ? id : undefined;
      const target = Math.max(0, Math.min(layout.totalHeight - frame.height, layout.top(index) - centered));
      interactiveUntil.current = 0;
      changePosition({ following: false, anchor: layout.anchor(target) });
      return true;
    },
    setFollowing(following) { interactiveUntil.current = 0; changePosition({ ...capture(), following }); },
  }));

  useLayoutEffect(() => {
    currentLayout.current = layout;
    currentPosition.current = position;
    currentFrame.current = frame;
    correctScroll();
    const target = port.current?.clientHeight && pendingFocus.current && rowElements.current.get(pendingFocus.current);
    if (target) {
      pendingFocus.current = undefined;
      target.focus({ preventScroll: true });
    }
  }, [correctScroll, layout, frame, position, measurements]);

  useLayoutEffect(() => {
    const element = port.current;
    const release = (event?: PointerEvent) => {
      if (draggingPointer.current === null || (event && event.pointerId !== draggingPointer.current)) return;
      draggingPointer.current = null;
      interactiveUntil.current = performance.now() + 275;
    };
    const releaseTouch = (event?: TouchEvent) => {
      if (!touching.current || event?.touches.length) return;
      touching.current = false;
      interactiveUntil.current = performance.now() + 275;
    };
    const blur = () => { release(); releaseTouch(); };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    element?.addEventListener("lostpointercapture", release, true);
    window.addEventListener("touchend", releaseTouch, true);
    window.addEventListener("touchcancel", releaseTouch, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      element?.removeEventListener("lostpointercapture", release, true);
      window.removeEventListener("touchend", releaseTouch, true);
      window.removeEventListener("touchcancel", releaseTouch, true);
      window.removeEventListener("blur", blur);
    };
  }, []);

  useLayoutEffect(() => {
    const element = port.current;
    const body = list.current;
    if (!element || !body) return;
    let recalculate = 0;
    let nextFrame = currentFrame.current;
    const resize = new ResizeObserver((entries) => {
      const height = element.clientHeight;
      if (!height || !element.clientWidth) return;
      const width = Math.round(body.getBoundingClientRect().width);
      const inset = insetOf(element, body);
      const previous = nextFrame;
      if (previous.width && previous.width !== width) rowSizes.current.clear();
      let changed = false;
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.transcriptRow;
        if (!id || rowElements.current.get(id) !== entry.target) continue;
        const size = entry.borderBoxSize[0]?.blockSize ?? entry.target.getBoundingClientRect().height;
        if (!Number.isFinite(size) || size <= 0) continue;
        rowSizes.current.set(id, size);
        changed = currentLayout.current.setMeasured(id, size) || changed;
      }
      const resized = previous.height !== height || previous.width !== width || Math.abs(previous.inset - inset) > 0.5;
      if (changed || resized) {
        if (resized) nextFrame = { height, width, inset };
        correctScroll();
        if (recalculate) return;
        recalculate = requestAnimationFrame(() => {
          recalculate = 0;
          setFrame(nextFrame);
          didMeasure();
        });
      }
    });
    observer.current = resize;
    resize.observe(element);
    for (const node of rowElements.current.values()) resize.observe(node, { box: "border-box" });
    return () => { cancelAnimationFrame(recalculate); observer.current = undefined; resize.disconnect(); };
  }, [correctScroll]);

  useLayoutEffect(() => {
    for (const id of rowSizes.current.keys()) if (layout.index(id) < 0) rowSizes.current.delete(id);
    for (const id of ownDisclosures.current.keys()) if (layout.index(id) < 0) ownDisclosures.current.delete(id);
  }, [layout]);

  const slots = [];
  const pinned = focused === undefined ? -1 : layout.index(focused);
  const indices = Array.from({ length: range.end - range.start }, (_, index) => index + range.start);
  if (pinned >= 0 && pinned < range.start) indices.unshift(pinned);
  if (pinned >= range.end) indices.push(pinned);
  let cursor = 0;
  for (const index of indices) {
    const tailIndex = index - rows.length;
    const row = rows[index] ?? (live && tailIndex === 0 ? live : trailing[tailIndex - (live ? 1 : 0)]);
    if (!row) continue;
    const top = layout.top(index);
    if (top > cursor) slots.push(<div key={"gap:" + row.id} aria-hidden="true" style={{ height: top - cursor }} />);
    slots.push(<MeasuredRow key={"row:" + row.id} row={row} index={index} count={layout.ids.length}
      disclosures={visibleDisclosures} bind={bind} renderRow={renderRow} />);
    cursor = top + layout.height(index);
  }
  if (layout.totalHeight > cursor) slots.push(<div key="end-gap" aria-hidden="true" style={{ height: layout.totalHeight - cursor }} />);

  return <div className={["wb-virtual-transcript", className].filter(Boolean).join(" ")} ref={port}
    aria-label={label} role="region" tabIndex={0} onScroll={(event) => {
      const element = event.currentTarget;
      const top = element.scrollTop;
      const expected = expectedScroll.current;
      expectedScroll.current = undefined;
      if (expected !== undefined && Math.abs(top - expected) <= 0.5) { lastScroll.current = top; return; }
      if (draggingPointer.current === null && !touching.current && performance.now() > interactiveUntil.current) {
        correctScroll();
        return;
      }
      const movingUp = top < lastScroll.current - 0.5;
      const remaining = scrollLimit(element) - top;
      lastScroll.current = top;
      changePosition({
        following: remaining <= 0.75 || (!movingUp && remaining <= FOLLOW_DISTANCE),
        anchor: visibleAnchor(element, layout, rowElements.current, frame.inset),
      });
    }}
    onTouchStartCapture={() => { touching.current = true; }}
    onWheelCapture={(event) => { if (event.deltaY) interactiveUntil.current = performance.now() + 275; }}
    onKeyDownCapture={(event) => {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, [contenteditable]")) return;
      if (target === event.currentTarget || target.hasAttribute("data-transcript-row")) {
        if (event.key === "End") {
          event.preventDefault();
          interactiveUntil.current = 0;
          changePosition({ following: true });
          return;
        }
        if (event.key === "Home") {
          event.preventDefault();
          interactiveUntil.current = 0;
          changePosition({ following: false, anchor: layout.anchor(-frame.inset) });
          return;
        }
      }
      if (["ArrowDown", "ArrowUp", "Home", "End", "PageUp", "PageDown", "Tab", " "].includes(event.key)) {
        interactiveUntil.current = performance.now() + 275;
      }
    }}
    onPointerDownCapture={(event) => {
      const element = event.currentTarget;
      const bounds = element.getBoundingClientRect();
      const scrollbar = event.target === element && (event.clientX < bounds.left + element.clientLeft ||
        event.clientX >= bounds.left + element.clientLeft + element.clientWidth);
      if (draggingPointer.current === null && (scrollbar || event.button === 1 || event.pointerType === "touch" || event.pointerType === "pen")) {
        draggingPointer.current = event.pointerId;
      }
    }}
    onFocusCapture={(event) => setFocused((event.target as HTMLElement).closest<HTMLElement>("[data-transcript-row]")?.dataset.transcriptRow)}
    onBlurCapture={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined);
    }}>
    <div className={contentClassName}>
      {empty}
      <div className="wb-transcript-rows" role="list" ref={list}>{slots}</div>
    </div>
  </div>;
}
