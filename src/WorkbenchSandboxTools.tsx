import { useEffect, useId, useState } from "react";
import { Copy as CopyIcon } from "lucide-react";
import type { Locale } from "./types";
import type { SafetyApi, SandboxToolsStatus } from "./safetyTypes";
import { sandboxToolsCopy } from "./sandboxToolsCopy";

// Settings → Permissions & safety → Sandbox tools and environment. Every rule is enforced in
// the main process and the native helper; this card lists, explains and asks.

type ToolsCopy = (typeof sandboxToolsCopy)[Locale];

function issueText(text: ToolsCopy, reason: unknown) {
  const code = /safety_[a-z_]+/.exec(String(reason))?.[0] ?? "safety_unavailable";
  return text.issues[code] ?? text.issues.safety_unavailable;
}

function CommandBlock({ command, text }: { command: string; text: ToolsCopy }) {
  const [copied, setCopied] = useState(false);
  return <div className="wb-sandbox-command">
    <code>{command}</code>
    <button type="button" className="wb-btn" onClick={() => {
      void navigator.clipboard?.writeText(command).then(() => setCopied(true), () => setCopied(false));
    }}><CopyIcon size={13} aria-hidden="true" /> {copied ? text.copied : text.copy}</button>
  </div>;
}

export function WorkbenchSandboxTools({ api, locale }: { api: SafetyApi; locale: Locale }) {
  const text = sandboxToolsCopy[locale];
  const id = useId();
  const [status, setStatus] = useState<SandboxToolsStatus>();
  const [loadError, setLoadError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [confirming, setConfirming] = useState<string>();
  const [admin, setAdmin] = useState<{ directory: string; command: string; kind: "grant" | "removal" }>();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!api.sandboxTools) return;
    let live = true;
    setLoadError(undefined);
    void api.sandboxTools().then((value) => { if (live) setStatus(value); }, (reason) => { if (live) setLoadError(String(reason)); });
    return () => { live = false; };
  }, [api, revision]);

  if (!api.sandboxTools) return null;

  async function act(key: string, operation: () => Promise<SandboxToolsStatus>, directory?: string, kind: "grant" | "removal" = "grant") {
    setBusy(key);
    setActionError(undefined);
    try {
      const next = await operation();
      setStatus(next);
      setConfirming(undefined);
      if (next.outcome && !next.outcome.ok && directory) setAdmin({ directory, command: next.outcome.command, kind: "grant" });
      else if (kind === "grant") setAdmin(undefined);
    } catch (reason) {
      setActionError(issueText(text, reason));
    } finally { setBusy(undefined); }
  }

  const header = <header><strong id={`${id}-title`}>{text.title}</strong></header>;
  if (loadError && !status) {
    return <section className="wb-safety-card wb-sandbox-tools" aria-labelledby={`${id}-title`}>
      {header}
      <p role="alert">{/safety_sandbox_unavailable/.test(loadError) ? text.unavailable : text.failed}</p>
      <button type="button" className="wb-btn" onClick={() => setRevision((value) => value + 1)}>{text.retry}</button>
    </section>;
  }
  if (!status) {
    return <section className="wb-safety-card wb-sandbox-tools" aria-labelledby={`${id}-title`} aria-busy="true">
      {header}<p role="status">{text.loading}</p>
    </section>;
  }
  const strippedSecrets = status.stripped.filter(({ reason }) => reason === "secret").length;
  return <section className="wb-safety-card wb-sandbox-tools" aria-labelledby={`${id}-title`}>
    {header}
    <p>{text.intro}</p>
    <p className="wb-sandbox-legend">{text.legend}</p>
    {actionError ? <p className="wb-safety-error" role="alert">{actionError}</p> : null}
    {status.toolchains.length ? <ul className="wb-sandbox-list" aria-labelledby={`${id}-title`}>
      {status.toolchains.map((item) => {
        const key = item.directory;
        const allowed = item.state === "allowed" || item.state === "unreadable";
        const pending = admin?.directory === item.directory ? admin : undefined;
        // Two toolchains can list the same tools (git in two folders): the folder's own name tells them apart.
        const label = item.tools.join(" · ");
        const twin = status.toolchains.some((other) => other.directory !== item.directory && other.tools.join(" · ") === label);
        const folder = item.directory.split(/[\\/]/).filter(Boolean).pop() ?? "";
        const note = [item.state === "unreadable" ? text.consequence.unreadable : "", item.found ? "" : text.notFound].filter(Boolean).join(" · ");
        return <li key={key} data-state={item.state}>
          <div className="wb-sandbox-line">
            <div className="wb-sandbox-name">
              <strong>{twin && folder ? `${label} · ${folder}` : label}</strong>
              <code className="wb-path" title={item.directory}>{item.directory}</code>
            </div>
            <span className="wb-sandbox-state" data-state={item.state}>{text.states[item.state]}</span>
            {confirming !== key && !pending ? <div className="wb-safety-actions wb-sandbox-actions">
            {allowed ? <button type="button" className="wb-btn" disabled={Boolean(busy)} aria-label={`${text.revoke} · ${item.directory}`}
              onClick={() => void act(key, async () => {
                const next = await api.revokeToolchain!({ directory: item.directory });
                const command = next.outcome?.ok ? next.outcome.removal?.command : undefined;
                if (command) setAdmin({ directory: item.directory, command, kind: "removal" });
                return next;
              }, item.directory, "removal")}>{text.revoke}</button> :
              item.state === "available" ? <button type="button" className="wb-btn" disabled={Boolean(busy) || !item.found}
                aria-label={`${text.allow} · ${item.directory}`}
                onClick={() => void act(key, () => api.allowToolchain!({ directory: item.directory }), item.directory)}>{text.allow}</button> :
              <button type="button" className="wb-btn" disabled={Boolean(busy) || !item.found} aria-label={`${text.allowAccess} · ${item.directory}`}
                onClick={() => setConfirming(key)}>{text.allowAccess}</button>}
            {item.state === "unreadable" ? <button type="button" className="wb-btn" disabled={Boolean(busy)}
              onClick={() => void act(key, () => api.recheckToolchain!({ directory: item.directory }), item.directory)}>{text.recheck}</button> : null}
            </div> : null}
          </div>
          {note ? <p className="wb-sandbox-note">{note}</p> : null}
          {pending ? <div className="wb-safety-confirm" role="group" aria-label={text.adminTitle}>
            <strong>{text.adminTitle}</strong>
            <p>{pending.kind === "grant" ? text.adminBody : text.removalBody}</p>
            <CommandBlock command={pending.command} text={text} />
            {pending.kind === "grant" ? <div className="wb-safety-actions">
              <button type="button" className="wb-btn" disabled={Boolean(busy)}
                onClick={() => void act(key, () => api.recheckToolchain!({ directory: item.directory }), item.directory)}>{text.recheck}</button>
              <button type="button" className="wb-btn" onClick={() => setAdmin(undefined)}>{text.cancel}</button>
            </div> : null}
          </div> : null}
          {confirming === key ? <div className="wb-safety-confirm" role="group" aria-label={text.allowAccess}>
            <p>{text.confirmBody}</p>
            <div className="wb-safety-actions">
              <button type="button" className="wb-btn" disabled={Boolean(busy)} onClick={() => setConfirming(undefined)}>{text.cancel}</button>
              <button type="button" className="wb-safety-danger" disabled={Boolean(busy)} autoFocus
                onClick={() => void act(key, () => api.allowToolchain!({ directory: item.directory }), item.directory)}>{text.confirmAccess}</button>
            </div>
          </div> : null}
        </li>;
      })}
    </ul> : <p>{text.empty}</p>}

    <fieldset className="wb-sandbox-environment" disabled={Boolean(busy)}>
      <legend>{text.environmentTitle}</legend>
      {(["core", "none", "all"] as const).map((mode) => <label key={mode} className="wb-sandbox-mode">
        <input type="radio" name={`${id}-inherit`} value={mode} checked={status.inherit === mode}
          onChange={() => void act("inherit", () => api.setSandboxEnvironment!({ inherit: mode }))} />
        <span><strong>{text.modes[mode][0]}</strong><span>{text.modes[mode][1]}</span></span>
      </label>)}
      <p>{text.environmentBody}</p>
      <p role="status">{text.inheritedCount(status.variables.length)}{strippedSecrets ? ` · ${text.strippedCount(strippedSecrets)}` : ""}</p>
    </fieldset>
  </section>;
}
