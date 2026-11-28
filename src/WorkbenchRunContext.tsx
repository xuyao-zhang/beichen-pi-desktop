import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BrainCircuit, Cpu, FolderTree, GitBranch, Globe, Layers, Monitor, RefreshCw, Shield, ShieldAlert, ShieldQuestion, WifiOff, X } from "lucide-react";
import type { Locale } from "./types";
import type { ProjectReference } from "./projectSetTypes";
import type { WorkbenchRunContext, WorkbenchRunContextApi } from "./runContextTypes";
import { friendlyIssue, issueCode, permissionModeLabel, projectEnvironmentText, thinkingLevelLabel } from "./projectEnvironmentCopy";
import { projectTrustChipCopy } from "./projectTrustChipCopy";
import "./workbenchRunContext.css";

type Scoped<T> = { scope: string; value: T };
const TRANSIENT = /_(?:scope_unavailable|scope_changed|unavailable)$/;

/**
 * Loads the effective run context for one native scope. Values are read back
 * from the trusted host and the live Pi session, never from local UI state.
 */
export function useRunContext(api: WorkbenchRunContextApi | undefined, scopeKey: string, revision: string) {
  const [state, setState] = useState<Scoped<WorkbenchRunContext>>();
  const [failure, setFailure] = useState<Scoped<unknown>>();
  const [tick, setTick] = useState(0);
  const attempts = useRef(0);
  const refresh = useCallback(() => { attempts.current = 0; setTick((value) => value + 1); }, []);
  useEffect(() => api?.onChanged(refresh), [api, refresh]);
  useEffect(() => { attempts.current = 0; }, [scopeKey, revision]);
  useEffect(() => {
    if (!api) return;
    let live = true;
    let retry: number | undefined;
    // Coalesce bursts (model, thinking and permission changes arrive together).
    const timer = window.setTimeout(() => {
      void api.view().then((value) => {
        if (!live) return;
        attempts.current = 0;
        setState({ scope: scopeKey, value });
        setFailure(undefined);
      }, (reason) => {
        if (!live) return;
        // A session switch or backend restart briefly holds the scope. Retry
        // with backoff before reporting the failure.
        if (TRANSIENT.test(issueCode(reason)) && attempts.current < 6) {
          const delay = 150 * 2 ** attempts.current++;
          retry = window.setTimeout(() => { if (live) setTick((value) => value + 1); }, delay);
          return;
        }
        setFailure({ scope: scopeKey, value: reason });
      });
    }, 60);
    return () => { live = false; window.clearTimeout(timer); if (retry !== undefined) window.clearTimeout(retry); };
  }, [api, scopeKey, revision, tick]);
  return {
    context: state?.scope === scopeKey ? state.value : undefined,
    failure: failure?.scope === scopeKey ? failure.value : undefined,
    refresh,
  };
}

