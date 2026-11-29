import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowDownToLine, ArrowLeft, GitBranch, GitMerge, Plus } from "lucide-react";
import type { Locale } from "./types";
import {
  checkoutActions, isPendingIntegration, selectedSnapshot,
  type IntegrationStrategy, type LifecycleCheckout, type LifecycleCheckoutStatus,
  type LifecycleCreateResult, type LocalPreview, type SnapshotPlan,
  type WorkspaceLifecycleApi, type WorktreeIntegration,
} from "./workspaceLifecycleTypes";
import "./workspaceLifecycle.css";

const labels = {
  en: {
    worktrees: "Worktrees", choose: "Select a worktree", create: "New worktree", title: "Title",
    loading: "Reading Git status…", refresh: "Refresh", cancel: "Cancel", dirty: "Uncommitted changes",
    clean: "Clean", merged: "Merged", locked: "In use or locked",
    preview: "Preview locally", previewConfirm: "Check out task code", return: "Return to original", returnConfirm: "Restore original checkout",
    startNote: "The task commit will temporarily open in the original Git checkout. Its branch and saved changes can be restored.",
    returnNote: "Return to the original branch. Save any edits made during the preview in a new Worktree.",
    snapshot: "Include staged and unstaged changes", savePreview: "Save edits made during preview",
    untracked: "Choose untracked files to include", staged: "Staged", unstaged: "Unstaged",
    backup: "Original changes saved", recovery: "Recovered preview edits", showRecovery: "Open recovery Worktree",
    integrate: "Integrate changes", prepare: "Prepare integration", strategy: "Merge method", squash: "Squash", rebase: "Rebase",
    commitMessage: "Squash commit message", receipt: "Integration", target: "Target branch", result: "Reviewed result",
    preparing: "Preparing", conflicts: "Conflicts", ready: "Ready to apply", applied: "Applied", abandoned: "Closed",
    review: "Open review", chooseTarget: "Use target", chooseTask: "Use task", removeTarget: "Delete as in target", removeTask: "Delete as in task",
    stage: "Stage edited file", resume: "Continue integration", apply: "Apply to target", applyNote: "Apply the reviewed commits to the original target branch.",
    close: "Close integration", collect: "Collect clean Worktree", collectNote: "Remove the clean, merged checkout and its task branch. The merged history is kept.",
    changed: "Git checkout changed", original: "Original", detached: "Detached",
  },
  zh: {
    worktrees: "工作树", choose: "选择工作树", create: "新建工作树", title: "标题",
    loading: "正在读取 Git 状态…", refresh: "刷新", cancel: "取消", dirty: "有未提交改动",
    clean: "干净", merged: "已合并", locked: "使用中或已锁定",
    preview: "本地检出预览", previewConfirm: "检出任务代码", return: "返回原工作区", returnConfirm: "恢复原工作区",
    startNote: "任务提交会临时检出到原 Git 工作区，可恢复原分支及已保存的改动。",
    returnNote: "返回原分支。预览期间的新改动可保存到新工作树。",
    snapshot: "包含暂存和未暂存的改动", savePreview: "保存预览期间的改动",
    untracked: "选择要纳入的未跟踪文件", staged: "已暂存", unstaged: "未暂存",
    backup: "原工作区改动已保存", recovery: "已保存的预览改动", showRecovery: "打开恢复工作树",
    integrate: "合并改动", prepare: "准备合并", strategy: "合并方式", squash: "压缩合并", rebase: "变基",
    commitMessage: "压缩合并提交说明", receipt: "合并记录", target: "目标分支", result: "已审阅结果",
    preparing: "准备中", conflicts: "有冲突", ready: "待应用", applied: "已应用", abandoned: "已关闭",
    review: "打开审阅", chooseTarget: "采用目标版本", chooseTask: "采用任务版本", removeTarget: "按目标版本删除", removeTask: "按任务版本删除",
    stage: "暂存手动编辑", resume: "继续合并", apply: "应用到目标分支", applyNote: "将已审阅的提交应用到原工作区的目标分支。",
    close: "关闭合并记录", collect: "回收干净的工作树", collectNote: "回收干净且已合并的工作树与任务分支，保留已合入的历史。",
    changed: "Git 工作区已变化", original: "原位置", detached: "分离 HEAD",
  },
};

type Copy = typeof labels.en;
type Confirmation = { scope: string } & ({ kind: "create" | "preview" | "return"; plan: SnapshotPlan | null } |
  { kind: "merge" | "collect" } | { kind: "apply"; mergeId: string });

