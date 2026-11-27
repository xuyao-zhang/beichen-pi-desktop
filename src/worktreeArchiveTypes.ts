import type { WorkbenchSession } from "./types";
import type { SnapshotPlan, SnapshotSelection } from "./workspaceLifecycleTypes";

export type WorktreeArchive = {
  archiveId: string;
  workspaceId: string;
  sessionId?: string | null;
  title: string;
  head: string;
  checksum: string;
  createdAt: number;
  relativeCwd?: string;
  snapshot: SnapshotPlan & { workingBytes: number; omittedUntrackedCount: number };
};

export type WorktreeCollection = {
  workspaceId: string;
  collectionId: string;
  state: "pending" | "held" | "refused" | "collecting" | "collected";
  reason?: string | null;
  head?: string | null;
  updatedAt: number;
};

export type WorktreeArchiveView = { archives: WorktreeArchive[]; collection: WorktreeCollection[] };

export type WorktreeArchiveApi = {
  list(): Promise<WorktreeArchiveView>;
  plan(input: { sessionId: string }): Promise<SnapshotPlan>;
  save(input: { sessionId: string; snapshot: SnapshotSelection }): Promise<{ archive: WorktreeArchive; session: WorkbenchSession }>;
  restore(input: { archiveId: string }): Promise<{ archive: WorktreeArchive; session: WorkbenchSession }>;
  onChange(callback: () => void): () => void;
};
