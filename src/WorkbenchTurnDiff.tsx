import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { History } from "lucide-react";
import type { ShellMenuItem } from "./shell/ShellMenu";
import { DiffSummary, useDiffWrap, useNarrowPane, viewMenuItems } from "./WorkbenchDiffControls";
import { fillReviewText } from "./reviewCopy";
import { reviewFailure } from "./reviewErrors";
import { buildDiffRows } from "./reviewRows";
import { DiffSyntax } from "./diffSyntax";
import { DiffScroller, readSplit, writeSplit, type WorkbenchDiffProps } from "./WorkbenchDiff";
import type { WorkspaceTurnChange, WorkspaceTurnChanges, WorkspaceTurnDiff, WorkspaceTurnDiffUnchanged } from "./reviewTypes";
import { workbenchLayoutKey } from "./workbenchState";

const LIVE_INTERVAL = 2000;
const NO_COMMENTS: never[] = [];
const unchanged = (value: WorkspaceTurnDiff | WorkspaceTurnDiffUnchanged): value is WorkspaceTurnDiffUnchanged => "unchanged" in value && value.unchanged === true;

/**
 * "This turn": exactly the files the latest Agent turn changed, compared from
 * the checkpoint taken when the user's message started the turn to the one
 * taken when Pi settled (or the live workspace while the turn still runs).
 * Read-only; staging, discarding and line comments belong to the Git view.
 */