function Chip({ icon, label, value, detail, tone, onClick }: {
  icon: React.ReactNode; label: string; value: string; detail?: string; tone?: "good" | "wait" | "fail"; onClick?: () => void;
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
      value={`${envName}${env.backend === "windows-appcontainer" ? " · AppContainer" : ""}`}
      detail={env.verified ? text.verified : friendlyIssue(locale, env.reason, text.unverified).message} tone={env.verified ? "good" : "wait"} onClick={onOpen} />
    <Chip icon={<FolderTree size={12} aria-hidden="true" />} label={text.project}
      value={context.project.references ? `${context.project.title} ${text.references(context.project.references)}` : context.project.title}
      detail={text.folders(context.project.folders)} onClick={onOpen} />
    <Chip icon={<GitBranch size={12} aria-hidden="true" />} label={text.worktree}
      value={context.worktree?.branch || (context.worktree ? context.worktree.id.slice(0, 8) : text.noWorktree)}
      detail={context.worktree?.root} tone={context.worktree ? undefined : "wait"} onClick={onOpen} />
    <Chip icon={context.permission.shell ? <Shield size={12} aria-hidden="true" /> : <ShieldAlert size={12} aria-hidden="true" />}
      label={text.permission} value={permissionModeLabel(locale, context.permission.mode)}
      detail={`${text.nativeShell}: ${context.permission.shell ? text.available : text.notAvailable}`} tone={context.permission.nativePolicy ? undefined : "wait"} />
    <Chip icon={internet ? <Globe size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />} label={text.network}
      value={internet ? text.internetClient : text.blocked}
      detail={internet ? context.network.capabilitySid : context.network.reason ? friendlyIssue(locale, context.network.reason, text.unavailable).message : undefined}
      tone={internet ? "wait" : undefined} onClick={onOpen} />
    <Chip icon={<Cpu size={12} aria-hidden="true" />} label={text.model} value={model} detail={context.model?.provider} />
    {context.role ? <Chip icon={<Layers size={12} aria-hidden="true" />} label={text.role} value={text[context.role.id]}
      detail={context.role.profile ? `${text.performance}: ${context.role.profile}` : undefined} /> : null}
    <Chip icon={<BrainCircuit size={12} aria-hidden="true" />} label={text.thinking} value={thinkingLevelLabel(locale, context.thinking)} />
    {context.trust && context.trust.state !== "none" ? <Chip icon={<ShieldQuestion size={12} aria-hidden="true" />}
      label={projectTrustChipCopy[locale].chip} value={projectTrustChipCopy[locale].states[context.trust.state]}
      tone={context.trust.state === "undecided" ? "wait" : context.trust.state === "trusted" ? "good" : undefined} onClick={onOpen} /> : null}
  </ul>;
});

/** Reference-folder excerpts attached to the composer for the current scope. */
export function useProjectReferences(scopeKey: string) {
  const [state, setState] = useState<Scoped<ProjectReference[]>>({ scope: scopeKey, value: [] });
  const current = state.scope === scopeKey ? state.value : [];
  const latest = useRef({ scopeKey, current });
  useLayoutEffect(() => { latest.current = { scopeKey, current }; });
  // A native session change clears every attached receipt.
  useEffect(() => { setState((value) => value.scope === scopeKey ? value : { scope: scopeKey, value: [] }); }, [scopeKey]);
  const attach = useCallback((reference: ProjectReference) => {
    const { current: items, scopeKey: scope } = latest.current;
    const key = `${reference.rootId}:${reference.path}:${reference.startLine}:${reference.lineCount}`;
    if (items.some((item) => `${item.rootId}:${item.path}:${item.startLine}:${item.lineCount}` === key)) return true;
    if (items.length >= 6) return false;
    setState({ scope, value: [...items, reference] });
    return true;
  }, []);
  const remove = useCallback((index: number) => {
    const { current: items, scopeKey: scope } = latest.current;
    setState({ scope, value: items.filter((_, position) => position !== index) });
  }, []);
  const replace = useCallback((scope: string, value: ProjectReference[]) => setState({ scope, value }), []);
  return { references: current, attach, remove, replace, scopeKey };
}

export function ProjectReferenceChips({ references, locale, onRemove }: {
  references: ProjectReference[]; locale: Locale; onRemove: (index: number) => void;
}) {
  const text = projectEnvironmentText(locale);
  if (!references.length) return null;
  return <ul className="wb-project-ref-chips" aria-label={text.attachedRefs} title={text.sendRefs}>
    {references.map((reference, index) => <li key={`${reference.rootId}:${reference.path}:${reference.startLine}`}>
      <FolderTree size={12} aria-hidden="true" />
      <code>{reference.path}:{reference.startLine}</code>
      <button type="button" aria-label={`${text.removeRef} · ${reference.path}`} title={text.removeRef} onClick={() => onRemove(index)}><X size={11} /></button>
    </li>)}
  </ul>;
}
