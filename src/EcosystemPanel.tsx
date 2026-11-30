import { useCallback, useEffect, useRef, useState } from "react";
import { Download, FolderOpen, Plug, RefreshCw, ScanLine } from "lucide-react";
import { WorkbenchDialog, WorkbenchIconButton } from "./WorkbenchControls";
import { ECO_VENDOR_LABELS, ecosystemCopy, type EcosystemCopy } from "./ecosystemPanelCopy";
import { canEnableMcp, initialEnvironmentGrants, listedMcpPermissions, selectedImports } from "./ecosystemPanelState";
import type {
  EcosystemCandidate, EcosystemImportResult, EcosystemImportSelection, EcosystemItem, EcosystemPreview,
  McpServerAuthorization, McpServerStatus, McpToolAuthorization,
} from "../electron/ecosystem/contracts";
import type { Locale } from "./types";
import "./ecosystemPanel.css";

export interface EcosystemPanelActions {
  preview(): Promise<EcosystemPreview>;
  importSelection(input: EcosystemImportSelection): Promise<EcosystemImportResult>;
  list(): Promise<EcosystemItem[]>;
  catalog(): Promise<McpServerStatus[]>;
  diagnose(input: { id: string }): Promise<McpServerStatus>;
  disconnect(input: { id: string }): Promise<McpServerStatus>;
  setServerEnabled(input: McpServerAuthorization): Promise<McpServerStatus>;
  setToolEnabled(input: McpToolAuthorization): Promise<McpServerStatus>;
  onChange?(callback: () => void): () => void;
}

export interface EcosystemPanelProps {
  api: EcosystemPanelActions;
  locale: Locale;
  projectRoot: string;
  onOpenProject?: (project: { id: string; revision: number }) => void | Promise<void>;
}

type Dialog = { kind: "preview"; result: EcosystemPreview }
  | { kind: "authorize"; status: McpServerStatus };

function issueText(copy: EcosystemCopy, value: unknown) {
  const raw = value instanceof Error ? value.message : typeof value === "string" ? value : "";
  const known = raw.match(/\b[a-z][a-z_]{1,63}\b/g)?.reverse().find((key) => Object.hasOwn(copy.issues, key));
  return known ? copy.issues[known] : copy.failedAction;
}

function CandidateDetails({ item, copy }: { item: EcosystemCandidate; copy: EcosystemCopy }) {
  return <span className="wb-ecosystem-titles">
    <strong>{item.title}</strong>
    <small>{ECO_VENDOR_LABELS[item.vendor]} · {copy[item.kind]} · <code>{item.source}</code></small>
    {item.kind === "mcp" ? <small>
      {item.transport === "http" ? "Streamable HTTP" : item.transport === "sse" ? "SSE" : "stdio"}
      {item.executable || item.endpointOrigin ? " · " + (item.executable ?? item.endpointOrigin) : ""}
      {item.hasAuthentication ? " · " + copy.authentication : ""}
      {!item.sourceEnabled ? " · " + copy.inactiveInSource : ""}
    </small> : null}
    {item.kind === "skill" ? <small>{item.fileCount} {copy.files}</small> : null}
    {item.kind === "project" ? <small>{item.projectRoot}</small> : null}
  </span>;
}

function ImportPreview({ copy, result, busy, issue, close, accept }: {
  copy: EcosystemCopy; result: EcosystemPreview; busy: boolean; issue?: string; close: () => void;
  accept: (selection: EcosystemImportSelection) => Promise<void>;
}) {
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const selected = selectedImports(result, selection);
  return <WorkbenchDialog label={copy.preview} className="wb-ecosystem-dialog" close={close}>
    <form className="wb-session-editor wb-ecosystem-form" onSubmit={async (event) => {
      event.preventDefault();
      if (!busy && selected.length) await accept({ revision: result.revision, ids: selected });
    }}>
      <div className="wb-ecosystem-header"><h2>{copy.preview}</h2><small>{selected.length} {copy.selected}</small></div>
      {result.candidates.length ? <ul className="wb-ecosystem-preview">
        {result.candidates.map((item) => <li key={item.id}>
          <label>
            <input type="checkbox" checked={selection.has(item.id)} disabled={busy || selection.size >= 128 && !selection.has(item.id)}
              onChange={(event) => {
                const next = new Set(selection);
                if (event.currentTarget.checked) next.add(item.id);
                else next.delete(item.id);
                setSelection(next);
              }} />
            <CandidateDetails item={item} copy={copy} />
          </label>
        </li>)}
      </ul> : <p className="wb-ecosystem-meta">{copy.noneFound}</p>}
      {result.issues.length ? <details className="wb-disclosure wb-ecosystem-source-issues">
        <summary>{copy.preview} · {result.issues.length}</summary>
        <ul>{result.issues.map((warning) => <li key={warning.vendor + warning.source + warning.code}>
          {ECO_VENDOR_LABELS[warning.vendor]} · <code>{warning.source}</code> · {issueText(copy, warning.code)}
        </li>)}</ul>
      </details> : null}
      {issue ? <p className="wb-error" role="alert">{issue}</p> : null}
      <div className="wb-modal-actions">
        <button className="wb-btn" type="button" onClick={close}>{copy.close}</button>
        <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || selected.length === 0}><Download size={14} />{copy.importSelection}</button>
      </div>
    </form>
  </WorkbenchDialog>;
}

