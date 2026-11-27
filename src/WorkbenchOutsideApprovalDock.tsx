import { useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import type { Locale } from "./types";
import type { OutsideApprovalApi, OutsideApprovalView } from "./outsideApprovalTypes";
import "./workbenchOutsideApproval.css";

const copy = {
  zh: {
    title: "工作树外文件审批", read: "读取文件", update: "更新文件", once: "允许一次", project: "授权此项目",
    deny: "拒绝", cancel: "停止", grants: "此项目的文件授权", revoke: "撤回", history: "执行记录",
    recovery: "待恢复的更新", recover: "恢复此更新", failed: "文件审批操作未完成。", running: "正在核验并执行…",
    bytes: "字节", expected: "原文件 SHA-256", replacement: "新内容 SHA-256",
    scope: "项目授权只适用于这一个文件及所列操作，可在此撤回。",
    requested: "已申请", approved: "已批准", completed: "已完成", denied: "已拒绝", expired: "已过期", cancelled: "已取消",
    "grant-revoked": "授权已撤回", "recovery-required": "需要恢复", recovered: "已恢复",
  },
  en: {
    title: "Outside-worktree file approval", read: "Read file", update: "Update file", once: "Allow once", project: "Allow for this project",
    deny: "Deny", cancel: "Stop", grants: "Project file grants", revoke: "Revoke", history: "Execution history",
    recovery: "Updates awaiting recovery", recover: "Recover this update", failed: "File approval action could not finish.", running: "Verifying and applying…",
    bytes: "bytes", expected: "Current SHA-256", replacement: "Replacement SHA-256",
    scope: "Project approval covers this exact file and action. You can revoke it here.",
    requested: "Requested", approved: "Approved", completed: "Completed", denied: "Denied", expired: "Expired", cancelled: "Cancelled",
    "grant-revoked": "Grant revoked", "recovery-required": "Recovery required", recovered: "Recovered",
  },
} as const;

export function WorkbenchOutsideApprovalDock({ api, locale, scopeKey }: { api: OutsideApprovalApi; locale: Locale; scopeKey: string }) {
  const text = copy[locale];
  const [view, setView] = useState<{ scope: string; value: OutsideApprovalView }>();
  const [busy, setBusy] = useState<string>();
  const [failure, setFailure] = useState<{ scope: string; issue: string }>();
  const [revision, setRevision] = useState(0);
  const active = useRef(scopeKey);
  const data = view?.scope === scopeKey ? view.value : undefined;
  const error = failure?.scope === scopeKey ? failure.issue : undefined;
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => { active.current = scopeKey; }, [scopeKey]);
  useEffect(() => api.onChanged(refresh), [api]);
  useEffect(() => {
    let valid = true;
    void api.view().then((value) => { if (valid) setView({ scope: scopeKey, value }); },
      (reason) => { if (valid) setFailure({ scope: scopeKey, issue: String(reason) }); });
    return () => { valid = false; };
  }, [api, scopeKey, revision]);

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

  const disabled = busy === scopeKey;
  if (!error && !data?.pending.length && !data?.grants.length && !data?.recovery.length && !data?.audit.length) return null;
  return <section aria-label={text.title} className="wb-outside-approval">
    {error ? <p className="wb-outside-error" role="alert" title={error}>{text.failed}</p> : null}
    {data?.pending.map((item) => <article key={item.id} aria-label={text[item.action]}>
      <header><ShieldCheck size={16} aria-hidden="true" /><strong>{text[item.action]}</strong></header>
      <code>{item.file}</code>
      <small>{item.size} {text.bytes}{item.proposedSize !== undefined ? ` → ${item.proposedSize} ${text.bytes}` : ""}</small>
      {item.proposedSha && item.expectedSha ? <details>
        <summary>SHA-256</summary>
        <dl><dt>{text.expected}</dt><dd><code>{item.expectedSha}</code></dd>
          <dt>{text.replacement}</dt><dd><code>{item.proposedSha}</code></dd></dl>
      </details> : null}
      {item.state === "pending" ? <>
        <small>{text.scope}</small>
        <div className="wb-outside-actions">
          <button type="button" disabled={disabled} onClick={() => void act(() => api.decide({ id: item.id, decision: "deny" }))}>{text.deny}</button>
          <button type="button" disabled={disabled} onClick={() => void act(() => api.decide({ id: item.id, decision: "once" }))}>{text.once}</button>
          <button type="button" disabled={disabled} onClick={() => void act(() => api.decide({ id: item.id, decision: "project" }))}>{text.project}</button>
        </div>
      </> : <div className="wb-outside-actions"><small role="status">{text.running}</small>
        <button type="button" onClick={() => void act(() => api.cancel({ id: item.id }))}>{text.cancel}</button></div>}
    </article>)}
    {data?.grants.length ? <details><summary>{text.grants}</summary>
      <ul>{data.grants.map((entry) => <li key={entry.id}>
        <span>{text[entry.action]} <code>{entry.file}</code></span><button type="button" disabled={disabled}
          onClick={() => void act(() => api.revoke({ id: entry.id }))}>{text.revoke}</button>
      </li>)}</ul>
    </details> : null}
    {data?.recovery.length ? <details><summary>{text.recovery}</summary>
      <ul>{data.recovery.map((entry) => <li key={entry.id}>
        <code>{entry.file}</code><button type="button" disabled={disabled || !data.updateAvailable}
          onClick={() => void act(() => api.recover({ id: entry.id }))}>{text.recover}</button>
      </li>)}</ul>
    </details> : null}
    {data?.audit.length ? <details><summary>{text.history}</summary>
      <ul>{data.audit.slice(0, 12).map((entry, index) => <li key={`${entry.id}:${entry.state}:${index}`} title={entry.reason}>
        <span>{text[entry.action]} <code>{entry.file}</code></span>
        <small>{text[entry.state as keyof typeof text] ?? entry.state}</small>
      </li>)}</ul>
    </details> : null}
  </section>;
}
