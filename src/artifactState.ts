import type { ArtifactAnchor, ArtifactComment, ArtifactRecord } from "../electron/artifacts/contracts";

export function artifactLineAnchor(text: string, first: number, last: number, sectionId?: string): ArtifactAnchor | null {
  const lines = text.split("\n");
  const startLine = Math.min(first, last);
  const endLine = Math.max(first, last);
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine > lines.length || endLine - startLine >= 40) return null;
  const quote = lines.slice(startLine - 1, endLine).join("\n");
  if (!quote.trim() || new TextEncoder().encode(quote).length > 8192) return null;
  return { kind: "lines", startLine, endLine, quote, ...(sectionId ? { sectionId } : {}) };
}

export function artifactFeedbackComments(artifact: ArtifactRecord, selected: string[], comments: ArtifactComment[]) {
  const wanted = new Set(selected);
  return comments.filter((comment) => wanted.has(comment.id) && comment.artifactId === artifact.id && comment.state === "open" &&
    comment.revision === artifact.revision && comment.contentHash === artifact.contentHash).slice(0, 24).map((comment) => comment.id);
}
