import type { ArchitectureArtifact, SourceLink } from "../electron/artifacts/contracts";
import type { ArtifactText } from "./artifactCopy";
import { ZoomableGraph } from "./artifacts/ZoomableGraph";

export function ArtifactArchitecture({ content, text, selection, select, onSource }: {
  content: ArchitectureArtifact;
  text: ArtifactText;
  selection: string;
  select: (id: string) => void;
  onSource?: (source: SourceLink) => void;
}) {
  return (
    <ZoomableGraph
      content={content}
      text={text}
      selection={selection}
      select={select}
      onSource={onSource}
    />
  );
}
