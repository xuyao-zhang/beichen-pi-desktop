import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { ShellMenuItem } from "./shell/ShellMenu";
import { DiffSummary, useDiffWrap, useNarrowPane, viewMenuItems } from "./WorkbenchDiffControls";
import { fillReviewText } from "./reviewCopy";
import { reviewFailure } from "./reviewErrors";
import { buildDiffRows } from "./reviewRows";
import { DiffSyntax } from "./diffSyntax";
import { DiffScroller, readSplit, writeSplit, type WorkbenchDiffProps } from "./WorkbenchDiff";
import type { WorkspaceBranchChanges, WorkspaceBranchDiff, WorkspaceBranchDiffUnchanged, WorkspaceChange } from "./reviewTypes";
import { workbenchLayoutKey } from "./workbenchState";

const LIVE_INTERVAL = 3000;
const NO_COMMENTS: never[] = [];
const shortRef = (ref?: string | null) => (ref ?? "").replace(/^refs\/(?:heads|remotes)\//, "");
const unchanged = (value: WorkspaceBranchDiff | WorkspaceBranchDiffUnchanged): value is WorkspaceBranchDiffUnchanged => "unchanged" in value && value.unchanged === true;

/**
 * "Branch": everything the current branch changed since it left its base,
 * committed and uncommitted, against the merge base. Read-only.
 */
export function WorkbenchBranchDiff({ cwd, active, revision, text, hidden }: WorkbenchDiffProps & { hidden: boolean }) {
  const root = workbenchLayoutKey(cwd);
  const [base, setBase] = useState<{ root: string; ref: string } | null>(null);
  const [snapshot, setSnapshot] = useState<{ root: string; data: WorkspaceBranchChanges; json: string } | null>(null);
  const [selection, setSelection] = useState<{ root: string; path: string } | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; data: WorkspaceBranchDiff } | null>(null);
  const [splitChoice, setSplitState] = useState(readSplit);
  const panel = useRef<HTMLElement>(null);
  const narrow = useNarrowPane(panel);
  const split = splitChoice && !narrow;
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [filesOpen, setFilesOpen] = useState(true);
  const chosen = base?.root === root ? base.ref : undefined;
  const status = snapshot?.root === root ? snapshot.data : null;
  const selected = selection?.root === root ? selection.path : "";
  useEffect(() => { if (selected) setFilesOpen(false); }, [selected]);
  const diffKey = JSON.stringify([root, selected, status?.base?.ref ?? null]);
  const diff = loaded?.key === diffKey ? loaded.data : null;
  const rows = useMemo(() => diff ? buildDiffRows(diff.hunks, split) : [], [diff, split]);
  const syntax = useMemo(() => new DiffSyntax(diff?.path ?? ""), [diff]);
  const live = useRef({ root, chosen, selected, active, json: snapshot?.json, revision: diff?.revision, diffKey });
  live.current = { root, chosen, selected, active, json: snapshot?.root === root ? snapshot.json : undefined, revision: diff?.revision, diffKey };
  const polling = useRef(false);
  const setSplit = (value: boolean) => { setSplitState(value); writeSplit(value); };
  const [wrap] = useDiffWrap();
  const menu: ShellMenuItem[] = [...viewMenuItems(text, split, setSplit, wrap, narrow),
    ...(status?.bases.length ? status.bases.map((ref, index): ShellMenuItem => ({ id: `base-${ref}`, label: shortRef(ref), radio: true,
      checked: ref === status.base?.ref, separatorBefore: index === 0, ...(index === 0 ? { heading: text.baseBranch } : {}),
      onSelect: () => { setSelection(null); setBase({ root, ref }); } })) : []),
    { id: "refresh", label: text.refresh, separatorBefore: true, onSelect: () => { setError(""); setTick((value) => value + 1); } }];

  const refresh = useCallback(async (force: boolean) => {
    const view = live.current;
    const list = window.beichen.listWorkbenchBranchChanges;
    const read = window.beichen.readWorkbenchBranchDiff;
    if (!view.active || !list || !read || (polling.current && !force)) return;
    polling.current = true;
    try {
      const data = await list(view.chosen ? { base: view.chosen } : undefined);
      const json = JSON.stringify(data);
      if (live.current.root !== view.root) return;
      if (json !== live.current.json) setSnapshot({ root: view.root, data, json });
      if (view.selected && data.base) {
        const key = JSON.stringify([view.root, view.selected, data.base.ref]);
        const result = await read({ path: view.selected, base: data.base.ref, knownRevision: force || key !== view.diffKey ? undefined : view.revision });
        if (live.current.root === view.root && live.current.selected === view.selected && !unchanged(result)) setLoaded({ key, data: result });
      }
      setError("");
    } catch (reason) {
      if (force) setError(fillReviewText(text.branchUnavailable, { reason: reviewFailure(text, reason) }));
    } finally {
      polling.current = false;
    }
  }, [text]);

  useEffect(() => { if (active) void refresh(true); }, [active, chosen, selected, refresh, revision, tick]);
  useEffect(() => {
    if (!active) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const loop = async () => {
      if (document.visibilityState === "visible") await refresh(false);
      if (current) timer = setTimeout(loop, LIVE_INTERVAL);
    };
    timer = setTimeout(loop, LIVE_INTERVAL);
    return () => { current = false; clearTimeout(timer); };
  }, [active, refresh]);

  const entries = status?.entries ?? [];
  const selectedEntry = entries.find((entry) => entry.path === selected);
  const totals = status?.totals;
  const baseName = shortRef(status?.base?.ref);
  const files = (count: number) => count === 1 ? text.totalFile : fillReviewText(text.totalFiles, { n: count });
  const label = (entry: WorkspaceChange) => entry.worktreeStatus === "A" ? text.actionAdd : entry.worktreeStatus === "D" ? text.actionDelete
    : entry.worktreeStatus === "R" ? text.actionRename : text.actionUpdate;
  const moveFocus = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(":scope > button") ?? []);
    const next = buttons[buttons.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) { event.preventDefault(); next.focus(); }
  };

  return (
    <section ref={panel} className="wb-review-panel wb-diff wb-branch-diff" aria-label={text.scopeBranch} hidden={hidden} aria-busy={active && !status && !error}>
      <DiffSummary text={text} menu={menu} files={totals?.files} added={totals?.added} removed={totals?.removed}
        expanded={filesOpen} onToggleFiles={() => setFilesOpen((open) => !open)} filesId="wb-diff-files-branch" fileName={selected || undefined}
        fileStats={selectedEntry && !selectedEntry.binary && selectedEntry.added !== undefined ? { added: selectedEntry.added, removed: selectedEntry.removed ?? 0 } : null}
        label={totals ? fillReviewText(text.branchTotalsLabel, { files: files(totals.files), added: totals.added, removed: totals.removed }) : undefined}
        lead={baseName ? <span className="wb-branch-base" title={status?.base ? status.base.mergeBase.slice(0, 10) : undefined}>{text.baseBranch} {baseName}</span> : null} />
      <div className="wb-review-files" id="wb-diff-files-branch" role="group" aria-label={text.scopeBranch} hidden={!filesOpen}>
        {status?.base ? <p className="wb-turn-note">{fillReviewText(text.branchReadOnly, { base: baseName })}</p> : null}
        {entries.map((entry) => <button className="wb-btn" type="button" key={entry.path} title={`${label(entry)} · ${entry.previousPath ? entry.previousPath + " → " : ""}${entry.path}`}
          aria-current={entry.path === selected ? "true" : undefined} onKeyDown={moveFocus}
          onClick={() => { setError(""); setFilesOpen(false); setSelection({ root, path: entry.path }); }}>
          <code aria-label={label(entry)}>{entry.worktreeStatus}</code><span>{entry.path}</span>
          {entry.binary ? <small>{text.binaryBadge}</small> : entry.added !== undefined
            ? <small><span className="wb-diff-add">+{entry.added}</span> <span className="wb-diff-remove">−{entry.removed ?? 0}</span></small>
            : <small title={text.notCounted}>—</small>}
        </button>)}
        {!entries.length && !error ? <p className="wb-empty">
          {!status ? text.loading : !status.repository ? text.noRepository : !status.base ? text.branchNone : fillReviewText(text.branchEmpty, { base: baseName })}
        </p> : null}
        {status?.truncated ? <p className="wb-empty">{text.truncated}</p> : null}
      </div>
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {selected && status?.base ? <>
        {diff ? <>
          {diff.truncated ? <p className="wb-empty">{text.truncated}</p> : null}
          {diff.hunks.length ? <DiffScroller key={`${diff.path}:branch`} diff={diff} rows={rows} split={split} text={{ ...text, diff: text.branchDiff }}
            syntax={syntax} mutating={false} comments={NO_COMMENTS} onConfirm={() => {}} onCancelConfirm={() => {}} />
            : <p className="wb-empty">{diff.binary ? text.binary : text.noChanges}</p>}
        </> : !error ? <p className="wb-empty">{text.loading}</p> : null}
      </> : entries.length ? <p className="wb-empty">{text.selectChange}</p> : null}
    </section>
  );
}
