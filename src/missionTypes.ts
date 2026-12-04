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
  /** Optional custom Agent Studio persona bound to this task. */
  agentId?: string;
  agentName?: string;
  agentNameZh?: string;
  dependsOn: string[];
  workspaceKey: string;
  model?: MissionModel;
  /** Command prefixes an Executor may run in its sandbox without asking. */
  commandAllowlist?: string[];
}

/** r3-missions: a running worker's bounded live output tail. */
export interface MissionLiveOutput {
  taskId: string;
  state: string;
  text: string;
  activeTool?: string;
  /** Owner messages sent but not yet in the worker's conversation. */
  pending: number;
  running: boolean;
  updatedAt: number;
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
  startedAt?: number;
  finishedAt?: number;
  missionTitle?: string;
  run?: MissionRun;
  result?: MissionTaskResult;
  /** Why a queued task has not started yet. */
  wait?: MissionWait;
}

export type MissionWait =
  | { kind: "dependency"; tasks: string[] }
  | { kind: "slots" | "local-slots"; busy: number; limit: number }
  | { kind: "memory" | "unavailable" | "next" }
  | { kind: "checkout"; task: string };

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

/** Telemetry recorded from the worker's own Pi events. */
/** A worker's finish_task report, validated by the worker and the host. */
export interface MissionTaskReport {
  summary: string;
  changedFiles: { path: string; note?: string }[];
  checks: { label: string; state: "passed" | "failed" | "skipped"; toolCallId?: string }[];
  openIssues: string[];
  handoff?: string;
}

/** A reported check after the host bound it to its own record of the cited tool call. */
export interface MissionBoundCheck {
  label: string;
  state: "passed" | "failed" | "skipped";
  toolCallId?: string;
  evidence: "bound" | "claimed" | "contradicted";
  tool?: string;
  exitCode?: number;
  reason?: string;
}

/** What the host observed and stored when the task ended. */
export interface MissionTaskResult {
  exitCode?: number;
  report?: MissionTaskReport;
  reportRejected?: boolean;
  checks?: MissionBoundCheck[];
  ledger?: { id: string; name: string; isError: boolean; settled: boolean; exitCode?: number; command?: string; path?: string; durationMs?: number }[];
  changes?: { path: string; status: "added" | "modified" | "deleted" | "reverted"; sha256: string | null }[];
  changesTruncated?: boolean;
  /** A fan-out step's own checkout: seeded from its prerequisites (joined when several), recorded as a commit. */
  checkout?: { seed: string; commit: string; joined?: number };
  /** A join whose prerequisites changed the same paths; its worker never started. */
  join?: { conflicts: { path: string; from: string[] }[] };
}

export interface MissionRun {
  role?: MissionRole;
  model?: MissionModel;
  toolCalls: number;
  turns: number;
  tokens: { input: number; output: number };
  lastTool?: string;
}

export interface MissionInboxItem extends MissionApproval {
  missionId: string;
  taskKey: string;
  taskTitle: string;
  planTitle: string;
  /** The answer channel belongs to this app instance's dispatcher. */
  connected: boolean;
  /** Workflow-owned requests are answered from the Workflow panel. */
  workflowAttempt: boolean;
}

export interface MissionEvent {
  sequence: number;
  taskId: string;
  taskKey: string;
  at: number;
  kind: string;
  state: MissionTaskState;
  data?: {
    role?: MissionRole; provider?: string; modelId?: string; thinkingLevel?: string;
    activeTool?: string; toolCalls?: number; turn?: number; input?: number; output?: number;
    requestId?: string; prerequisiteId?: string; exitCode?: number; resourcesHeld?: boolean;
  };
}

export interface MissionSchedulerLimits { concurrency: number; localModelConcurrency: number }

export interface MissionControlApi {
  inbox(): Promise<MissionInboxItem[]>;
  events(input: string | { missionId: string; after?: number; limit?: number }): Promise<MissionEvent[]>;
  scheduler(): Promise<MissionSchedulerLimits>;
  configureScheduler(input: MissionSchedulerLimits): Promise<MissionSchedulerLimits>;
  taskArtifacts(taskId: string): Promise<import("../electron/artifacts/contracts").ArtifactMetadata[]>;
  taskArtifact(input: { taskId: string; id: string; revision?: number }): Promise<import("../electron/artifacts/contracts").ArtifactRecord>;
}
