import { useEffect, useRef, useState } from "react";
import { Archive, RefreshCw } from "lucide-react";
import type { Locale, WorkbenchSession } from "./types";
import type { WorktreeArchive, WorktreeArchiveApi, WorktreeArchiveView } from "./worktreeArchiveTypes";
import { selectedSnapshot, type SnapshotPlan } from "./workspaceLifecycleTypes";
import "./workbenchRules.css";

const copy = {
  zh: {
    title: "工作树归档", loading: "正在读取当前 Git 项目的归档…", refresh: "刷新", empty: "当前项目暂无工作树归档。", restore: "恢复到新工作树",
    new: "归档当前会话", selected: "选择要保存的未跟踪文件", none: "没有可选的未跟踪文件。", action: "保存归档", cancel: "取消", staged: "暂存",
    unstaged: "未暂存", untracked: "未跟踪", retained: "保留的原始会话", confirm: "从此快照新建工作树和 Pi 会话。",
    automatic: "自动回收", pending: "待核验", held: "使用中", refused: "保留工作树", collecting: "正在回收", collected: "已回收",
    reasons: { foreground: "窗口仍在使用", mission: "计划任务仍在使用", terminal: "终端仍在使用", native: "原生租约仍在使用",
      preview: "仍在预览", integration: "仍在合并审阅", authority: "等待文件操作完成", "checkout-dirty": "有未提交更改", "branch-unmerged": "分支尚未合并" },
  },
  en: {
    title: "Worktree archives", loading: "Reading archives for the Git project…", refresh: "Refresh", empty: "This project has no Worktree archives.", restore: "Restore to new Worktree",
    new: "Archive current session", selected: "Choose untracked files to save", none: "There are no selectable untracked files.", action: "Save archive", cancel: "Cancel", staged: "Staged",
    unstaged: "Unstaged", untracked: "Untracked", retained: "Source session retained", confirm: "Create a managed Worktree and Pi session from this snapshot.",
    automatic: "Automatic collection", pending: "Pending verification", held: "In use", refused: "Worktree retained", collecting: "Collecting", collected: "Collected",
    reasons: { foreground: "Open window", mission: "Mission still using it", terminal: "Terminal still using it", native: "Native lease still held",
      preview: "Preview still active", integration: "Integration still under review", authority: "Waiting for file operations", "checkout-dirty": "Uncommitted changes", "branch-unmerged": "Branch is not merged" },
  },
};

type Copy = typeof copy.en;

function untrackedLabel(text: Copy, count: number) {
  return count ? ` · ${text.untracked} ${count}` : "";
}

