export type PublicationStatus = "preview" | "applying" | "applied" | "failed" | "uncertain" | "cancelled";
export type PublicationKind = "commit" | "push" | "pull-request" | "checks" | "message";
export interface PublicationHistory {
  id: string; kind: PublicationKind; status: PublicationStatus; createdAt: number;
  subject?: string; ref?: string;
}
export interface PublicationApproval { id: string; fingerprint: string }
export interface PublicationRecord extends PublicationApproval {
  status: PublicationStatus;
  createdAt: number;
  expiresAt: number;
  issue?: string;
}

export interface CommitChange { status: "A" | "M" | "D" | "T" | "R" | "C"; path: string; from?: string }
export interface CommitReceipt { oid: string; tree: string; ref: string }
export interface CommitPreview extends PublicationRecord {
  ref: string;
  head: string | null;
  tree: string;
  changes: CommitChange[];
  author: string;
  message: string;
  receipt?: CommitReceipt;
}

export interface GitReviewerModel { provider: string; modelId: string; thinkingLevel: string }
export interface CommitMessagePreview extends PublicationRecord {
  selection: GitReviewerModel; ref: string; head: string | null; tree: string; changes: CommitChange[];
  evidenceBytes: number; diffBytes: number; truncated: boolean;
  receipt?: { message: string; selection: GitReviewerModel; tree: string };
}

export type GitPushProtocol = "https" | "file";
export interface GitRemote {
  name: string;
  protocol?: GitPushProtocol;
  destination?: string;
  issue?: string;
}
export interface PushProposal { remote: string; targetRef?: string }
export interface PushReceipt {
  commit: string;
  destination: string;
  ref: string;
  result: "created" | "fast-forward" | "up-to-date";
}
export interface PushPreview extends PublicationRecord {
  remote: string;
  sourceRef: string;
  destinationRef: string;
  protocol: GitPushProtocol;
  destination: string;
  commit: string;
  receipt?: PushReceipt;
}

export interface GithubTarget { owner: string; repo: string }
export interface PullRequestDraft {
  remote: string; headRef?: string; baseRef: string; title: string; body?: string; draft?: boolean;
}
export interface PullRequestReceipt {
  number: number; url: string; head: string; base: string; commit: string;
  commentsUrl?: string; statusesUrl?: string; matchedHead: boolean; matchedBase: boolean;
}
export interface PullRequestPreview extends PublicationRecord {
  remote: string; target: GithubTarget; headRef: string; sourceRef: string; baseRef: string;
  commit: string; title: string; body: string; draft: boolean; receipt?: PullRequestReceipt;
}
export type ChecksDraft = { remote: string; pullRequestId?: never } | { remote?: never; pullRequestId: string };
export interface CommitCheck {
  id: number; name: string; status: "queued" | "in_progress" | "completed" | "waiting" | "requested" | "pending";
  conclusion: "action_required" | "cancelled" | "failure" | "neutral" | "success" | "skipped" | "stale" | "timed_out" | "startup_failure" | null;
  url?: string;
}
export interface ChecksReceipt {
  commit: string; observedAt: number; checks: CommitCheck[]; checkCount: number;
  legacy: { state: "failure" | "pending" | "success"; total: number;
    statuses: { context: string; state: "error" | "failure" | "pending" | "success"; url?: string }[] };
}
export interface ChecksPreview extends PublicationRecord {
  remote: string; target: GithubTarget; headRef: string; sourceRef?: string; commit: string;
  pullRequestId?: string; receipt?: ChecksReceipt;
}

export interface CiEvidenceSelection { checksId: string; checksFingerprint: string; checkIds: number[] }
export interface CiAnnotation {
  path: string; startLine: number; endLine: number; level: "notice" | "warning" | "failure";
  title: string; message: string; quote: string; quoteTruncated?: true;
}
export interface CiEvidencePreview extends PublicationRecord, CiEvidenceSelection {
  commit: string; sourceRef: string; target: GithubTarget; checks: CommitCheck[];
  receipt?: { evidenceHash: string; data: { commit: string; groups: { check: CommitCheck; annotations: CiAnnotation[]; discarded: number }[] } };
}
export interface CiWorkflowDraft extends PublicationApproval {
  title?: string; focus?: string; fileScope: string[]; models: { executor: GitReviewerModel; reviewer: GitReviewerModel };
}
import type { WorkflowState, Workflow, WorkflowDecision } from "../workflows/contracts";

export interface CiEvidenceHistory { id: string; status: PublicationStatus; createdAt: number; commit: string; checkIds: number[] }
export interface CiSourceRequest extends PublicationApproval { checkId: number; path: string; line: number }
export interface CiCommittedSource {
  path: string; commit: string; line: number; lines: { line: number; text: string; truncated?: true }[];
}
export interface CiWorkflowObservation extends WorkflowDecision {
  state: WorkflowState; title: string; issue?: string; attemptId?: string;
  tasks: {
    key: string; title: string; role: "planner" | "executor" | "reviewer"; model: GitReviewerModel; fileScope: string[];
    nativeState?: string; nativeId?: string; workspaceId?: string;
  }[];
}
export interface CiRepairActions {
  preview(input: CiEvidenceSelection): Promise<CiEvidencePreview>;
  confirm(input: PublicationApproval): Promise<CiEvidencePreview>;
  details(input: { id: string }): Promise<CiEvidencePreview>;
  history(input: { checksId: string }): Promise<CiEvidenceHistory[]>;
  source(input: CiSourceRequest): Promise<CiCommittedSource>;
  draft(input: CiWorkflowDraft): Promise<Workflow>;
  workflow(input: { id: string }): Promise<CiWorkflowObservation | null>;
  approve(input: WorkflowDecision): Promise<CiWorkflowObservation>;
  start(input: WorkflowDecision): Promise<CiWorkflowObservation>;
  cancel(input: WorkflowDecision): Promise<CiWorkflowObservation>;
}
