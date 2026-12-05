import { Fragment, type CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ChevronDown, ChevronUp, MessageSquare, X } from "lucide-react";
import { WorkbenchIconButton } from "./WorkbenchControls";
import type { ShellMenuItem } from "./shell/ShellMenu";
import { DiffContext, DiffSummary, useDiffWrap, useNarrowPane, viewMenuItems, type DiffScope } from "./WorkbenchDiffControls";
import { fillReviewText, type ReviewCopy } from "./reviewCopy";
import { isStaleReview, reviewFailure } from "./reviewErrors";
import { buildDiffRows, type DiffRow } from "./reviewRows";
import { DiffSyntax, type SyntaxToken } from "./diffSyntax";
import type {
  ReviewSide, WorkspaceChange, WorkspaceChanges, WorkspaceDiff, WorkspaceDiffFocus, WorkspaceDiffLine, WorkspaceDiffPoll,
  WorkspaceDiffUnchanged, WorkspaceReviewComment, WorkspaceReviewFollowUp,
} from "./reviewTypes";
import type { Locale } from "./types";
import { workbenchLayoutKey } from "./workbenchState";
import { WorkbenchTurnDiff } from "./WorkbenchTurnDiff";
import { WorkbenchBranchDiff } from "./WorkbenchBranchDiff";
import "./workbenchDiff.css";

/** One diff line is 18 px (mono 12/18); the hunk header row is the same height. */
const ROW_HEIGHT = 18;
const OVERSCAN = 8;
/** Wrapped lines have no fixed height, so they render as a plain list; a diff longer than this scrolls sideways instead. */
const WRAP_ROW_LIMIT = 1500;
const LIVE_INTERVAL = 2000;
const LAYOUT_KEY = "beichen.workbench.diff-layout";

type CommentAnchor = { hunkId: string; side: ReviewSide; line: number };
type Draft = CommentAnchor & { path: string; staged: boolean; revision: string; lineText: string; stale?: boolean };
type Mark = { requestId: string; path: string; staged: boolean; side: ReviewSide; line: number; revision?: string; quote?: string };
type Located = { requestId: string; side: ReviewSide; line: number };
type Confirm = { revision: string; hunkId?: string };

const lineOf = (line: WorkspaceDiffLine | undefined, side: ReviewSide) => side === "old" ? line?.oldLine : line?.newLine;
const unchanged = (value: WorkspaceDiffPoll): value is WorkspaceDiffUnchanged => "unchanged" in value && value.unchanged === true;

export function readSplit() {
  try { return localStorage.getItem(LAYOUT_KEY) === "split"; } catch { return false; }
}

export function writeSplit(split: boolean) {
  try { localStorage.setItem(LAYOUT_KEY, split ? "split" : "unified"); } catch { /* Layout memory is a convenience. */ }
}

/** Finds a Diff line by side and number, or by its exact text when the revision moved it. */
function locate(diff: WorkspaceDiff, side: ReviewSide, line: number, text?: string) {
  let nearest: { hunkId: string; line: number; distance: number } | undefined;
  for (const hunk of diff.hunks) {
    for (const entry of hunk.lines) {
      const value = lineOf(entry, side);
      if (value === undefined) continue;
      if (value === line && (text === undefined || entry.text === text)) return { hunkId: hunk.id, line: value, exact: true, text: entry.text };
      if (text !== undefined && entry.text === text) {
        const distance = Math.abs(value - line);
        if (!nearest || distance < nearest.distance) nearest = { hunkId: hunk.id, line: value, distance };
      }
    }
  }
  return nearest ? { hunkId: nearest.hunkId, line: nearest.line, exact: false, text } : undefined;
}

/** The first visible changed or context line, so a refresh or layout change can return to it. */
function identify(rows: DiffRow[], offset: number) {
  for (let index = Math.max(0, Math.floor(offset / ROW_HEIGHT)); index < rows.length; index += 1) {
    const row = rows[index];
    if (row.kind !== "line") continue;
    const entry = row.right ?? row.left;
    const side: ReviewSide = entry?.newLine !== undefined ? "new" : "old";
    const line = lineOf(entry, side);
    if (line !== undefined) return { side, line, offset: Math.min(offset - index * ROW_HEIGHT, ROW_HEIGHT * 2) };
  }
  return undefined;
}

function rowHas(row: DiffRow, side: ReviewSide, line: number) {
  return row.kind === "line" && (lineOf(row.left, side) === line || lineOf(row.right, side) === line);
}

function Highlighted({ line, tokens }: { line?: WorkspaceDiffLine; tokens?: SyntaxToken[] }) {
  if (!line) return <code />;
  return <code title={line.text}>{tokens ? tokens.map((token, index) => token.kind
    ? <span key={index} className={`wb-syn-${token.kind}`}>{token.text}</span>
    : <Fragment key={index}>{token.text}</Fragment>) : line.text}</code>;
}

export interface ScrollerProps {
  diff: WorkspaceDiff;
  rows: DiffRow[];
  split: boolean;
  text: ReviewCopy;
  syntax: DiffSyntax;
  mutating: boolean;
  comments: WorkspaceReviewComment[];
  located?: Located;
  draft?: Draft;
  confirm?: Confirm;
  onHunk?: (id: string) => void;
  onDiscardHunk?: (id: string) => void;
  onConfirm: () => void;
  onCancelConfirm: () => void;
  onComment?: (anchor: CommentAnchor, lineText: string) => void;
}

