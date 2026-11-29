import { useEffect, useRef } from "react";
import { FolderOpen, GitFork, Settings, SlidersHorizontal } from "lucide-react";
import { WorkbenchRunContextBar } from "../WorkbenchRunContextBar";
import type { WorkbenchRunContext } from "../runContextTypes";
import type { Locale } from "../types";

const COPY = {
  zh: { title: "运行环境", switchWorkspace: "切换项目…", worktree: "在工作树中新建会话…", project: "项目与环境详情", agent: "设置 › 代理", path: "路径" },
  en: { title: "Environment", switchWorkspace: "Switch project…", worktree: "New session in a worktree…", project: "Project and environment details", agent: "Settings › Agent", path: "Path" },
};

/**
 * The title-bar environment popover (spec §4.1): the full run context (environment, sandbox, network,
 * worktree, role…) with links to switch workspace, start a worktree session, open the project panel and
 * Settings › Agent. Esc or a click outside closes it and returns focus to the breadcrumb.
 */
export function EnvironmentPopover({ locale, path, warning, context, failure, onRetry, onClose, onSwitchWorkspace, onWorktree, onProject, onAgentSettings }: {
  locale: Locale;
  path: string;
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
  return <div ref={ref} className="shell-environment" role="dialog" aria-label={copy.title} data-workbench-overlay=""
    onKeyDown={(event) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); close.current(true); }
    }}>
    <header><h2>{copy.title}</h2><code title={copy.path}>{path}</code></header>
    {warning ? <p className="shell-environment-warning" role="note">{warning}</p> : null}
    {context || failure ? <WorkbenchRunContextBar context={context} failure={failure} locale={locale} onOpen={act(onProject)} onRetry={onRetry} /> : null}
    <div className="shell-environment-actions">
      {onSwitchWorkspace ? <button type="button" onClick={act(onSwitchWorkspace)}><FolderOpen size={14} aria-hidden="true" />{copy.switchWorkspace}</button> : null}
      {onWorktree ? <button type="button" onClick={act(onWorktree)}><GitFork size={14} aria-hidden="true" />{copy.worktree}</button> : null}
      {onProject ? <button type="button" onClick={act(onProject)}><SlidersHorizontal size={14} aria-hidden="true" />{copy.project}</button> : null}
      {onAgentSettings ? <button type="button" onClick={act(onAgentSettings)}><Settings size={14} aria-hidden="true" />{copy.agent}</button> : null}
    </div>
  </div>;
}
