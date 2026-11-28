import type { WorkbenchSession } from "./types";

export interface WorkbenchCheckpoint {
  id: string;
  sessionId: string;
  entryId: string | null;
  cwd: string;
  createdAt: number;
  reason: "prompt" | "tool" | "editor" | "discard" | "before_restore";
  label: string;
  fileCount: number;
  bytes: number;
}

export interface WorkbenchCheckpointChange {
  path: string;
  action: "add" | "update" | "delete";
  bytesBefore: number;
  bytesAfter: number;
  lineStatus: "text" | "binary" | "too-large";
  addedLines?: number;
  removedLines?: number;
}

export interface WorkbenchCheckpointPreview {
  checkpoint: WorkbenchCheckpoint;
  revision: string;
  changes: WorkbenchCheckpointChange[];
  totals: { adds: number; updates: number; deletes: number; addedLines: number; removedLines: number; unmeasuredFiles: number };
}

export type RewindMode = "code" | "conversation" | "both";

export interface WorkbenchCheckpointRestore {
  checkpointId: string;
  codeRestored: boolean;
  conversationRestored: boolean;
  cancelled: boolean;
  session?: WorkbenchSession;
  undoCheckpointId?: string;
}

export interface WorkbenchCheckpointSummary {
  checkpointId: string;
  cancelled: boolean;
  summaryEntryId?: string;
  session?: WorkbenchSession;
}
