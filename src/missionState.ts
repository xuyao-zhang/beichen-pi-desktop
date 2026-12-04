import type { MissionTaskDraft, MissionWait, MissionWorkerTask } from "./missionTypes.ts";

type WaitCopy = Record<"waitDependency" | "waitSlots" | "waitLocal" | "waitMemory" | "waitCheckout" | "waitNext" | "waitUnavailable", string>;

/** The sentence a queued task shows for what it waits on. */
export function missionWaitText(text: WaitCopy, wait: MissionWait) {
  const fill = (template: string, values: Record<string, string | number>) => template.replace(/\{(\w+)\}/g, (match, key: string) => key in values ? String(values[key]) : match);
  switch (wait.kind) {
    case "dependency": return fill(text.waitDependency, { tasks: wait.tasks.join(", ") });
    case "slots": return fill(text.waitSlots, { busy: wait.busy, limit: wait.limit });
    case "local-slots": return fill(text.waitLocal, { busy: wait.busy, limit: wait.limit });
    case "checkout": return fill(text.waitCheckout, { task: wait.task });
    case "memory": return text.waitMemory;
    case "unavailable": return text.waitUnavailable;
    default: return text.waitNext;
  }
}

const ACTIVE = new Set(["queued", "starting", "running", "awaiting_input", "cancelling"]);
const KEY = /^[a-z\d][a-z\d._-]{0,127}$/i;

export function canCancelMissionTask(task: MissionWorkerTask) {
  return ACTIVE.has(task.state) && task.state !== "cancelling";
}

export function canOpenMissionTask(task: MissionWorkerTask) {
  return Boolean(task.sessionId && !task.resourcesHeld && !ACTIVE.has(task.state));
}

export function missionDraftIssue(title: string, tasks: MissionTaskDraft[]) {
  if (!title.trim() || title.trim().length > 120 || !tasks.length || tasks.length > 50) return "fields";
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  if (byKey.size !== tasks.length || tasks.some((task) => !KEY.test(task.key) || !KEY.test(task.workspaceKey) ||
      !task.title.trim() || task.title.trim().length > 120 || !task.text.trim() || task.text.length > 32_000 ||
      task.text.trim().startsWith("/"))) return "fields";
  if (tasks.some((task) => task.dependsOn.some((key) => !byKey.has(key)))) return "dependency";
  const visited = new Set<string>();
  const resolving = new Set<string>();
  const acyclic = (key: string): boolean => {
    if (visited.has(key)) return true;
    if (resolving.has(key)) return false;
    resolving.add(key);
    if (!byKey.get(key)?.dependsOn.every(acyclic)) return false;
    resolving.delete(key);
    visited.add(key);
    return true;
  };
  return tasks.every((task) => acyclic(task.key)) ? null : "cycle";
}

type DeckTask = { state: string; missionState?: string };

/** Counts for the command deck header, using native Mission states when present. */
export function missionDeckSummary(tasks: DeckTask[]) {
  const summary = { running: 0, waiting: 0, queued: 0, finished: 0, total: tasks.length };
  for (const task of tasks) {
    const state = task.missionState ?? task.state;
    if (state === "awaiting_input") summary.waiting++;
    else if (state === "running" || state === "cancelling") summary.running++;
    else if (state === "queued" || state === "starting") summary.queued++;
    else summary.finished++;
  }
  return summary;
}

/** Plan progress from observed native task states only. */
export function missionPlanProgress(rows: Array<{ task: { state: string } | null }>) {
  const progress = { completed: 0, failed: 0, active: 0, total: rows.length };
  for (const { task } of rows) {
    if (!task) continue;
    if (task.state === "completed") progress.completed++;
    else if (["failed", "blocked", "interrupted", "cancelled"].includes(task.state)) progress.failed++;
    else progress.active++;
  }
  return progress;
}

export function formatMissionElapsed(milliseconds: number) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "";
  const seconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}` : `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function formatMissionTokens(value: number, locale: "zh" | "en") {
  if (!Number.isFinite(value) || value <= 0) return "0";
  return new Intl.NumberFormat(locale === "zh" ? "zh-CN" : "en", { notation: value >= 10_000 ? "compact" : "standard",
    maximumFractionDigits: 1 }).format(value);
}

export type MissionInboxEntry =
  | { kind: "question"; id: string; createdAt: number; title: string; detail: string; taskId: string; requestId: string; connected: boolean }
  | { kind: "workflow-question" | "workflow-input" | "guardrail" | "review"; id: string; createdAt: number; title: string; detail: string; workflowId: string }
  | { kind: "automation"; id: string; createdAt: number; title: string; detail: string; receiptId: string };

