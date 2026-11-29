import { memo } from "react";
import { BrainCircuit, Cpu, FolderTree, GitBranch, Globe, Layers, Monitor, RefreshCw, Shield, ShieldAlert, ShieldQuestion, WifiOff } from "lucide-react";
import type { Locale } from "./types";
import type { WorkbenchRunContext } from "./runContextTypes";
import { friendlyIssue, permissionModeLabel, thinkingLevelLabel } from "./projectEnvironmentCopy";
import { projectEnvironmentText } from "./projectEnvironmentDictionary.ts";
import { projectTrustChipCopy } from "./projectTrustChipCopy";
import { profileDisplayName } from "./settings/profileNames.ts";
import "./workbenchRunContext.css";

/** The run-context chips: in the title-bar environment popover, or as the optional strip above the composer. */
function Chip({ icon, label, value, detail, tone, onClick }: {
  icon: import("react").ReactNode; label: string; value: string; detail?: string; tone?: "good" | "wait" | "fail"; onClick?: () => void;
}) {
  const body = <>{icon}<span className="wb-run-chip-label">{label}</span><span className="wb-run-chip-value">{value}</span></>;
  const title = detail ? `${label}: ${value} · ${detail}` : `${label}: ${value}`;
  return <li className="wb-run-chip" data-tone={tone}>
    {onClick ? <button type="button" title={title} aria-label={title} onClick={onClick}>{body}</button> :
      <span title={title} aria-label={title} role="note">{body}</span>}
  </li>;
}

export const WorkbenchRunContextBar = memo(function WorkbenchRunContextBar({ context, failure, locale, onOpen, onRetry }: {
  context?: WorkbenchRunContext;
  failure?: unknown;
  locale: Locale;
  onOpen?: () => void;
  onRetry: () => void;
}) {
  const text = projectEnvironmentText(locale);
  if (!context) {
    if (!failure) return <div className="wb-run-context" role="status" aria-live="polite"><span className="wb-run-pending">{text.loading}</span></div>;
    const issue = friendlyIssue(locale, failure, text.unavailable);
    return <div className="wb-run-context" role="status">
      <span className="wb-run-pending" title={issue.code || undefined}>{issue.message}</span>
      <button type="button" className="wb-run-retry" onClick={onRetry} aria-label={text.retry} title={text.retry}><RefreshCw size={12} /></button>
    </div>;
  }
  const env = context.environment;
  const envName = text[env.kind] ?? env.kind;
  const internet = context.network.policy === "internet-client";
  const model = context.model ? context.model.name || context.model.id : text.noModel;
  return <ul className="wb-run-context" aria-label={text.runContext}>
    <Chip icon={<Monitor size={12} aria-hidden="true" />} label={text.environment}
      value={`${envName}${env.backend === "windows-appcontainer" ? (locale === "zh" ? " · 沙箱" : " · sandboxed") : ""}`}
      detail={env.verified ? text.verified : friendlyIssue(locale, env.reason, text.unverified).message} tone={env.verified ? "good" : env.reason === "managed_worktree_required" || !context.worktree ? undefined : "wait"} onClick={onOpen} />
    <Chip icon={<FolderTree size={12} aria-hidden="true" />} label={text.project}
      value={context.project.references ? `${context.project.title} ${text.references(context.project.references)}` : context.project.title}
      detail={text.folders(context.project.folders)} onClick={onOpen} />
    <Chip icon={<GitBranch size={12} aria-hidden="true" />} label={text.worktree}
      value={context.worktree?.branch || (context.worktree ? context.worktree.id.slice(0, 8) : text.noWorktree)}
      detail={context.worktree?.root} onClick={onOpen} />
    <Chip icon={context.permission.shell ? <Shield size={12} aria-hidden="true" /> : <ShieldAlert size={12} aria-hidden="true" />}
      label={text.permission} value={permissionModeLabel(locale, context.permission.mode)}
      detail={`${text.nativeShell}: ${context.permission.shell ? text.available : text.notAvailable}`} tone={context.permission.nativePolicy || !context.worktree ? undefined : "wait"} />
    <Chip icon={internet ? <Globe size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />} label={text.network}
      value={internet ? text.internetClient : text.blocked}
      detail={internet ? context.network.capabilitySid : context.network.reason ? friendlyIssue(locale, context.network.reason, text.unavailable).message : undefined}
      tone={internet ? "wait" : undefined} onClick={onOpen} />
    <Chip icon={<Cpu size={12} aria-hidden="true" />} label={text.model} value={model} detail={context.model?.provider} />
    {context.role ? <Chip icon={<Layers size={12} aria-hidden="true" />} label={text.role} value={text[context.role.id]}
      detail={context.role.profile ? `${text.performance}: ${profileDisplayName(context.role.profile, locale)}` : undefined} /> : null}
    <Chip icon={<BrainCircuit size={12} aria-hidden="true" />} label={text.thinking} value={thinkingLevelLabel(locale, context.thinking)} />
    {context.trust && context.trust.state !== "none" ? <Chip icon={<ShieldQuestion size={12} aria-hidden="true" />}
      label={projectTrustChipCopy[locale].chip} value={projectTrustChipCopy[locale].states[context.trust.state]}
      tone={context.trust.state === "undecided" ? "wait" : context.trust.state === "trusted" ? "good" : undefined} onClick={onOpen} /> : null}
  </ul>;
});

