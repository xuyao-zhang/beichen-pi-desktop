export type ArtifactScope = { root: string; sessionId: string; taskId?: string };
export type SourceLink = { path: string; line?: number; endLine?: number };
export type PlanArtifact = {
  overview: string;
  sections: Array<{
    id: string;
    title: string;
    body: string;
    dependsOn: string[];
    files: SourceLink[];
    verification: string[];
    commands?: string[];
  }>;
};
export type ArchitectureArtifact = {
  overview: string;
  nodes: Array<{ id: string; label: string; description?: string; source?: SourceLink; group?: string }>;
  edges: Array<{ from: string; to: string; label?: string }>;
  mermaid?: string;
};
export type Control = { id: string; label: string } & (
  | { kind: "toggle"; initial: boolean }
  | { kind: "select"; initial: string; options: string[] }
  | { kind: "slider"; initial: number; min: number; max: number; step: number }
  | { kind: "search"; initial: string; placeholder?: string }
);
export type Cell = string | number | boolean;
export type Column = { id: string; label: string; type: "string" | "number" | "boolean" };
export type ViewFilter = { controlId: string; columnId: string; op: "eq" | "lte" | "gte" | "contains" };
export type ViewSort = { columnId: string; direction: "asc" | "desc" };
export type View = {
  id: string;
  title: string;
  datasetId: string;
  filter?: ViewFilter;
  filters?: ViewFilter[];
} & (
  | { kind: "table"; sortable?: boolean; filterable?: boolean; defaultSort?: ViewSort }
  | { kind: "bar"; labelColumn: string; valueColumn: string }
  | { kind: "line"; labelColumn: string; valueColumn: string; seriesColumn?: string }
  | { kind: "area"; labelColumn: string; valueColumn: string; seriesColumn?: string }
  | { kind: "scatter"; xColumn: string; yColumn: string; labelColumn?: string; seriesColumn?: string }
  | { kind: "metric"; aggregate: "count" }
  | { kind: "metric"; aggregate: "sum" | "mean"; valueColumn: string }
);
export type InteractiveArtifact = {
  controls: Control[];
  datasets: Array<{ id: string; columns: Column[]; rows: Cell[][] }>;
  views: View[];
};
export type VerificationAssertion = { name: string; passed: boolean; detail?: string };
export type VerificationStep = {
  id: string;
  title: string;
  timestamp: number;
  status: "passed" | "failed" | "skipped";
  url?: string;
  domSummary?: string;
  screenshotDataUrl?: string;
  screenshotPath?: string;
  assertions?: VerificationAssertion[];
};
export type VerificationArtifact = {
  overview: string;
  checks: Array<{
    id: string;
    label: string;
    state: "passed" | "failed" | "skipped";
    evidence?: string;
    source?: SourceLink;
    toolCallId?: string;
  }>;
  recordingIds: string[];
  url?: string;
  domSummary?: string;
  steps?: VerificationStep[];
};
export type CanvasArtifact = {
  overview?: string;
  html?: string;
  mcpUi?: { serverId: string; uri: string };
  height?: number;
  allowedActions?: string[];
};
export type ArtifactContent = {
  plan: PlanArtifact;
  architecture: ArchitectureArtifact;
  interactive: InteractiveArtifact;
  verification: VerificationArtifact;
  canvas: CanvasArtifact;
};
export type ArtifactKind = keyof ArtifactContent;
export type ArtifactMetadata<K extends ArtifactKind = ArtifactKind> = {
  id: string;
  kind: K;
  title: string;
  revision: number;
  contentHash: string;
  createdAt: number;
  updatedAt: number;
  sourceRequestId?: string;
};
export type ArtifactRecord = { [K in ArtifactKind]: ArtifactMetadata<K> & { content: ArtifactContent[K] } }[ArtifactKind];
export type ArtifactAnchor =
  | { kind: "section"; sectionId: string }
  | { kind: "lines"; sectionId?: string; startLine: number; endLine: number; quote: string };
export type ArtifactComment = {
  id: string;
  artifactId: string;
  revision: number;
  contentHash: string;
  anchor: ArtifactAnchor;
  body: string;
  version: number;
  state: "open" | "resolved";
  createdAt: number;
  resolution?: { text: string; revision: number; at: number };
  /** The revision published in answer to the delivered feedback that carried this comment. */
  addressedRevision?: number;
};
export type ArtifactFeedback = {
  id: string;
  artifactId: string;
  revision: number;
  contentHash: string;
  commentIds: string[];
  state: "queued" | "dispatching" | "delivered" | "unconfirmed";
  createdAt: number;
  updatedAt: number;
  receivedAt?: number;
  /** Queued while the owning session is busy; sent as a prompt when its run settles. */
  waiting?: boolean;
};
export type EvaluatedView = { id: string; title: string } & (
  | { kind: "table"; columns: Column[]; rows: Cell[][]; sortable?: boolean; filterable?: boolean; defaultSort?: ViewSort }
  | { kind: "bar"; points: Array<{ label: string; value: number }> }
  | { kind: "line"; points: Array<{ label: string; value: number; series?: string }> }
  | { kind: "area"; points: Array<{ label: string; value: number; series?: string }> }
  | { kind: "scatter"; points: Array<{ x: number; y: number; label?: string; series?: string }> }
  | { kind: "metric"; value: number | null }
);
export type EvaluatedArtifact = { controls: Record<string, Cell>; views: EvaluatedView[] };
