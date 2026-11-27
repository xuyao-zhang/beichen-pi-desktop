import type { WorkbenchSession, WorkbenchWorktree } from "./types";

export interface SnapshotSelection { untrackedPaths: string[] }
export interface SnapshotPlan {
  baseCommit: string;
  stagedPaths: string[];
  unstagedPaths: string[];
  untrackedPaths: string[];
}

export interface LocalPreview {
  previewId: string;
  workspaceId: string;
  cwd: string;
  originalHead: string;
  originalRef: string | null;
  previewHead: string;
  phase: "prepared" | "active" | "returned";
  position: "original" | "preview" | "changed";
  hasLocalChanges: boolean;
  hasDirtyBackup?: boolean;
  unselectedUntrackedCount?: number;
  recoveryWorkspaceId?: string;
}

export type IntegrationStrategy = "squash" | "rebase";
export type ConflictChoice = "target" | "task" | "working";
export interface WorktreeConflict { path: string; base: boolean; target: boolean; task: boolean }
export interface WorktreeIntegration {
  mergeId: string;
  workspaceId: string;
  strategy: IntegrationStrategy;
  cwd: string;
  taskHead: string;
  targetRef: string;
  targetHead: string;
  resultHead: string | null;
  phase: "preparing" | "conflicts" | "ready" | "applied" | "abandoned";
  conflicts: WorktreeConflict[];
}

export interface LifecycleCheckout extends Omit<WorkbenchWorktree, "targetRef" | "sessionId" | "entryId"> {
  targetRef: string | null;
  sessionId: string | null;
  entryId: string | null;
  snapshot?: SnapshotPlan & { omittedUntrackedCount: number; workingBytes: number };
}

export interface LifecycleCheckoutStatus extends LifecycleCheckout {
  exists: boolean;
  registered: boolean;
  branchMatches: boolean;
  clean: boolean;
  merged: boolean;
  locked?: boolean;
  head?: string;
}

export type LifecycleCreateResult =
  | { cancelled: boolean; openedInNewWindow?: boolean; session: WorkbenchSession }
  | { worktree: LifecycleCheckout; selectedCwd: string };

export interface WorkspaceLifecycleApi {
  snapshotPreview(input?: { workspaceId?: string; previewId?: string }): Promise<SnapshotPlan>;
  create(input: { title?: string; snapshot?: SnapshotSelection }): Promise<LifecycleCreateResult>;
  worktreeStatus(workspaceId: string): Promise<LifecycleCheckoutStatus>;
  previewList(input?: { workspaceId?: string }): Promise<LocalPreview[]>;
  previewStatus(input: { previewId: string }): Promise<LocalPreview>;
  previewBegin(input: { workspaceId: string; snapshot?: SnapshotSelection }): Promise<LocalPreview>;
  previewReturn(input: { previewId: string; savePreviewEdits?: SnapshotSelection }): Promise<LocalPreview>;
  mergeList(input?: { workspaceId?: string }): Promise<WorktreeIntegration[]>;
  mergeStatus(input: { mergeId: string }): Promise<WorktreeIntegration>;
  mergePrepare(input: { workspaceId: string; strategy: IntegrationStrategy; message?: string }): Promise<WorktreeIntegration>;
  mergeResolve(input: { mergeId: string; path: string; choice: ConflictChoice }): Promise<WorktreeIntegration>;
  mergeContinue(input: { mergeId: string }): Promise<WorktreeIntegration>;
  mergeApply(input: { mergeId: string }): Promise<WorktreeIntegration>;
  mergeClose(input: { mergeId: string }): Promise<WorktreeIntegration>;
  collect(input: { workspaceId: string }): Promise<{ workspaceId: string; removed: boolean; branchRemoved: boolean }>;
}

export function isPendingIntegration(item: WorktreeIntegration) {
  return item.phase === "preparing" || item.phase === "conflicts" || item.phase === "ready";
}

export function checkoutActions(
  status: LifecycleCheckoutStatus | null,
  preview: LocalPreview | null,
  integrations: WorktreeIntegration[],
) {
  const valid = Boolean(status?.exists && status.registered && status.branchMatches && !status.locked);
  const available = valid && status?.clean && !preview && !integrations.some(isPendingIntegration);
  return { preview: Boolean(available), merge: Boolean(available && status?.targetRef), collect: Boolean(available && status?.merged) };
}

export function selectedSnapshot(plan: SnapshotPlan, chosen: string[]): SnapshotSelection {
  const selected = new Set(chosen);
  return { untrackedPaths: plan.untrackedPaths.filter((name) => selected.has(name)) };
}
