import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Globe, RefreshCw, ShieldCheck, WifiOff } from "lucide-react";
import type { Locale } from "./types";
import type { ProjectReference, ProjectSetApi } from "./projectSetTypes";
import type { WorkbenchEnvironmentApi } from "./environmentTypes";
import type { OutsideApprovalApi } from "./outsideApprovalTypes";
import type { ExecutionAuditEntry, NetworkPolicyEvent, WorkbenchRunContext, WorkbenchRunContextApi } from "./runContextTypes";
import { WorkbenchProjectSetPanel } from "./WorkbenchProjectSetPanel";
import { WorkbenchEnvironmentPanel } from "./WorkbenchEnvironmentPanel";
import { WorkbenchOutsideApprovalDock } from "./WorkbenchOutsideApprovalDock";
import { WorkbenchProjectTrust } from "./WorkbenchProjectTrust";
import { friendlyIssue, permissionModeLabel, thinkingLevelLabel } from "./projectEnvironmentCopy";
import { projectEnvironmentText, type ProjectEnvironmentText } from "./projectEnvironmentDictionary.ts";
import { shellReasonText } from "./shellReasons";
import { profileDisplayName } from "./settings/profileNames.ts";
import "./workbenchRunContext.css";

type Scoped<T> = { scope: string; value: T };
type Audit = { runs: ExecutionAuditEntry[]; network: NetworkPolicyEvent[] };

function time(locale: Locale, at: number) {
  try { return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(at); }
  catch { return new Date(at).toLocaleTimeString(); }
}

/** The last two path segments; the full path stays available as a tooltip. */
function shortPath(value: string) {
  const parts = value.split(/[\\/]+/).filter(Boolean);
  return parts.length > 2 ? "…" + (value.includes("\\") ? "\\" : "/") + parts.slice(-2).join(value.includes("\\") ? "\\" : "/") : value;
}

/** "Name · provider", without repeating a provider the name already carries. */
function modelLine(model: { name?: string; id: string; provider?: string }) {
  const name = model.name || model.id;
  return !model.provider || name.toLowerCase().includes(model.provider.toLowerCase()) ? name : `${name} · ${model.provider}`;
}

function networkName(text: ProjectEnvironmentText, policy: string | undefined) {
  return policy === "internet-client" ? text.internetClient : policy === "blocked" ? text.blocked : text.notRecorded;
}

/** Effective execution, permission and network facts read back from the trusted host. */
function EffectiveFacts({ context, locale, text }: { context: WorkbenchRunContext; locale: Locale; text: ProjectEnvironmentText }) {
  const env = context.environment;
  const permissionDetail = context.permission.shell ? text.available : friendlyIssue(locale, context.permission.reason, text.notAvailable).message;
  // Not being in a worktree is normal, so what only a worktree can offer reads as quiet meta text, never as a warning.
  const quiet = !context.worktree || env.reason === "managed_worktree_required" || context.permission.reason === "managed_worktree_required";
  // Without a worktree the commands and protection rows would only repeat that fact, so one quiet line says it once.
  const bare = !context.worktree && quiet;
  const fact = (label: string, value: React.ReactNode, tone?: string) =>
    <div key={label}><dt>{label}</dt><dd data-tone={tone}>{value}</dd></div>;
  return <><dl className="wb-project-env-facts">
    {fact(text.environment, <>{text[env.kind] ?? env.kind}{env.backend === "windows-appcontainer" ? (locale === "zh" ? " · 沙箱" : " · sandboxed") : ""}
      {bare && !env.verified ? null : <>{" · "}{env.verified ? text.verified : <span title={env.detail}>{friendlyIssue(locale, env.reason, "").message
        || shellReasonText(env.reason, locale) || text.unverified}</span>}</>}</>, env.verified ? "good" : quiet ? undefined : "wait")}
    {fact(text.worktree, context.worktree ? <><code>{context.worktree.branch}</code>
      <small className="wb-path" title={context.worktree.root}>{shortPath(context.worktree.root)}</small></> : text.noWorktree)}
    {fact(text.permission, permissionModeLabel(locale, context.permission.mode))}
    {bare ? null : fact(text.nativePolicy, context.permission.nativePolicy ? text.verified : text.unverified, context.permission.nativePolicy ? "good" : quiet ? undefined : "wait")}
    {bare ? null : fact(text.nativeShell, permissionDetail, context.permission.shell ? "good" : quiet ? undefined : "wait")}
    {fact(text.network, <>{networkName(text, context.network.policy)}
      {context.network.capabilitySid ? <> · <code>{context.network.capabilitySid}</code></> : null}</>,
    context.network.policy === "internet-client" ? "wait" : undefined)}
    {fact(text.model, context.model ? modelLine(context.model) : text.noModel)}
    {fact(text.thinking, thinkingLevelLabel(locale, context.thinking))}
    {context.role ? fact(text.role, `${text[context.role.id]}${context.role.profile ? ` · ${profileDisplayName(context.role.profile, locale)}` : ""}`) : null}
  </dl>{bare ? <small className="wb-project-env-note">{text.worktreeNote}</small> : null}</>;
}

