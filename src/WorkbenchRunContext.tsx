import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BrainCircuit, Cpu, FolderTree, GitBranch, Globe, Layers, Monitor, RefreshCw, Shield, ShieldAlert, ShieldQuestion, WifiOff, X } from "lucide-react";
import type { Locale } from "./types";
import type { ProjectReference } from "./projectSetTypes";
import type { WorkbenchRunContext, WorkbenchRunContextApi } from "./runContextTypes";
import { friendlyIssue, issueCode, permissionModeLabel, thinkingLevelLabel } from "./projectEnvironmentCopy";
import { projectEnvironmentLabelsFor } from "./projectEnvironmentLabels.ts";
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
  const text = projectEnvironmentLabelsFor(locale);
  if (!references.length) return null;
  return <ul className="wb-project-ref-chips" aria-label={text.attachedRefs} title={text.sendRefs}>
    {references.map((reference, index) => <li key={`${reference.rootId}:${reference.path}:${reference.startLine}`}>
      <FolderTree size={12} aria-hidden="true" />
      <code>{reference.path}:{reference.startLine}</code>
      <button type="button" aria-label={`${text.removeRef} · ${reference.path}`} title={text.removeRef} onClick={() => onRemove(index)}><X size={11} /></button>
    </li>)}
  </ul>;
}
