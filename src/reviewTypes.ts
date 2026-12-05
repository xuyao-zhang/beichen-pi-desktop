export interface WorkspaceFileEntry {
  path: string;
  name: string;
  kind: "file" | "directory";
}

export interface WorkspaceFileList {
  path: string;
  entries: WorkspaceFileEntry[];
  truncated: boolean;
}

export interface WorkspaceTextFile {
  path: string;
  text: string;
  revision: string;
  bom: boolean;
  eol: "lf" | "crlf" | "mixed";
  readOnly: boolean;
  modifiedAt: number;
}

export interface WorkspaceChangeStats {
  added: number;
  removed: number;
  binary: boolean;
}

export interface WorkspaceChange {
  path: string;
  previousPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  conflicted: boolean;
  added?: number;
  removed?: number;
  binary?: boolean;
  /** Git numstat of the staged (index) side. */
  indexStats?: WorkspaceChangeStats;
  /** Git numstat of the worktree side; untracked files use the `--no-index` line count. */
  worktreeStats?: WorkspaceChangeStats;
}

export interface WorkspaceChangeTotals {
  files: number;
  added: number;
  removed: number;
  binary: number;
  /** Listed changes without a line count, such as conflicts or very large new files. */
  uncounted: number;
}

export interface WorkspaceChanges {
  repository: string | null;
  branch: string | null;
  entries: WorkspaceChange[];
  truncated: boolean;
  totals?: WorkspaceChangeTotals;
}

export interface WorkspaceDiffInput {
  path: string;
  staged?: boolean;
  ignoreWhitespace?: boolean;
}

export interface WorkspaceDiffLine {
  kind: "add" | "remove" | "context" | "note";
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface WorkspaceDiffHunk {
  id: string;
  header: string;
  lines: WorkspaceDiffLine[];
}

export interface WorkspaceDiff extends Required<WorkspaceDiffInput> {
  previousPath?: string;
  revision: string;
  hunks: WorkspaceDiffHunk[];
  truncated: boolean;
  binary: boolean;
  conflicted: boolean;
  untracked?: boolean;
  canUpdateIndex: boolean;
  canStageHunks: boolean;
  canDiscard?: boolean;
  canDiscardHunks?: boolean;
}

export interface WorkspaceDiffPollInput extends WorkspaceDiffInput {
  /** The revision already on screen. An unchanged Diff answers with its revision only. */
  knownRevision?: string;
}

export interface WorkspaceDiffUnchanged extends Required<WorkspaceDiffInput> {
  revision: string;
  unchanged: true;
}

export type WorkspaceDiffPoll = WorkspaceDiff | WorkspaceDiffUnchanged;

/** The latest turn: the checkpoint when its user message started it and, once Pi settled, the seal after it. */
export interface WorkspaceTurn {
  id: string;
  label: string;
  startedAt: number;
  endedAt?: number;
}

export type WorkspaceTurnState = "none" | "live" | "sealed";

export interface WorkspaceTurnChange extends WorkspaceChange {
  action: "add" | "update" | "delete";
}

/** "This turn" scope: exactly the files the latest turn changed, from app checkpoints rather than Git. */
export interface WorkspaceTurnChanges {
  scope: "turn";
  state: WorkspaceTurnState;
  turn?: WorkspaceTurn;
  revision?: string;
  entries: WorkspaceTurnChange[];
  totals: WorkspaceChangeTotals;
  truncated: boolean;
}

export interface WorkspaceTurnDiff extends WorkspaceDiff {
  scope: "turn";
  state: Exclude<WorkspaceTurnState, "none">;
  turn: WorkspaceTurn;
  action: WorkspaceTurnChange["action"] | "none";
}

export interface WorkspaceTurnDiffUnchanged extends WorkspaceDiffUnchanged {
  scope: "turn";
}

/** "Branch" scope: changes since the merge base with a base branch, committed and uncommitted. */
export interface WorkspaceBranchBase {
  ref: string;
  mergeBase: string;
}

export interface WorkspaceBranchChanges {
  scope: "branch";
  repository: string | null;
  branch: string | null;
  bases: string[];
  base: WorkspaceBranchBase | null;
  revision?: string;
  entries: WorkspaceChange[];
  totals: WorkspaceChangeTotals;
  truncated: boolean;
}

export interface WorkspaceBranchDiff extends WorkspaceDiff {
  scope: "branch";
  base: WorkspaceBranchBase;
}

export interface WorkspaceBranchDiffUnchanged extends WorkspaceDiffUnchanged {
  scope: "branch";
}

export interface WorkspaceDiscardInput {
  path: string;
  revision: string;
  hunkId?: string;
}

export interface WorkspaceIndexUpdate extends WorkspaceDiffInput {
  revision: string;
  action: "stage" | "unstage";
  hunkId?: string;
}

export type ReviewSide = "old" | "new";

export interface WorkspaceReviewCommentInput extends WorkspaceDiffInput {
  revision: string;
  hunkId: string;
  side: ReviewSide;
  line: number;
  body: string;
}

export interface WorkspaceReviewComment extends Omit<WorkspaceReviewCommentInput, "ignoreWhitespace" | "staged"> {
  id: string;
  staged: boolean;
  lineText: string;
  createdAt: number;
  followUp?: { id: string; ref: string };
}

export interface WorkspaceReviewFollowUpItem {
  ref: string;
  commentId: string;
  path: string;
  staged: boolean;
  revision: string;
  hunkId: string;
  side: ReviewSide;
  line: number;
  lineText: string;
  body: string;
  current: boolean;
}

export interface WorkspaceReviewFollowUp {
  id: string;
  createdAt: number;
  items: WorkspaceReviewFollowUpItem[];
  text: string;
}

export interface WorkspaceDiffFocus {
  requestId: string;
  path: string;
  staged: boolean;
  preserveScope?: boolean;
  revision?: string;
  hunkId?: string;
  side?: ReviewSide;
  line?: number;
  quote?: string;
}
