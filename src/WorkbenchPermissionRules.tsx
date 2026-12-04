import { useCallback, useEffect, useId, useState } from "react";
import { PaneSelect } from "./design/MenuSelect";
import { Download, FolderLock, ShieldCheck, Trash2 } from "lucide-react";
import type { Locale } from "./types";
import type { PermissionRuleEffect, PermissionRules, SafetyApi, SafetyStatus } from "./safetyTypes";
import { permissionRulesCopy } from "./permissionCopy";
import "./permissions.css";

export { permissionRulesCopy };

const EFFECTS: PermissionRuleEffect[] = ["deny", "ask", "allow"];
type RuleScope = "user" | "project";

interface ProjectRulesSnapshot {
  trusted: boolean;
  path: string;
  rules: PermissionRules;
  merged: PermissionRules;
}

interface ImportSource {
  source: "claude" | "codex";
  path: string;
  rules: PermissionRules;
}

function countRules(rules: PermissionRules): number {
  return rules.deny.length + rules.ask.length + rules.allow.length;
}

/** Settings → Permissions & safety → Permission rules. */
export function WorkbenchPermissionRules({ api, locale, status, onStatus }: {
  api: SafetyApi;
  locale: Locale;
  status: SafetyStatus;
  onStatus: (status: SafetyStatus) => void;
}) {
  const text = permissionRulesCopy[locale];
  const titleId = useId();
  const effectId = useId();
  const ruleId = useId();
  const hintId = useId();
  const bridge = typeof window !== "undefined" ? window.beichen?.permissionRules : undefined;

  const [scope, setScope] = useState<RuleScope>("user");
  const [effect, setEffect] = useState<PermissionRuleEffect>("deny");
  const [rule, setRule] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [project, setProject] = useState<ProjectRulesSnapshot | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importScanned, setImportScanned] = useState(false);
  const [importSources, setImportSources] = useState<ImportSource[]>([]);

  const userRules: PermissionRules = status.permissionRules ?? { deny: [], ask: [], allow: [] };
  const activeRules: PermissionRules = scope === "project" ? (project?.rules ?? { deny: [], ask: [], allow: [] }) : userRules;

  const refreshProject = useCallback(async () => {
    if (!bridge?.projectInspect) return;
    try {
      const snapshot = await bridge.projectInspect();
      setProject(snapshot);
    } catch {
      setProject(null);
    }
  }, [bridge]);

  useEffect(() => { setMessage(null); }, [locale]);
  useEffect(() => { void refreshProject(); }, [refreshProject, status.permissionRules, status.trust]);

  if (!api.setPermissionRules) return null;

  const save = async (next: PermissionRules) => {
    setBusy(true);
    setMessage(null);
    try {
      if (scope === "project") {
        if (!bridge?.projectSave) return false;
        await bridge.projectSave(next);
        await refreshProject();
      } else {
        onStatus(await api.setPermissionRules!(next));
      }
      setMessage({ kind: "ok", text: text.saved });
      return true;
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      setMessage({ kind: "error", text: /permission_rule_invalid/.test(code) ? text.invalid : text.failed });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const value = rule.trim();
    if (!value) return;
    if (activeRules[effect].includes(value)) { setMessage({ kind: "error", text: text.duplicate }); return; }
    if (await save({ ...activeRules, [effect]: [...activeRules[effect], value] })) setRule("");
  };

  const scanImport = async () => {
    if (!bridge?.previewImport) return;
    setImportBusy(true);
    setMessage(null);
    try {
      const result = await bridge.previewImport();
      setImportSources(Array.isArray(result?.sources) ? result.sources : []);
      setImportScanned(true);
    } catch {
      setMessage({ kind: "error", text: text.importFailed });
    } finally {
      setImportBusy(false);
    }
  };

  const applyImport = async (target: RuleScope, rulesToImport: PermissionRules) => {
    if (!bridge?.importRules) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await bridge.importRules({ target, rules: rulesToImport });
      if (target === "user") {
        onStatus(await api.status());
      } else {
        await refreshProject();
      }
      setMessage({ kind: "ok", text: result.added > 0 ? text.importAdded(result.added) : text.importNoNew });
    } catch {
      setMessage({ kind: "error", text: text.importApplyFailed });
    } finally {
      setBusy(false);
    }
  };

  const canEditProject = Boolean(bridge?.projectSave && project?.path);

  return (
    <section className="wb-safety-card wb-permission-rules" aria-labelledby={titleId}>
      <header>
        <strong id={titleId}>{text.title}</strong>
        {bridge?.projectInspect ? (
          <div className="wb-segmented wb-permission-scope" role="tablist" aria-label={text.scopeLabel}>
            {(["user", "project"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                className="wb-tab"
                aria-selected={scope === tab}
                onClick={() => { setScope(tab); setMessage(null); }}
              >
                {text.scopes[tab]}
              </button>
            ))}
          </div>
        ) : null}
      </header>
      <p>{text.intro}</p>

      {scope === "project" ? (
        <div className="wb-permission-project-meta" data-trusted={project?.trusted ? "true" : "false"}>
          {project?.path ? (
            <>
              <div className="wb-permission-project-status">
                {project.trusted ? <ShieldCheck size={14} aria-hidden="true" /> : <FolderLock size={14} aria-hidden="true" />}
                <span>{project.trusted ? text.projectTrusted : text.projectUntrusted}</span>
              </div>
              <div className="wb-permission-project-path">
                <span>{text.projectPathLabel}</span>
                <code className="wb-path" title={project.path}>{project.path}</code>
              </div>
              <small className="wb-permission-merged-summary">
                {text.mergedSummary(project.merged.deny.length, project.merged.ask.length, project.merged.allow.length)}
              </small>
            </>
          ) : (
            <p>{text.projectUnavailable}</p>
          )}
        </div>
      ) : null}

      {scope === "user" || canEditProject ? (
        <>
          {EFFECTS.map((group) => (
            <div key={group} className="wb-permission-rule-group" data-effect={group}>
              <h4>{text.effects[group]}</h4>
              {activeRules[group].length ? (
                <ul aria-label={text.effects[group]}>
                  {activeRules[group].map((item) => (
                    <li key={item}>
                      <code>{item}</code>
                      <button className="wb-icon-btn" type="button" disabled={busy} aria-label={text.remove(item)} title={text.remove(item)}
                        onClick={() => void save({ ...activeRules, [group]: activeRules[group].filter((entry) => entry !== item) })}>
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="wb-permission-rule-empty">{text.empty}</p>}
            </div>
          ))}
          <form className="wb-permission-rule-form" onSubmit={(event) => { event.preventDefault(); void add(); }}>
            <label htmlFor={effectId}>{text.effectLabel}</label>
            <PaneSelect id={effectId} label={text.effectLabel} value={effect} disabled={busy} onChange={(next) => setEffect(next as PermissionRuleEffect)}>
              {EFFECTS.map((group) => <option key={group} value={group}>{text.effects[group]}</option>)}
            </PaneSelect>
            <label htmlFor={ruleId}>{text.ruleLabel}</label>
            <input id={ruleId} value={rule} disabled={busy} placeholder={text.placeholder} aria-describedby={hintId} spellCheck={false}
              autoComplete="off" onChange={(event) => setRule(event.currentTarget.value)} />
            <button className="wb-btn wb-btn--primary" type="submit" disabled={busy || !rule.trim()}>{text.add}</button>
          </form>
          <small id={hintId} className="wb-permission-rule-syntax">{text.syntax}</small>
        </>
      ) : null}

      {bridge?.previewImport ? (
        <div className="wb-permission-import">
          <div className="wb-permission-import-head">
            <div>
              <h4>{text.importTitle}</h4>
              <p>{text.importHint}</p>
            </div>
            <button className="wb-btn" type="button" disabled={busy || importBusy} onClick={() => void scanImport()}>
              <Download size={13} aria-hidden="true" />
              <span>{importBusy ? text.importScanning : text.importScan}</span>
            </button>
          </div>
          {importScanned && !importSources.length ? <p className="wb-permission-import-empty">{text.importNone}</p> : null}
          {importSources.length ? (
            <ul className="wb-permission-import-list">
              {importSources.map((item) => (
                <li key={item.path} className="wb-permission-import-item">
                  <div className="wb-permission-import-meta">
                    <span className="wb-badge">{text.importSourceLabel[item.source]}</span>
                    <span className="wb-permission-import-count">{text.ruleCount(countRules(item.rules))}</span>
                    <code className="wb-path" title={item.path}>{item.path}</code>
                  </div>
                  <div className="wb-permission-import-preview">
                    {EFFECTS.flatMap((group) => item.rules[group].map((entry) => (
                      <code key={`${group}:${entry}`} data-effect={group}>
                        {text.effects[group]}: {entry}
                      </code>
                    )))}
                  </div>
                  <div className="wb-permission-import-actions">
                    <button className="wb-btn" type="button" disabled={busy} onClick={() => void applyImport("user", item.rules)}>
                      {text.importToUser}
                    </button>
                    {canEditProject ? (
                      <button className="wb-btn wb-btn--primary" type="button" disabled={busy} onClick={() => void applyImport("project", item.rules)}>
                        {text.importToProject}
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {message ? <p className={message.kind === "error" ? "wb-safety-error" : "wb-safety-note"} role={message.kind === "error" ? "alert" : "status"}>
        {message.text}</p> : null}
    </section>
  );
}
