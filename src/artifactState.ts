import type { ArchitectureArtifact, ArtifactAnchor, ArtifactComment, ArtifactRecord } from "../electron/artifacts/contracts";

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

export function architectureColumns({ nodes, edges }: ArchitectureArtifact) {
  const columns = new Map(nodes.map(({ id }) => [id, 0]));
  const incoming = new Map(nodes.map(({ id }) => [id, 0]));
  const linked = new Map(nodes.map(({ id }) => [id, [] as string[]]));
  for (const { from, to } of edges) {
    linked.get(from)?.push(to);
    if (incoming.has(to)) incoming.set(to, incoming.get(to)! + 1);
  }
  const pending = nodes.filter(({ id }) => incoming.get(id) === 0).map(({ id }) => id);
  for (let index = 0; index < pending.length; index++) {
    const from = pending[index];
    for (const to of linked.get(from) ?? []) {
      if (!incoming.has(to)) continue;
      columns.set(to, Math.max(columns.get(from)! + 1, columns.get(to)!));
      const count = incoming.get(to)! - 1;
      incoming.set(to, count);
      if (count === 0) pending.push(to);
    }
  }
  return columns;
}