/**
 * Explicit Internet client opt-in for isolated PowerShell in this exact
 * session and Worktree. Enabling requires a second, explicit confirmation;
 * blocking is immediate. The view always reflects the host's re-read value.
 */
function NetworkControl({ api, context, locale, scopeKey, onChanged }: {
  api: WorkbenchRunContextApi; context: WorkbenchRunContext; locale: Locale; scopeKey: string; onChanged: () => void;
}) {
  const text = projectEnvironmentText(locale);
  const [confirming, setConfirming] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [failure, setFailure] = useState<Scoped<unknown>>();
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const active = useRef(scopeKey);
  useLayoutEffect(() => {
    active.current = scopeKey;
    setConfirming(undefined);
    setFailure(undefined);
  }, [scopeKey]);
  const open = confirming === scopeKey;
  useEffect(() => { if (open) cancel.current?.focus(); }, [open]);

  const internet = context.network.policy === "internet-client";
  const supported = context.network.supported && Boolean(context.worktree);
  const reason = !context.worktree ? text.networkNeedsWorktree : context.permission.mode === "plan" ? text.networkPlan :
    !context.network.supported ? text.networkSupport : undefined;
  const busy = pending === scopeKey;

  const close = useCallback(() => {
    setConfirming(undefined);
    window.requestAnimationFrame(() => trigger.current?.focus());
  }, []);

  async function apply(policy: "internet-client" | "blocked") {
    setPending(scopeKey);
    setFailure(undefined);
    try {
      await api.setNetwork(policy === "internet-client" ? { policy, consent: "internet-client-for-this-session" } : { policy, consent: null });
      if (active.current === scopeKey) { setConfirming(undefined); onChanged(); }
    } catch (reason) {
      if (active.current === scopeKey) setFailure({ scope: scopeKey, value: reason });
    } finally {
      setPending((value) => value === scopeKey ? undefined : value);
      if (active.current === scopeKey) window.requestAnimationFrame(() => trigger.current?.focus());
    }
  }

  const issue = failure?.scope === scopeKey ? friendlyIssue(locale, failure.value, text.unavailable) : undefined;
  const granted = context.network.granted === "internet-client";
  return <section aria-labelledby={titleId + "-heading"} className="wb-project-env-network">
    <h3 id={titleId + "-heading"}>{text.networkTitle}</h3>
    <div className="wb-network-state">
      <span className={`wb-badge${internet ? " wb-badge--wait" : ""} wb-network-badge`} data-policy={context.network.policy} role="status">
        {internet ? <Globe size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />}
        {text.effective}: {networkName(text, context.network.policy)}
      </span>
      {granted && !internet ? <small title={context.network.detail}>{text.networkGranted} · {friendlyIssue(locale, context.network.reason, text.notAvailable).message}</small> : null}
      {internet ? <button className="wb-btn" ref={trigger} type="button" disabled={busy} onClick={() => void apply("blocked")}>
        <WifiOff size={13} aria-hidden="true" />{text.blockNetwork}</button> :
        <button className="wb-btn" ref={trigger} type="button" disabled={busy || !supported} aria-expanded={open} title={context.worktree ? reason : undefined}
          onClick={() => setConfirming(scopeKey)}><Globe size={13} aria-hidden="true" />{text.allowNetwork}</button>}
    </div>
    {context.worktree ? <small>{text.networkScope}</small> : null}
    {reason && !internet && context.worktree ? <small>{reason}</small> : null}
    {busy ? <small role="status">{text.networkPending}</small> : null}
    {issue ? <p role="alert" title={issue.code || undefined}>{issue.message}</p> : null}
    {open ? <div className="wb-network-confirm" role="alertdialog" aria-modal="false" aria-labelledby={titleId}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
      }}>
      <strong id={titleId}>{text.confirmNetworkTitle}</strong>
      <p>{text.confirmNetwork}</p>
      <small>{text.loopback}</small>
      <div>
        <button className="wb-btn" ref={cancel} type="button" disabled={busy} onClick={close}>{text.cancel}</button>
        <button className="wb-btn" type="button" disabled={busy} onClick={() => void apply("internet-client")}>
          <ShieldCheck size={13} aria-hidden="true" />{text.confirm}</button>
      </div>
    </div> : null}
  </section>;
}

