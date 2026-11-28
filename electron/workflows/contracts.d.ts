import type { ArtifactScope } from "../artifacts/contracts";

export type WorkflowRole = "planner" | "executor" | "reviewer";
export type WorkflowModel = { provider: string; modelId: string; thinkingLevel: string };
export type WorkflowArtifactPointer = { id: string; revision: number; contentHash: string };
export type WorkflowCiSource = {
  kind: "ci-repair";
  evidenceId: string;
  evidenceHash: string;
  checksId: string;
  checkIds: number[];
  commit: string;
  sourceRef: string;
  target: { owner: string; repo: string };
};
export type WorkflowSource =
  | { kind: "plan"; artifact: WorkflowArtifactPointer; planner?: { id: string; attemptId: string; taskId: string } }
    | { kind: "authored" | "swarm" }
  | WorkflowCiSource
  | { kind: "planner"; goal: string; models: Partial<Record<WorkflowRole, WorkflowModel>> };
export type WorkflowStep = {
  key: string; title: string; role: WorkflowRole; text: string; dependsOn: string[];
  model: WorkflowModel; workspaceKey: string; fileScope: string[];
  writeScope?: { path: string; kind: "file" | "directory" }[];
  verification?: string[];
  /** Reviewed command prefixes an Executor may run in its sandbox without asking. */
  commands?: string[];
  /** Fan-out: the step runs in its own checkout of this dependency component, seeded with its prerequisites' results. */
  component?: string;
};
/** The project rules and lifecycle hooks a worker carries, as reviewed (part of contentHash). */
export interface WorkflowPolicy {
  rules: { digest: string; count: number; sources: Array<{ source: string; standard: string; sha256: string }> };
  hooks: { digest: string; count: number; hooks: Array<{ label: string; event: string; tool?: string; revision: string }> };
}
/** Whether a worker launched with the reviewed rules and hooks. */
export interface WorkflowPolicyReceipt { taskKey: string; rules: "reviewed" | "changed" | "unrecorded"; hooks: "reviewed" | "changed" | "unrecorded" }
export interface WorkflowGuardrailPolicy {
  pauseAfter: number; escalate: boolean; maxReasoning: string; source: "GUARDRAILS.md" | null;
  contentHash?: string; unreadable?: boolean; ignored?: string[];
}
export interface WorkflowGuardrailPreview {
  policy: WorkflowGuardrailPolicy;
  steps: Array<{ taskKey: string; title: string; from: string; to?: string; streak?: number }>;
  canEscalate: boolean;
}
export type WorkflowStepInput = Omit<WorkflowStep, "dependsOn" | "model" | "workspaceKey" | "fileScope" | "writeScope"> & {
  dependsOn?: string[]; model?: WorkflowModel; workspaceKey?: string; fileScope?: string[];
};
export type WorkflowDraftInput =
  | { source: "plan"; artifact: WorkflowArtifactPointer; title?: string; models?: Partial<Record<WorkflowRole, WorkflowModel>>;
      overrides?: Record<string, Partial<Pick<WorkflowStep, "role" | "model" | "workspaceKey">>> }
  | { source: "authored" | "swarm"; title: string; tasks: WorkflowStepInput[]; models?: Partial<Record<WorkflowRole, WorkflowModel>> };

export type WorkflowState =
  | "draft" | "approved" | "starting" | "active" | "awaiting_input" | "cancelling" | "cancelled" | "failed" | "succeeded" | "paused_for_decision";
export type WorkflowAuthority = ArtifactScope;
export interface Workflow {
  id: string;
  cwd: string;
  title: string;
  origin: WorkflowSource;
  contentHash: string;
  tasks: WorkflowStep[];
  guardrails?: WorkflowGuardrailPolicy;
  policy?: WorkflowPolicy;
  revision: number;
  state: WorkflowState;
  activeAttemptId?: string;
  issue?: string;
  createdAt: number;
  updatedAt: number;
}
export interface WorkflowDecision { id: string; revision: number; contentHash: string }
export interface WorkflowAttempt {
  id: string; workflowId: string; number: number; state: WorkflowState; issue?: string; createdAt: number; updatedAt: number;
  resumedFrom?: string;
  carriedSteps?: string[];
}
export interface WorkflowEvent { seq: number; kind: string; at: number; attemptId?: string; detail?: unknown }
export interface WorkflowCommand { mode: "authored" | "swarm" | "planner"; initialText: string }


export interface WorkflowCapabilities { plannerArtifacts: boolean; resume: boolean }

export interface WorkflowPlannerInput {
  title: string;
  goal: string;
  models: { planner: WorkflowModel; executor: WorkflowModel; reviewer?: WorkflowModel };
}
export interface WorkflowAdoptPlanInput {
  id: string;
  artifact: WorkflowArtifactPointer;
  title?: string;
  overrides?: Record<string, Partial<Pick<WorkflowStep, "role" | "model" | "workspaceKey">>>;
}
export interface WorkflowVerificationInput { id: string; taskKey: string; artifact: WorkflowArtifactPointer }
export interface WorkflowVerification {
  id: string;
  attemptId: string;
  taskId: string;
  artifact: WorkflowArtifactPointer;
  /** passed counts only checks bound to host-recorded evidence; claimed are unproven passes. */
  summary: { title: string; passed: number; failed: number; skipped: number; claimed?: number; contradicted?: number; recordings: number;
    checks?: Array<{ id: string; label: string; state: "passed" | "failed" | "skipped"; evidence: "bound" | "claimed" | "contradicted";
      toolCallId?: string; tool?: string; exitCode?: number; taskKey?: string }> };
  at: number;
}

export interface WorkflowFailure {
  attemptId: string;
  taskId: string;
  taskKey: string;
  signature: string;
  evidence: { state: "failed" | "interrupted"; reason?: string; exitCode?: number; signal?: string };
  at: number;
}
export type WorkflowGuardrailDecision = WorkflowDecision & { decision: "retry" | "stop" | "escalate"; note?: string };
