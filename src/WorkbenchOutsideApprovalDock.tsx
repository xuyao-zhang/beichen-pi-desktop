import { useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import type { Locale } from "./types";
import type { OutsideApprovalApi, OutsideApprovalView } from "./outsideApprovalTypes";
import { friendlyIssue } from "./projectEnvironmentCopy";
import "./workbenchOutsideApproval.css";

const copy = {
  zh: {
    title: "工作树外文件审批", read: "读取文件", update: "更新文件", once: "允许一次", project: "授权此项目",
    deny: "拒绝", cancel: "停止", grants: "此项目的文件授权", revoke: "撤回", history: "执行记录",
    recovery: "待恢复的更新", recover: "恢复此更新", failed: "文件审批操作未完成。", running: "正在核验并执行…",
    stopping: "正在停止：本次运行的审批已冻结，不会再读取或修改文件。",
    bytes: "字节", expected: "原文件 SHA-256", replacement: "新内容 SHA-256",
    scope: "项目授权只适用于这一个文件及所列操作，可在此撤回。",
    requested: "已申请", approved: "已批准", completed: "已完成", denied: "已拒绝", expired: "已过期", cancelled: "已取消",
    "grant-revoked": "授权已撤回", "recovery-required": "需要恢复", recovered: "已恢复", failedState: "未完成",
    expires: (seconds: number) => `${seconds} 秒后过期`,
    pendingElsewhere: (count: number) => `${count} 项待审批显示在输入框上方。`,
    empty: "此项目还没有工作树外文件授权或记录。",
    once_auth: "单次", project_auth: "项目授权", "saved-project_auth": "已保存的项目授权",
  },
  en: {
    title: "Outside-worktree file approval", read: "Read file", update: "Update file", once: "Allow once", project: "Allow for this project",
    deny: "Deny", cancel: "Stop", grants: "Project file grants", revoke: "Revoke", history: "Execution history",
    recovery: "Updates awaiting recovery", recover: "Recover this update", failed: "File approval action could not finish.", running: "Verifying and applying…",
    stopping: "Stopping: approvals for this run are frozen and no file will be read or changed.",
    bytes: "bytes", expected: "Current SHA-256", replacement: "Replacement SHA-256",
    scope: "Project approval covers this exact file and action. You can revoke it here.",
    requested: "Requested", approved: "Approved", completed: "Completed", denied: "Denied", expired: "Expired", cancelled: "Canceled",
    "grant-revoked": "Grant revoked", "recovery-required": "Recovery required", recovered: "Recovered", failedState: "Not completed",
    expires: (seconds: number) => `Expires in ${seconds}s`,
    pendingElsewhere: (count: number) => `${count} pending ${count === 1 ? "request is" : "requests are"} shown above the composer.`,
    empty: "No outside-Worktree file grants or history for this project yet.",
    once_auth: "Once", project_auth: "Project grant", "saved-project_auth": "Saved project grant",
  },
} as const;

type Copy = (typeof copy)["en"];

function stateLabel(text: Copy, state: string) {
  if (state === "failed") return text.failedState;
  const value = (text as Record<string, unknown>)[state];
  return typeof value === "string" ? value : state;
}

/**
 * Outside-Worktree file approvals for the current native scope.
 *
 * `composer` shows only actionable requests (pending and held recovery) above
 * the composer. `panel` shows saved grants, recovery and history for review
 * and revocation. The default `all` shows everything in one surface.
 */
export function WorkbenchOutsideApprovalDock({ api, locale, scopeKey, placement = "all" }: {
  api: OutsideApprovalApi; locale: Locale; scopeKey: string; placement?: "all" | "composer" | "panel";
}) {
  const text = copy[locale] as Copy;
  const [view, setView] = useState<{ scope: string; value: OutsideApprovalView }>();
  const [busy, setBusy] = useState<string>();
  const [failure, setFailure] = useState<{ scope: string; issue: string }>();
  const [revision, setRevision] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [loadFailure, setLoadFailure] = useState<{ scope: string; issue: string }>();
  const active = useRef(scopeKey);
  const attempts = useRef(0);
  const data = view?.scope === scopeKey ? view.value : undefined;
  // Action failures always surface. A view that cannot load is reported in
  // the review panel; the composer dock stays quiet because the run context
  // header already explains an unavailable scope.
  const error = failure?.scope === scopeKey ? failure.issue :
    placement !== "composer" && loadFailure?.scope === scopeKey ? loadFailure.issue : undefined;
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => { active.current = scopeKey; attempts.current = 0; }, [scopeKey]);
  useEffect(() => api.onChanged(() => { attempts.current = 0; refresh(); }), [api]);
  useEffect(() => {
    let valid = true;
    let retry: number | undefined;
    void api.view().then((value) => {
      if (!valid) return;
      attempts.current = 0;
      setView({ scope: scopeKey, value });
      setLoadFailure(undefined);
    }, (reason) => {
      if (!valid) return;
      // Session switches and backend restarts briefly hold the scope.
      if (attempts.current < 6) {
        retry = window.setTimeout(() => { if (valid) refresh(); }, 150 * 2 ** attempts.current++);
        return;
      }
      setLoadFailure({ scope: scopeKey, issue: String(reason) });
    });
    return () => { valid = false; if (retry !== undefined) window.clearTimeout(retry); };
  }, [api, scopeKey, revision]);
  const pendingCount = data?.pending.filter((item) => item.state === "pending").length ?? 0;
  // A visible countdown keeps the two-minute expiry predictable.
  useEffect(() => {
    if (!pendingCount || placement === "panel") return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pendingCount, placement]);

  async function act(operation: () => Promise<unknown>) {
    setBusy(scopeKey);
    setFailure(undefined);
    try { await operation(); }
    catch (reason) { if (active.current === scopeKey) setFailure({ scope: scopeKey, issue: String(reason) }); }
    finally {
      if (active.current === scopeKey) refresh();
      setBusy((value) => value === scopeKey ? undefined : value);
    }
  }

  const stopping = data?.stopping === true;
  const disabled = busy === scopeKey || stopping;
  const showPending = placement !== "panel";
  const showHistory = placement !== "composer";
  const visible = Boolean(error || (showPending && data?.pending.length) || data?.recovery.length ||
    (showHistory && (data?.grants.length || data?.audit.length)));
  if (!visible) return placement === "panel" && data ? <p className="wb-outside-empty">{text.empty}</p> : null;
  const issue = error ? friendlyIssue(locale, error, text.failed) : undefined;
  return <section aria-label={text.title} className="wb-outside-approval" data-placement={placement}>
    {issue ? <p className="wb-outside-error" role="alert" title={issue.code || undefined}>{issue.message}</p> : null}
    {!showPending && pendingCount ? <p role="status">{text.pendingElsewhere(pendingCount)}</p> : null}
    {showPending && stopping && data?.pending.length ? <p className="wb-outside-stopping" role="status">{text.stopping}</p> : null}
    {showPending ? data?.pending.map((item) => <article key={item.id} aria-label={`${text.title} · ${text[item.action]}`}
      data-action={item.action} data-state={item.state} data-request={item.id}>
      <header><ShieldCheck size={16} aria-hidden="true" /><strong>{text[item.action]}</strong>
        {item.state === "pending" ? <small className="wb-outside-expiry" aria-live="off">
          {text.expires(Math.max(0, Math.ceil((item.expiresAt - now) / 1000)))}</small> : null}
      </header>
      <code>{item.file}</code>
      <small>{item.size} {text.bytes}{item.proposedSize !== undefined ? ` → ${item.proposedSize} ${text.bytes}` : ""}</small>
      {item.proposedSha && item.expectedSha ? <details className="wb-disclosure">
        <summary>SHA-256</summary>
        <dl><dt>{text.expected}</dt><dd><code>{item.expectedSha}</code></dd>
          <dt>{text.replacement}</dt><dd><code>{item.proposedSha}</code></dd></dl>
      </details> : null}
      {item.state === "pending" ? <>
        <small>{text.scope}</small>
        <div className="wb-outside-actions">
          <button className="wb-btn" type="button" disabled={disabled} onClick={() => void act(() => api.decide({ id: item.id, decision: "deny" }))}>{text.deny}</button>
          <button className="wb-btn" type="button" disabled={disabled} onClick={() => void act(() => api.decide({ id: item.id, decision: "once" }))}>{text.once}</button>
          <button className="wb-btn" type="button" disabled={disabled} onClick={() => void act(() => api.decide({ id: item.id, decision: "project" }))}>{text.project}</button>
        </div>
      </> : <div className="wb-outside-actions"><small role="status">{text.running}</small>
        <button className="wb-btn" type="button" onClick={() => void act(() => api.cancel({ id: item.id }))}>{text.cancel}</button></div>}
    </article>) : null}
    {showHistory && data?.grants.length ? <details className="wb-disclosure" open={placement === "panel"}><summary>{text.grants}</summary>
      <ul>{data.grants.map((entry) => <li key={entry.id}>
        <span>{text[entry.action]} <code>{entry.file}</code></span><button className="wb-btn" type="button" disabled={disabled}
          aria-label={`${text.revoke} · ${text[entry.action]} · ${entry.file}`}
          onClick={() => void act(() => api.revoke({ id: entry.id }))}>{text.revoke}</button>
      </li>)}</ul>
    </details> : null}
    {data?.recovery.length ? <details className="wb-disclosure" open><summary>{text.recovery}</summary>
      <ul>{data.recovery.map((entry) => <li key={entry.id}>
        <code>{entry.file}</code><button className="wb-btn" type="button" disabled={disabled || !data.updateAvailable}
          onClick={() => void act(() => api.recover({ id: entry.id }))}>{text.recover}</button>
      </li>)}</ul>
    </details> : null}
    {showHistory && data?.audit.length ? <details className="wb-disclosure"><summary>{text.history}</summary>
      <ul>{data.audit.slice(0, 12).map((entry, index) => <li key={`${entry.id}:${entry.state}:${index}`} title={entry.reason}>
        <span>{text[entry.action]} <code>{entry.file}</code></span>
        <small>{stateLabel(text, entry.state)}{entry.authorization ? ` · ${stateLabel(text, entry.authorization + "_auth")}` : ""}</small>
      </li>)}</ul>
    </details> : null}
  </section>;
}
