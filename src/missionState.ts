import type { MissionTaskDraft, MissionWorkerTask } from "./missionTypes.ts";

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
