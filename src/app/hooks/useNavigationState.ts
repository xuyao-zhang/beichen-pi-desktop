import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { switchThemeAtomically, syncDocumentTheme } from "../../themeSwitch";
import { useAmbientListeners } from "../../ambient/useAmbientListeners";
import type { CustomizeTab } from "../../customize/CustomizePage";
import type { ArtifactMetadata } from "../../../electron/artifacts/contracts";
import type { WorkbenchPermissionStatus } from "../../permissionTypes";
import { matchesWorkbenchQuery, setWorkbenchInspector, type WorkbenchLayout, type WorkbenchPane, type WorkbenchView } from "./workbenchLayoutLite";
import type { BootstrapData, SessionInfo, VisualTheme, WindowConfig, WorkbenchSession, WorkbenchTask } from "../../types";

export function useWorkbenchSessions(
  enabled: boolean,
  fallback: SessionInfo[],
  query: string,
  archived: boolean,
  revision: number | string,
) {
  const canLoad = enabled && typeof window.beichen.listWorkbenchSessions === "function";
  const view = JSON.stringify([query.trim(), archived]);
  const key = JSON.stringify([view, revision]);
  const [response, setResponse] = useState<{ key: string; view: string; sessions: WorkbenchSession[] } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const local = useMemo(() => archived ? [] : fallback
    .filter((session) => matchesWorkbenchQuery(query, session.title, session.cwd))
    .map((session) => ({ ...session, pinned: false, archived: false })), [archived, fallback, query]);
  useEffect(() => {
    const load = window.beichen.listWorkbenchSessions;
    if (!canLoad || !load) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void load({ query: query.trim() || undefined, includeArchived: archived }).then(
        (sessions) => {
          if (!active) return;
          setResponse({ key, view, sessions: sessions.filter((session) => session.archived === archived) });
          setFailure(null);
        },
        (error: unknown) => { if (active) setFailure({ key, message: error instanceof Error ? error.message : String(error) }); },
      );
    }, query.trim() ? 120 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [archived, canLoad, key, query, view]);
  const shown = canLoad && response?.view === view ? response.sessions : undefined;
  return {
    sessions: shown ?? local,
    loading: canLoad && !shown && failure?.key !== key,
    error: canLoad && failure?.key === key ? failure.message : "",
  };
}

export function useWorkbenchTasks(enabled: boolean) {
  const [tasks, setTasks] = useState<WorkbenchTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const refresh = useCallback(() => retry((value) => value + 1), []);
  useEffect(() => {
    const load = window.beichen.listWorkbenchTasks;
    if (!enabled || !load) return;
    let disposed = false;
    let running = false;
    let invalidated = false;
    const fetchTasks = async () => {
      if (running) { invalidated = true; return; }
      running = true;
      try {
        do {
          invalidated = false;
          try {
            const next = await load();
            if (disposed) return;
            setTasks(next);
            setLoaded(true);
            setError("");
          } catch (failure) {
            if (disposed) return;
            setError(failure instanceof Error ? failure.message : String(failure));
          }
        } while (invalidated && !disposed);
      } finally {
        running = false;
        if (!disposed) setLoading(false);
      }
    };
    setLoading(true);
    const unsubscribe = window.beichen.onWorkbenchTasks?.(() => void fetchTasks());
    void fetchTasks();
    const stop = () => { disposed = true; };
    window.addEventListener("pagehide", stop);
    return () => {
      disposed = true;
      window.removeEventListener("pagehide", stop);
      unsubscribe?.();
    };
  }, [attempt, enabled]);
  return { tasks, loading, loaded, error, refresh };
}

