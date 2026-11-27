export type MissionRole = "planner" | "executor" | "reviewer";
export type MissionTaskState = "queued" | "starting" | "running" | "awaiting_input" | "cancelling" |
  "completed" | "failed" | "cancelled" | "blocked" | "interrupted";
export type MissionPlanState = "draft" | "preparing" | "active" | "cancelled";

export interface MissionModel {
  provider: string;
  modelId: string;
  thinkingLevel: string;
}

export interface MissionTaskDraft {
  key: string;
  title: string;
  text: string;
  role: MissionRole;
  dependsOn: string[];
  workspaceKey: string;
  model?: MissionModel;
}

export interface MissionWorkerTask {
  id: string;
  missionId: string;
  key: string;
  title: string;
  cwd: string;
  kind: string;
  state: MissionTaskState;
  updatedAt: number;
  reason?: string;
  sessionId?: string;
  activeTool?: string;
  resourcesHeld?: boolean;
  resource: { memoryBytes: number; localModel: boolean; worktreeId?: string };
}

export interface WorkbenchMission {
  id: string;
  title: string;
  cwd: string;
  state: MissionPlanState;
  createdAt: number;
  tasks: Array<MissionTaskDraft & { task: MissionWorkerTask | null }>;
}

export interface MissionApproval {
  id: string;
  taskId: string;
  title: string;
  method: "confirm" | "select" | "input" | "editor";
  message?: string;
  prefill?: string;
  options?: string[];
  state: "pending" | "sending" | "submitted" | "closed" | "interrupted";
  createdAt: number;
  updatedAt: number;
}

export type MissionApprovalReply = { taskId: string; requestId: string; confirmed?: boolean; value?: string; cancelled?: boolean };
