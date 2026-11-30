import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { ChevronRight, MoreHorizontal } from "lucide-react";
import { ShellMenuButton, type ShellMenuItem } from "./shell/ShellMenu";
import { fillReviewText, type ReviewCopy } from "./reviewCopy";

/** The Changes pane's shared pieces: the one header row, its ⋯ menu and the line-wrap preference. */

export type DiffScope = "turn" | "worktree" | "branch";

/**
 * What the Changes views share without stacking rows of their own: the three review scopes (a radio group in the ⋯ menu)
 * and, when the Code review tool exists, the way into it.
 */
export interface DiffContextValue {
  scope: DiffScope;
  scopes: Array<{ id: DiffScope; label: string }>;
  choose: (scope: DiffScope) => void;
  review?: { label: string; open: () => void };
}
export const DiffContext = createContext<DiffContextValue | null>(null);

const WRAP_KEY = "beichen.workbench.diff-wrap";
const wrapListeners = new Set<() => void>();
const subscribe = (listener: () => void) => { wrapListeners.add(listener); return () => { wrapListeners.delete(listener); }; };

/** Long lines wrap unless the person chose sideways scrolling in the ⋯ menu. */
export function readWrap() {
  try { return localStorage.getItem(WRAP_KEY) !== "scroll"; } catch { return true; }
}

export function writeWrap(wrap: boolean) {
  try { localStorage.setItem(WRAP_KEY, wrap ? "wrap" : "scroll"); } catch { /* The choice is a convenience. */ }
  wrapListeners.forEach((listener) => listener());
}

/** Long diff lines either wrap (the default) or scroll sideways (a ⋯ menu choice, shared by every Changes view); they are never cut off with an ellipsis. */
export function useDiffWrap() {
  return [useSyncExternalStore(subscribe, readWrap, () => true), writeWrap] as const;
}

/** The layout and long-line items every Changes view carries in its ⋯ menu. */
/** Below this width two diff halves are about 100 px each and every line wraps to several rows, so the pane reads unified instead. */
export const SPLIT_MIN_WIDTH = 560;

export function useNarrowPane(ref: RefObject<HTMLElement | null>) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth;
      if (width > 0) setNarrow(width < SPLIT_MIN_WIDTH);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return narrow;
}

export function viewMenuItems(text: ReviewCopy, split: boolean, setSplit: (split: boolean) => void, wrap: boolean, narrow = false): ShellMenuItem[] {
  return [
    { id: "unified", label: text.unified, radio: true, checked: !split, heading: text.layoutHeading, onSelect: () => setSplit(false) },
    { id: "split", label: text.split, radio: true, checked: split, disabled: narrow, ...(narrow ? { detail: text.splitNarrow } : {}), onSelect: () => setSplit(true) },
    { id: "wrap", label: text.wrapLines, radio: true, checked: wrap, heading: text.longLines, onSelect: () => writeWrap(true) },
    { id: "scroll", label: text.scrollLines, radio: true, checked: !wrap, onSelect: () => writeWrap(false) },
  ];
}

/**
 * The one header row (32 px, never wraps), instead of four stacked control rows. On the left the changed files as a button that
 * opens or closes the file list: the totals ("3 files +12 −6"), or the open file and its own counts once one is chosen. On the right
 * the view's own switch (Unstaged | Staged), its ghost action ("Stage all") and ⋯, which also holds the review scope and Code review.
 */
export function DiffSummary({ text, lead, files, added, removed, label, menu, children, side, fileName, fileStats, expanded, onToggleFiles, filesId }: {
  text: ReviewCopy;
  lead?: ReactNode;
  files?: number;
  added?: number;
  removed?: number;
  label?: string;
  menu: ShellMenuItem[];
  children?: ReactNode;
  /** The view's segmented switch, shown once a file is open. */
  side?: ReactNode;
  /** The open file; with the list closed it stands in for the totals. */
  fileName?: string;
  fileStats?: { added: number; removed: number } | null;
  expanded?: boolean;
  onToggleFiles?: () => void;
  filesId?: string;
}) {
  const context = useContext(DiffContext);
  const filesText = files === 1 ? text.totalFile : fillReviewText(text.totalFiles, { n: files ?? 0 });
  const showFile = Boolean(fileName) && expanded === false;
  const counts = showFile ? fileStats ? { added: fileStats.added, removed: fileStats.removed } : null : { added: added ?? 0, removed: removed ?? 0 };
  const content = <>
    {onToggleFiles ? <ChevronRight className="wb-diff-chevron" size={14} strokeWidth={1.75} aria-hidden="true" /> : null}
    {context && context.scope !== "worktree" && !showFile ? <span className="wb-diff-scope-name">{context.scopes.find((item) => item.id === context.scope)?.label}</span> : null}
    {showFile ? <strong className="wb-diff-filename">{fileName}</strong> : <span>{filesText}</span>}
    {counts ? <><span className="wb-diff-add">+{counts.added}</span><span className="wb-diff-remove">−{counts.removed}</span></> : null}
  </>;
  // The totals stay addressable even while an open file stands in for them in the header.
  const totalsText = `${filesText} +${added ?? 0} −${removed ?? 0}`;
  const items: ShellMenuItem[] = [
    ...(context && context.scopes.length > 1 ? context.scopes.map((item, index): ShellMenuItem => ({
      id: `scope-${item.id}`, label: item.label, radio: true, checked: context.scope === item.id, ...(index === 0 ? { heading: text.scope } : {}),
      onSelect: () => context.choose(item.id),
    })) : []),
    ...menu.map((item, index) => index === 0 && context && context.scopes.length > 1 ? { ...item, separatorBefore: true } : item),
    ...(context?.review ? [{ id: "code-review", label: context.review.label, separatorBefore: true, onSelect: context.review.open }] : []),
  ];
  return (
    <div className="wb-diff-summary">
      {files || showFile ? (onToggleFiles
        ? <button type="button" className="wb-diff-totals wb-diff-files-toggle" data-totals={totalsText} aria-expanded={expanded} aria-controls={filesId}
          aria-label={showFile ? undefined : label} title={showFile ? fileName : undefined} onClick={onToggleFiles}>{content}</button>
        : <span className="wb-diff-totals" data-totals={totalsText} aria-label={label}>{content}</span>) : <span className="wb-diff-totals" />}
      {lead}
      <span className="wb-diff-summary-actions">{side}{children}</span>
      <ShellMenuButton label={text.more} className="wb-icon-btn wb-diff-more" align="end" items={() => items}>
        <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
      </ShellMenuButton>
    </div>
  );
}
