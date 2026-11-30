import { GitMerge } from "lucide-react";
import type { WorkflowCopy } from "./workbenchWorkflowCopy";
import type { WorkflowIntegration } from "./workbenchWorkflowTypes";

const short = (value?: string) => value ? value.slice(0, 10) : "";

/**
 * The Integrate stage of a succeeded Workflow: every completed Executor
 * checkout combined into one reviewed change on an app-managed checkout, then
 * applied to the project all at once, or not at all.
 */
export function WorkflowIntegrationSection({ copy, integration, available, busy, locale, prepare, apply, discard }: {
  copy: WorkflowCopy;
  integration?: WorkflowIntegration;
  available: boolean;
  busy: boolean;
  locale: "zh" | "en";
  prepare?: () => void;
  apply?: (current: WorkflowIntegration) => void;
  discard?: (current: WorkflowIntegration) => void;
}) {
  const current = integration && integration.state !== "discarded" ? integration : undefined;
  const files = current?.files ?? [];
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  const time = current?.appliedAt ? new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" }).format(current.appliedAt) : "";
  return <section className="wb-workflow-integration" aria-label={copy.integration} data-state={current?.state ?? "none"}>
    <h4><GitMerge size={14} aria-hidden="true" />{copy.integration}</h4>
    {!current ? <>
      <p className="wb-workflow-meta">{integration?.state === "discarded" ? copy.integrationDiscarded + " " : ""}{copy.integrationHelp}</p>
      {available && prepare ? <div className="wb-workflow-actions">
        <button type="button" className="wb-btn wb-btn--primary" disabled={busy} onClick={prepare}>{copy.prepareIntegration}</button>
      </div> : null}
    </> : null}
    {current?.state === "ready" ? <p className="wb-workflow-meta" role="status">
      <strong>{copy.integrationReady}</strong> · {copy.integrationFiles.replace("{n}", String(files.length))}
      {" · "}<span className="wb-diff-add">+{added}</span> <span className="wb-diff-remove">−{removed}</span>
      </p> : null}
    {current?.state === "ready" ? <details className="wb-disclosure">
      <summary>{copy.details}</summary>
      <p className="wb-workflow-meta"><code className="wb-workflow-hash" title={current.base + " → " + current.head}>{short(current.base)} → {short(current.head)}</code></p>
    </details> : null}
    {current?.state === "applied" ? <p className="wb-workflow-meta" role="status">
      <strong>{copy.integrationApplied}</strong>{time ? " · " + time : ""} · {copy.integrationFiles.replace("{n}", String(files.length))}
      {" · "}<span className="wb-diff-add">+{added}</span> <span className="wb-diff-remove">−{removed}</span>
    </p> : null}
    {current?.state === "empty" ? <p className="wb-workflow-meta" role="status">{copy.integrationEmpty}</p> : null}
    {current?.state === "conflicts" ? <div role="alert">
      <p className="wb-error">{copy.integrationConflicts}</p>
      <ul className="wb-workflow-integration-files">{current.conflicts?.map((conflict) => <li key={conflict.path}>
        <code>{conflict.path}</code><small>{copy.integrationFrom.replace("{label}", conflict.from)}</small></li>)}</ul>
    </div> : null}
    {current?.blocked?.length ? <div role="alert">
      <p className="wb-error">{copy.integrationBlocked}</p>
      <ul className="wb-workflow-integration-files">{current.blocked.map((file) => <li key={file}><code>{file}</code></li>)}</ul>
    </div> : null}
    {current && files.length ? <ul className="wb-workflow-integration-files" aria-label={copy.integration}>
      {files.map((file) => <li key={file.path}>
        <code title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}>{file.path}</code>
        <small>{file.binary ? "binary" : <><span className="wb-diff-add">+{file.added}</span> <span className="wb-diff-remove">−{file.removed}</span></>}</small>
      </li>)}
    </ul> : null}
    {current?.sources.length ? <p className="wb-workflow-meta">{copy.integrationSources} · {current.sources.join(" · ")}</p> : null}
    {current && current.state !== "applied" ? <div className="wb-workflow-actions">
      {current.state === "ready" && apply ? <button type="button" className="wb-btn wb-btn--primary" disabled={busy} onClick={() => apply(current)}>{copy.applyIntegration}</button> : null}
      {discard ? <button type="button" className="wb-btn wb-btn--ghost" disabled={busy} onClick={() => discard(current)}>{copy.discardIntegration}</button> : null}
    </div> : null}
  </section>;
}
