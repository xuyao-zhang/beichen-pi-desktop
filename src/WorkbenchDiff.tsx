import { useEffect, useMemo, useRef, useState } from "react";
import { GitBranch, RefreshCw, X } from "lucide-react";
import { WorkbenchIconButton } from "./WorkbenchControls";
import type { ReviewCopy } from "./reviewCopy";
import { buildDiffRows } from "./reviewRows";
import { SyntaxText, useSyntaxModule } from "./SyntaxText";
import type { ReviewSide, WorkspaceChanges, WorkspaceDiff, WorkspaceDiffLine, WorkspaceReviewComment } from "./reviewTypes";
import { workbenchLayoutKey } from "./workbenchState";

const ROW_HEIGHT = 26;
const OVERSCAN = 16;
type CommentAnchor = { hunkId: string; side: ReviewSide; line: number };
const failureText = (error: unknown) => error instanceof Error ? error.message : String(error);

function DiffScroller({ diff, split, text, mutating, onHunk, onComment }: {
  diff: WorkspaceDiff;
  split: boolean;
  text: ReviewCopy;
  mutating: boolean;
  onHunk?: (id: string) => void;
  onComment?: (anchor: CommentAnchor) => void;
}) {
  const rows = useMemo(() => buildDiffRows(diff.hunks, split), [diff.hunks, split]);
  const syntax = useSyntaxModule();
  const language = useMemo(() => syntax?.syntaxLanguage(diff.path), [diff.path, syntax]);
  const viewport = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(260);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const start = Math.min(rows.length, Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN));
  const end = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  const gutter = (hunkId: string, side: ReviewSide, value?: number) => {
    if (!value || !onComment) return <span>{value ?? ""}</span>;
    return <button type="button" aria-label={`${text.comment} · ${side === "old" ? text.oldLine : text.newLine} ${value}`}
      onClick={() => onComment({ hunkId, side, line: value })}>{value}</button>;
  };
  const segment = (hunkId: string, line: WorkspaceDiffLine | undefined, side?: ReviewSide) => (
    <div className="wb-diff-segment" data-kind={line?.kind} role="cell">
      {side !== "new" ? gutter(hunkId, "old", line?.oldLine) : null}
      {side !== "old" ? gutter(hunkId, "new", line?.newLine) : null}
      <code title={line?.text}><SyntaxText text={line?.text ?? ""} language={language} tokenize={syntax?.tokenizeLine} /></code>
    </div>
  );
  return (
    <div className="wb-diff-scroll" ref={viewport} tabIndex={0} aria-label={text.diff}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>
      <div role="table" aria-rowcount={rows.length} style={{ paddingTop: start * ROW_HEIGHT, paddingBottom: (rows.length - end) * ROW_HEIGHT }}>
        {rows.slice(start, end).map((row, index) => (
          <div key={row.id} role="row" aria-rowindex={start + index + 1}
            className={`wb-diff-row ${split ? "split" : ""} ${row.kind === "hunk" ? "hunk" : ""}`} style={{ height: ROW_HEIGHT }}>
            {row.kind === "hunk" ? <div className="wb-hunk-heading" role="cell">
              <code title={row.header}>{row.header}</code>
              {onHunk ? <button type="button" disabled={mutating} onClick={() => onHunk(row.id)}>
                {diff.staged ? text.unstageHunk : text.stageHunk}
              </button> : null}
            </div> : <>
              {segment(row.hunkId, row.left, split ? "old" : undefined)}
              {split ? segment(row.hunkId, row.right, "new") : null}
            </>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function WorkbenchDiff({ cwd, active, busy, revision, text, onChanged, onReview }: {
  cwd: string;
  active: boolean;
  busy: boolean;
  revision: number;
  text: ReviewCopy;
  onChanged: () => void;
  onReview: (text: string) => void;
}) {
  const root = workbenchLayoutKey(cwd);
  const [selection, setSelection] = useState<{ root: string; path: string } | null>(null);
  const [staged, setStaged] = useState(false);
  const [split, setSplit] = useState(false);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [snapshot, setSnapshot] = useState<{ root: string; data: WorkspaceChanges } | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; data: WorkspaceDiff } | null>(null);
  const [notes, setNotes] = useState<{ key: string; data: WorkspaceReviewComment[] } | null>(null);
  const [anchor, setAnchor] = useState<(CommentAnchor & { revision: string }) | null>(null);
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [pending, setPending] = useState(false);
  const selected = selection?.root === root ? selection.path : "";
  const noteKey = JSON.stringify([root, selected, staged]);
  const diffKey = JSON.stringify([noteKey, ignoreWhitespace]);
  const diff = loaded?.key === diffKey ? loaded.data : null;
  const comments = notes?.key === noteKey ? notes.data : [];
  const commentAnchor = anchor?.revision === diff?.revision ? anchor : null;
  const status = snapshot?.root === root ? snapshot.data : null;
  const entries = status?.entries ?? [];

  useEffect(() => {
    const list = window.beichen.listWorkbenchChanges;
    if (!active || !list) return;
    let live = true;
    void list().then((data) => {
      if (live) setSnapshot({ root, data });
    }, (reason) => { if (live) setError(failureText(reason)); });
    return () => { live = false; };
  }, [active, revision, root, tick]);

  useEffect(() => {
    const read = window.beichen.readWorkbenchDiff;
    if (!active || !selected || !read) return;
    let live = true;
    void read({ path: selected, staged, ignoreWhitespace }).then((data) => {
      if (live) setLoaded({ key: diffKey, data });
    }, (reason) => { if (live) setError(failureText(reason)); });
    return () => { live = false; };
  }, [active, diffKey, ignoreWhitespace, revision, selected, staged, tick]);

  useEffect(() => {
    const list = window.beichen.listWorkbenchReviewComments;
    if (!active || !selected || !list) return;
    let live = true;
    void list({ path: selected, staged }).then((data) => {
      if (live) setNotes({ key: noteKey, data });
    }, (reason) => { if (live) setError(failureText(reason)); });
    return () => { live = false; };
  }, [active, noteKey, selected, staged, tick]);

  const mutate = async (work: () => Promise<void>) => {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await work();
      setTick((value) => value + 1);
    } catch (reason) {
      setError(failureText(reason));
    } finally {
      setPending(false);
    }
  };
  const editIndex = (hunkId?: string) => void mutate(async () => {
    if (!diff || busy || !window.beichen.updateWorkbenchIndex) return;
    const data = await window.beichen.updateWorkbenchIndex({
      path: diff.path, staged: diff.staged, ignoreWhitespace, revision: diff.revision, action: staged ? "unstage" : "stage", hunkId,
    });
    setLoaded({ key: diffKey, data });
    onChanged();
  });
  const saveComment = () => void mutate(async () => {
    if (!diff || !commentAnchor || !window.beichen.saveWorkbenchReviewComment) return;
    await window.beichen.saveWorkbenchReviewComment({
      path: diff.path, staged: diff.staged, ignoreWhitespace, ...commentAnchor, body: comment,
    });
    setComment("");
    setAnchor(null);
  });
  const choose = (file: string, indexStatus: string, worktreeStatus: string) => {
    setError("");
    setSelection({ root, path: file });
    setAnchor(null);
    if (indexStatus.trim() && indexStatus !== "?" && !worktreeStatus.trim()) setStaged(true);
    else setStaged(false);
  };

  return (
    <section className="wb-review-panel wb-diff" aria-label={text.changes} aria-busy={pending || Boolean(selected && !diff && !error)}>
      <div className="wb-review-toolbar">
        <GitBranch size={14} /><strong title={status?.branch ?? undefined}>{status?.branch || text.changes}</strong>
        <WorkbenchIconButton label={text.refresh} onClick={() => { setError(""); setTick((value) => value + 1); }}><RefreshCw size={14} /></WorkbenchIconButton>
      </div>
      <div className="wb-review-files">
        {entries.map((entry) => (
          <button type="button" key={entry.path} title={entry.path} aria-current={entry.path === selected ? "true" : undefined}
            disabled={pending} onClick={() => choose(entry.path, entry.indexStatus, entry.worktreeStatus)}>
            <code>{entry.indexStatus}{entry.worktreeStatus}</code><span>{entry.path}</span>
            {entry.added || entry.removed ? <small>+{entry.added ?? 0} −{entry.removed ?? 0}</small> : null}
          </button>
        ))}
        {!entries.length && !error ? <p className="wb-empty">
          {!status ? text.loading : status.repository ? text.noChanges : text.noRepository}
        </p> : null}
        {status?.truncated ? <p className="wb-empty">{text.truncated}</p> : null}
      </div>
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {selected ? (
        <>
          <div className="wb-review-toolbar">
            <strong title={selected}>{selected}</strong>
            <button type="button" aria-pressed={!staged} disabled={pending} onClick={() => { setAnchor(null); setStaged(false); }}>{text.unstaged}</button>
            <button type="button" aria-pressed={staged} disabled={pending} onClick={() => { setAnchor(null); setStaged(true); }}>{text.staged}</button>
          </div>
          <div className="wb-review-actions">
            <button type="button" aria-pressed={!split} onClick={() => setSplit(false)}>{text.unified}</button>
            <button type="button" aria-pressed={split} onClick={() => setSplit(true)}>{text.split}</button>
            <label><input type="checkbox" checked={ignoreWhitespace} disabled={pending}
              onChange={(event) => { setAnchor(null); setIgnoreWhitespace(event.currentTarget.checked); }} />{text.ignore}</label>
            {diff?.canUpdateIndex && window.beichen.updateWorkbenchIndex ? (
              <button type="button" disabled={pending || busy} onClick={() => editIndex()}>{diff.staged ? text.unstageFile : text.stageFile}</button>
            ) : null}
          </div>
          {diff ? <>
            {diff.truncated ? <p className="wb-empty">{text.truncated}</p> : null}
            {diff.hunks.length ? (
              <DiffScroller key={`${diff.revision}:${split}`} diff={diff} split={split} text={text} mutating={pending || busy}
                onHunk={diff.canStageHunks && window.beichen.updateWorkbenchIndex ? editIndex : undefined}
                onComment={window.beichen.saveWorkbenchReviewComment ? (target) => {
                  setComment("");
                  setAnchor({ ...target, revision: diff.revision });
                } : undefined}
              />
            ) : <p className="wb-empty">{diff.conflicted ? text.conflict : diff.binary ? text.binary : diff.canUpdateIndex ? text.metaOnly : text.noChanges}</p>}
          </> : !error ? <p className="wb-empty">{text.loading}</p> : null}
          {commentAnchor ? (
            <form className="wb-line-comment" onSubmit={(event) => { event.preventDefault(); saveComment(); }}>
              <div className="wb-review-toolbar">
                <strong>{text.comment} · {commentAnchor.side === "old" ? text.oldLine : text.newLine} {commentAnchor.line}</strong>
                <WorkbenchIconButton label={text.cancel} onClick={() => setAnchor(null)}><X size={14} /></WorkbenchIconButton>
              </div>
              <textarea autoFocus aria-label={text.comment} maxLength={4000} value={comment}
                onChange={(event) => setComment(event.currentTarget.value)} />
              <div className="wb-review-actions"><button type="submit" disabled={pending || !comment.trim()}>{text.addComment}</button></div>
            </form>
          ) : null}
          {comments.length ? (
            <details className="wb-review-notes">
              <summary>{text.comments} {comments.length}</summary>
              <ul>{comments.map((note) => (
                <li key={note.id}>
                  <code>{note.path}:{note.line}</code>
                  {note.revision !== diff?.revision ? <small>{text.previousRevision}</small> : null}
                  <p>{note.body}</p>
                  {window.beichen.removeWorkbenchReviewComment ? <button type="button" disabled={pending}
                    onClick={() => void mutate(async () => { await window.beichen.removeWorkbenchReviewComment?.({ id: note.id }); })}>{text.removeComment}</button> : null}
                </li>
              ))}</ul>
              <div className="wb-review-actions">
                <button type="button" onClick={() => onReview(comments.map((note) =>
                  `${note.path}:${note.line} (${note.side})\n> ${note.lineText}\n${note.body}`).join("\n\n"))}>{text.composer}</button>
              </div>
            </details>
          ) : null}
        </>
      ) : entries.length ? <p className="wb-empty">{text.selectChange}</p> : null}
    </section>
  );
}
