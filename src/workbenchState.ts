import { textFromContent } from "./messageUtils.ts";
import { typedPromptText } from "./composerAssistProjection.ts";
import type { AgentMessage, ToolRun, WorkbenchSession, WorkbenchSessionTree } from "./types.ts";
import { firstDockGroup, groupForPane, revealDockPane, type DockLayout } from "./workbench-dock/dockLayout.ts";
import { defaultInspectorDock, parseInspectorDock } from "./workbench-dock/inspectorDock.ts";

export type WorkbenchPane = "navigation" | "conversation" | "inspector";
export type InspectorTab = "details" | "worktrees" | "files" | "documents" | "changes" | "index" | "operator" | "archives" | "rewind" | "browser" | "browser-verification" | "artifacts" | "side-chat" | "terminal" | "publish" | "project" | "memory";
/** Configuration that used to be inspector tabs; their entries open Customize or Settings (spec §4.5). */
export type ConfigureTab = "rules" | "skills" | "ecosystem" | "web";
export const CONFIGURE_TABS: readonly ConfigureTab[] = ["rules", "skills", "ecosystem", "web"];
export const isConfigureTab = (tab: string): tab is ConfigureTab => (CONFIGURE_TABS as readonly string[]).includes(tab);
export type WorkbenchView = "code" | "mission" | "workflow" | "automation" | "customize";
export const WORKBENCH_PANE_DRAG = "application/x-beichen-pane";

export const PANEL_BOUNDS = {
  navigation: { min: 184, max: 400 },
  inspector: { min: 224, max: 960 },
};

export interface WorkbenchLayout {
  navigation: boolean;
  inspector: InspectorTab | null;
  navigationWidth: number;
  inspectorWidth: number;
  inspectorSide: "start" | "end";
  density: "comfortable" | "compact";
  closed: Array<"navigation" | InspectorTab>;
  /** Inspector panel arrangement; absent until the first pane opens. Only open panes are placed. */
  dock?: DockLayout;
  /** Layout schema of the round-4 shell (closed-by-default inspector, open-panes tab strip). */
  shell?: 4;
}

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

export type WidthPane = keyof typeof PANEL_BOUNDS;
const INSPECTOR_TABS: InspectorTab[] = ["details", "worktrees", "files", "documents", "changes", "index", "operator", "archives", "rewind", "browser", "browser-verification", "artifacts", "side-chat", "terminal", "publish", "project", "memory"];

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
  if (!serialized) return DEFAULT_WORKBENCH_LAYOUT;
  try {
    const value: (Partial<Omit<WorkbenchLayout, "inspector" | "closed">> & { inspector?: string | null; closed?: string[] }) | null = JSON.parse(serialized);
    if (!value) return DEFAULT_WORKBENCH_LAYOUT;
    // Round 4: layouts saved by earlier builds had the inspector open on "Overview" by default and every
    // pane as a tab. They migrate once: Overview (the old default) closes the inspector, and the tab strip
    // starts again from the open pane only.
    const legacy = value.shell !== 4;
    const inspector = value.inspector === null || value.inspector === undefined ? null
      : INSPECTOR_TABS.includes(value.inspector as InspectorTab) ? value.inspector as InspectorTab : null;
    const saved: Partial<WorkbenchLayout> = { inspector, dock: legacy ? undefined : value.dock };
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
      ...parsedInspectorDock(saved),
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
  const closed = layout.closed.filter((pane) => pane !== inspector && pane !== layout.inspector);
  if (!inspector && layout.inspector) closed.push(layout.inspector);
  return { ...layout, inspector, closed, ...revealedInspectorDock(layout, inspector) };
}

/** Opens the inspector on the pane it showed last (or Session details when nothing is placed yet). */
export function openWorkbenchInspector(layout: WorkbenchLayout): WorkbenchLayout {
  const placed = layout.dock ? firstDockGroup(layout.dock.tree)?.active as InspectorTab | undefined : undefined;
  return setWorkbenchInspector(layout, placed && INSPECTOR_TABS.includes(placed) ? placed : "details");
}

export function restoreWorkbenchPanel(layout: WorkbenchLayout): WorkbenchLayout {
  const pane = layout.closed.at(-1);
  if (!pane) return layout;
  const closed = layout.closed.slice(0, -1);
  return pane === "navigation" ? { ...layout, navigation: true, closed }
    : { ...layout, inspector: pane, closed, ...revealedInspectorDock(layout, pane) };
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

export function matchWorkbenchSessionNodes(messages: AgentMessage[], tree: WorkbenchSessionTree | null) {
  const matched = new Map<AgentMessage, string>();
  if (!tree?.leafId) return matched;
  const byId = new Map(tree.nodes.map((node) => [node.id, node]));
  const byTimestamp = new Map<string, string[]>();
  const seen = new Set<string>();
  let cursor: string | null = tree.leafId;
  while (cursor && !seen.has(cursor)) {
    const node = byId.get(cursor);
    if (!node) break;
    seen.add(cursor);
    if (typeof node.messageTimestamp === "number") {
      const key = `${node.role}:${node.messageTimestamp}`;
      const ids = byTimestamp.get(key) ?? [];
      ids.push(node.id);
      byTimestamp.set(key, ids);
    }
    cursor = node.parentId;
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.local || typeof message.timestamp !== "number") continue;
    const id = byTimestamp.get(`${message.role}:${message.timestamp}`)?.shift();
    if (id) matched.set(message, id);
  }
  return matched;
}