export function DiffScroller({ diff, rows, split, text, syntax, mutating, comments, located, draft, confirm, onHunk, onDiscardHunk,
  onConfirm, onCancelConfirm, onComment }: ScrollerProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(260);
  const hunkLines = useMemo(() => new Map(diff.hunks.map((hunk) => [hunk.id, hunk.lines])), [diff.hunks]);
  const hunkRows = useMemo(() => rows.flatMap((row, index) => row.kind === "hunk" ? [index] : []), [rows]);
  // Keeps the reading position when the same file refreshes or changes layout.
  const keep = useRef<{ side: ReviewSide; line: number; offset: number } | undefined>(undefined);
  const scrolled = useRef<string | undefined>(undefined);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [wrap] = useDiffWrap();
  const flow = wrap && rows.length <= WRAP_ROW_LIMIT;
  // Fixed 18 px rows are placed by arithmetic; wrapped rows are measured from the DOM.
  const offsetOf = (index: number) => {
    if (!flow) return index * ROW_HEIGHT;
    return viewport.current?.querySelector<HTMLElement>(`[aria-rowindex="${index + 1}"]`)?.offsetTop ?? index * ROW_HEIGHT;
  };
  const indexAt = (offset: number) => {
    if (!flow) return Math.floor(offset / ROW_HEIGHT);
    const nodes = viewport.current?.querySelectorAll<HTMLElement>("[role=row]") ?? [];
    let found = 0;
    for (const node of nodes) { if (node.offsetTop > offset + 1) break; found = Number(node.getAttribute("aria-rowindex")) - 1; }
    return found;
  };
  // The longest line decides how far the diff scrolls sideways (a tab counts as four columns), so no line is ever cut off.
  const columns = useMemo(() => {
    let longest = 24;
    for (const row of rows) {
      if (row.kind !== "line") continue;
      for (const line of [row.left, row.right]) if (line) longest = Math.max(longest, line.text.length + 3 * (line.text.split("\t").length - 1));
    }
    return longest;
  }, [rows]);
  const start = flow ? 0 : Math.min(rows.length, Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN));
  const end = flow ? rows.length : Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  const top = Math.max(0, Math.min(rows.length - 1, indexAt(scrollTop)));
  const previousRows = useRef(rows);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || previousRows.current === rows) return;
    previousRows.current = rows;
    const anchor = keep.current;
    const index = anchor ? rows.findIndex((row) => rowHas(row, anchor.side, anchor.line)) : -1;
    if (anchor && index >= 0) element.scrollTop = Math.max(0, offsetOf(index) + anchor.offset);
    keep.current = flow ? undefined : identify(rows, element.scrollTop);
    setScrollTop(element.scrollTop);
  }, [rows]);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !located || scrolled.current === located.requestId) return;
    const index = rows.findIndex((row) => rowHas(row, located.side, located.line));
    if (index < 0) return;
    scrolled.current = located.requestId;
    element.scrollTop = Math.max(0, offsetOf(index) - Math.floor(element.clientHeight / 3));
    setScrollTop(element.scrollTop);
  }, [located, rows]);

  const currentHunk = hunkRows.reduce((found, index, position) => index <= top + 1 ? position : found, 0);
  const jumpHunk = useCallback((direction: 1 | -1) => {
    const element = viewport.current;
    if (!element || !hunkRows.length) return;
    const now = indexAt(element.scrollTop);
    const target = direction > 0 ? hunkRows.find((index) => index > now) : [...hunkRows].reverse().find((index) => index < now);
    if (target === undefined) return;
    element.scrollTop = offsetOf(target);
    setScrollTop(element.scrollTop);
  }, [hunkRows, flow]); // eslint-disable-line react-hooks/exhaustive-deps
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "]" || event.key === "[") {
      event.preventDefault();
      jumpHunk(event.key === "]" ? 1 : -1);
    }
  };

  const notesAt = (side: ReviewSide, line: number, lineText: string) => comments.filter((note) => note.side === side && note.line === line &&
    (note.revision === diff.revision || note.lineText === lineText)).length;
  const gutter = (hunkId: string, side: ReviewSide, line?: WorkspaceDiffLine) => {
    const value = lineOf(line, side);
    if (value === undefined || !line) return <span aria-hidden="true" />;
    const notes = notesAt(side, value, line.text);
    const label = `${text.comment} · ${side === "old" ? text.oldLine : text.newLine} ${value}` +
      (notes ? " · " + (notes === 1 ? text.commentCountOne : fillReviewText(text.commentCount, { n: notes })) : "");
    if (!onComment) return <span data-commented={notes ? "true" : undefined} title={notes ? label : undefined}>{value}</span>;
    return <button type="button" aria-label={label} title={label} data-commented={notes ? "true" : undefined}
      onClick={() => onComment({ hunkId, side, line: value }, line.text)}>{value}</button>;
  };
  const marked = (side: ReviewSide, line?: WorkspaceDiffLine) => {
    const value = lineOf(line, side);
    if (value === undefined) return undefined;
    if (located && located.side === side && located.line === value) return "focus";
    if (draft && !draft.stale && draft.side === side && draft.line === value) return "anchor";
    return undefined;
  };
  const segment = (hunkId: string, line: WorkspaceDiffLine | undefined, side?: ReviewSide) => {
    const tokens = line ? syntax.tokens(hunkLines.get(hunkId) ?? [], line) : undefined;
    const state = side ? marked(side, line) : marked("new", line) ?? marked("old", line);
    return (
      <div className="wb-diff-segment" data-kind={line?.kind} data-mark={state} role="cell">
        {side !== "new" ? gutter(hunkId, "old", line) : null}
        {side !== "old" ? gutter(hunkId, "new", line) : null}
        <Highlighted line={line} tokens={tokens} />
      </div>
    );
  };
  const hunkActions = (id: string): ReactNode => {
    if (confirm?.hunkId === id && confirm.revision === diff.revision) {
      return <span className="wb-diff-confirm-inline" role="group" aria-label={text.discardHint}>
        <button type="button" className="wb-diff-danger" autoFocus disabled={mutating} onClick={onConfirm}
          onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); onCancelConfirm(); } }}>{text.confirmDiscard}</button>
        <button type="button" onClick={onCancelConfirm}>{text.cancel}</button>
      </span>;
    }
    return <>
      {onHunk ? <button type="button" disabled={mutating} onClick={() => onHunk(id)}>{diff.staged ? text.unstageHunk : text.stageHunk}</button> : null}
      {onDiscardHunk ? <button type="button" className="wb-diff-danger-quiet" disabled={mutating} onClick={() => onDiscardHunk(id)}>{text.discardHunk}</button> : null}
    </>;
  };
  return (
    <div className="wb-diff-frame">
      {hunkRows.length > 1 ? <div className="wb-diff-hunk-nav">
        <span role="status">{fillReviewText(text.hunkPosition, { i: currentHunk + 1, n: hunkRows.length })}</span>
        <WorkbenchIconButton label={text.previousHunk + " ([)"} onClick={() => jumpHunk(-1)}><ChevronUp size={14} /></WorkbenchIconButton>
        <WorkbenchIconButton label={text.nextHunk + " (])"} onClick={() => jumpHunk(1)}><ChevronDown size={14} /></WorkbenchIconButton>
      </div> : null}
      <div className="wb-diff-scroll" ref={viewport} tabIndex={0} aria-label={text.diff} data-language={syntax.language ?? "plain"}
        data-wrap={flow ? "wrap" : "scroll"} onKeyDown={onKeyDown} onScroll={(event) => {
          const offset = event.currentTarget.scrollTop;
          keep.current = flow ? undefined : identify(rows, offset);
          setScrollTop(offset);
        }}>
        <div role="table" aria-rowcount={rows.length} style={flow ? undefined : { paddingTop: start * ROW_HEIGHT, paddingBottom: (rows.length - end) * ROW_HEIGHT, "--wb-diff-columns": columns } as CSSProperties}>
          {rows.slice(start, end).map((row, index) => (
            <div key={row.id} role="row" aria-rowindex={start + index + 1}
              className={`wb-diff-row ${split ? "split" : ""} ${row.kind === "hunk" ? "hunk" : ""}`} style={flow ? undefined : { height: ROW_HEIGHT }}>
              {row.kind === "hunk" ? <div className="wb-hunk-heading" role="cell">
                <code title={row.header}>{row.header}</code>
                {hunkActions(row.id)}
              </div> : <>
                {segment(row.hunkId, row.left, split ? "old" : undefined)}
                {split ? segment(row.hunkId, row.right, "new") : null}
              </>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function statsTitle(text: ReviewCopy, entry: WorkspaceChange) {
  if (entry.added === undefined && entry.removed === undefined) return text.notCounted;
  return fillReviewText(text.sideStats, {
    sa: entry.indexStats?.added ?? 0, sr: entry.indexStats?.removed ?? 0, wa: entry.worktreeStats?.added ?? 0, wr: entry.worktreeStats?.removed ?? 0,
  });
}

export interface WorkbenchDiffProps {
  cwd: string;
  active: boolean;
  busy: boolean;
  revision: number;
  text: ReviewCopy;
  locale?: Locale;
  focus?: WorkspaceDiffFocus;
  onChanged: () => void;
  onReview: (text: string) => void;
  /** The way into Code review, offered in the header's ⋯ menu. */
  reviewEntry?: { label: string; open: () => void };
}

const SCOPE_KEY = "beichen.workbench.diff-scope";
function readScope(): DiffScope {
  try {
    const value = localStorage.getItem(SCOPE_KEY);
    return value === "turn" || value === "branch" ? value : "worktree";
  } catch { return "worktree"; }
}

/**
 * The Changes panel: "This turn" (the files the latest Agent turn changed, from
 * app checkpoints) next to the uncommitted Git working tree. Both views stay
 * mounted so switching never drops a selection or an unsaved comment.
 */
export function WorkbenchDiff(props: WorkbenchDiffProps) {
  const turnAvailable = Boolean(window.beichen.listWorkbenchTurnChanges && window.beichen.readWorkbenchTurnDiff);
  const branchAvailable = Boolean(window.beichen.listWorkbenchBranchChanges && window.beichen.readWorkbenchBranchDiff);
  const [chosen, setChosen] = useState<DiffScope>(readScope);
  const scope: DiffScope = chosen === "turn" && turnAvailable ? "turn" : chosen === "branch" && branchAvailable ? "branch" : "worktree";
  const choose = (value: DiffScope) => {
    setChosen(value);
    try { localStorage.setItem(SCOPE_KEY, value); } catch { /* Scope memory is a convenience. */ }
  };
  // A finding or comment jump always targets the Git working tree unless preserving the active scope.
  const focusId = props.focus?.requestId;
  const preserveScope = Boolean(props.focus?.preserveScope);
  useEffect(() => { if (focusId && !preserveScope) setChosen("worktree"); }, [focusId, preserveScope]);
  const { text } = props;
  // The scope is a radio group in the header's ⋯ menu (not a row of its own); the open scope names itself in the header.
  const scopes = [
    ...(turnAvailable ? [{ id: "turn" as const, label: text.scopeTurn }] : []),
    { id: "worktree" as const, label: text.scopeWorktree },
    ...(branchAvailable ? [{ id: "branch" as const, label: text.scopeBranch }] : []),
  ];
  return <DiffContext.Provider value={{ scope, scopes, choose, review: props.reviewEntry }}>
    <WorktreeDiff {...props} active={props.active && scope === "worktree"} hidden={scope !== "worktree"} />
    {turnAvailable ? <WorkbenchTurnDiff {...props} active={props.active && scope === "turn"} hidden={scope !== "turn"} /> : null}
    {branchAvailable ? <WorkbenchBranchDiff {...props} active={props.active && scope === "branch"} hidden={scope !== "branch"} /> : null}
  </DiffContext.Provider>;
}

function WorktreeDiff({ cwd, active, busy, revision, text, locale = "en", focus, onChanged, onReview, hidden }: WorkbenchDiffProps & {
  hidden: boolean;
}) {
  const root = workbenchLayoutKey(cwd);
  const [selection, setSelection] = useState<{ root: string; path: string } | null>(null);
  const [staged, setStaged] = useState(false);
  const [splitChoice, setSplitState] = useState(readSplit);
  const panel = useRef<HTMLElement>(null);
  const narrow = useNarrowPane(panel);
  const split = splitChoice && !narrow;
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [snapshot, setSnapshot] = useState<{ root: string; data: WorkspaceChanges; json: string } | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; data: WorkspaceDiff } | null>(null);
  const [notes, setNotes] = useState<{ root: string; data: WorkspaceReviewComment[]; json: string } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [comment, setComment] = useState("");
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [mark, setMark] = useState<Mark | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [followUp, setFollowUp] = useState<{ root: string; data: WorkspaceReviewFollowUp } | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  // The file list opens while nothing is chosen and closes once a file is open, so the diff starts at the top of the pane.
  const [filesOpen, setFilesOpen] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tick, setTick] = useState(0);
  const [pending, setPending] = useState(false);
  const selected = selection?.root === root ? selection.path : "";
  useEffect(() => { if (selected) setFilesOpen(false); }, [selected]);
  const diffKey = JSON.stringify([root, selected, staged, ignoreWhitespace]);
  const diff = loaded?.key === diffKey ? loaded.data : null;
  const status = snapshot?.root === root ? snapshot.data : null;
  const entries = status?.entries ?? [];
  const allNotes = notes?.root === root ? notes.data : [];
  const fileNotes = useMemo(() => allNotes.filter((note) => note.path === selected && note.staged === staged), [allNotes, selected, staged]);
  const rows = useMemo(() => diff ? buildDiffRows(diff.hunks, split) : [], [diff, split]);
  const syntax = useMemo(() => new DiffSyntax(diff?.path ?? ""), [diff]);
  const live = useRef({ root, selected, staged, ignoreWhitespace, diffKey, revision: diff?.revision, json: snapshot?.json, notesJson: notes?.json,
    active, pending, busy });
  live.current = { root, selected, staged, ignoreWhitespace, diffKey, revision: diff?.revision, json: snapshot?.root === root ? snapshot.json : undefined,
    notesJson: notes?.root === root ? notes.json : undefined, active, pending, busy };
  const polling = useRef(false);

  const setSplit = (value: boolean) => { setSplitState(value); writeSplit(value); };
  const fail = useCallback((reason: unknown) => setError(reviewFailure(text, reason)), [text]);

  const loadNotes = useCallback(async (scope: string, path: string, side: boolean) => {
    const all = window.beichen.listAllWorkbenchReviewComments;
    const data = all ? await all() : path && window.beichen.listWorkbenchReviewComments
      ? await window.beichen.listWorkbenchReviewComments({ path, staged: side }) : [];
    if (live.current.root !== scope) return;
    const json = JSON.stringify(data);
    if (json !== live.current.notesJson) setNotes({ root: scope, data, json });
  }, []);

  useEffect(() => {
    const list = window.beichen.listWorkbenchChanges;
    if (!active || !list) return;
    let current = true;
    void list().then((data) => {
      if (current) setSnapshot({ root, data, json: JSON.stringify(data) });
    }, (reason) => { if (current) fail(reason); });
    return () => { current = false; };
  }, [active, fail, revision, root, tick]);

  useEffect(() => {
    const read = window.beichen.readWorkbenchDiff;
    if (!active || !selected || !read) return;
    let current = true;
    void read({ path: selected, staged, ignoreWhitespace }).then((data) => {
      if (current) setLoaded({ key: diffKey, data });
    }, (reason) => { if (current) fail(reason); });
    return () => { current = false; };
  }, [active, diffKey, fail, ignoreWhitespace, revision, selected, staged, tick]);

  useEffect(() => {
    if (!active) return;
    void loadNotes(root, selected, staged).catch(fail);
  }, [active, fail, loadNotes, revision, root, selected, staged, tick]);

  // Live refresh: Git is re-read while the panel is visible, so file and total
  // badges and the open Diff follow edits made outside the app too.
  const refreshLive = useCallback(async () => {
    const view = live.current;
    if (!view.active || view.pending || polling.current || document.visibilityState !== "visible") return;
    polling.current = true;
    try {
      const list = window.beichen.listWorkbenchChanges;
      if (list) {
        const data = await list();
        const json = JSON.stringify(data);
        if (live.current.root === view.root && json !== live.current.json) setSnapshot({ root: view.root, data, json });
      }
      const poll = window.beichen.pollWorkbenchDiff;
      if (view.selected && poll && view.revision) {
        const result = await poll({ path: view.selected, staged: view.staged, ignoreWhitespace: view.ignoreWhitespace, knownRevision: view.revision });
        if (!unchanged(result) && live.current.diffKey === view.diffKey && !live.current.pending) {
          setLoaded({ key: view.diffKey, data: result });
          setNotice(text.diffUpdated);
        }
      }
      await loadNotes(view.root, view.selected, view.staged);
    } catch {
      // A transient refresh failure keeps the last verified view; Refresh shows the error.
    } finally {
      polling.current = false;
    }
  }, [loadNotes, text.diffUpdated]);

  useEffect(() => {
    if (!active) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const loop = async () => {
      await refreshLive();
      if (current) timer = setTimeout(loop, LIVE_INTERVAL);
    };
    timer = setTimeout(loop, LIVE_INTERVAL);
    const onFocus = () => { void refreshLive(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      current = false;
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [active, refreshLive]);

  // A comment draft follows its line across revisions, or stays visible as stale.
  useEffect(() => {
    if (!diff || !draft || draft.revision === diff.revision || draft.path !== diff.path || draft.staged !== diff.staged) return;
    const found = locate(diff, draft.side, draft.line, draft.lineText);
    if (found?.exact) {
      setDraft({ ...draft, hunkId: found.hunkId, revision: diff.revision, stale: false });
      setNotice(text.reanchored);
    } else if (!draft.stale) setDraft({ ...draft, stale: true });
  }, [diff, draft, text.reanchored]);

  useEffect(() => {
    if (confirm && diff && confirm.revision !== diff.revision) setConfirm(null);
  }, [confirm, diff]);

  const seenFocus = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!focus || focus.requestId === seenFocus.current) return;
    seenFocus.current = focus.requestId;
    setError("");
    setNotice("");
    setConfirm(null);
    setSelection({ root, path: focus.path });
    setStaged(focus.staged);
    setIgnoreWhitespace(false);
    setMark(focus.side && focus.line ? { requestId: focus.requestId, path: focus.path, staged: focus.staged, side: focus.side,
      line: focus.line, revision: focus.revision, quote: focus.quote } : null);
  }, [focus, root]);

  const located = useMemo<Located | undefined>(() => {
    if (!diff || !mark || mark.path !== diff.path || mark.staged !== diff.staged) return undefined;
    const quote = mark.revision && mark.revision !== diff.revision ? mark.quote : undefined;
    const found = locate(diff, mark.side, mark.line, quote);
    return found ? { requestId: mark.requestId, side: mark.side, line: found.line } : undefined;
  }, [diff, mark]);
  const noticed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!diff || !mark || mark.path !== diff.path || mark.staged !== diff.staged || noticed.current === mark.requestId) return;
    noticed.current = mark.requestId;
    if (!located) setNotice(text.focusMissing);
    else if (mark.revision && mark.revision !== diff.revision) setNotice(text.focusStale);
  }, [diff, located, mark, text.focusMissing, text.focusStale]);

  const mutate = async (work: () => Promise<void>) => {
    if (pending) return;
    setPending(true);
    setError("");
    setNotice("");
    try {
      await work();
      setTick((value) => value + 1);
    } catch (reason) {
      fail(reason);
      if (isStaleReview(reason)) setTick((value) => value + 1);
    } finally {
      setPending(false);
    }
  };
  const editIndex = (hunkId?: string) => void mutate(async () => {
    if (!diff || busy || !window.beichen.updateWorkbenchIndex) return;
    const scope = root;
    const data = await window.beichen.updateWorkbenchIndex({
      path: diff.path, staged: diff.staged, ignoreWhitespace, revision: diff.revision, action: staged ? "unstage" : "stage", hunkId,
    });
    if (live.current.root === scope) setLoaded({ key: diffKey, data });
    onChanged();
  });
  const discard = () => void mutate(async () => {
    const target = confirm;
    setConfirm(null);
    if (!diff || busy || !target || target.revision !== diff.revision || !window.beichen.discardWorkbenchChange) return;
    const scope = root;
    const data = await window.beichen.discardWorkbenchChange({ path: diff.path, revision: diff.revision, hunkId: target.hunkId });
    if (live.current.root === scope) {
      setLoaded({ key: diffKey, data });
      setNotice(text.discarded);
      // The confirmation button is gone; keep keyboard focus in the Diff.
      requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>(".wb-diff-scroll")?.focus({ preventScroll: true }));
    }
    onChanged();
  });
  const saveComment = () => void mutate(async () => {
    if (!diff || !draft || draft.stale || draft.revision !== diff.revision || !comment.trim() || !window.beichen.saveWorkbenchReviewComment) return;
    await window.beichen.saveWorkbenchReviewComment({
      path: diff.path, staged: diff.staged, ignoreWhitespace, revision: draft.revision, hunkId: draft.hunkId, side: draft.side, line: draft.line, body: comment,
    });
    setComment("");
    setDraft(null);
    setNotesOpen(true);
  });
  const sendFollowUp = () => void mutate(async () => {
    const create = window.beichen.createWorkbenchReviewFollowUp;
    const ids = chosen.filter((id) => allNotes.some((note) => note.id === id));
    if (!create || !ids.length) return;
    const scope = root;
    const record = await create({ ids, locale });
    if (live.current.root !== scope) return;
    setFollowUp({ root: scope, data: record });
    setChosen([]);
    onReview(record.text);
    setNotice(fillReviewText(text.followUpDone, { refs: record.items.length > 1 ? `${record.items[0].ref}–${record.items.at(-1)!.ref}` : record.items[0].ref }));
  });
  const choose = (entry: WorkspaceChange) => {
    setFilesOpen(false);
    setError("");
    setNotice("");
    setConfirm(null);
    setMark(null);
    setSelection({ root, path: entry.path });
    setStaged(Boolean(entry.indexStatus.trim() && entry.indexStatus !== "?" && !entry.worktreeStatus.trim()));
  };
  const jumpTo = (note: WorkspaceReviewComment) => {
    setError("");
    setConfirm(null);
    setSelection({ root, path: note.path });
    setStaged(note.staged);
    setIgnoreWhitespace(false);
    setMark({ requestId: crypto.randomUUID(), path: note.path, staged: note.staged, side: note.side, line: note.line,
      revision: note.revision, quote: note.lineText });
  };
  const moveFocus = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(":scope > button") ?? []);
    const next = buttons[buttons.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) { event.preventDefault(); next.focus(); }
  };

  const totals = status?.totals;
  const entry = entries.find((item) => item.path === selected);
  const sideStats = (side: boolean) => {
    const stats = side ? entry?.indexStats : entry?.worktreeStats;
    return stats && !stats.binary ? ` +${stats.added} −${stats.removed}` : "";
  };
  const followUpRefs = followUp?.root === root ? new Map(followUp.data.items.map((item) => [item.commentId, item.ref])) : new Map<string, string>();
  const grouped = useMemo(() => {
    const groups = new Map<string, WorkspaceReviewComment[]>();
    for (const note of allNotes) groups.set(note.path, [...groups.get(note.path) ?? [], note]);
    return [...groups.entries()];
  }, [allNotes]);
  const canDiscard = Boolean(diff?.canDiscard && !diff.staged && window.beichen.discardWorkbenchChange);
  const [wrap] = useDiffWrap();
  // "Stage all" stages every file that still has unstaged changes; once nothing is left to stage it offers to unstage them all.
  const stagedOnly = (item: WorkspaceChange) => Boolean(item.indexStatus.trim() && item.indexStatus !== "?" && !item.worktreeStatus.trim());
  const allStaged = entries.length > 0 && entries.every(stagedOnly);
  const stageAll = () => void mutate(async () => {
    const api = window.beichen;
    if (busy || !api.readWorkbenchDiff || !api.updateWorkbenchIndex) return;
    for (const item of entries.filter((entry) => allStaged || !stagedOnly(entry))) {
      const side = allStaged;
      const current = await api.readWorkbenchDiff({ path: item.path, staged: side, ignoreWhitespace: false });
      if (!current.canUpdateIndex) continue;
      await api.updateWorkbenchIndex({ path: item.path, staged: side, ignoreWhitespace: false, revision: current.revision, action: side ? "unstage" : "stage" });
    }
    // The open file now lives on the other side of the index; follow it so the Diff does not go blank.
    if (selected) setStaged(!allStaged);
    onChanged();
  });
  // Everything optional lives in the one ⋯ menu: layout, long lines, whitespace, file actions, refresh.
  const menu: ShellMenuItem[] = [
    ...viewMenuItems(text, split, setSplit, wrap, narrow),
    { id: "ignore", label: text.ignore, checked: ignoreWhitespace, separatorBefore: true, disabled: pending,
      onSelect: () => { setConfirm(null); setIgnoreWhitespace(!ignoreWhitespace); } },
    ...(entries.length && window.beichen.updateWorkbenchIndex && window.beichen.readWorkbenchDiff ? [{ id: "stage-all", label: allStaged ? text.unstageAll : text.stageAll,
      separatorBefore: true, disabled: pending || busy, onSelect: stageAll }] : []),
    ...(diff?.canUpdateIndex && window.beichen.updateWorkbenchIndex ? [{ id: "stage-file", label: diff.staged ? text.unstageFile : text.stageFile,
      disabled: pending || busy, onSelect: () => editIndex() }] : []),
    ...(canDiscard && diff ? [{ id: "discard-file", label: diff.untracked ? text.deleteFile : text.discardFile, danger: true,
      disabled: pending || busy, onSelect: () => setConfirm({ revision: diff.revision }) }] : []),
    { id: "refresh", label: text.refresh, separatorBefore: true, onSelect: () => { setError(""); setNotice(""); setTick((value) => value + 1); } },
  ];

  return (
    <section ref={panel} className="wb-review-panel wb-diff" aria-label={text.changes} hidden={hidden} aria-busy={pending || Boolean(selected && !diff && !error)}>
      <DiffSummary text={text} menu={menu} files={totals?.files} added={totals?.added} removed={totals?.removed}
        expanded={filesOpen} onToggleFiles={() => setFilesOpen((open) => !open)} filesId="wb-diff-files-worktree" fileName={selected || undefined}
        fileStats={entry && !entry.binary && entry.added !== undefined ? { added: entry.added, removed: entry.removed ?? 0 } : null}
        side={selected ? <span className="wb-segmented wb-diff-side" role="group" aria-label={text.sideLabel}>
          <button type="button" className="wb-segment" aria-pressed={!staged} disabled={pending} title={sideStats(false).trim() || undefined}
            onClick={() => { setDraft(null); setConfirm(null); setStaged(false); }}>{text.unstaged}</button>
          <button type="button" className="wb-segment" aria-pressed={staged} disabled={pending} title={sideStats(true).trim() || undefined}
            onClick={() => { setDraft(null); setConfirm(null); setStaged(true); }}>{text.staged}</button>
        </span> : null}
        label={totals ? fillReviewText(text.totalsLabel, { files: totals.files === 1 ? text.totalFile : fillReviewText(text.totalFiles, { n: totals.files }),
          added: totals.added, removed: totals.removed }) : undefined}>
        {entries.length && window.beichen.updateWorkbenchIndex && window.beichen.readWorkbenchDiff
          ? <button type="button" className="wb-diff-ghost" disabled={pending || busy} onClick={stageAll}>{allStaged ? text.unstageAll : text.stageAll}</button> : null}
      </DiffSummary>
      <div className="wb-review-files" id="wb-diff-files-worktree" role="group" aria-label={text.changes} hidden={!filesOpen}>
        {entries.map((item) => {
          const count = allNotes.filter((note) => note.path === item.path).length;
          return <button type="button" className="wb-selectable" key={item.path} title={item.previousPath ? `${item.previousPath} → ${item.path}` : item.path}
            aria-current={item.path === selected ? "true" : undefined} disabled={pending} onKeyDown={moveFocus} onClick={() => choose(item)}>
            <code>{item.indexStatus}{item.worktreeStatus}</code><span>{item.path}</span>
            {count ? <em className="wb-diff-note-count" title={count === 1 ? text.fileCommentsOne : fillReviewText(text.fileComments, { n: count })}
              aria-label={count === 1 ? text.fileCommentsOne : fillReviewText(text.fileComments, { n: count })}><MessageSquare size={11} aria-hidden="true" />{count}</em> : null}
            {item.binary ? <small>{text.binaryBadge}</small> : item.added !== undefined || item.removed !== undefined
              ? <small title={statsTitle(text, item)} aria-label={statsTitle(text, item)}>
                <span className="wb-diff-add">+{item.added ?? 0}</span> <span className="wb-diff-remove">−{item.removed ?? 0}</span>
              </small> : <small title={text.notCounted}>—</small>}
          </button>;
        })}
        {!entries.length && !error ? <p className="wb-empty">
          {!status ? text.loading : status.repository ? text.noChanges : text.noRepository}
        </p> : null}
        {status?.truncated ? <p className="wb-empty">{text.truncated}</p> : null}
      </div>
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      <p className="wb-diff-notice" role="status" aria-live="polite">{notice}</p>
      {selected ? (
        <>
          {confirm && !confirm.hunkId && diff && confirm.revision === diff.revision ? (
            <div className="wb-diff-confirm" role="group" aria-label={diff.untracked ? text.deleteFile : text.discardFile}>
              <p>{text.discardHint}</p>
              <div className="wb-review-actions">
                <button type="button" className="wb-btn wb-btn--danger wb-diff-danger" autoFocus disabled={pending || busy} onClick={discard}
                  onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setConfirm(null); } }}>
                  {diff.untracked ? text.confirmDelete : text.confirmDiscard}</button>
                <button className="wb-btn" type="button" onClick={() => setConfirm(null)}>{text.cancel}</button>
              </div>
            </div>
          ) : null}
          {diff ? <>
            {diff.truncated ? <p className="wb-empty">{text.truncated}</p> : null}
            {diff.hunks.length ? (
              <DiffScroller key={`${diff.path}:${diff.staged}`} diff={diff} rows={rows} split={split} text={text} syntax={syntax}
                mutating={pending || busy} comments={fileNotes} located={located} draft={draft ?? undefined} confirm={confirm ?? undefined}
                onHunk={diff.canStageHunks && window.beichen.updateWorkbenchIndex ? editIndex : undefined}
                onDiscardHunk={canDiscard && diff.canDiscardHunks ? (hunkId) => setConfirm({ revision: diff.revision, hunkId }) : undefined}
                onConfirm={discard} onCancelConfirm={() => setConfirm(null)}
                onComment={window.beichen.saveWorkbenchReviewComment ? (target, lineText) => {
                  // Unsaved text stays with the draft until it is saved, so a closed or moved draft loses nothing.
                  setDraft({ ...target, path: diff.path, staged: diff.staged, revision: diff.revision, lineText });
                } : undefined}
              />
            ) : <p className="wb-empty">{diff.conflicted ? text.conflict : diff.binary ? text.binary : diff.canUpdateIndex ? text.metaOnly : text.noChanges}</p>}
          </> : !error ? <p className="wb-empty">{text.loading}</p> : null}
          {draft && draft.path === selected && draft.staged === staged ? (
            <form className="wb-line-comment" onSubmit={(event) => { event.preventDefault(); saveComment(); }}>
              <div className="wb-review-toolbar">
                <strong>{text.comment} · {draft.side === "old" ? text.oldLine : text.newLine} {draft.line}</strong>
                <WorkbenchIconButton label={text.cancel} onClick={() => setDraft(null)}><X size={14} /></WorkbenchIconButton>
              </div>
              <code className="wb-line-comment-quote" title={draft.lineText}>{draft.lineText}</code>
              {draft.stale ? <p className="wb-error" role="alert">{text.staleAnchor}</p> : null}
              <textarea autoFocus aria-label={text.comment} aria-describedby="wb-line-comment-hint" maxLength={4000} value={comment}
                onChange={(event) => setComment(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); saveComment(); }
                  else if (event.key === "Escape") { event.preventDefault(); setDraft(null); }
                }} />
              <div className="wb-review-actions">
                <small id="wb-line-comment-hint">{text.commentHint}</small>
                <button className="wb-btn wb-btn--primary" type="submit" disabled={pending || draft.stale || !comment.trim()}>{text.addComment}</button>
              </div>
            </form>
          ) : null}
        </>
      ) : entries.length ? <p className="wb-empty">{text.selectChange}</p> : null}
      {allNotes.length ? (
        <details className="wb-disclosure wb-review-notes" open={notesOpen} onToggle={(event) => setNotesOpen(event.currentTarget.open)}>
          <summary>{text.allComments} {allNotes.length}</summary>
          <div className="wb-review-actions">
            <button className="wb-btn" type="button" onClick={() => setChosen(allNotes.slice(0, 50).map((note) => note.id))}>{text.selectAll}</button>
            <button className="wb-btn" type="button" disabled={!chosen.length} onClick={() => setChosen([])}>{text.clearSelection}</button>
          </div>
          <ul>{grouped.map(([file, list]) => <li key={file} className="wb-review-note-file">
            <code title={file}>{file}</code>
            <ul>{list.map((note) => {
              const ref = followUpRefs.get(note.id) ?? note.followUp?.ref;
              const label = `${note.path}:${note.line}`;
              return <li key={note.id}>
                <div className="wb-review-note-head">
                  <input type="checkbox" aria-label={`${text.selectComment} ${label}`} checked={chosen.includes(note.id)}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setChosen((prior) => checked ? [...prior.filter((id) => id !== note.id), note.id] : prior.filter((id) => id !== note.id));
                    }} />
                  <button type="button" className="wb-review-note-jump" title={text.goToLine} onClick={() => jumpTo(note)}>
                    {fillReviewText(text.lineSide, { side: note.side === "old" ? text.oldLine : text.newLine, line: note.line })} · {note.staged ? text.staged : text.unstaged}
                  </button>
                  {note.path === selected && note.staged === staged && diff && note.revision !== diff.revision ? <small>{text.previousRevision}</small> : null}
                  {ref ? <small className="wb-review-note-ref">{fillReviewText(text.sentAs, { ref })}</small> : null}
                </div>
                <code className="wb-line-comment-quote" title={note.lineText}>{note.lineText}</code>
                <p>{note.body}</p>
                {window.beichen.removeWorkbenchReviewComment ? <button className="wb-btn" type="button" disabled={pending}
                  onClick={() => void mutate(async () => {
                    await window.beichen.removeWorkbenchReviewComment?.({ id: note.id });
                    setChosen((prior) => prior.filter((id) => id !== note.id));
                  })}>{text.removeComment}</button> : null}
              </li>;
            })}</ul>
          </li>)}</ul>
          <div className="wb-review-actions">
            {window.beichen.createWorkbenchReviewFollowUp ? <button type="button" className="wb-btn wb-btn--primary wb-diff-primary" disabled={pending || !chosen.length}
              onClick={sendFollowUp}>{chosen.length ? fillReviewText(text.followUp, { n: chosen.length }) : text.followUpHint}</button> : (
              <button className="wb-btn" type="button" onClick={() => onReview(fileNotes.map((note) =>
                `${note.path}:${note.line} (${note.side})\n> ${note.lineText}\n${note.body}`).join("\n\n"))}>{text.composer}</button>
            )}
          </div>
        </details>
      ) : null}
    </section>
  );
}
