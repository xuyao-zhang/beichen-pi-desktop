export type CodeReviewMode = "all" | "staged" | "unstaged";
export type CodeReviewState = "draft" | "starting" | "active" | "cancelling" | "completed" | "failed" | "cancelled";
export type CodeReviewSeverity = "critical" | "high" | "medium" | "low";
export interface CodeReviewSelection { mode?: CodeReviewMode; paths?: string[] }
export interface CodeReviewCommand { mode: CodeReviewMode; instruction: string }
export interface CodeReviewFile {
  id: string; path: string; previousPath?: string; staged: boolean; revision: string; hunkCount: number;
}
export interface CodeReviewSkipped {
  path?: string; staged: boolean; revision?: string; reason: "protected" | "conflicted" | "binary" | "truncated" | "no_lines";
}
export interface CodeReview {
  id: string; cwd: string; sessionId: string; fingerprint: string; createdAt: number; state: CodeReviewState;
  missionId?: string; issue?: string; branch: string | null; selection: CodeReviewSelection; bytes: number;
  files: CodeReviewFile[]; skipped: CodeReviewSkipped[];
}
export interface CodeReviewAnchor {
  fileId: string; revision: string; hunkId: string; side: "old" | "new"; line: number; quote: string;
}
export interface CodeReviewFindingInput extends CodeReviewAnchor { severity: CodeReviewSeverity; title: string; body: string }
export interface CodeReviewFinding extends CodeReviewFindingInput {
  id: string; reviewId: string; taskId: string; path: string; staged: boolean; fingerprint: string; createdAt: number; commentId?: string;
}
export interface CodeReviewDetails { review: CodeReview; findings: CodeReviewFinding[] }
export interface CodeReviewWorkerGrant { reviewId: string; taskId: string; cwd: string; sessionId: string; token: string }
export interface CodeReviewStart {
  id: string; fingerprint: string; instruction?: string; model?: { provider: string; modelId: string; thinkingLevel: string };
}