function AuditList({ audit, locale }: { audit?: Audit; locale: Locale }) {
  const text = projectEnvironmentText(locale);
  if (!audit) return <p role="status"><small>{text.loading}</small></p>;
  return <>
    {audit.runs.length ? <ul className="wb-project-env-audit" aria-label={text.lastRuns}>
      {audit.runs.slice(0, 15).map((run) => {
        const token = run.token;
        return <li key={run.id} data-outcome={run.outcome}>
          <div className="wb-audit-head">
            <small className="wb-audit-outcome">{text[run.outcome] ?? run.outcome}{run.exitCode !== undefined ? ` · ${text.exit} ${run.exitCode}` : ""}</small>
            <small>{time(locale, run.at)}{run.durationMs !== undefined ? ` · ${text.duration} ${run.durationMs} ms` : ""}</small>
          </div>
          <code title={run.command.preview}>{run.command.preview || run.command.sha256.slice(0, 16)}</code>
          <small>{permissionModeLabel(locale, run.permissionMode)} · {text.requested} {networkName(text, run.network.requested)}
            {" → "}{text.effectivePolicy} {networkName(text, run.network.effective)}</small>
          {token ? <small>{text.networkNative}: {token.appContainer && token.jobAssigned ? (locale === "zh" ? "沙箱" : "sandboxed") : text.unverified}</small> : null}
          {run.reason ? <small title={run.reason}>{friendlyIssue(locale, run.reason, run.reason).message}</small> : null}
        </li>;
      })}
    </ul> : <small>{text.auditEmpty}</small>}
    {audit.network.length ? <details className="wb-disclosure">
      <summary>{text.networkEvents}</summary>
      <ul className="wb-project-env-audit">{audit.network.map((event) => <li key={`${event.grantId}:${event.at}:${event.kind}`}>
        <span>{event.kind === "granted" ? text.granted : text.revoked}</span><small>{time(locale, event.at)}</small>
      </li>)}</ul>
    </details> : null}
  </>;
}

/**
 * The Code inspector's project and environment surface: effective
 * authorization, the explicit network policy, the execution audit, reference
 * folders, outside-Worktree grants and the environment probes.
 */
