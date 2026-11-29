import { useSyncExternalStore, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { ShellMenuButton, type ShellMenuItem } from "./shell/ShellMenu";
import { fillReviewText, type ReviewCopy } from "./reviewCopy";

/** The Changes pane's shared pieces: the one summary row, its ⋯ menu and the line-wrap preference. */

const WRAP_KEY = "beichen.workbench.diff-wrap";
const wrapListeners = new Set<() => void>();
const subscribe = (listener: () => void) => { wrapListeners.add(listener); return () => { wrapListeners.delete(listener); }; };

export function readWrap() {
  try { return localStorage.getItem(WRAP_KEY) === "wrap"; } catch { return false; }
}

export function writeWrap(wrap: boolean) {
  try { localStorage.setItem(WRAP_KEY, wrap ? "wrap" : "scroll"); } catch { /* The choice is a convenience. */ }
  wrapListeners.forEach((listener) => listener());
}

/** Long diff lines either wrap or scroll sideways (a ⋯ menu choice, shared by every Changes view); they are never cut off with an ellipsis. */
export function useDiffWrap() {
  return [useSyncExternalStore(subscribe, readWrap, () => false), writeWrap] as const;
}

/** The layout and long-line items every Changes view carries in its ⋯ menu. */
export function viewMenuItems(text: ReviewCopy, split: boolean, setSplit: (split: boolean) => void, wrap: boolean): ShellMenuItem[] {
  return [
    { id: "unified", label: text.unified, radio: true, checked: !split, heading: text.layoutHeading, onSelect: () => setSplit(false) },
    { id: "split", label: text.split, radio: true, checked: split, onSelect: () => setSplit(true) },
    { id: "scroll", label: text.scrollLines, radio: true, checked: !wrap, heading: text.longLines, onSelect: () => writeWrap(false) },
    { id: "wrap", label: text.wrapLines, radio: true, checked: wrap, onSelect: () => writeWrap(true) },
  ];
}

/**
 * One summary row (40 px, never wraps): what changed ("3 files +12 −6"), the actions of the view, and ⋯.
 * `children` are the ghost actions ("Stage all"); `lead` goes before the count (a turn state, the branch).
 */
export function DiffSummary({ text, lead, files, added, removed, label, menu, children }: {
  text: ReviewCopy;
  lead?: ReactNode;
  files?: number;
  added?: number;
  removed?: number;
  label?: string;
  menu: ShellMenuItem[];
  children?: ReactNode;
}) {
  const filesText = files === 1 ? text.totalFile : fillReviewText(text.totalFiles, { n: files ?? 0 });
  return (
    <div className="wb-diff-summary">
      {lead}
      {files ? <span className="wb-diff-totals" aria-label={label}>
        <span>{filesText}</span>
        <span className="wb-diff-add">+{added ?? 0}</span><span className="wb-diff-remove">−{removed ?? 0}</span>
      </span> : <span className="wb-diff-totals" />}
      <span className="wb-diff-summary-actions">{children}</span>
      <ShellMenuButton label={text.more} className="shell-icon-button wb-diff-more" align="end" items={() => menu}>
        <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
      </ShellMenuButton>
    </div>
  );
}
