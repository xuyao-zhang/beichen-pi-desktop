import { textFromContent } from "./messageUtils.ts";
import { typedPromptText } from "./composerAssistProjection.ts";
import type { AgentMessage, ToolRun, WorkbenchSession, WorkbenchSessionTree } from "./types.ts";

export type WorkbenchPane = "navigation" | "conversation" | "inspector";
export type InspectorTab = "overview" | "details" | "worktrees" | "files" | "documents" | "changes" | "index" | "rules" | "skills" | "ecosystem" | "web" | "operator" | "archives" | "rewind" | "browser" | "browser-verification" | "artifacts" | "side-chat" | "terminal";
export type WorkbenchView = "code" | "mission" | "workflow" | "automation";
export const WORKBENCH_PANE_DRAG = "application/x-beichen-pane";

export const PANEL_BOUNDS = {
  navigation: { min: 184, max: 400 },
  inspector: { min: 224, max: 560 },
};

export interface WorkbenchLayout {
  navigation: boolean;
  inspector: InspectorTab | null;
  navigationWidth: number;
  inspectorWidth: number;
  inspectorSide: "start" | "end";
  density: "comfortable" | "compact";
  closed: Array<"navigation" | InspectorTab>;
}

export const DEFAULT_WORKBENCH_LAYOUT: WorkbenchLayout = {
  navigation: true,
  inspector: "overview",
  navigationWidth: 238,
  inspectorWidth: 274,
  inspectorSide: "end",
  density: "comfortable",
  closed: [],
};

export type WidthPane = keyof typeof PANEL_BOUNDS;
const INSPECTOR_TABS: InspectorTab[] = ["overview", "details", "worktrees", "files", "documents", "changes", "index", "rules", "skills", "ecosystem", "web", "operator", "archives", "rewind", "browser", "browser-verification", "artifacts", "side-chat", "terminal"];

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
    const value: Partial<WorkbenchLayout> | null = JSON.parse(serialized);
    if (!value) return DEFAULT_WORKBENCH_LAYOUT;
    return {
      navigation: value.navigation !== false,
      inspector: value.inspector === null || (value.inspector && INSPECTOR_TABS.includes(value.inspector)) ? value.inspector : "overview",
      navigationWidth: clampPaneWidth("navigation", Number(value.navigationWidth ?? NaN)),
      inspectorWidth: clampPaneWidth("inspector", Number(value.inspectorWidth ?? NaN)),
      inspectorSide: value.inspectorSide === "start" ? "start" : "end",
      density: value.density === "compact" ? "compact" : "comfortable",
      closed: Array.isArray(value.closed)
        ? value.closed.filter((pane) => pane === "navigation" || INSPECTOR_TABS.includes(pane)).slice(-7)
        : [],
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
  return { ...layout, inspector, closed };
}

export function restoreWorkbenchPanel(layout: WorkbenchLayout): WorkbenchLayout {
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
  const flush = () => {
    const owner = anchor ?? user;
    if (owner && runs.size) groups.set(owner, [...runs.values()]);
    runs = new Map();
    anchor = undefined;
  };
  for (const message of messages) {
    if (message.role === "user") {
      flush();
      user = message;
    } else if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type !== "toolCall" || !block.id || !block.name) continue;
        anchor ??= message;
        runs.set(block.id, liveById.get(block.id) ?? { id: block.id, name: block.name, args: block.arguments, status: "unreported" });
        liveById.delete(block.id);
      }
    } else if (message.role === "toolResult" && typeof message.toolCallId === "string") {
      const id = message.toolCallId;
      const current = runs.get(id) ?? liveById.get(id);
      const name = current?.name ?? (typeof message.toolName === "string" ? message.toolName : undefined);
      if (!name) continue;
      runs.set(id, { ...current, id, name, result: message.content, status: message.isError ? "error" : "done" });
      liveById.delete(id);
    }
  }
  for (const run of liveById.values()) runs.set(run.id, run);
  const detached = anchor || user ? [] : [...runs.values()];
  flush();
  return { groups, detached };
}
