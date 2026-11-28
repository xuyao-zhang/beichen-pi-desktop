import type { ArtifactRecord } from "../electron/artifacts/contracts";
import { compareArtifacts } from "./artifactCompare";
import type { ArtifactText } from "./artifactCopy";

// Revision N-1 against N, section by section. Unchanged sections collapse to
// one line; changed lines carry a text marker as well as a color.
export function ArtifactCompare({ previous, current, text }: { previous: ArtifactRecord; current: ArtifactRecord; text: ArtifactText }) {
  const blocks = compareArtifacts(previous, current);
  const changed = blocks.filter(({ status }) => status !== "same");
  const statusText = { same: text.compareUnchanged, added: text.compareNew, removed: text.compareDeleted, changed: text.compareChanged };
  const label = text.compareTitle.replace("{from}", String(previous.revision)).replace("{to}", String(current.revision));
  return (
    <section className="wb-artifact-compare" aria-label={label}>
      <h3>{label}</h3>
      {!changed.length ? <p className="wb-artifact-muted" role="status">{text.compareSame}</p> : null}
      <ol>{blocks.map((entry) => {
        const heading = entry.id === "overview" ? text.overview : entry.id === "title" ? text.compareName : entry.id === "content" ? text.compareContent : entry.title;
        return <li key={entry.status + ":" + entry.id} data-compare-status={entry.status} data-section-id={entry.id}>
          <header>
            <strong>{heading}</strong>
            <small>{statusText[entry.status]}{entry.status === "changed" ? ` · +${entry.added} −${entry.removed}` : ""}</small>
          </header>
          {entry.status !== "same" ? <pre className="wb-artifact-compare-lines">{entry.lines.map((line, index) =>
            <span key={index} data-line={line.kind}>
              <i aria-label={line.kind === "added" ? text.compareAdded : line.kind === "removed" ? text.compareRemoved : undefined}
                aria-hidden={line.kind === "same" ? true : undefined}>{line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}</i>
              {line.text}{"\n"}
            </span>)}</pre> : null}
        </li>;
      })}</ol>
    </section>
  );
}