export function workbenchTurnLabel(message: AgentMessage, fallback: string) {
  const text = typedPromptText(textFromContent(message.content)).replace(/\s+/g, " ").trim() || fallback;
  return text.length > 140 ? `${text.slice(0, 139).trimEnd()}…` : text;
}

export function organizeWorkbenchToolRuns(messages: AgentMessage[], live: ToolRun[]) {
  const groups = new Map<AgentMessage, ToolRun[]>();
  const liveById = new Map(live.map((run) => [run.id, run]));
  let user: AgentMessage | undefined;
  let anchor: AgentMessage | undefined;
  let runs = new Map<string, ToolRun>();
  // Saved tool calls carry no clock of their own: a step is timed from the assistant message (or the step before it) to its result.
  let clock: number | undefined;
  const flush = () => {
    const owner = anchor ?? user;
    if (owner && runs.size) groups.set(owner, [...runs.values()]);
    runs = new Map();
    anchor = undefined;
    clock = undefined;
  };
  for (const message of messages) {
    if (message.role === "user") {
      flush();
      user = message;
    } else if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type !== "toolCall" || !block.id || !block.name) continue;
        anchor ??= message;
        if (clock === undefined && typeof message.timestamp === "number") clock = message.timestamp;
        runs.set(block.id, liveById.get(block.id) ?? { id: block.id, name: block.name, args: block.arguments, status: "unreported" });
        liveById.delete(block.id);
      }
    } else if (message.role === "toolResult" && typeof message.toolCallId === "string") {
      const id = message.toolCallId;
      const current = runs.get(id) ?? liveById.get(id);
      const name = current?.name ?? (typeof message.toolName === "string" ? message.toolName : undefined);
      if (!name) continue;
      const ended = typeof message.timestamp === "number" ? message.timestamp : undefined;
      const timed = current?.startedAt === undefined && current?.endedAt === undefined && clock !== undefined && ended !== undefined && ended >= clock
        ? { startedAt: clock, endedAt: ended } : {};
      if (ended !== undefined) clock = ended;
      runs.set(id, { ...current, ...timed, id, name, result: message.content, status: message.isError ? "error" : "done" });
      liveById.delete(id);
    }
  }
  for (const run of liveById.values()) runs.set(run.id, run);
  const detached = anchor || user ? [] : [...runs.values()];
  flush();
  return { groups, detached };
}

// ---- Inspector dock: flexible panel arrangement saved with the workspace layout ----
// Every pane the dock may hold. Only opened panes are placed; the rest are offered by the "+" launcher.
const inspectorDockPanes = (): InspectorTab[] => [...INSPECTOR_TABS];

const defaultInspectorDocks = new Map<string, DockLayout>();
/** The saved inspector arrangement, or a single group holding just the current pane. */
export function workbenchInspectorDock(layout: WorkbenchLayout): DockLayout {
  if (layout.dock) return layout.dock;
  const active = layout.inspector ?? "";
  let dock = defaultInspectorDocks.get(active);
  if (!dock) defaultInspectorDocks.set(active, dock = defaultInspectorDock(active ? [active] : [], active || undefined));
  return dock;
}

function revealedInspectorDock(layout: WorkbenchLayout, pane: InspectorTab | null): Partial<WorkbenchLayout> {
  if (!pane) return {};
  const dock = revealDockPane(workbenchInspectorDock(layout), pane).layout;
  return dock === layout.dock ? {} : { dock };
}

function parsedInspectorDock(value: Partial<WorkbenchLayout>): Partial<WorkbenchLayout> {
  if (value.dock === undefined || value.dock === null) return {};
  const inspector = value.inspector && INSPECTOR_TABS.includes(value.inspector) ? value.inspector : undefined;
  const dock = parseInspectorDock(value.dock, inspectorDockPanes(), inspector, inspector ? [inspector] : []);
  if (value.inspector === null || !inspector || groupForPane(dock.tree, inspector)) return { dock };
  // A saved inspector tab that is no longer docked hands focus to the first docked panel.
  const first = firstDockGroup(dock.tree)?.active as InspectorTab | undefined;
  return { dock, inspector: first ?? null };
}