function AuthorizeServer({ copy, status, busy, issue, close, accept }: {
  copy: EcosystemCopy; status: McpServerStatus; busy: boolean; issue?: string; close: () => void;
  accept: (decision: McpServerAuthorization) => Promise<void>;
}) {
  const [grants, setGrants] = useState(() => initialEnvironmentGrants(status));
  const { item } = status;
  return <WorkbenchDialog label={copy.authorize} className="wb-ecosystem-dialog" close={close}>
    <form className="wb-session-editor wb-ecosystem-form" onSubmit={async (event) => {
      event.preventDefault();
      if (!busy && canEnableMcp(status)) {
        await accept({ id: item.id, revision: item.revision, enabled: true, environmentGrants: [...grants] });
      }
    }}>
      <h2>{copy.authorize}</h2>
      <CandidateDetails item={item} copy={copy} />
      <p className="wb-ecosystem-meta">{copy.trustHelp}</p>
      {item.executable ? <label>{copy.executable}<code>{item.executable}</code></label> : null}
      {item.endpointOrigin ? <label>{copy.destination}<code>{item.endpointOrigin}</code></label> : null}
      {item.declaredScopes?.length ? <label>{copy.declared}<code>{item.declaredScopes.join(", ")}</code></label> : null}
      {item.environmentVariables?.length ? <fieldset className="wb-ecosystem-env">
        <legend>{copy.environment}</legend>
        {item.environmentVariables.map((name) => <label className="wb-check" key={name}>
          <input type="checkbox" checked={grants.has(name)} onChange={(event) => {
            const next = new Set(grants);
            if (event.currentTarget.checked) next.add(name);
            else next.delete(name);
            setGrants(next);
          }} /><code>{name}</code>
        </label>)}
      </fieldset> : null}
      {issue ? <p className="wb-error" role="alert">{issue}</p> : null}
      <div className="wb-modal-actions">
        <button className="wb-btn" type="button" onClick={close}>{copy.close}</button>
        <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || !canEnableMcp(status)}>{copy.enable}</button>
      </div>
    </form>
  </WorkbenchDialog>;
}

export function EcosystemPanel(props: EcosystemPanelProps) {
  return <EcosystemProject key={props.projectRoot} {...props} />;
}