type InboxQuestion = {
  id: string; taskId: string; missionId: string; title: string; taskTitle: string; planTitle: string; state: string;
  createdAt: number; connected: boolean; workflowAttempt: boolean;
};
type InboxWorkflow = { id: string; title: string; state: string; activeAttemptId?: string; updatedAt: number };
type InboxTriage = { state: string; updatedAt: number; receipt: { id: string; jobTitle: string; finishedAt?: number } };

/**
 * One ordered inbox for every item that waits for the owner: worker questions,
 * Workflow inputs, Guardrail pauses, plan reviews and automation results.
 */
export function missionInboxEntries({ questions = [], workflows = [], triage = [] }: {
  questions?: InboxQuestion[]; workflows?: InboxWorkflow[]; triage?: InboxTriage[];
}): MissionInboxEntry[] {
  const entries: MissionInboxEntry[] = [];
  const byAttempt = new Map(workflows.filter((item) => item.activeAttemptId).map((item) => [item.activeAttemptId!, item]));
  const asked = new Set<string>();
  for (const question of questions) {
    if (question.state !== "pending" && question.state !== "sending") continue;
    const owner = question.workflowAttempt ? byAttempt.get(question.missionId) : undefined;
    if (question.workflowAttempt) {
      if (!owner) continue;
      asked.add(owner.id);
      entries.push({ kind: "workflow-question", id: `wq:${question.taskId}:${question.id}`, createdAt: question.createdAt,
        title: question.title, detail: `${owner.title} · ${question.taskTitle}`, workflowId: owner.id });
    } else {
      entries.push({ kind: "question", id: `q:${question.taskId}:${question.id}`, createdAt: question.createdAt, title: question.title,
        detail: [question.planTitle, question.taskTitle].filter(Boolean).join(" · "), taskId: question.taskId, requestId: question.id,
        connected: question.connected });
    }
  }
  for (const workflow of workflows) {
    const kind = workflow.state === "paused_for_decision" ? "guardrail" : workflow.state === "draft" ? "review"
      : workflow.state === "awaiting_input" && !asked.has(workflow.id) ? "workflow-input" : undefined;
    if (kind) entries.push({ kind, id: `w:${kind}:${workflow.id}`, createdAt: workflow.updatedAt, title: workflow.title, detail: "", workflowId: workflow.id });
  }
  for (const item of triage) {
    if (item.state !== "pending") continue;
    entries.push({ kind: "automation", id: `a:${item.receipt.id}`, createdAt: item.receipt.finishedAt ?? item.updatedAt,
      title: item.receipt.jobTitle, detail: "", receiptId: item.receipt.id });
  }
  const urgency = { question: 0, "workflow-question": 0, guardrail: 1, "workflow-input": 2, automation: 3, review: 4 };
  return entries.sort((left, right) => urgency[left.kind] - urgency[right.kind] || left.createdAt - right.createdAt);
}

const viewMemory = new Map<string, { plan?: string; filter?: string; deck?: boolean }>();
const viewKey = (cwd: string) => /^[a-z]:[\\/]|^\\\\/i.test(cwd) ? cwd.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() : cwd;

/** In-process memory of Mission Control selections per project, kept across view switches. */
export function recallMissionView(cwd: string) {
  return viewMemory.get(viewKey(cwd)) ?? {};
}

export function rememberMissionView(cwd: string, patch: { plan?: string; filter?: string; deck?: boolean }) {
  const key = viewKey(cwd);
  viewMemory.set(key, { ...viewMemory.get(key), ...patch });
  if (viewMemory.size > 32) viewMemory.delete(viewMemory.keys().next().value!);
}

const LADDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * Thinking levels offered for one task's model. The current model offers the
 * levels Pi reported for it; another reasoning model offers the common ladder,
 * which the main process validates against that model's actual capabilities.
 */
export function missionThinkingLevels(
  selection: { provider: string; modelId: string; thinkingLevel: string },
  models: Array<{ provider: string; id: string; reasoning: boolean }>,
  current: { provider: string; modelId: string } | undefined,
  allowed: string[],
) {
  const usesCurrent = current?.provider === selection.provider && current.modelId === selection.modelId;
  const info = models.find((model) => model.provider === selection.provider && model.id === selection.modelId);
  const offered = usesCurrent ? allowed : info?.reasoning ? ["minimal", "low", "medium", "high"] : [];
  return [...new Set(["off", ...offered, selection.thinkingLevel])]
    .sort((left, right) => (LADDER.indexOf(left) + 1 || 99) - (LADDER.indexOf(right) + 1 || 99));
}

export function missionSchedulerIssue(limits: { concurrency: number; localModelConcurrency: number }) {
  const valid = (value: number) => Number.isSafeInteger(value) && value >= 1 && value <= 10;
  if (!valid(limits.concurrency) || !valid(limits.localModelConcurrency)) return "fields";
  return limits.localModelConcurrency > limits.concurrency ? "schedulerInvalid" : null;
}

