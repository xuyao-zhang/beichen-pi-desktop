import { FolderTree, X } from "lucide-react";
import type { Locale } from "./types";
import type { ProjectReference } from "./projectSetTypes";
import { projectEnvironmentLabelsFor } from "./projectEnvironmentLabels.ts";

export function ProjectReferenceChips({ references, locale, onRemove }: {
  references: ProjectReference[]; locale: Locale; onRemove: (index: number) => void;
}) {
  const text = projectEnvironmentLabelsFor(locale);
  if (!references.length) return null;
  return <ul className="wb-project-ref-chips" aria-label={text.attachedRefs} title={text.sendRefs}>
    {references.map((reference, index) => <li key={`${reference.rootId}:${reference.path}:${reference.startLine}`}>
      <FolderTree size={12} aria-hidden="true" />
      <code>{reference.path}:{reference.startLine}</code>
      <button type="button" aria-label={`${text.removeRef} · ${reference.path}`} title={text.removeRef} onClick={() => onRemove(index)}><X size={11} /></button>
    </li>)}
  </ul>;
}
