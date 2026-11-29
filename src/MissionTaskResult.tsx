import { CheckCircle2, CircleSlash, FileDiff, GitMerge, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import type { MissionBoundCheck, MissionTaskResult } from "./missionTypes";
import type { Locale } from "./types";
import "./missionResult.css";

const copy = {
  en: {
    result: "Task result", noResult: "The worker did not write a summary.", rejected: "The worker's report was not valid and was not kept.",
    checks: "Checks", verified: "Verified", claimed: "Reported, not verified", contradicted: "Does not match what it ran",
    exit: "exit code {code}", files: "Files changed", fileCount: "{n} files changed", fileOne: "1 file changed", noFiles: "No files changed.",
    issues: "Open issues", handoff: "Handoff", truncated: "Only the first changes are listed.",
    passed: "passed", failed: "failed", skipped: "skipped", added: "added", modified: "modified", deleted: "deleted", reverted: "reverted",
    verifiedCount: "{bound} of {total} checks verified",
    ownCheckout: "Own worktree", joined: "Started from {n} merged tasks", joinStopped: "Stopped before the worker started: earlier tasks changed the same files",
    joinConflict: "{path} was changed by {from}", and: " and ",
  },
  zh: {
    result: "子任务结果", noResult: "执行者没有写出总结。", rejected: "执行者的报告无效，未被保留。",
    checks: "检查", verified: "已验证", claimed: "已报告，未验证", contradicted: "与它实际运行的不符",
    exit: "退出码 {code}", files: "改动的文件", fileCount: "改动了 {n} 个文件", fileOne: "改动了 1 个文件", noFiles: "没有改动文件。",
    issues: "未解决的问题", handoff: "交接说明", truncated: "仅列出前面的改动。",
    passed: "通过", failed: "失败", skipped: "跳过", added: "新增", modified: "修改", deleted: "删除", reverted: "已还原",
    verifiedCount: "{total} 项检查中 {bound} 项已验证",
    ownCheckout: "独立工作树", joined: "从 {n} 个子任务的合并结果开始", joinStopped: "未能开始：前面的子任务改动了相同的文件",
    joinConflict: "{path} 同时被 {from} 修改", and: " 和 ",
  },
} satisfies Record<Locale, Record<string, string>>;

const fill = (template: string, values: Record<string, string | number>) => template.replace(/\{(\w+)\}/g, (match, key: string) => key in values ? String(values[key]) : match);

function CheckRow({ check, text }: { check: MissionBoundCheck; text: typeof copy.en }) {
  const evidence = check.evidence === "bound" ? text.verified : check.evidence === "contradicted" ? text.contradicted : text.claimed;
  const Icon = check.state === "passed" ? CheckCircle2 : check.state === "failed" ? XCircle : CircleSlash;
  const Proof = check.evidence === "bound" ? ShieldCheck : ShieldAlert;
  return <li data-state={check.state} data-evidence={check.evidence}>
    <Icon size={13} aria-hidden="true" />
    <span>{check.label}</span>
    <em className="wb-task-result-state">{text[check.state]}</em>
    <span className="wb-task-result-evidence" title={check.toolCallId ? `${evidence} · ${check.toolCallId}` : evidence}>
      <Proof size={12} aria-hidden="true" />{evidence}{check.tool ? ` · ${check.tool}` : ""}
      {check.exitCode !== undefined ? ` · ${fill(text.exit, { code: check.exitCode })}` : ""}
    </span>
  </li>;
}

/**
 * The structured result of a finished Mission or Workflow task: the worker's
 * validated report, its checks bound to host-recorded tool calls, and the files
 * the host measured in the checkout. Claims without evidence are labelled.
 */
export function MissionTaskResultView({ result, state, locale = "en" }: { result?: MissionTaskResult; state: string; locale?: Locale }) {
  const text = copy[locale];
  if (!result || !["completed", "failed"].includes(state)) return null;
  const report = result.report;
  const checks = result.checks ?? [];
  const changes = result.changes;
  const bound = checks.filter((check) => check.evidence === "bound").length;
  // r3-missions: a join of fan-out steps that stopped on conflicting paths.
  if (result.join?.conflicts.length) {
    return <section className="wb-task-result" aria-label={text.result}>
      <p className="wb-task-result-join" role="note"><GitMerge size={13} aria-hidden="true" />{text.joinStopped}</p>
      <ul className="wb-task-result-conflicts">{result.join.conflicts.map((conflict) => <li key={conflict.path}>
        {fill(text.joinConflict, { path: conflict.path, from: conflict.from.join(text.and) })}</li>)}</ul>
    </section>;
  }
  if (!report && !changes) return null;
  return <section className="wb-task-result" aria-label={text.result}>
    {result.checkout ? <p className="wb-task-result-checkout" title={result.checkout.commit}><GitMerge size={13} aria-hidden="true" />
      {result.checkout.joined ? fill(text.joined, { n: result.checkout.joined }) : text.ownCheckout}</p> : null}
    {report ? <p className="wb-task-result-summary">{report.summary}</p>
      : <p className="wb-task-result-missing" role="note">{result.reportRejected ? text.rejected : text.noResult}</p>}
    {checks.length ? <>
      <h4>{text.checks} <small>{fill(text.verifiedCount, { bound, total: checks.length })}</small></h4>
      <ul className="wb-task-result-checks">{checks.map((check, index) => <CheckRow key={index} check={check} text={text} />)}</ul>
    </> : null}
    {changes ? <details className="wb-task-result-files">
      <summary><FileDiff size={13} aria-hidden="true" />{changes.length === 1 ? text.fileOne : changes.length ? fill(text.fileCount, { n: changes.length }) : text.noFiles}</summary>
      {changes.length ? <ul aria-label={text.files}>{changes.map((change) => <li key={change.path} data-status={change.status}>
        <code>{text[change.status]}</code><span title={change.sha256 ? `sha256 ${change.sha256}` : undefined}>{change.path}</span>
      </li>)}</ul> : null}
      {result.changesTruncated ? <p className="wb-empty">{text.truncated}</p> : null}
    </details> : null}
    {report?.openIssues.length ? <>
      <h4>{text.issues}</h4>
      <ul className="wb-task-result-issues">{report.openIssues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
    </> : null}
    {report?.handoff ? <p className="wb-task-result-handoff"><strong>{text.handoff}</strong> {report.handoff}</p> : null}
  </section>;
}
