import type { ArtifactAnchor, ArtifactComment, ArtifactFeedback, ArtifactMetadata, ArtifactRecord } from "../electron/artifacts/contracts";
import type {
  Workflow, WorkflowAdoptPlanInput, WorkflowAttempt, WorkflowCapabilities, WorkflowDecision, WorkflowDraftInput,
  WorkflowEvent, WorkflowFailure, WorkflowGuardrailDecision, WorkflowGuardrailPreview, WorkflowPlannerInput, WorkflowPolicyReceipt, WorkflowVerification,
  WorkflowVerificationInput,
} from "../electron/workflows/contracts";
import type { MissionApproval, MissionApprovalReply, WorkbenchMission } from "./missionTypes";

export interface WorkflowDetails {
  workflow: Workflow;
  attempts: WorkflowAttempt[];
  events: WorkflowEvent[];
  verification: WorkflowVerification[];
  failures: WorkflowFailure[];
  mission?: WorkbenchMission;
  resumeAvailable: boolean;
  /** Present while paused: the reviewed GUARDRAILS.md policy and the escalation each repeated step allows. */
  guardrail?: WorkflowGuardrailPreview;
  /** The Integrate stage: offered once a Workflow succeeds; the latest record, if any. */
  integrationAvailable?: boolean;
  integration?: WorkflowIntegration;
  /** Each started worker's rules and hooks digests against the reviewed ones. */
  policyReceipts?: WorkflowPolicyReceipt[];
}

/** One reviewed combined change built from every completed Executor checkout. */
export interface WorkflowIntegration {
  id: string;
  workflowId: string;
  attemptId: string;
  state: "ready" | "conflicts" | "empty" | "applied" | "discarded";
  base: string;
  head?: string;
  patchSha256?: string;
  files?: { path: string; previousPath?: string; added: number; removed: number; binary: boolean }[];
  conflicts?: { path: string; from: string }[];
  /** Project paths whose current state refused the apply. */
  blocked?: string[];
  sources: string[];
  appliedAt?: number;
  createdAt: number;
  updatedAt: number;
}

/** A Planner's plan with its comments and feedback, read in the Planner task's own scope. */
export interface WorkflowPlannerReview {
  artifacts?: ArtifactMetadata<"plan">[];
  artifact?: ArtifactRecord;
  latestRevision?: number;
  comments?: ArtifactComment[];
  feedback?: ArtifactFeedback[];
  revising: boolean;
}

type PlannerIdentity = { artifactId: string; revision: number; contentHash: string };

export interface WorkflowPanelActions {
  list(): Promise<Workflow[]>;
  capabilities(): Promise<WorkflowCapabilities>;
  details(input: { id: string }): Promise<WorkflowDetails>;
  create(input: WorkflowDraftInput): Promise<Workflow>;
  createPlanner(input: WorkflowPlannerInput): Promise<Workflow>;
  plannerArtifacts(input: { id: string }): Promise<ArtifactMetadata<"plan">[]>;
  adoptPlan(input: WorkflowAdoptPlanInput): Promise<Workflow>;
  plannerReview?(input: { id: string; artifactId?: string; revision?: number }): Promise<WorkflowPlannerReview>;
  plannerComment?(input: { id: string; comment: PlannerIdentity & { anchor: ArtifactAnchor; body: string } }): Promise<ArtifactComment>;
  plannerResolve?(input: { id: string; resolution: PlannerIdentity & { id: string; expectedVersion: number; resolution: string } }): Promise<ArtifactComment>;
  requestPlannerRevision?(input: { id: string; artifact: { id: string; revision: number; contentHash: string }; commentIds: string[] }): Promise<Workflow>;
  approve(input: WorkflowDecision): Promise<Workflow>;
  start(input: WorkflowDecision): Promise<Workflow>;
  retry(input: WorkflowDecision): Promise<Workflow>;
  resume(input: WorkflowDecision): Promise<Workflow>;
  cancel(input: { id: string }): Promise<Workflow>;
  resolveGuardrail(input: WorkflowGuardrailDecision): Promise<Workflow>;
  approvals(input: { id: string }): Promise<MissionApproval[]>;
  reply(input: MissionApprovalReply & { id: string }): Promise<{ submitted: true }>;
  verificationArtifacts(input: { id: string; taskKey: string }): Promise<ArtifactMetadata<"verification">[]>;
  linkVerification(input: WorkflowVerificationInput): Promise<WorkflowVerification>;
  prepareIntegration?(input: { id: string }): Promise<WorkflowIntegration>;
  applyIntegration?(input: { id: string; integrationId: string; head: string }): Promise<WorkflowIntegration>;
  discardIntegration?(input: { id: string; integrationId: string }): Promise<WorkflowIntegration>;
  onChange?(callback: () => void): () => void;
}
