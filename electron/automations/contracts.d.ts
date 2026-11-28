export type AutomationSchedule =
  | { kind: "calendar"; timeZone: string; minuteOfDay: number; weekdays?: number[] }
  | { kind: "interval"; everyMinutes: number };

export interface AutomationSelection { provider: string; modelId: string; thinkingLevel: string }

export interface AutomationDefinition {
  title: string;
  instructions: string;
  role: "executor" | "reviewer";
  selection: AutomationSelection;
  triggers: { schedule?: AutomationSchedule; gitRef?: string; paths?: string[]; webhook?: boolean };
  /** Executor command prefixes that run in the sandbox without asking; any other command is refused. */
  commands?: string[];
}

export interface AutomationJob extends AutomationDefinition {
  id: string;
  projectRoot: string;
  enabled: boolean;
  revision: number;
  createdAt: number;
  updatedAt: number;
  nextDueAt?: number;
  hasWebhookSecret: boolean;
  watchIssues?: string[];
}

export type AutomationTrigger =
  | { kind: "schedule"; scheduledAt: number; coalescedFrom?: number }
  | { kind: "git" | "file"; target: string; before: string; after: string }
  | { kind: "webhook"; eventId: string; digest: string; bytes: number }
  | { kind: "manual" };

export type AutomationReceiptState =
  | "queued" | "dispatching" | "running" | "cancelling" | "succeeded" | "failed" | "cancelled" | "interrupted";

export interface AutomationBinding {
  missionId: string;
  taskId: string;
  workspaceId: string;
  cwd: string;
  branch: string;
  baseCommit: string;
  sessionId?: string;
  nativeState: string;
}

export interface AutomationReceipt {
  id: string;
  jobId: string;
  projectRoot: string;
  jobTitle: string;
  trigger: AutomationTrigger;
  state: AutomationReceiptState;
  receivedAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
  issue?: string;
  binding?: AutomationBinding;
}

export interface AutomationReport {
  phase: "succeeded" | "failed" | "cancelled" | "interrupted";
  nativeState?: string;
  activeTool?: string;
  reason?: string;
  resourcesHeld?: boolean;
  result?: { exitCode?: number; stdoutBytes?: number; stderrBytes?: number; signal?: string };
  diffIssue?: string;
  /** Merge into project: applied with its files, or refused by project changes at these paths. */
  merge?: { applied: true; files: AutomationMergedFile[]; head: string; appliedAt: number } | { applied: false; blocked: string[]; files: AutomationMergedFile[] };
}
export interface AutomationMergedFile { path: string; added: number; removed: number }
export interface AutomationMerge { receiptId: string; revision: number }

export interface AutomationDiff {
  revision: string;
  baseCommit: string;
  changes: number;
  bytes: number;
  preview: string;
  binary: boolean;
  truncated: boolean;
}

export interface AutomationTriage {
  receipt: AutomationReceipt;
  state: "pending" | "approved" | "dismissed" | "merged";
  revision: number;
  updatedAt: number;
  report: AutomationReport;
  diff?: AutomationDiff;
}

export interface AutomationSnapshot {
  jobs: AutomationJob[];
  receipts: AutomationReceipt[];
  triage: AutomationTriage[];
  webhookOrigin?: string;
  webhookIssue?: string;
}

export interface AutomationJobInput { id: string; revision: number }
export type AutomationUpdate = AutomationJobInput & { definition: AutomationDefinition };
export type AutomationEnable = AutomationJobInput & { enabled: boolean };
export type AutomationRun = AutomationJobInput & { requestId: string };
export interface AutomationRunReceipt { duplicate: boolean; receipt: AutomationReceipt }
export interface AutomationReview { receiptId: string; revision: number; decision: "approved" | "dismissed" }
export interface AutomationWebhookToken { job: AutomationJob; token: string; url?: string }
