import { useEffect, useState } from "react";
import { FolderOpen, GitBranch, RefreshCw, ShieldAlert, Trash2, Wrench } from "lucide-react";
import { WorkbenchDialog, WorkbenchIconButton } from "./WorkbenchControls";
import type { WorkbenchText } from "./workbenchCopy";
import { workbenchLayoutKey } from "./workbenchState";
import type { Locale, WorkbenchWorktree, WorkbenchWorktreeStatus } from "./types";
import { WorkspaceLifecyclePanel, WorkspaceSnapshotChoice } from "./WorkspaceLifecyclePanel";
import { selectedSnapshot, type LifecycleCheckout, type LifecycleCreateResult, type SnapshotPlan, type SnapshotSelection } from "./workspaceLifecycleTypes";

const STATUS_COUNTS = ["staged", "unstaged", "untracked", "ignored", "conflicts"] as const;

type FrozenWorktreeFields = { frozen?: boolean; frozenReason?: string };
type RepairableWorkspaceLifecycle = {
  repairWorktree?: (workspaceId: string) => Promise<{ ok: boolean; error?: string }>;
};

const frozenCopy = {
  en: {
    badge: "Frozen",
    defaultReason: "Git pointer integrity check failed. Repair before running Git or terminal operations.",
    repair: "Inspect & Repair",
    repairing: "Repairing…",
    repairFailed: "Could not repair this worktree.",
    repairUnavailable: "Worktree repair is unavailable in this environment.",
  },
  zh: {
    badge: "已冻结",
    defaultReason: "检测到工作树 Git 指针异常，已自动冻结以保护仓库安全，请先检查并修复。",
    repair: "检查并修复",
    repairing: "正在修复…",
    repairFailed: "无法修复此工作树。",
    repairUnavailable: "当前环境不支持一键修复工作树。",
  },
};

function repairWorktreeApi(api?: unknown): ((workspaceId: string) => Promise<{ ok: boolean; error?: string }>) | undefined {
  const fromProp = (api as RepairableWorkspaceLifecycle | undefined)?.repairWorktree;
  if (typeof fromProp === "function") return fromProp;
  const fromGlobal = (window.beichen?.workspaceLifecycle as RepairableWorkspaceLifecycle | undefined)?.repairWorktree;
  return typeof fromGlobal === "function" ? fromGlobal : undefined;
}

function useWorkspaceSnapshot(reader: (() => Promise<SnapshotPlan>) | undefined, active: boolean) {
  const [plan, setPlan] = useState<SnapshotPlan | null>(null);
  const [error, setError] = useState("");
  const [include, setInclude] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  useEffect(() => {
    if (!active || !reader) return;
    let current = true;
    setPlan(null);
    setError("");
    setInclude(false);
    setChosen([]);
    void reader().then((result) => { if (current) setPlan(result); },
      (failure) => { if (current) setError(failure instanceof Error ? failure.message : String(failure)); });
    return () => { current = false; };
  }, [active, reader]);
  return { plan, error, include, setInclude, chosen, setChosen,
    options: active && include && plan ? selectedSnapshot(plan, chosen) : undefined };
}

