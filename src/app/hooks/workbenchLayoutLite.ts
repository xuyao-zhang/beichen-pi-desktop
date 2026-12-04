import type { ConfigureTab, InspectorTab, WidthPane, WorkbenchLayout, WorkbenchPane, WorkbenchView } from "../../workbenchState";
import type { WorkbenchSession } from "../../types";

export type { ConfigureTab, InspectorTab, WidthPane, WorkbenchLayout, WorkbenchPane, WorkbenchView };

export const CONFIGURE_TABS: readonly ConfigureTab[] = ["rules", "skills", "ecosystem", "web"];
export const isConfigureTab = (tab: string): tab is ConfigureTab => (CONFIGURE_TABS as readonly string[]).includes(tab);
export const WORKBENCH_PANE_DRAG = "application/x-beichen-pane";

export const PANEL_BOUNDS = {
  navigation: { min: 184, max: 400 },
  inspector: { min: 224, max: 960 },
};

export const DEFAULT_WORKBENCH_LAYOUT: WorkbenchLayout = {
  navigation: true,
  inspector: null,
  navigationWidth: 248,
  inspectorWidth: 360,
  inspectorSide: "end",
  density: "comfortable",
  closed: [],
  shell: 4,
};

const INSPECTOR_TABS: InspectorTab[] = [
  "details", "worktrees", "files", "documents", "changes", "index", "operator", "archives",
  "rewind", "browser", "browser-verification", "artifacts", "side-chat", "terminal", "publish",
  "project", "memory",
];

type WorkbenchStateModule = typeof import("../../workbenchState");
let fullStateModule: WorkbenchStateModule | null = null;
export function registerWorkbenchStateModule(mod: WorkbenchStateModule) {
  fullStateModule = mod;
}

export function clampPaneWidth(pane: WidthPane, width: number) {
  const { min, max } = PANEL_BOUNDS[pane];
  return Number.isFinite(width) ? Math.max(min, Math.min(max, Math.round(width))) : DEFAULT_WORKBENCH_LAYOUT[`${pane}Width`];
}

export function workbenchLayoutKey(workspace: string) {
  const normalized = /^[a-z]:[\\/]|^\\\\/i.test(workspace)
    ? workspace.replace(/\\/g, "/").toLowerCase()
    : workspace;
  return `beichen-workbench-layout-v1:${normalized.replace(/\/+$/, "")}`;
}

export function parseWorkbenchLayout(serialized: string | null): WorkbenchLayout {
  if (fullStateModule) return fullStateModule.parseWorkbenchLayout(serialized);
  if (!serialized) return DEFAULT_WORKBENCH_LAYOUT;
  try {
    const value: (Partial<Omit<WorkbenchLayout, "inspector" | "closed">> & { inspector?: string | null; closed?: string[] }) | null = JSON.parse(serialized);
    if (!value) return DEFAULT_WORKBENCH_LAYOUT;
    const legacy = value.shell !== 4;
    const inspector = value.inspector === null || value.inspector === undefined ? null
      : INSPECTOR_TABS.includes(value.inspector as InspectorTab) ? value.inspector as InspectorTab : null;
    return {
      navigation: value.navigation !== false,
      inspector,
      navigationWidth: clampPaneWidth("navigation", Number(value.navigationWidth ?? NaN)),
      inspectorWidth: clampPaneWidth("inspector", Number(value.inspectorWidth ?? NaN)),
      inspectorSide: value.inspectorSide === "start" ? "start" : "end",
      density: value.density === "compact" ? "compact" : "comfortable",
      closed: Array.isArray(value.closed)
        ? value.closed.filter((pane): pane is "navigation" | InspectorTab => pane === "navigation" || INSPECTOR_TABS.includes(pane as InspectorTab)).slice(-7)
        : [],
      shell: 4,
      ...(!legacy && value.dock ? { dock: value.dock } : {}),
    };
  } catch {
    return DEFAULT_WORKBENCH_LAYOUT;
  }
}

export function toggleWorkbenchNavigation(layout: WorkbenchLayout): WorkbenchLayout {
  return {
    ...layout,
    navigation: !layout.navigation,
    closed: layout.navigation ? [...layout.closed.filter((pane) => pane !== "navigation"), "navigation"] : layout.closed.filter((pane) => pane !== "navigation"),
  };
}

export function setWorkbenchInspector(layout: WorkbenchLayout, inspector: InspectorTab | null): WorkbenchLayout {
  if (fullStateModule) return fullStateModule.setWorkbenchInspector(layout, inspector);
  const closed = layout.closed.filter((pane) => pane !== inspector && pane !== layout.inspector);
  if (!inspector && layout.inspector) closed.push(layout.inspector);
  return { ...layout, inspector, closed };
}

export function openWorkbenchInspector(layout: WorkbenchLayout): WorkbenchLayout {
  if (fullStateModule) return fullStateModule.openWorkbenchInspector(layout);
  return setWorkbenchInspector(layout, "details");
}

export function restoreWorkbenchPanel(layout: WorkbenchLayout): WorkbenchLayout {
  if (fullStateModule) return fullStateModule.restoreWorkbenchPanel(layout);
  const pane = layout.closed.at(-1);
  if (!pane) return layout;
  const closed = layout.closed.slice(0, -1);
  return pane === "navigation" ? { ...layout, navigation: true, closed } : { ...layout, inspector: pane, closed };
}

export function matchesWorkbenchQuery(query: string, ...parts: string[]) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const haystack = parts.join(" ").toLocaleLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export function arrangeWorkbenchSessions(sessions: WorkbenchSession[]) {
  const ordered = [...sessions].sort((left, right) => Number(right.pinned) - Number(left.pinned) || right.updatedAt - left.updatedAt);
  const children = new Map<string, WorkbenchSession[]>();
  const listed = new Set(ordered.map((session) => session.id));
  for (const session of ordered) {
    if (!session.pinned && session.parentSessionId && listed.has(session.parentSessionId)) {
      const siblings = children.get(session.parentSessionId) ?? [];
      siblings.push(session);
      children.set(session.parentSessionId, siblings);
    }
  }
  const result: Array<{ session: WorkbenchSession; depth: number }> = [];
  const seen = new Set<string>();
  function visit(session: WorkbenchSession, depth: number) {
    if (seen.has(session.id)) return;
    seen.add(session.id);
    result.push({ session, depth });
    for (const child of children.get(session.id) ?? []) visit(child, Math.min(3, depth + 1));
  }
  for (const session of ordered) {
    if (session.pinned || !session.parentSessionId || !listed.has(session.parentSessionId)) visit(session, 0);
  }
  for (const session of ordered) visit(session, 0);
  return result;
}