export function useWorkbenchCapabilities({
  fullCode,
  config,
  sessionId,
  indexScope,
  permissionScope,
  switching,
  workbenchRevision,
  workflowVisible,
  reviewChangesAvailable,
  isStreaming,
  prefs,
  workbenchLayout,
  workbenchView,
  maxPane,
  updateWorkbenchLayout,
}: {
  fullCode: boolean;
  config: WindowConfig | null;
  sessionId?: string;
  indexScope: string;
  permissionScope: string;
  switching: boolean;
  workbenchRevision: number;
  workflowVisible: boolean;
  reviewChangesAvailable: boolean;
  isStreaming: boolean;
  prefs: Record<string, any>;
  workbenchLayout: WorkbenchLayout;
  workbenchView: WorkbenchView;
  maxPane: WorkbenchPane | null;
  updateWorkbenchLayout: (change: (layout: WorkbenchLayout) => WorkbenchLayout) => void;
}) {
  const [ecosystemReadyScope, setEcosystemReadyScope] = useState<string>();
  const [documentReadyScope, setDocumentReadyScope] = useState<string>();
  const [operatorReadyScope, setOperatorReadyScope] = useState<string>();
  const [workflowPlans, setWorkflowPlans] = useState<{ scope: string; items: ArtifactMetadata<"plan">[] }>();
  const [permissions, setPermissions] = useState<{ scope: string; status: WorkbenchPermissionStatus } | null>(null);
  const [managedSessionScope, setManagedSessionScope] = useState("");
  const [changesSummary, setChangesSummary] = useState<{ scope: string; branch?: string; added: number; removed: number; files: number } | null>(null);

  const candidateEcosystem = fullCode ? window.beichen.ecosystem : undefined;
  const candidateOperator = fullCode && sessionId ? window.beichen.operator : undefined;
  const candidateDocuments = fullCode ? window.beichen.documents : undefined;
  const changesApi = reviewChangesAvailable && sessionId ? window.beichen.listWorkbenchChanges : undefined;

  useEffect(() => {
    if (!candidateEcosystem) return;
    let active = true;
    void candidateEcosystem.available().then((ready) => {
      if (active) setEcosystemReadyScope(ready ? indexScope : undefined);
    }, () => { if (active) setEcosystemReadyScope(undefined); });
    return () => { active = false; };
  }, [candidateEcosystem, indexScope, switching]);

  useEffect(() => {
    if (!candidateOperator) return;
    let active = true;
    void candidateOperator.available().then((ready) => {
      if (active) setOperatorReadyScope(ready ? indexScope : undefined);
    }, () => { if (active) setOperatorReadyScope(undefined); });
    return () => { active = false; };
  }, [candidateOperator, indexScope, switching]);

  useEffect(() => {
    if (!candidateDocuments) return;
    let active = true;
    void candidateDocuments.available().then((ready) => {
      if (active) setDocumentReadyScope(ready ? indexScope : undefined);
    }, () => { if (active) setDocumentReadyScope(undefined); });
    return () => { active = false; };
  }, [candidateDocuments, indexScope, switching]);

  useEffect(() => {
    const list = window.beichen.listWorkbenchArtifacts;
    if (!workflowVisible || !list) return;
    let active = true;
    let generation = 0;
    const refresh = () => {
      if (!active) return;
      const issued = ++generation;
      void list().then((items) => {
        if (active && generation === issued) {
          setWorkflowPlans({ scope: indexScope, items: items.filter((item): item is ArtifactMetadata<"plan"> => item.kind === "plan") });
        }
      }, () => { if (active && generation === issued) setWorkflowPlans(undefined); });
    };
    refresh();
    const remove = window.beichen.onWorkbenchArtifactsChanged?.(refresh);
    return () => { active = false; remove?.(); };
  }, [indexScope, workflowVisible]);

  useEffect(() => {
    const inspect = window.beichen.getWorkbenchPermissions;
    if (!fullCode || !inspect) return;
    let current = true;
    const load = () => void inspect().then(
      (status) => { if (current) setPermissions({ scope: permissionScope, status }); },
      () => { if (current) setPermissions(null); },
    );
    load();
    const stopSafety = window.beichen.safety?.onChanged(load);
    return () => { current = false; stopSafety?.(); };
  }, [fullCode, permissionScope, workbenchRevision]);

  useEffect(() => {
    const inspect = window.beichen.getWorkbenchCapabilities;
    const cwd = config?.cwd;
    if (!fullCode || !cwd || !inspect || !window.beichen.createManagedWorkbenchSession) return;
    let current = true;
    void inspect().then(
      (capability) => { if (current) setManagedSessionScope(capability.worktreeFork ? cwd : ""); },
      () => { if (current) setManagedSessionScope(""); },
    );
    return () => { current = false; };
  }, [config?.cwd, fullCode, workbenchRevision]);

  const runStartFiles = useRef<number | null>(null);
  const autoOpenChanges = useRef<() => void>(() => undefined);
  autoOpenChanges.current = () => {
    if (prefs["interface.inspectorAutoOpen"] && !workbenchLayout.inspector && workbenchView === "code" && !maxPane) {
      updateWorkbenchLayout((layout) => setWorkbenchInspector(layout, "changes"));
    }
  };
  useEffect(() => {
    if (isStreaming) runStartFiles.current = changesSummary?.scope === indexScope ? changesSummary.files : 0;
  }, [isStreaming]);
  useEffect(() => {
    if (!changesApi || isStreaming) return;
    let live = true;
    const scope = indexScope;
    const timer = window.setTimeout(() => {
      void changesApi().then((value) => {
        if (!live) return;
        const files = value.totals?.files ?? value.entries.length;
        setChangesSummary({ scope, branch: value.branch ?? undefined, files, added: value.totals?.added ?? 0, removed: value.totals?.removed ?? 0 });
        const before = runStartFiles.current;
        runStartFiles.current = null;
        if (before !== null && files > before) autoOpenChanges.current();
      }, () => { if (live) setChangesSummary(null); });
    }, 250);
    return () => { live = false; window.clearTimeout(timer); };
  }, [changesApi, indexScope, isStreaming, workbenchRevision]);

  return {
    ecosystemApi: candidateEcosystem && ecosystemReadyScope === indexScope ? candidateEcosystem : undefined,
    operatorApi: candidateOperator && operatorReadyScope === indexScope ? candidateOperator : undefined,
    documentsApi: candidateDocuments && documentReadyScope === indexScope ? candidateDocuments : undefined,
    workflowPlans,
    permissionStatus: fullCode && permissions?.scope === permissionScope ? permissions.status : null,
    canCreateManaged: fullCode && Boolean(window.beichen.createManagedWorkbenchSession) && managedSessionScope === config?.cwd,
    changes: changesSummary?.scope === indexScope ? changesSummary : null,
  };
}