export function WorkspaceSnapshotChoice({ plan, enabled, chosen, locale, label, disabled, onEnabled, onChosen }: {
  plan: SnapshotPlan;
  enabled: boolean;
  chosen: string[];
  locale: Locale;
  label?: string;
  disabled?: boolean;
  onEnabled: (enabled: boolean) => void;
  onChosen: (chosen: string[]) => void;
}) {
  const text = labels[locale];
  const selected = new Set(chosen);
  return (
    <fieldset className="wb-lifecycle-selection" disabled={disabled}>
      <label className="wb-lifecycle-check">
        <input type="checkbox" checked={enabled} onChange={(event) => onEnabled(event.currentTarget.checked)} />
        {label ?? text.snapshot}
      </label>
      {enabled ? <>
        {plan.stagedPaths.length || plan.unstagedPaths.length ? (
          <p>{text.staged} {plan.stagedPaths.length} · {text.unstaged} {plan.unstagedPaths.length}</p>
        ) : null}
        {plan.untrackedPaths.length ? (
          <div className="wb-lifecycle-files" role="group" aria-label={text.untracked}>
            {plan.untrackedPaths.map((name) => (
              <label key={name} className="wb-lifecycle-check" title={name}>
                <input type="checkbox" checked={selected.has(name)}
                  onChange={(event) => onChosen(event.currentTarget.checked ? [...chosen, name] : chosen.filter((item) => item !== name))} />
                <code>{name}</code>
              </label>
            ))}
          </div>
        ) : null}
      </> : null}
    </fieldset>
  );
}

function revision(value: string) {
  return <code title={value}>{value.slice(0, 10)}</code>;
}