export function WorkbenchProjectEnvironmentPanel({ runContext, projectSet, environments, outsideApprovals, context, failure, locale, scopeKey,
  revision, onRefresh, onAttach }: {
  runContext: WorkbenchRunContextApi;
  projectSet?: ProjectSetApi;
  environments?: WorkbenchEnvironmentApi;
  outsideApprovals?: OutsideApprovalApi;
  context?: WorkbenchRunContext;
  failure?: unknown;
  locale: Locale;
  scopeKey: string;
  revision: string;
  onRefresh: () => void;
  onAttach?: (reference: ProjectReference) => boolean;
}) {
  const text = projectEnvironmentText(locale);
  const [audit, setAudit] = useState<Scoped<Audit>>();
  const [auditFailure, setAuditFailure] = useState<Scoped<unknown>>();
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<Scoped<string>>();
  const attempts = useRef(0);
  useEffect(() => {
    let live = true;
    let retry: number | undefined;
    const timer = window.setTimeout(() => {
      void runContext.audit().then((value) => {
        if (!live) return;
        attempts.current = 0;
        setAudit({ scope: scopeKey, value });
        setAuditFailure(undefined);
      }, (reason) => {
        if (!live) return;
        if (attempts.current < 5) {
          retry = window.setTimeout(() => { if (live) setTick((value) => value + 1); }, 150 * 2 ** attempts.current++);
          return;
        }
        setAuditFailure({ scope: scopeKey, value: reason });
      });
    }, 40);
    return () => { live = false; window.clearTimeout(timer); if (retry !== undefined) window.clearTimeout(retry); };
  }, [runContext, scopeKey, revision, tick]);
  useEffect(() => runContext.onChanged(() => setTick((value) => value + 1)), [runContext]);
  const refresh = () => { setTick((value) => value + 1); onRefresh(); };
  const currentAudit = audit?.scope === scopeKey ? audit.value : undefined;
  const auditIssue = auditFailure?.scope === scopeKey ? friendlyIssue(locale, auditFailure.value, text.unavailable) : undefined;
  const contextIssue = !context && failure ? friendlyIssue(locale, failure, text.unavailable) : undefined;
  const message = notice?.scope === scopeKey ? notice.value : undefined;

  return <div className="wb-project-env" aria-label={text.panelTitle} role="region">
    <header>
      <strong>{text.panelTitle}</strong>
      <button className="wb-icon-btn" type="button" aria-label={text.refresh} title={text.refresh} onClick={refresh}><RefreshCw size={13} aria-hidden="true" /></button>
    </header>
    <section aria-label={text.executionTitle}>
      <h3>{text.executionTitle}</h3>
      {context ? <EffectiveFacts context={context} locale={locale} text={text} /> :
        contextIssue ? <p role="alert" title={contextIssue.code || undefined}>{contextIssue.message}</p> : <small role="status">{text.loading}</small>}
    </section>
    {context ? <NetworkControl api={runContext} context={context} locale={locale} scopeKey={scopeKey} onChanged={refresh} /> : null}
    {context?.trust ? <WorkbenchProjectTrust key={scopeKey} api={runContext} trust={context.trust} locale={locale} onChanged={refresh} /> : null}
    <section aria-label={text.auditTitle}>
      <h3>{text.auditTitle}</h3>
      {auditIssue ? <p role="alert" title={auditIssue.code || undefined}>{auditIssue.message}</p> : <AuditList audit={currentAudit} locale={locale} />}
    </section>
    {projectSet ? <section aria-label={text.folderProject}>
      {message ? <small role="status">{message}</small> : null}
      <WorkbenchProjectSetPanel key={scopeKey} api={projectSet} locale={locale} scopeKey={scopeKey} onAttach={onAttach ? (reference) => {
        // The folder panel confirms an accepted attachment; only a refusal needs explaining here.
        const accepted = onAttach(reference);
        setNotice(accepted ? undefined : { scope: scopeKey, value: text.refLimit });
        return accepted;
      } : undefined} />
    </section> : null}
    {outsideApprovals ? <section aria-label={text.outsideTitle}>
      <h3>{text.outsideTitle}</h3>
      <WorkbenchOutsideApprovalDock api={outsideApprovals} locale={locale} scopeKey={scopeKey} placement="panel" />
    </section> : null}
    {environments ? <section aria-label={text.environmentsTitle}>
      <small>{text.envOnlyLocal}</small>
      <WorkbenchEnvironmentPanel key={scopeKey} api={environments} locale={locale} scopeKey={scopeKey}
        localNetwork={context?.network.policy} />
    </section> : null}
  </div>;
}
