export type ArtifactScope = { root: string; sessionId: string; taskId?: string };
export type SourceLink = { path: string; line?: number; endLine?: number };
export type PlanArtifact = { overview: string; sections: Array<{ id: string; title: string; body: string; dependsOn: string[];
  files: SourceLink[]; verification: string[]; commands?: string[] }> };
export type ArchitectureArtifact = { overview: string; nodes: Array<{ id: string; label: string; description?: string; source?: SourceLink }>;
  edges: Array<{ from: string; to: string; label?: string }> };
export type Control = { id: string; label: string } & (
  { kind: "toggle"; initial: boolean } | { kind: "select"; initial: string; options: string[] }
  | { kind: "slider"; initial: number; min: number; max: number; step: number });
export type Cell = string | number | boolean;
export type Column = { id: string; label: string; type: "string" | "number" | "boolean" };
export type View = { id: string; title: string; datasetId: string; filter?: { controlId: string; columnId: string; op: "eq" | "lte" | "gte" } } & (
  { kind: "table" } | { kind: "bar"; labelColumn: string; valueColumn: string }
  | { kind: "metric"; aggregate: "count" } | { kind: "metric"; aggregate: "sum" | "mean"; valueColumn: string });
export type InteractiveArtifact = { controls: Control[]; datasets: Array<{ id: string; columns: Column[]; rows: Cell[][] }>; views: View[] };
export type VerificationArtifact = { overview: string; checks: Array<{ id: string; label: string; state: "passed" | "failed" | "skipped";
  evidence?: string; source?: SourceLink; toolCallId?: string }>; recordingIds: string[] };
export type ArtifactContent = { plan: PlanArtifact; architecture: ArchitectureArtifact; interactive: InteractiveArtifact; verification: VerificationArtifact };
export type ArtifactKind = keyof ArtifactContent;
export type ArtifactMetadata<K extends ArtifactKind = ArtifactKind> = { id: string; kind: K; title: string; revision: number;
  contentHash: string; createdAt: number; updatedAt: number; sourceRequestId?: string };
export type ArtifactRecord = { [K in ArtifactKind]: ArtifactMetadata<K> & { content: ArtifactContent[K] } }[ArtifactKind];
export type ArtifactAnchor = { kind: "section"; sectionId: string }
  | { kind: "lines"; sectionId?: string; startLine: number; endLine: number; quote: string };
export type ArtifactComment = { id: string; artifactId: string; revision: number; contentHash: string; anchor: ArtifactAnchor;
  body: string; version: number; state: "open" | "resolved"; createdAt: number; resolution?: { text: string; revision: number; at: number };
  /** The revision published in answer to the delivered feedback that carried this comment. */ addressedRevision?: number };
export type ArtifactFeedback = { id: string; artifactId: string; revision: number; contentHash: string; commentIds: string[];
  state: "queued" | "dispatching" | "delivered" | "unconfirmed"; createdAt: number; updatedAt: number; receivedAt?: number;
  /** Queued while the owning session is busy; sent as a prompt when its run settles. */ waiting?: boolean };
export type EvaluatedArtifact = { controls: Record<string, Cell>; views: Array<{ id: string; title: string } & (
  { kind: "table"; columns: Column[]; rows: Cell[][] } | { kind: "bar"; points: Array<{ label: string; value: number }> }
  | { kind: "metric"; value: number | null })> };
