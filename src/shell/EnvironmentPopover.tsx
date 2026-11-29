import { useEffect, useRef } from "react";
import { friendlyIssue, permissionModeLabel } from "../projectEnvironmentCopy";
import { projectEnvironmentText } from "../projectEnvironmentDictionary.ts";
import { projectTrustChipCopy } from "../projectTrustChipCopy";
import type { WorkbenchRunContext } from "../runContextTypes";
import type { Locale } from "../types";

const COPY = {
  zh: {
    title: "运行环境", switchWorkspace: "切换项目…", worktree: "在工作树中新建会话…", project: "项目与环境详情", agent: "代理设置",
    notVerified: "未核验", noWorktree: "未使用工作树——改动直接写入项目",
  },
  en: {
    title: "Environment", switchWorkspace: "Switch project…", worktree: "New session in a worktree…", project: "Project and environment details", agent: "Agent settings",
    notVerified: "not verified", noWorktree: "Not in a worktree — changes go straight to the project",
  },
};

/** The label / value rows of the run context: an 88 px label column and a value column that wraps. */
function EnvironmentRows({ context, locale, onWorktree }: { context: WorkbenchRunContext; locale: Locale; onWorktree?: () => void }) {
  const text = projectEnvironmentText(locale);
  const copy = COPY[locale];
  const env = context.environment;
  const internet = context.network.policy === "internet-client";
  const rows: Array<{ id: string; label: string; value: string; tone?: "wait"; action?: boolean }> = [
    { id: "environment", label: text.environment, tone: env.verified ? undefined : "wait",
      value: `${text[env.kind] ?? env.kind}${env.backend === "windows-appcontainer" ? " · AppContainer" : ""}${env.verified ? "" : ` · ${copy.notVerified}`}` },
    { id: "project", label: text.project,
      value: context.project.references ? `${context.project.title} ${text.references(context.project.references)}` : context.project.title },
    context.worktree
      ? { id: "worktree", label: text.worktree, value: context.worktree.branch || context.worktree.id.slice(0, 8) }
      : { id: "worktree", label: text.worktree, value: copy.noWorktree, action: Boolean(onWorktree) },
    { id: "permission", label: text.permission, value: permissionModeLabel(locale, context.permission.mode) },
    { id: "network", label: text.network, value: internet ? text.internetClient : text.blocked, tone: internet ? "wait" : undefined },
    ...(context.role ? [{ id: "role", label: text.role, value: text[context.role.id] }] : []),
    ...(context.trust && context.trust.state !== "none"
      ? [{ id: "trust", label: projectTrustChipCopy[locale].chip, value: projectTrustChipCopy[locale].states[context.trust.state] }] : []),
  ];
  return <dl className="shell-environment-rows" aria-label={text.runContext}>
    {rows.map((row) => <div key={row.id} data-row={row.id} data-tone={row.tone}>
      <dt>{row.label}</dt>
      <dd>{row.value}{row.action ? <button type="button" className="shell-environment-link" onClick={onWorktree}>{copy.worktree}</button> : null}</dd>
    </div>)}
  </dl>;
}

/**
 * The title-bar environment popover (spec 4.1): the run context as label / value rows, with links to switch
 * project, start a worktree session, open the project panel and Agent settings. Esc or a click outside closes
 * it and returns focus to the breadcrumb.
 */
export function EnvironmentPopover({ locale, warning, context, failure, onRetry, onClose, onSwitchWorkspace, onWorktree, onProject, onAgentSettings }: {
  locale: Locale;
  /** Kept for callers that still pass the folder; the path is in the breadcrumb tooltip. */
  path?: string;
  warning?: string;
  context?: WorkbenchRunContext;
  failure?: unknown;
  onRetry: () => void;
  onClose: (refocus: boolean) => void;
  onSwitchWorkspace?: () => void;
  onWorktree?: () => void;
  onProject?: () => void;
  onAgentSettings?: () => void;
}) {
  const copy = COPY[locale];
  const text = projectEnvironmentText(locale);
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const host = ref.current?.closest(".shell-breadcrumb-host");
      if (host && !host.contains(event.target as Node)) close.current(false);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, []);
  const act = (action?: () => void) => action ? () => { close.current(false); action(); } : undefined;
  const issue = !context && failure ? friendlyIssue(locale, failure, text.unavailable) : undefined;
  return <div ref={ref} className="shell-environment" role="dialog" aria-label={copy.title} data-workbench-overlay=""
    onKeyDown={(event) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); close.current(true); }
    }}>
    {warning ? <p className="shell-environment-warning" role="note">{warning}</p> : null}
    {context ? <EnvironmentRows context={context} locale={locale} onWorktree={act(onWorktree)} />
      : issue ? <p className="shell-environment-pending" role="status">{issue.message}
        <button type="button" className="shell-environment-link" onClick={onRetry}>{text.retry}</button></p>
        : <p className="shell-environment-pending" role="status" aria-live="polite">{text.loading}</p>}
    <div className="shell-environment-actions">
      {onSwitchWorkspace ? <button type="button" onClick={act(onSwitchWorkspace)}>{copy.switchWorkspace}</button> : null}
      {onProject ? <button type="button" onClick={act(onProject)}>{copy.project}</button> : null}
      {onAgentSettings ? <button type="button" onClick={act(onAgentSettings)}>{copy.agent}</button> : null}
    </div>
  </div>;
}
