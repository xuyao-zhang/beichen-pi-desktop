import { useEffect, useRef } from "react";
import { FileText, FolderOpen, GitFork, Settings } from "lucide-react";
import { friendlyIssue, permissionModeLabel } from "../projectEnvironmentCopy";
import { projectEnvironmentText } from "../projectEnvironmentDictionary.ts";
import { projectTrustChipCopy } from "../projectTrustChipCopy";
import type { WorkbenchRunContext } from "../runContextTypes";
import type { Locale } from "../types";

const COPY = {
  zh: {
    title: "运行环境", switchWorkspace: "切换项目…", worktree: "在工作树中新建会话…", project: "项目与环境详情", agent: "权限与安全",
    sandboxNotChecked: "沙箱尚未检查", noWorktree: "未使用工作树，改动直接写入项目", networkOn: "已开启", networkOff: "已关闭",
  },
  en: {
    title: "Environment", switchWorkspace: "Switch project…", worktree: "New session in a worktree…", project: "Project and environment details", agent: "Permissions & safety",
    sandboxNotChecked: "sandbox not checked yet", noWorktree: "Not in a worktree. Changes go straight to the project.", networkOn: "On", networkOff: "Off",
  },
};

/** The label / value rows of the run context: an 88 px label column and a value column that wraps. */
function EnvironmentRows({ context, locale }: { context: WorkbenchRunContext; locale: Locale }) {
  const text = projectEnvironmentText(locale);
  const copy = COPY[locale];
  const env = context.environment;
  const internet = context.network.policy === "internet-client";
  const rows: Array<{ id: string; label: string; value: string; tone?: "wait" }> = [
    { id: "environment", label: text.environment,
      value: `${text[env.kind] ?? env.kind}${env.verified ? "" : ` · ${copy.sandboxNotChecked}`}` },
    { id: "project", label: text.project,
      value: context.project.references ? `${context.project.title} ${text.references(context.project.references)}` : context.project.title },
    context.worktree
      ? { id: "worktree", label: text.worktree, value: context.worktree.branch || context.worktree.id.slice(0, 8) }
      : { id: "worktree", label: text.worktree, value: copy.noWorktree },
    { id: "permission", label: text.permission, value: permissionModeLabel(locale, context.permission.mode) },
    { id: "network", label: text.network, value: internet ? copy.networkOn : copy.networkOff, tone: internet ? "wait" : undefined },
    ...(context.trust && context.trust.state !== "none"
      ? [{ id: "trust", label: projectTrustChipCopy[locale].chip, value: projectTrustChipCopy[locale].states[context.trust.state] }] : []),
  ];
  return <dl className="shell-environment-rows" aria-label={text.runContext}>
    {rows.map((row) => <div key={row.id} data-row={row.id} data-tone={row.tone}>
      <dt>{row.label}</dt>
      <dd>{row.value}</dd>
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
    {context ? <EnvironmentRows context={context} locale={locale} />
      : issue ? <p className="shell-environment-pending" role="status">{issue.message}
        <button type="button" className="shell-environment-link" onClick={onRetry}>{text.retry}</button></p>
        : <p className="shell-environment-pending" role="status" aria-live="polite">{text.loading}</p>}
    <div className="shell-environment-actions">
      {onWorktree && !context?.worktree ? <button type="button" className="wb-menu-item" onClick={act(onWorktree)}>
        <span className="wb-menu-icon"><GitFork size={16} strokeWidth={1.75} aria-hidden="true" /></span><span className="wb-menu-label">{copy.worktree}</span></button> : null}
      {onSwitchWorkspace ? <button type="button" className="wb-menu-item" onClick={act(onSwitchWorkspace)}><span className="wb-menu-icon"><FolderOpen size={16} strokeWidth={1.75} aria-hidden="true" /></span><span className="wb-menu-label">{copy.switchWorkspace}</span></button> : null}
      {onProject ? <button type="button" className="wb-menu-item" onClick={act(onProject)}><span className="wb-menu-icon"><FileText size={16} strokeWidth={1.75} aria-hidden="true" /></span><span className="wb-menu-label">{copy.project}</span></button> : null}
      {onAgentSettings ? <button type="button" className="wb-menu-item" onClick={act(onAgentSettings)}><span className="wb-menu-icon"><Settings size={16} strokeWidth={1.75} aria-hidden="true" /></span><span className="wb-menu-label">{copy.agent}</span></button> : null}
    </div>
  </div>;
}