/** The Agents page header owns New mission and Refresh; the plans panel (src/WorkbenchMissions.tsx) hears them as window events. */
export const NEW_MISSION_EVENT = "beichen:new-mission";
export const REFRESH_MISSIONS_EVENT = "beichen:refresh-missions";

export interface MissionDagNodeInput {
  id: string;
  key: string;
  title: string;
  role: string;
  state: string;
  dependsOn: string[];
}

export interface MissionDagNodeLayout extends MissionDagNodeInput {
  layer: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MissionDagEdgeLayout {
  id: string;
  fromId: string;
  toId: string;
  fromState: string;
  toState: string;
  path: string;
}

export interface MissionDagLayout {
  nodes: MissionDagNodeLayout[];
  edges: MissionDagEdgeLayout[];
  width: number;
  height: number;
  layers: number;
}

const DAG_NODE_WIDTH = 228;
const DAG_NODE_HEIGHT = 104;
const DAG_COL_GAP = 64;
const DAG_ROW_GAP = 20;
const DAG_PAD = 18;

/**
 * Computes a deterministic layered left-to-right DAG layout with SVG Bezier
 * dependency edges for Mission Control's Live Swarm DAG view.
 */
export function computeMissionDagLayout(tasks: readonly MissionDagNodeInput[]): MissionDagLayout {
  if (!tasks.length) {
    return { nodes: [], edges: [], width: 0, height: 0, layers: 0 };
  }
  const byId = new Map<string, MissionDagNodeInput>();
  const byKey = new Map<string, MissionDagNodeInput>();
  for (const task of tasks) {
    byId.set(task.id, task);
    byKey.set(task.key, task);
  }
  const resolveDep = (ref: string) => byId.get(ref) ?? byKey.get(ref);

  const layerMemo = new Map<string, number>();
  const visiting = new Set<string>();
  function layerOf(task: MissionDagNodeInput): number {
    if (layerMemo.has(task.id)) return layerMemo.get(task.id)!;
    if (visiting.has(task.id)) return 0;
    visiting.add(task.id);
    let maxParent = -1;
    for (const depRef of task.dependsOn) {
      const parent = resolveDep(depRef);
      if (parent && parent.id !== task.id) {
        maxParent = Math.max(maxParent, layerOf(parent));
      }
    }
    visiting.delete(task.id);
    const layer = maxParent + 1;
    layerMemo.set(task.id, layer);
    return layer;
  }

  const columns = new Map<number, MissionDagNodeInput[]>();
  let maxLayer = 0;
  for (const task of tasks) {
    const layer = layerOf(task);
    maxLayer = Math.max(maxLayer, layer);
    const col = columns.get(layer) ?? [];
    col.push(task);
    columns.set(layer, col);
  }

  let maxRows = 1;
  const nodeMap = new Map<string, MissionDagNodeLayout>();
  const nodes: MissionDagNodeLayout[] = [];
  for (let layer = 0; layer <= maxLayer; layer++) {
    const col = columns.get(layer) ?? [];
    maxRows = Math.max(maxRows, col.length);
    col.forEach((task, row) => {
      const x = DAG_PAD + layer * (DAG_NODE_WIDTH + DAG_COL_GAP);
      const y = DAG_PAD + row * (DAG_NODE_HEIGHT + DAG_ROW_GAP);
      const layout: MissionDagNodeLayout = {
        ...task,
        layer,
        row,
        x,
        y,
        width: DAG_NODE_WIDTH,
        height: DAG_NODE_HEIGHT,
      };
      nodeMap.set(task.id, layout);
      nodes.push(layout);
    });
  }

  const edges: MissionDagEdgeLayout[] = [];
  for (const target of nodes) {
    for (const depRef of target.dependsOn) {
      const source = resolveDep(depRef);
      if (!source || source.id === target.id) continue;
      const fromNode = nodeMap.get(source.id);
      if (!fromNode) continue;
      const x1 = fromNode.x + fromNode.width;
      const y1 = fromNode.y + fromNode.height / 2;
      const x2 = target.x;
      const y2 = target.y + target.height / 2;
      const dx = Math.max(24, (x2 - x1) * 0.5);
      const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
      edges.push({
        id: `${fromNode.id}->${target.id}`,
        fromId: fromNode.id,
        toId: target.id,
        fromState: fromNode.state,
        toState: target.state,
        path,
      });
    }
  }

  const width = DAG_PAD * 2 + (maxLayer + 1) * DAG_NODE_WIDTH + maxLayer * DAG_COL_GAP;
  const height = DAG_PAD * 2 + maxRows * DAG_NODE_HEIGHT + Math.max(0, maxRows - 1) * DAG_ROW_GAP;
  return { nodes, edges, width, height, layers: maxLayer + 1 };
}