export function useShellWindowEffects({
  config,
  bootstrap,
  theme,
  appearance,
  pluginThemeId,
  prefs,
  reviewFilesAvailable,
  openIndexSource,
  openMissionTask,
  openSettingsTab,
  setCustomizeTab,
  setWorkbenchView,
  setMaxPane,
  setInput,
  focusComposer,
}: {
  config: WindowConfig | null;
  bootstrap: BootstrapData | null;
  theme: VisualTheme;
  appearance: { style?: object; "data-theme-dark"?: "true" | "false" } & object;
  pluginThemeId?: string;
  prefs: Record<string, any>;
  reviewFilesAvailable: boolean;
  openIndexSource: (location: { path: string; line?: number; column?: number }) => void;
  openMissionTask: (sessionId: string) => Promise<void>;
  openSettingsTab: (tab: string) => void;
  setCustomizeTab: Dispatch<SetStateAction<CustomizeTab>>;
  setWorkbenchView: Dispatch<SetStateAction<WorkbenchView>>;
  setMaxPane: Dispatch<SetStateAction<WorkbenchPane | null>>;
  setInput: (next: string | ((input: string) => string)) => void;
  focusComposer: () => void;
}) {
  const openFileReferenceRef = useRef<(ref: { path: string; line?: number; column?: number }) => boolean>(() => false);
  openFileReferenceRef.current = (ref) => {
    if (!ref?.path || !config?.cwd || !reviewFilesAvailable) return false;
    const raw = ref.path.trim();
    if (!raw) return false;
    const normalizedCwd = config.cwd.replace(/\\/g, "/").replace(/\/+$/, "");
    let normalized = raw.replace(/\\/g, "/");
    if (normalizedCwd && normalized.toLowerCase().startsWith(`${normalizedCwd.toLowerCase()}/`)) {
      normalized = normalized.slice(normalizedCwd.length + 1);
    } else if (/^[A-Za-z]:\//.test(normalized) || normalized.startsWith("/")) {
      return false;
    }
    normalized = normalized.replace(/^\.\//, "");
    if (!normalized) return false;
    openIndexSource({ path: normalized, line: ref.line, column: ref.column });
    return true;
  };

  useEffect(() => {
    const onOpenFileRef = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; line?: number; column?: number }>).detail;
      if (detail?.path && openFileReferenceRef.current({ path: detail.path, line: detail.line, column: detail.column })) {
        event.preventDefault();
      }
    };
    window.addEventListener("beichen:open-file-reference", onOpenFileRef);
    return () => window.removeEventListener("beichen:open-file-reference", onOpenFileRef);
  }, []);

  useEffect(() => {
    const open = (event: Event) => {
      const tab = (event as CustomEvent<{ tab?: string }>).detail?.tab;
      const known: CustomizeTab[] = ["plugins", "agents", "skills", "mcp", "rules", "memory", "commands"];
      const next = tab === "instructions" ? "rules" : known.find((item) => item === tab);
      if (next) setCustomizeTab(next);
      setWorkbenchView("customize");
      setMaxPane(null);
    };
    window.addEventListener("beichen:open-customize", open);
    return () => window.removeEventListener("beichen:open-customize", open);
  }, [setCustomizeTab, setMaxPane, setWorkbenchView]);

  useAmbientListeners({
    onOpenSession: (sessionId) => { void openMissionTask(sessionId).catch(() => undefined); },
    onOpenSettings: (tab) => { openSettingsTab(tab || "general"); },
    onOpenPlugin: () => { setCustomizeTab("plugins"); setWorkbenchView("customize"); setMaxPane(null); },
    onQuickChatPromote: (payload) => {
      setWorkbenchView("code");
      setMaxPane(null);
      setInput(payload.prompt);
      focusComposer();
    },
  });

  const themeKey = `${theme}|${pluginThemeId ?? ""}|${prefs["appearance.accent"]}|${String(appearance["data-theme-dark"] ?? "")}`;
  const lastThemeKey = useRef("");
  useLayoutEffect(() => {
    syncDocumentTheme(appearance);
    if (!lastThemeKey.current) {
      lastThemeKey.current = themeKey;
      return;
    }
    if (lastThemeKey.current === themeKey) return;
    lastThemeKey.current = themeKey;
    switchThemeAtomically(() => syncDocumentTheme(appearance));
  }, [appearance, themeKey]);

  useEffect(() => {
    const set = window.beichen.setTitleBarOverlay;
    if (!set) return;
    const frame = window.requestAnimationFrame(() => {
      const shellNode = document.querySelector<HTMLElement>(".app-shell");
      if (!shellNode) return;
      const probe = document.createElement("span");
      shellNode.append(probe);
      const resolve = (token: string) => {
        probe.style.color = `var(${token})`;
        const match = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g);
        return match ? "#" + match.slice(0, 3).map((part) => Math.round(Number(part)).toString(16).padStart(2, "0")).join("") : "";
      };
      const color = resolve("--wb-canvas");
      const symbolColor = resolve("--wb-muted");
      probe.remove();
      const height = prefs["appearance.density"] === "compact" ? 40 : prefs["appearance.density"] === "spacious" ? 48 : 44;
      if (color && symbolColor) void set({ color, symbolColor, height }).catch(() => undefined);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [theme, pluginThemeId, prefs, bootstrap]);
}
