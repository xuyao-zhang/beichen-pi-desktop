import type {
  CodeReview, CodeReviewCommand, CodeReviewDetails, CodeReviewSelection, CodeReviewStart,
} from "../electron/code-review/contracts";

export interface CodeReviewPanelApi {
  list(): Promise<CodeReview[]>;
  create(input: CodeReviewSelection): Promise<CodeReview>;
  details(input: { id: string }): Promise<CodeReviewDetails>;
  start(input: CodeReviewStart): Promise<CodeReview>;
  cancel(input: { id: string }): Promise<CodeReview>;
  attachComment(input: { id: string; findingId: string; fingerprint: string }): Promise<{ commentId: string }>;
  onChange?(listener: () => void): () => void;
}

export type CodeReviewPanelIntent = CodeReviewCommand & { requestId: string; paths?: string[] };

export type CodeReviewSource = { path: string; staged: boolean; revision: string } & (
  { line?: never; hunkId?: never; side?: never; quote?: never } |
  { line: number; hunkId: string; side: "old" | "new"; quote: string }
);