function EcosystemProject({ api, locale, projectRoot, onOpenProject }: EcosystemPanelProps) {
  const copy = ecosystemCopy(locale);
  const [servers, setServers] = useState<McpServerStatus[]>([]);
  const [items, setItems] = useState<EcosystemItem[]>([]);
  const [tab, setTab] = useState<"servers" | "imported">("servers");
  const [dialog, setDialog] = useState<Dialog>();
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const sequence = useRef(0);
  const locked = useRef(false);
  const service = useRef(api);
  service.current = api;

  const refresh = useCallback(async () => {
    const token = ++sequence.current;
    try {
      const runtime = service.current;
      const [all, mcp] = await Promise.all([runtime.list(), runtime.catalog()]);
      if (token !== sequence.current) return;
      setItems(all);
      setServers(mcp);
      setLoaded(true);
    } catch (failure) {
      if (token === sequence.current) setError(failure);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const release = api.onChange?.(() => { void refresh(); });
    return () => { sequence.current++; release?.(); };
  }, [api.onChange, refresh]);
  const connected = servers.some(({ connection }) => connection === "connected" || connection === "connecting");
  useEffect(() => {
    if (!connected) return;
    const interval = setInterval(() => { void refresh(); }, 2500);
    return () => clearInterval(interval);
  }, [connected, refresh]);

  async function run<T>(operation: () => Promise<T>, after?: (result: T) => void, reload = true) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const result = await operation();
      after?.(result);
      if (reload) await refresh();
    } catch (failure) {
      setError(failure);
      if (reload) await refresh();
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  const close = () => { if (!locked.current) { setDialog(undefined); setError(undefined); } };
  const issue = error ? issueText(copy, error) : undefined;
  const imported = items.filter((item) => item.kind !== "mcp");
  const openPreview = () => run(() => api.preview(), (result) => setDialog({ kind: "preview", result }), false);

  return <section className="wb-ecosystem-panel" aria-label={copy.title}>
    <header className="wb-ecosystem-header">
      <div><h2>{copy.title}</h2><small title={projectRoot}>{projectRoot.split(/[\\/]/).filter(Boolean).at(-1)}</small></div>
      <div className="wb-ecosystem-actions">
        <WorkbenchIconButton label={copy.refresh} onClick={() => { setError(undefined); void refresh(); }}><RefreshCw size={15} /></WorkbenchIconButton>
        <button type="button" className="wb-btn wb-btn--primary wb-ecosystem-primary" disabled={busy} onClick={() => void openPreview()}><ScanLine size={15} />{copy.scan}</button>
      </div>
    </header>
    <nav className="wb-segmented wb-ecosystem-tabs" aria-label={copy.title}>
      <button type="button" className="wb-segment" aria-pressed={tab === "servers"} onClick={() => setTab("servers")}><Plug size={14} />{copy.servers}
        {servers.length ? <small>{servers.length}</small> : null}</button>
      <button type="button" className="wb-segment" aria-pressed={tab === "imported"} onClick={() => setTab("imported")}>{copy.imported}
        {imported.length ? <small>{imported.length}</small> : null}</button>
    </nav>
    {issue && !dialog ? <p className="wb-error" role="alert">{issue}</p> : null}
    {!loaded && !issue ? <p className="wb-ecosystem-meta" role="status">{copy.loading}</p> : null}
    {tab === "servers" ? <ul className="wb-ecosystem-list">
      {servers.map((status) => {
        const { item } = status;
        const tools = listedMcpPermissions(status);
        return <li key={item.id} className="wb-ecosystem-server">
          <div className="wb-ecosystem-header">
            <CandidateDetails item={item} copy={copy} />
            <span className="wb-ecosystem-status" data-state={status.connection}>{item.enabled ? copy.enabled : copy.disabled} · {copy[status.connection]}</span>
          </div>
          <div className="wb-ecosystem-actions">
            {item.enabled ? <>
              <button className="wb-btn" type="button" disabled={busy || status.connection === "connecting"} onClick={() => void run(() => api.diagnose({ id: item.id }))}>{copy.diagnose}</button>
              {status.connection === "connected" || status.connection === "connecting" ? <button className="wb-btn" type="button" disabled={busy}
                onClick={() => void run(() => api.disconnect({ id: item.id }))}>{copy.disconnect}</button> : null}
              <button className="wb-btn" type="button" disabled={busy} onClick={() => void run(() => api.setServerEnabled({
                id: item.id, revision: item.revision, enabled: false,
              }))}>{copy.disable}</button>
            </> : canEnableMcp(status) ? <button className="wb-btn" type="button" disabled={busy} onClick={() => {
              setError(undefined); setDialog({ kind: "authorize", status });
            }}>{copy.enable}</button> : <p className="wb-ecosystem-meta">{copy.unverifiedOrigin}</p>}
          </div>
          {status.issue ? <p className="wb-ecosystem-meta">{issueText(copy, status.issue)}</p> : null}
          {status.protocolVersion ? <p className="wb-ecosystem-meta">{copy.protocol} <code>{status.protocolVersion}</code>
            {status.timings ? " · " + (status.timings.connectionMs + status.timings.discoveryMs) + " " + copy.ms +
              " · " + status.timings.definitionBytes + " " + copy.schemaBytes : ""}</p> : null}
          {item.enabled && (status.tools || tools.length) ? <details className="wb-disclosure wb-ecosystem-tools" open={tools.length > 0}>
            <summary>{copy.toolApproval} · {tools.length}</summary>
            {tools.length ? <ul>{tools.map((tool) => <li key={tool.name}>
              <div><code>{tool.name}</code>{tool.enabled ? <small>{copy.granted}</small> : null}
                {tool.stale ? <small>{copy.staleGrant}</small> : null}</div>
              <div className="wb-ecosystem-actions">
                {tool.canEnable && tool.definitionHash ? <button className="wb-btn" type="button" disabled={busy} onClick={() => void run(() => api.setToolEnabled({
                  id: item.id, revision: item.revision, name: tool.name, enabled: true, definitionHash: tool.definitionHash!,
                }))}>{copy.approve}</button> : null}
                {tool.canRevoke ? <button className="wb-btn" type="button" disabled={busy} onClick={() => void run(() => api.setToolEnabled({
                  id: item.id, revision: item.revision, name: tool.name, enabled: false,
                }))}>{copy.revoke}</button> : null}
              </div>
            </li>)}</ul> : <p className="wb-ecosystem-meta">{copy.noTools}</p>}
          </details> : null}
        </li>;
      })}
      {loaded && !servers.length ? <li className="wb-ecosystem-meta">{copy.empty}</li> : null}
    </ul> : <ul className="wb-ecosystem-list wb-ecosystem-imported">
      {imported.map((item) => <li key={item.id}>
        <CandidateDetails item={item} copy={copy} />
        {item.kind === "project" && onOpenProject ? <button className="wb-btn" type="button" disabled={busy}
          onClick={() => void run(() => Promise.resolve(onOpenProject({ id: item.id, revision: item.revision })), undefined, false)}>
          <FolderOpen size={14} />{copy.openProject}</button> : null}
      </li>)}
      {loaded && !imported.length ? <li className="wb-ecosystem-meta">{copy.noImported}</li> : null}
    </ul>}
    {dialog?.kind === "preview" ? <ImportPreview copy={copy} result={dialog.result} busy={busy} issue={issue} close={close}
      accept={(input) => run(() => api.importSelection(input), () => { setDialog(undefined); })} /> : null}
    {dialog?.kind === "authorize" ? <AuthorizeServer copy={copy} status={dialog.status} busy={busy} issue={issue} close={close}
      accept={(input) => run(() => api.setServerEnabled(input), () => { setDialog(undefined); })} /> : null}
  </section>;
}
