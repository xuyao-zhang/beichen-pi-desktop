import type {
  ArtifactAnchor, ArtifactComment, ArtifactFeedback, ArtifactMetadata, ArtifactRecord,
} from "../electron/artifacts/contracts";
import type { BrowserArtifactDetails } from "./browserTypes";

export type ArtifactIdentity = { artifactId: string; revision: number; contentHash: string };

export interface ArtifactSnapshot {
  artifact: ArtifactRecord;
  comments: ArtifactComment[];
  feedback: ArtifactFeedback[];
  /** A Planner is producing the next revision from delivered comments. */
  revising?: boolean;
}

/**
 * Where an artifact panel reads and writes: the window's own session (the
 * default) or a Workflow Planner task. Every call is authorized by the main
 * process against that owner's actual session, task and checkout.
 */
export interface ArtifactSource {
  list(): Promise<ArtifactMetadata[]>;
  snapshot(input: { id: string; revision?: number }): Promise<ArtifactSnapshot>;
  read(input: { id: string; revision: number }): Promise<ArtifactRecord>;
  addComment?(input: ArtifactIdentity & { anchor: ArtifactAnchor; body: string }): Promise<ArtifactComment>;
  resolveComment?(input: ArtifactIdentity & { id: string; expectedVersion: number; resolution: string }): Promise<ArtifactComment>;
  queue?(input: ArtifactIdentity & { commentIds: string[] }): Promise<ArtifactFeedback>;
  deliver?(requestId: string): Promise<ArtifactFeedback>;
  /** Planner artifacts: one action that queues the comments and resumes the Planner. */
  requestRevision?(input: { artifact: { id: string; revision: number; contentHash: string }; commentIds: string[] }): Promise<unknown>;
  readRecording?(input: { artifactId: string }): Promise<BrowserArtifactDetails>;
  /** Owner-specific wording for a failed call (Workflow issue codes). */
  describeError?(error: unknown): string;
  /** Interactive artifacts evaluate only in the window's own session. */
  evaluates?: boolean;
  onChange?(callback: () => void): () => void;
}

export function sessionArtifactSource(): ArtifactSource {
  const api = window.beichen;
  return {
    list: () => api.listWorkbenchArtifacts?.() ?? Promise.resolve([]),
    async snapshot({ id, revision }) {
      if (!api.readWorkbenchArtifact) throw new Error("Artifacts are unavailable");
      const [artifact, comments, feedback] = await Promise.all([
        api.readWorkbenchArtifact({ id, revision }),
        api.listWorkbenchArtifactComments?.({ artifactId: id }) ?? [],
        api.listWorkbenchArtifactFeedback?.(id) ?? [],
      ]);
      return { artifact, comments, feedback };
    },
    read: (input) => api.readWorkbenchArtifact!(input),
    addComment: api.addWorkbenchArtifactComment,
    resolveComment: api.resolveWorkbenchArtifactComment,
    queue: api.queueWorkbenchArtifactFeedback,
    deliver: api.deliverWorkbenchArtifactFeedback,
    readRecording: api.readWorkbenchBrowserArtifact,
    evaluates: true,
    onChange: api.onWorkbenchArtifactsChanged,
  };
}