export function WorkbenchForkDialog({ text, locale, close, fork, snapshotPreview }: {
  text: WorkbenchText;
  locale: Locale;
  close: () => void;
  fork: (useWorktree: boolean, snapshot?: SnapshotSelection) => Promise<boolean>;
  snapshotPreview?: () => Promise<SnapshotPlan>;
}) {
  const [useWorktree, setUseWorktree] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const snapshot = useWorkspaceSnapshot(snapshotPreview, useWorktree);
  return (
    <WorkbenchDialog label={text.forkSession} close={() => { if (!pending) close(); }}>
      <form className="wb-session-editor" onSubmit={async (event) => {
        event.preventDefault();
        if (pending) return;
        setPending(true);
        setError(false);
        try {
          if (await fork(useWorktree, snapshot.options)) close();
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
        {!snapshot.include ? <p className="wb-empty">{text.forkWorktreeHelp}</p> : null}
        {useWorktree && snapshot.plan ? <WorkspaceSnapshotChoice plan={snapshot.plan} enabled={snapshot.include} locale={locale}
          chosen={snapshot.chosen} onChosen={snapshot.setChosen} onEnabled={snapshot.setInclude} disabled={pending} /> : null}
        {useWorktree && snapshot.error ? <p className="wb-error" role="alert">{snapshot.error}</p> : null}
        {error ? <p className="wb-error" role="alert">{text.forkError}</p> : null}
        <div className="wb-modal-actions">
          <button className="wb-btn" type="button" disabled={pending} onClick={close}>{text.cancel}</button>
          <button className="wb-btn wb-btn--primary" type="submit" disabled={pending}>{text.forkSession}</button>
        </div>
      </form>
    </WorkbenchDialog>
  );
}

export function WorkbenchManagedSessionDialog({ text, locale, close, snapshotPreview, create }: {
  text: WorkbenchText; locale: Locale; close: () => void; snapshotPreview: () => Promise<SnapshotPlan>;
  create: (snapshot?: SnapshotSelection) => Promise<boolean>;
}) {
  const snapshot = useWorkspaceSnapshot(snapshotPreview, true);
  const [pending, setPending] = useState(false);
  return <WorkbenchDialog label={text.newManagedSession} close={() => { if (!pending) close(); }}>
    <form className="wb-session-editor" onSubmit={(event) => {
      event.preventDefault();
      if (pending) return;
      setPending(true);
      void create(snapshot.options).then((success) => { if (success) close(); }).finally(() => setPending(false));
    }}>
      <h2>{text.newManagedSession}</h2>
      {!snapshot.include ? <p>{text.managedStart}</p> : null}
      {snapshot.plan ? <WorkspaceSnapshotChoice plan={snapshot.plan} enabled={snapshot.include} locale={locale}
        chosen={snapshot.chosen} onChosen={snapshot.setChosen} onEnabled={snapshot.setInclude} disabled={pending} /> : null}
      {snapshot.error ? <p className="wb-error" role="alert">{snapshot.error}</p> : null}
      <div className="wb-modal-actions">
        <button className="wb-btn" type="button" disabled={pending} onClick={close}>{text.cancel}</button>
        <button className="wb-btn wb-btn--primary" type="submit" disabled={pending}>{text.createManagedSession}</button>
      </div>
    </form>
  </WorkbenchDialog>;
}

export function WorkbenchLifecycle({ api, cwd, active, locale, busy, revision, onCreated, onChanged, onError, checkoutRequest }: {
  api: NonNullable<Window["beichen"]["workspaceLifecycle"]>;
  cwd: string;
  active: boolean;
  locale: Locale;
  busy: boolean;
  revision: number;
  onCreated: (result: LifecycleCreateResult) => Promise<void>;
  onChanged: () => void;
  onError: (message: string) => void;
  checkoutRequest?: { workspaceId: string; nonce: number };
}) {
  const [inventory, setInventory] = useState<{ cwd: string; items: LifecycleCheckout[] } | null>(null);
  const [error, setError] = useState("");
  const [repairingId, setRepairingId] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const freeze = frozenCopy[locale];
  useEffect(() => {
    if (!active) return;
    let current = true;
    const refresh = () => { void api.listWorktrees().then((items) => {
      if (current) { setInventory({ cwd, items }); setError(""); }
    }, (failure) => { if (current) setError(failure instanceof Error ? failure.message : String(failure)); }); };
    refresh();
    const unsubscribe = window.beichen.onWorkbenchTasks?.(refresh);
    return () => { current = false; unsubscribe?.(); };
  }, [active, api, cwd, revision, reloadTick]);
  const notifyFailure = (failure: unknown) => onError(failure instanceof Error ? failure.message : String(failure));
  const items = inventory?.cwd === cwd ? inventory.items : [];
  const frozenItems = items.filter((item) => (item as LifecycleCheckout & FrozenWorktreeFields).frozen === true);
  const repair = async (workspaceId: string) => {
    if (repairingId) return;
    const runRepair = repairWorktreeApi(api);
    if (!runRepair) { setError(freeze.repairUnavailable); return; }
    setRepairingId(workspaceId);
    setError("");
    try {
      const result = await runRepair(workspaceId);
      if (!result?.ok) {
        setError(result?.error || freeze.repairFailed);
        return;
      }
      setReloadTick((value) => value + 1);
      onChanged();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : freeze.repairFailed);
    } finally {
      setRepairingId(null);
    }
  };
  return <>
    {error ? <p className="wb-error" role="alert">{error}</p> : null}
    {frozenItems.length ? <div className="wb-worktree-frozen-list" role="region" aria-label={freeze.badge}>
      {frozenItems.map((item) => {
        const meta = item as LifecycleCheckout & FrozenWorktreeFields;
        const reason = meta.frozenReason || freeze.defaultReason;
        const repairing = repairingId === item.workspaceId;
        return <div key={item.workspaceId} className="wb-worktree-frozen-card">
          <div className="wb-worktree-frozen-head">
            <span className="wb-badge wb-badge--error" title={reason}><ShieldAlert size={12} aria-hidden="true" />{freeze.badge}</span>
            <strong title={item.title}>{item.title}</strong>
            <code title={item.branch}>{item.branch}</code>
          </div>
          <p className="wb-worktree-frozen-reason">{reason}</p>
          <button type="button" className="wb-btn wb-btn--sm" disabled={busy || Boolean(repairingId)}
            onClick={() => void repair(item.workspaceId)}>
            <Wrench size={14} aria-hidden="true" />{repairing ? freeze.repairing : freeze.repair}
          </button>
        </div>;
      })}
    </div> : null}
    <WorkspaceLifecyclePanel api={api} projectKey={cwd} locale={locale} busy={busy}
      worktrees={items} onCreated={onCreated} onChanged={onChanged} checkoutRequest={checkoutRequest}
      onReview={api.openReview ? (receipt, file) => { void api.openReview?.({ mergeId: receipt.mergeId, ...(file ? { path: file } : {}) }).catch(notifyFailure); } : undefined}
      onOpenRecovery={api.openRecovery ? (id) => { void api.openRecovery?.(id).catch(notifyFailure); } : undefined} />
  </>;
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
  const [repairingId, setRepairingId] = useState<string | null>(null);
  const freeze = frozenCopy[/[\u4e00-\u9fff]/.test(text.worktrees) ? "zh" : "en"];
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

  const repairItem = async (workspaceId: string) => {
    if (repairingId) return;
    const runRepair = repairWorktreeApi();
    if (!runRepair) { setError(freeze.repairUnavailable); return; }
    setRepairingId(workspaceId);
    setError("");
    try {
      const result = await runRepair(workspaceId);
      if (!result?.ok) {
        setError(result?.error || freeze.repairFailed);
        return;
      }
      setRefresh((value) => value + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : freeze.repairFailed);
    } finally {
      setRepairingId(null);
    }
  };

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
        const itemMeta = item as WorkbenchWorktree & FrozenWorktreeFields;
        const detailMeta = details as (WorkbenchWorktreeStatus & FrozenWorktreeFields) | null;
        const isFrozen = itemMeta.frozen === true || detailMeta?.frozen === true;
        const frozenReason = detailMeta?.frozenReason || itemMeta.frozenReason || freeze.defaultReason;
        return (
          <div className="wb-worktree-item" key={item.workspaceId}>
            <button type="button" className="wb-worktree-row" aria-expanded={expanded}
              onClick={() => { setError(""); setSelected(expanded ? null : item.workspaceId); }}>
              <GitBranch size={15} /><span><strong>{item.title}</strong><code>{item.branch}</code></span>
              {isFrozen ? <span className="wb-badge wb-badge--error" title={frozenReason}><ShieldAlert size={12} aria-hidden="true" />{freeze.badge}</span> : null}
            </button>
            {isFrozen ? <div className="wb-worktree-frozen-bar">
              <p className="wb-worktree-frozen-reason" title={frozenReason}>{frozenReason}</p>
              <button className="wb-btn wb-btn--sm" type="button" disabled={Boolean(repairingId)}
                onClick={() => void repairItem(item.workspaceId)}>
                <Wrench size={14} aria-hidden="true" />{repairingId === item.workspaceId ? freeze.repairing : freeze.repair}
              </button>
            </div> : null}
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
                  <button className="wb-btn" type="button" onClick={() => void window.beichen.showItem(item.cwd)}>
                    <FolderOpen size={14} />{text.showFolder}
                  </button>
                ) : null}
                {canRemove ? (
                  <button className="wb-btn" type="button" onClick={() => setConfirmRemove(true)}>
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
              <button className="wb-btn" type="button" disabled={removing} onClick={() => setConfirmRemove(false)}>{text.cancel}</button>
              <button className="wb-btn" type="button" disabled={removing} onClick={async () => {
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
