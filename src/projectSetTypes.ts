export type ProjectFolder = {
  id: string;
  path: string;
  label: string;
  kind: "git" | "folder";
  primary: boolean;
  available: boolean;
  access: "reference";
  reason?: string;
};
export type ProjectSetView = {
  projectId: string;
  title: string;
  active: {
    cwd: string;
    sessionId: string;
    worktree?: { id: string; branch: string; root: string };
    environment?: { id: string; kind: "local" | "wsl" | "container" | "ssh"; label?: string; verified: boolean };
  };
  folders: ProjectFolder[];
  referenceRootId: string;
};
export type ProjectReferenceRequest = { rootId: string; path: string; startLine?: number; lineCount?: number };
export type ProjectReference = Required<ProjectReferenceRequest> & { revision: string; quote: string; truncated: boolean; receipt: string };
export type ProjectSetApi = {
  view(): Promise<ProjectSetView>;
  add(input: { locale: "en" | "zh" }): Promise<ProjectFolder | undefined>;
  remove(input: { id: string }): Promise<boolean>;
  select(input: { id: string }): Promise<{ referenceRootId: string }>;
  preview(input: ProjectReferenceRequest): Promise<ProjectReference>;
};
