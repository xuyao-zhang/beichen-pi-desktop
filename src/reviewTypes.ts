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

export interface WorkspaceChange {
  path: string;
  previousPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  conflicted: boolean;
  added?: number;
  removed?: number;
  binary?: boolean;
}

export interface WorkspaceChanges {
  repository: string | null;
  branch: string | null;
  entries: WorkspaceChange[];
  truncated: boolean;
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
  canUpdateIndex: boolean;
  canStageHunks: boolean;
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
}