export function WorkbenchTurnDiff({ cwd, active, revision, text, locale = "en", hidden }: WorkbenchDiffProps & {
  hidden: boolean;
}) {
  const root = workbenchLayoutKey(cwd);
  const [snapshot, setSnapshot] = useState<{ root: string; data: WorkspaceTurnChanges; json: string } | null>(null);
  const [selection, setSelection] = useState<{ root: string; path: string } | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; data: WorkspaceTurnDiff } | null>(null);
  const [splitChoice, setSplitState] = useState(readSplit);
  const panel = useRef<HTMLElement>(null);
  const narrow = useNarrowPane(panel);
  const split = splitChoice && !narrow;
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [filesOpen, setFilesOpen] = useState(true);
  const status = snapshot?.root === root ? snapshot.data : null;
  const selected = selection?.root === root ? selection.path : "";
  useEffect(() => { if (selected) setFilesOpen(false); }, [selected]);
  const diffKey = JSON.stringify([root, selected, status?.revision]);
  const diff = loaded?.key === JSON.stringify([root, selected]) ? loaded.data : null;
  const rows = useMemo(() => diff ? buildDiffRows(diff.hunks, split) : [], [diff, split]);
  const syntax = useMemo(() => new DiffSyntax(diff?.path ?? ""), [diff]);
  const live = useRef({ root, selected, active, json: snapshot?.json, revision: diff?.revision });
  live.current = { root, selected, active, json: snapshot?.root === root ? snapshot.json : undefined, revision: diff?.revision };
  const polling = useRef(false);
  const fail = useCallback((reason: unknown) => setError(fillReviewText(text.turnUnavailable, { reason: reviewFailure(text, reason) })), [text]);
  const setSplit = (value: boolean) => { setSplitState(value); writeSplit(value); };
  const [wrap] = useDiffWrap();
  const menu: ShellMenuItem[] = [...viewMenuItems(text, split, setSplit, wrap, narrow),
    { id: "refresh", label: text.refresh, separatorBefore: true, onSelect: () => { setError(""); setTick((value) => value + 1); } }];

  const refresh = useCallback(async (force: boolean) => {
    const view = live.current;
    const list = window.beichen.listWorkbenchTurnChanges;
    const read = window.beichen.readWorkbenchTurnDiff;
    if (!view.active || !list || !read || (polling.current && !force)) return;
    polling.current = true;
    try {
      const data = await list();
      const json = JSON.stringify(data);
      if (live.current.root !== view.root) return;
      if (json !== live.current.json) setSnapshot({ root: view.root, data, json });
      if (view.selected) {
        const result = await read({ path: view.selected, knownRevision: force ? undefined : view.revision });
        if (live.current.root === view.root && live.current.selected === view.selected && !unchanged(result)) {
          setLoaded({ key: JSON.stringify([view.root, view.selected]), data: result });
        }
      }
      setError("");
    } catch (reason) {
      if (force) fail(reason);
    } finally {
      polling.current = false;
    }
  }, [fail]);

  // First load, explicit refreshes, a new selection and every app-side revision.
  useEffect(() => { if (active) void refresh(true); }, [active, diffKey, refresh, revision, tick]);

  // Live refresh while visible: a running turn grows; a sealed one never changes.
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
  const files = (count: number) => count === 1 ? text.totalFile : fillReviewText(text.totalFiles, { n: count });
  const actionLabel = (entry: WorkspaceTurnChange) => entry.action === "add" ? text.actionAdd : entry.action === "delete" ? text.actionDelete : text.actionUpdate;
  const moveFocus = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(":scope > button") ?? []);
    const next = buttons[buttons.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) { event.preventDefault(); next.focus(); }
  };
  const started = status?.turn ? new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .format(status.turn.startedAt) : "";

  return (
    <section ref={panel} className="wb-review-panel wb-diff wb-turn-diff" aria-label={text.scopeTurn} hidden={hidden} aria-busy={active && !status && !error}>
      <DiffSummary text={text} menu={menu} files={totals?.files} added={totals?.added} removed={totals?.removed}
        expanded={filesOpen} onToggleFiles={() => setFilesOpen((open) => !open)} filesId="wb-diff-files-turn" fileName={selected || undefined}
        fileStats={selectedEntry && !selectedEntry.binary && selectedEntry.added !== undefined ? { added: selectedEntry.added, removed: selectedEntry.removed ?? 0 } : null}
        label={totals ? fillReviewText(text.turnTotalsLabel, { files: files(totals.files), added: totals.added, removed: totals.removed }) : undefined}
        lead={status && status.state !== "none" ? <span className="wb-turn-state" data-state={status.state} role="status">
          <History size={12} aria-hidden="true" />{status.state === "live" ? text.turnLive : text.turnSealed}</span> : null} />
      <div className="wb-review-files" id="wb-diff-files-turn" role="group" aria-label={text.scopeTurn} hidden={!filesOpen}>
        {status?.turn ? <p className="wb-turn-origin" title={status.turn.label}>
          <span>{fillReviewText(text.turnStarted, { time: started })}</span>
          {status.turn.label ? <q>{status.turn.label}</q> : null}
        </p> : null}
        <p className="wb-turn-note">{text.turnReadOnly}</p>
        {entries.map((entry) => <button className="wb-btn" type="button" key={entry.path} title={`${actionLabel(entry)} · ${entry.path}`}
          aria-current={entry.path === selected ? "true" : undefined} onKeyDown={moveFocus}
          onClick={() => { setError(""); setFilesOpen(false); setSelection({ root, path: entry.path }); }}>
          <code aria-label={actionLabel(entry)}>{entry.worktreeStatus}</code><span>{entry.path}</span>
          {entry.binary ? <small>{text.binaryBadge}</small> : entry.added !== undefined
            ? <small><span className="wb-diff-add">+{entry.added}</span> <span className="wb-diff-remove">−{entry.removed ?? 0}</span></small>
            : <small title={text.notCounted}>—</small>}
        </button>)}
        {!entries.length && !error ? <p className="wb-empty">
          {!status ? text.loading : status.state === "none" ? text.turnNone : text.turnEmpty}
        </p> : null}
        {status?.truncated ? <p className="wb-empty">{text.truncated}</p> : null}
      </div>
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {selected ? <>
        {diff ? <>
          {diff.truncated ? <p className="wb-empty">{text.truncated}</p> : null}
          {diff.hunks.length ? <DiffScroller key={`${diff.path}:turn`} diff={diff} rows={rows} split={split} text={{ ...text, diff: text.turnDiff }}
            syntax={syntax} mutating={false} comments={NO_COMMENTS} onConfirm={() => {}} onCancelConfirm={() => {}} />
            : <p className="wb-empty">{diff.action === "none" ? text.turnUntouched : diff.binary ? text.binary : text.metaOnly}</p>}
        </> : !error ? <p className="wb-empty">{text.loading}</p> : null}
      </> : entries.length ? <p className="wb-empty">{text.selectChange}</p> : null}
    </section>
  );
}