function IntegrationActions({ value, text, disabled, pending, review, resolve, continued, apply, close }: {
  value: WorktreeIntegration;
  text: Copy;
  disabled: boolean;
  pending: boolean;
  review?: (value: WorktreeIntegration, file?: string) => void;
  resolve: (file: string, choice: "target" | "task" | "working") => void;
  continued: () => void;
  apply: () => void;
  close: () => void;
}) {
  return <section className="wb-lifecycle-receipt" aria-label={text.receipt} aria-busy={pending}>
    <div className="wb-lifecycle-state">
      <strong>{text[value.strategy]}</strong>
      <span data-phase={value.phase}>{text[value.phase]}</span>
    </div>
    <dl>
      <dt>{text.target}</dt><dd>{value.targetRef.replace(/^refs\/heads\//, "")} · {revision(value.targetHead)}</dd>
      {value.resultHead ? <><dt>{text.result}</dt><dd>{revision(value.resultHead)}</dd></> : null}
    </dl>
    {value.conflicts.length ? <ul className="wb-lifecycle-conflicts">
      {value.conflicts.map((conflict) => (
        <li key={conflict.path}>
          {review ? <button type="button" className="wb-lifecycle-path" title={conflict.path}
            onClick={() => review(value, conflict.path)}><code>{conflict.path}</code></button> : <code>{conflict.path}</code>}
          <div className="wb-lifecycle-actions">
            <button className="wb-btn" type="button" disabled={disabled} onClick={() => resolve(conflict.path, "target")}>
              {conflict.target ? text.chooseTarget : text.removeTarget}
            </button>
            <button className="wb-btn" type="button" disabled={disabled} onClick={() => resolve(conflict.path, "task")}>
              {conflict.task ? text.chooseTask : text.removeTask}
            </button>
            <button className="wb-btn" type="button" disabled={disabled} onClick={() => resolve(conflict.path, "working")}>{text.stage}</button>
          </div>
        </li>
      ))}
    </ul> : null}
    <div className="wb-lifecycle-actions">
      {review && isPendingIntegration(value) ? <button className="wb-btn" type="button" onClick={() => review(value)}>{text.review}</button> : null}
      {value.phase === "conflicts" && !value.conflicts.length ? <button className="wb-btn" type="button" disabled={disabled} onClick={continued}>{text.resume}</button> : null}
      {value.phase === "ready" ? <button className="wb-btn" type="button" disabled={disabled} onClick={apply}>{text.apply}</button> : null}
      {value.phase === "preparing" || value.phase === "ready" || value.phase === "applied" ?
        <button className="wb-btn" type="button" disabled={disabled} onClick={close}>{text.close}</button> : null}
    </div>
  </section>;
}

type LifecycleProps = {
  api: WorkspaceLifecycleApi;
  projectKey: string;
  locale: Locale;
  worktrees: LifecycleCheckout[];
  busy?: boolean;
  onCreated?: (result: LifecycleCreateResult) => void | Promise<void>;
  onChanged?: () => void | Promise<void>;
  onReview?: (receipt: WorktreeIntegration, file?: string) => void;
  onOpenRecovery?: (workspaceId: string) => void;
  /** Keyboard entry from the command center: select this Worktree and open its checkout confirmation. */
  checkoutRequest?: { workspaceId: string; nonce: number };
};

export function WorkspaceLifecyclePanel({ api, projectKey, locale, worktrees, busy = false, onCreated, onChanged, onReview, onOpenRecovery, checkoutRequest }: LifecycleProps) {
  const text = labels[locale];
  const [selection, setSelection] = useState("");
  const selected = worktrees.some((item) => item.workspaceId === selection) ? selection : worktrees[0]?.workspaceId ?? "";
  const scopeKey = JSON.stringify([projectKey, selected]);
  const currentScope = useRef(scopeKey);
  currentScope.current = scopeKey;
  const currentProject = useRef(projectKey);
  currentProject.current = projectKey;
  const apiRef = useRef(api);
  apiRef.current = api;
  const [data, setData] = useState<{
    scope: string; status: LifecycleCheckoutStatus; preview: LocalPreview | null; integrations: WorktreeIntegration[];
  } | null>(null);
  const [confirmation, setConfirm] = useState<Confirmation | null>(null);
  const [integrationChoice, setIntegrationChoice] = useState("");
  const [include, setInclude] = useState(false);
  const [files, setFiles] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [strategy, setStrategy] = useState<IntegrationStrategy>("squash");
  const [message, setMessage] = useState("");
  const [recovery, setRecovery] = useState("");
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const requestCounter = useRef(0);
  const operating = useRef(false);
  const active = data?.scope === scopeKey ? data : null;
  const confirm = confirmation && confirmation.scope === (confirmation.kind === "create" ? projectKey : scopeKey) ? confirmation : null;
  const preview = active?.preview ?? null;
  const integrations = active?.integrations ?? [];
  const integration = integrations.find(({ mergeId }) => mergeId === integrationChoice) ??
    integrations.find(isPendingIntegration) ?? integrations[0];
  const actions = checkoutActions(active?.status ?? null, preview, integrations);
  const disabled = busy || pending;
  const panel = useRef<HTMLElement>(null);
  const handledRequest = useRef(0);
  const focusConfirm = useRef(false);

  const refresh = useCallback(async () => {
    if (!selected) return;
    const sequence = ++requestCounter.current;
    setLoading(true);
    try {
      const client = apiRef.current;
      const [status, previews, receipts] = await Promise.all([
        client.worktreeStatus(selected), client.previewList({ workspaceId: selected }), client.mergeList({ workspaceId: selected }),
      ]);
      const expanded = await Promise.all(receipts.map((receipt) =>
        receipt.phase === "conflicts" || receipt.phase === "preparing" ? client.mergeStatus({ mergeId: receipt.mergeId }) : receipt));
      if (currentScope.current === scopeKey && sequence === requestCounter.current) {
        setData({ scope: scopeKey, status, preview: previews[0] ?? null, integrations: expanded });
      }
    } catch (failure) {
      if (currentScope.current === scopeKey && sequence === requestCounter.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (currentScope.current === scopeKey && sequence === requestCounter.current) setLoading(false);
    }
  }, [scopeKey, selected]);

  useEffect(() => {
    setConfirm((current) => current?.kind === "create" && current.scope === projectKey ? current : null);
    setRecovery("");
    setError("");
    setLoading(false);
    void refresh();
    return () => { requestCounter.current++; };
  }, [projectKey, refresh]);

  const perform = async (operation: () => Promise<void>, changed = false) => {
    if (busy || operating.current) return;
    operating.current = true;
    setPending(true);
    setError("");
    try {
      await operation();
      if (changed && currentScope.current === scopeKey) {
        setConfirm(null);
        await onChanged?.();
        if (currentScope.current === scopeKey) await refresh();
      }
    } catch (failure) {
      if (currentScope.current === scopeKey) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      operating.current = false;
      setPending(false);
    }
  };

  const showSnapshot = (kind: "create" | "preview" | "return") => void perform(async () => {
    const current = () => kind === "create" ? currentProject.current === projectKey : currentScope.current === scopeKey;
    const plan = await api.snapshotPreview(kind === "preview" ? { workspaceId: selected } :
      kind === "return" ? { previewId: preview?.previewId } : undefined).catch((failure: unknown) => {
        if (current()) setError(failure instanceof Error ? failure.message : String(failure));
        return null;
      });
    if (!current()) return;
    setTitle("");
    setFiles([]);
    setInclude(kind === "preview" && Boolean(plan?.stagedPaths.length || plan?.unstagedPaths.length));
    setConfirm({ scope: kind === "create" ? projectKey : scopeKey, kind, plan });
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!confirm) return;
    void perform(async () => {
      const snapshot = "plan" in confirm && confirm.plan && include ? selectedSnapshot(confirm.plan, files) : undefined;
      if (confirm.kind === "create") {
        const created = await api.create({ ...(title.trim() ? { title: title.trim() } : {}),
          ...(snapshot ? { snapshot } : {}) });
        if (currentProject.current === projectKey) {
          setConfirm(null);
          await onCreated?.(created);
        }
      } else if (confirm.kind === "preview") {
        await api.previewBegin({ workspaceId: selected, ...(snapshot ? { snapshot } : {}) });
      } else if (confirm.kind === "return" && preview) {
        const returned = await api.previewReturn({ previewId: preview.previewId,
          ...(snapshot ? { savePreviewEdits: snapshot } : {}) });
        if (currentScope.current === scopeKey && returned.recoveryWorkspaceId) setRecovery(returned.recoveryWorkspaceId);
      } else if (confirm.kind === "merge") {
        const prepared = await api.mergePrepare({ workspaceId: selected, strategy, ...(strategy === "squash" && message.trim() ? { message: message.trim() } : {}) });
        if (currentScope.current === scopeKey) setIntegrationChoice(prepared.mergeId);
      } else if (confirm.kind === "apply") {
        await api.mergeApply({ mergeId: confirm.mergeId });
      } else if (confirm.kind === "collect") {
        await api.collect({ workspaceId: selected });
      }
    }, true);
  };

  // Command center checkout: select the requested Worktree, wait for its own status, then open the same confirmation a click would.
  useEffect(() => {
    if (!checkoutRequest || handledRequest.current === checkoutRequest.nonce) return;
    if (!worktrees.some((item) => item.workspaceId === checkoutRequest.workspaceId)) return;
    if (selected !== checkoutRequest.workspaceId) { setSelection(checkoutRequest.workspaceId); return; }
    if (!active || loading) return;
    handledRequest.current = checkoutRequest.nonce;
    if (actions.preview && !disabled) {
      focusConfirm.current = true;
      showSnapshot("preview");
    } else {
      panel.current?.querySelector<HTMLElement>("select, button:not(:disabled)")?.focus();
    }
  });
  useEffect(() => {
    if (!focusConfirm.current || confirm?.kind !== "preview") return;
    focusConfirm.current = false;
    panel.current?.querySelector<HTMLButtonElement>(".wb-lifecycle-confirm")?.focus();
  }, [confirm?.kind]);

  const confirmationLabel = confirm ? ({
    create: text.create, preview: text.previewConfirm, return: text.returnConfirm,
    merge: text.prepare, apply: text.apply, collect: text.collect,
  })[confirm.kind] : undefined;
  return <section ref={panel} className="wb-lifecycle" aria-label={text.worktrees} aria-busy={loading || pending}>
    <div className="wb-lifecycle-actions">
      <button className="wb-btn" type="button" disabled={disabled} onClick={() => showSnapshot("create")}><Plus size={14} />{text.create}</button>
      {selected ? <button className="wb-btn" type="button" disabled={disabled || loading} onClick={() => void refresh()}>{text.refresh}</button> : null}
    </div>
    {worktrees.length ? <select value={selected} disabled={disabled} aria-label={text.choose} onChange={(event) => setSelection(event.currentTarget.value)}>
      {worktrees.map((item) => <option key={item.workspaceId} value={item.workspaceId}>{item.title}</option>)}
    </select> : null}
    {loading && !active ? <p role="status">{text.loading}</p> : null}
    {active ? <>
      <div className="wb-lifecycle-state">
        <code title={active.status.branch}><GitBranch size={13} />{active.status.branch}</code>
        <span>{active.status.locked ? text.locked : active.status.merged ? text.merged : active.status.clean ? text.clean : text.dirty}</span>
      </div>
      {preview ? <section className="wb-lifecycle-receipt" aria-label={text.preview}>
        <div className="wb-lifecycle-state"><strong>{text.preview}</strong>{revision(preview.previewHead)}</div>
        <p>{text.original} {preview.originalRef?.replace(/^refs\/heads\//, "") || text.detached} · {revision(preview.originalHead)}</p>
        {preview.hasDirtyBackup ? <p>{text.backup}</p> : null}
        {preview.position === "changed" ? <p role="status">{text.changed}</p> : null}
        <div className="wb-lifecycle-actions">
          <button className="wb-btn" type="button" disabled={disabled || preview.position === "changed"} onClick={() => showSnapshot("return")}>
            <ArrowLeft size={14} />{text.return}
          </button>
        </div>
      </section> : null}
      <div className="wb-lifecycle-actions">
        {actions.preview ? <button className="wb-btn" type="button" disabled={disabled} onClick={() => showSnapshot("preview")}><ArrowDownToLine size={14} />{text.preview}</button> : null}
        {actions.merge ? <button className="wb-btn" type="button" disabled={disabled} onClick={() => { setStrategy("squash"); setMessage(""); setConfirm({ scope: scopeKey, kind: "merge" }); }}>
          <GitMerge size={14} />{text.integrate}
        </button> : null}
        {actions.collect ? <button className="wb-btn" type="button" disabled={disabled} onClick={() => setConfirm({ scope: scopeKey, kind: "collect" })}>{text.collect}</button> : null}
      </div>
      {integrations.length > 1 && integration ? <select aria-label={text.receipt} value={integration.mergeId} disabled={disabled || confirm?.kind === "apply"}
        onChange={(event) => setIntegrationChoice(event.currentTarget.value)}>
        {integrations.map((item) => <option key={item.mergeId} value={item.mergeId}>{text[item.strategy]} · {text[item.phase]}</option>)}
      </select> : null}
      {integration ? <IntegrationActions value={integration} text={text} disabled={disabled} pending={loading} review={onReview}
        resolve={(file, choice) => void perform(async () => { await api.mergeResolve({ mergeId: integration.mergeId, path: file, choice }); }, true)}
        continued={() => void perform(async () => { await api.mergeContinue({ mergeId: integration.mergeId }); }, true)}
        apply={() => setConfirm({ scope: scopeKey, kind: "apply", mergeId: integration.mergeId })}
        close={() => void perform(async () => { await api.mergeClose({ mergeId: integration.mergeId }); }, true)} /> : null}
    </> : null}
    {recovery ? <div className="wb-lifecycle-receipt" role="status">
      <p>{text.recovery}</p>
      {onOpenRecovery ? <button className="wb-btn" type="button" onClick={() => onOpenRecovery(recovery)}>{text.showRecovery}</button> : <code>{recovery}</code>}
    </div> : null}
    {confirm ? <form className="wb-lifecycle-receipt wb-lifecycle-form" onSubmit={submit} aria-label={confirmationLabel}>
      {confirm.kind === "create" ? <label>{text.title}<input value={title} maxLength={120} onChange={(event) => setTitle(event.currentTarget.value)} /></label> : null}
      {confirm.kind === "preview" ? <p>{text.startNote}</p> : null}
      {confirm.kind === "return" ? <p>{text.returnNote}</p> : null}
      {confirm.kind === "apply" ? <p>{text.applyNote}</p> : null}
      {confirm.kind === "collect" ? <p>{text.collectNote}</p> : null}
      {"plan" in confirm && confirm.plan ? <WorkspaceSnapshotChoice plan={confirm.plan} enabled={include} chosen={files} locale={locale}
        label={confirm.kind === "return" ? text.savePreview : undefined} disabled={disabled} onEnabled={setInclude} onChosen={setFiles} /> : null}
      {confirm.kind === "merge" ? <>
        <label>{text.strategy}<select value={strategy} onChange={(event) => setStrategy(event.currentTarget.value as IntegrationStrategy)}>
          <option value="squash">{text.squash}</option><option value="rebase">{text.rebase}</option>
        </select></label>
        {strategy === "squash" ? <label>{text.commitMessage}<textarea rows={2} maxLength={4096} value={message} onChange={(event) => setMessage(event.currentTarget.value)} /></label> : null}
      </> : null}
      <div className="wb-lifecycle-actions">
        <button className="wb-btn" type="button" disabled={pending} onClick={() => setConfirm(null)}>{text.cancel}</button>
        <button type="submit" className="wb-btn wb-btn--primary wb-lifecycle-confirm" disabled={disabled}>{confirmationLabel}</button>
      </div>
    </form> : null}
    {error ? <p role="alert" className="wb-lifecycle-error">{error}</p> : null}
  </section>;
}