export function WorkbenchArchivePanel({ api, sessionId, locale, onSaved, onRestored }: { api: WorktreeArchiveApi; sessionId: string;
  locale: Locale; onSaved: () => void; onRestored: (session: WorkbenchSession) => Promise<void> }) {
  const text = copy[locale];
  const [view, setView] = useState<WorktreeArchiveView>();
  const [revision, setRevision] = useState(0);
  const [plan, setPlan] = useState<SnapshotPlan>();
  const [selected, setSelected] = useState<string[]>([]);
  const [restore, setRestore] = useState<WorktreeArchive>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const mounted = useRef(true);
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = api.onChange(() => setRevision((value) => value + 1));
    return () => { mounted.current = false; unsubscribe(); };
  }, [api]);
  useEffect(() => {
    let open = true;
    void api.list().then((value) => { if (open) setView(value); }, (error) => {
      if (open) setFailure(error instanceof Error ? error.message : String(error));
    });
    return () => { open = false; };
  }, [api, revision]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setFailure("");
    try { await action(); }
    catch (error) { if (mounted.current) setFailure(error instanceof Error ? error.message : String(error)); }
    finally { if (mounted.current) setBusy(false); }
  }

  return (
    <section className="wb-rules-panel" aria-label={text.title}>
      <header className="wb-rule-header">
        <div className="wb-rule-tabs"><Archive size={14} />{text.title}</div>
        <button className="wb-icon-btn" type="button" aria-label={text.refresh} title={text.refresh} disabled={busy} onClick={() => { setFailure(""); refresh(); }}><RefreshCw size={14} /></button>
      </header>
      {failure ? <p className="wb-rule-error" role="alert">{failure}</p> : null}
      <div className="wb-rule-content">
        {!plan ? <button className="wb-btn" type="button" disabled={busy} onClick={() => void run(async () => {
          const value = await api.plan({ sessionId });
          if (mounted.current) { setSelected([]); setPlan(value); }
        })}>{text.new}</button> : <div className="wb-rule-confirm">
          <div className="wb-rule-chips"><span>{text.staged} {plan.stagedPaths.length}</span><span>{text.unstaged} {plan.unstagedPaths.length}</span></div>
          <span>{text.selected}</span>
          {plan.untrackedPaths.length ? <ul className="wb-rule-list">{plan.untrackedPaths.map((file) => <li key={file}>
            <label className="wb-rule-checkbox"><input type="checkbox" checked={selected.includes(file)} disabled={busy}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                setSelected((value) => checked ? [...value, file] : value.filter((entry) => entry !== file));
              }} />
              <code>{file}</code></label>
          </li>)}</ul> : <small>{text.none}</small>}
          <div className="wb-rule-actions"><button className="wb-btn" type="button" disabled={busy} onClick={() => void run(async () => {
            await api.save({ sessionId, snapshot: selectedSnapshot(plan, selected) });
            if (mounted.current) { setPlan(undefined); onSaved(); refresh(); }
          })}>{text.action}</button><button className="wb-btn" type="button" disabled={busy} onClick={() => setPlan(undefined)}>{text.cancel}</button></div>
        </div>}
        {!view && !failure ? <p role="status">{text.loading}</p> : null}
        {view && !view.archives.length ? <p>{text.empty}</p> : null}
        {view?.archives.map((archive) => <details key={archive.archiveId} className="wb-rule-entry">
          <summary><code title={archive.title}>{archive.title}</code>
            <span title={archive.head}>{archive.head.slice(0, 8)}</span>
            <span>{new Date(archive.createdAt).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US")}</span>
          </summary>
          <div className="wb-rule-detail">
            <div className="wb-rule-chips"><code title={archive.checksum}>{archive.checksum.slice(0, 14)}</code>
              {archive.relativeCwd ? <code>{archive.relativeCwd}</code> : null}</div>
            <small>{text.staged} {archive.snapshot.stagedPaths.length} · {text.unstaged} {archive.snapshot.unstagedPaths.length}
              {untrackedLabel(text, archive.snapshot.untrackedPaths.length)}</small>
            {archive.sessionId ? <small>{text.retained}</small> : null}
            {restore?.archiveId === archive.archiveId ? <>
              <p>{text.confirm}</p><div className="wb-rule-actions">
                <button className="wb-btn" type="button" disabled={busy} onClick={() => void run(async () => {
                  const value = await api.restore({ archiveId: archive.archiveId });
                  if (mounted.current) { setRestore(undefined); onSaved(); await onRestored(value.session); }
                })}>{text.restore}</button><button className="wb-btn" type="button" disabled={busy} onClick={() => setRestore(undefined)}>{text.cancel}</button>
              </div>
            </> : <button className="wb-btn" type="button" disabled={busy} onClick={() => setRestore(archive)}>{text.restore}</button>}
          </div>
        </details>)}
        {view?.collection.length ? <details className="wb-disclosure wb-rule-section">
          <summary>{text.automatic} · {view.collection.length}</summary>
          <ul className="wb-rule-list">{view.collection.map((entry) => <li key={entry.collectionId}>
            <code title={entry.workspaceId}>{entry.head?.slice(0, 8) ?? entry.workspaceId.slice(0, 8)}</code><span>{text[entry.state]}</span>
            {entry.reason ? <small>{text.reasons[entry.reason as keyof Copy["reasons"]] ?? entry.reason}</small> : null}
          </li>)}</ul>
        </details> : null}
      </div>
    </section>
  );
}
