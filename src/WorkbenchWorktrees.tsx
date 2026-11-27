import { useEffect, useState } from "react";
import { FolderOpen, GitBranch, RefreshCw, Trash2 } from "lucide-react";
import { WorkbenchDialog, WorkbenchIconButton } from "./WorkbenchControls";
import type { WorkbenchText } from "./workbenchCopy";
import { workbenchLayoutKey } from "./workbenchState";
import type { WorkbenchWorktree, WorkbenchWorktreeStatus } from "./types";

const STATUS_COUNTS = ["staged", "unstaged", "untracked", "ignored", "conflicts"] as const;

export function WorkbenchForkDialog({ text, close, fork }: {
  text: WorkbenchText;
  close: () => void;
  fork: (useWorktree: boolean) => Promise<boolean>;
}) {
  const [useWorktree, setUseWorktree] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  return (
    <WorkbenchDialog label={text.forkSession} close={() => { if (!pending) close(); }}>
      <form className="wb-session-editor" onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        setPending(true);
        setError(false);
        try {
          if (await fork(useWorktree)) close();
          else setError(true);
        } finally {
          setPending(false);
        }
      }}>
        <h2>{text.forkSession}</h2>
        <label className="wb-check">
          <input type="checkbox" checked={useWorktree} disabled={pending} onChange={(event) => setUseWorktree(event.currentTarget.checked)} />
          {text.forkWorktree}
        </label>
        <p className="wb-empty">{text.forkWorktreeHelp}</p>
        {error ? <p className="wb-error" role="alert">{text.forkError}</p> : null}
        <div className="wb-modal-actions">
          <button type="button" disabled={pending} onClick={close}>{text.cancel}</button>
          <button type="submit" disabled={pending}>{text.forkSession}</button>
        </div>
      </form>
    </WorkbenchDialog>
  );
}

export function WorkbenchWorktrees({ cwd, text, revision, active: shown }: {
  cwd: string;
  text: WorkbenchText;
  revision: number;
  active: boolean;
}) {
  const [records, setRecords] = useState<WorkbenchWorktree[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState<WorkbenchWorktreeStatus | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  useEffect(() => {
    const list = window.beichen.listWorkbenchWorktrees;
    if (!shown || !list) return;
    let active = true;
    setLoading(true);
    void list().then((worktrees) => {
      if (!active) return;
      setRecords(worktrees);
      setLoading(false);
      setError("");
    }, (failure: unknown) => {
      if (!active) return;
      setError(failure instanceof Error ? failure.message : String(failure));
      setLoading(false);
    });
    return () => { active = false; };
  }, [refresh, revision, shown]);

  useEffect(() => {
    const inspect = window.beichen.getWorkbenchWorktreeStatus;
    if (!shown || !selected || !inspect) return;
    let active = true;
    setChecking(true);
    setStatus(null);
    void inspect(selected).then((info) => {
      if (!active) return;
      setStatus(info);
      setChecking(false);
    }, (failure: unknown) => {
      if (!active) return;
      setError(failure instanceof Error ? failure.message : String(failure));
      setChecking(false);
    });
    return () => { active = false; };
  }, [selected, refresh, revision, shown]);

  const current = status && workbenchLayoutKey(status.cwd) === workbenchLayoutKey(cwd);
  const canRemove = status && !current && status.exists && status.registered && status.branchMatches &&
    !status.locked && status.clean && status.merged && typeof window.beichen.removeWorkbenchWorktree === "function";

  return (
    <div className="wb-worktree-list">
      <div className="wb-worktree-heading">
        <h3>{text.worktrees}</h3>
        <WorkbenchIconButton label={text.refresh} onClick={() => setRefresh((value) => value + 1)}><RefreshCw size={14} /></WorkbenchIconButton>
      </div>
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {records.map((item) => {
        const expanded = selected === item.workspaceId;
        const details = expanded && status?.workspaceId === item.workspaceId ? status : null;
        return (
          <div className="wb-worktree-item" key={item.workspaceId}>
            <button type="button" className="wb-worktree-row" aria-expanded={expanded}
              onClick={() => { setError(""); setSelected(expanded ? null : item.workspaceId); }}>
              <GitBranch size={15} /><span><strong>{item.title}</strong><code>{item.branch}</code></span>
            </button>
            {expanded ? <div className="wb-worktree-details">
              <dl>
                <div><dt>{text.worktreeBranch}</dt><dd title={item.branch}>{item.branch}</dd></div>
                <div><dt>{text.worktreeBase}</dt><dd title={item.baseCommit}>{item.baseCommit.slice(0, 10)}</dd></div>
                <div><dt>{text.worktreeTarget}</dt><dd title={item.targetRef}>{item.targetRef}</dd></div>
                <div><dt>{text.worktreeLocation}</dt><dd title={item.cwd}>{item.cwd}</dd></div>
              </dl>
              {checking ? <p className="wb-empty" role="status">{text.worktreesLoading}</p> : null}
              {details ? <>
                <p className="wb-worktree-state">{[
                  current ? text.worktreeCurrent : null,
                  details.exists && details.registered && details.branchMatches
                    ? (details.clean ? text.worktreeClean : text.worktreeChanges) : text.worktreeMissing,
                  details.merged ? text.worktreeMerged : text.worktreeUnmerged,
                  details.locked ? text.worktreeLocked : null,
                ].filter(Boolean).join(" · ")}</p>
                <ul className="wb-worktree-counts">
                  {STATUS_COUNTS.map((key) => (details[key] ?? 0) > 0
                    ? <li key={key}>{text[key]} {details[key]}</li> : null)}
                </ul>
                {details.exists ? (
                  <button className="wb-usage-link" type="button" onClick={() => void window.beichen.showItem(item.cwd)}>
                    <FolderOpen size={14} />{text.showFolder}
                  </button>
                ) : null}
                {canRemove ? (
                  <button className="wb-usage-link" type="button" onClick={() => setConfirmRemove(true)}>
                    <Trash2 size={14} />{text.removeWorktree}
                  </button>
                ) : null}
              </> : null}
            </div> : null}
          </div>
        );
      })}
      {!records.length && !error ? <p className="wb-empty" role="status">{loading ? text.worktreesLoading : text.worktreesEmpty}</p> : null}
      {confirmRemove && selected && canRemove ? (
        <WorkbenchDialog label={text.removeWorktree} close={() => { if (!removing) setConfirmRemove(false); }}>
          <div className="wb-session-editor">
            <h2>{text.removeWorktree}</h2>
            <p>{text.removeWorktreeQuestion}</p>
            <code>{status?.branch}</code>
            <div className="wb-modal-actions">
              <button type="button" disabled={removing} onClick={() => setConfirmRemove(false)}>{text.cancel}</button>
              <button type="button" disabled={removing} onClick={async () => {
                setRemoving(true);
                setError("");
                try {
                  await window.beichen.removeWorkbenchWorktree?.(selected);
                  setSelected(null);
                  setRefresh((value) => value + 1);
                } catch (failure) {
                  setError(failure instanceof Error ? failure.message : String(failure));
                } finally {
                  setRemoving(false);
                  setConfirmRemove(false);
                }
              }}>{text.removeWorktree}</button>
            </div>
          </div>
        </WorkbenchDialog>
      ) : null}
    </div>
  );
}
