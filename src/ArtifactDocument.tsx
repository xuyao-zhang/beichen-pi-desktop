import { useEffect, useRef, useState } from "react";
import { PaneSelect } from "./design/MenuSelect";
import type {
  ArtifactAnchor, ArtifactRecord, Cell, Control, EvaluatedArtifact, SourceLink,
} from "../electron/artifacts/contracts";
import { artifactLineAnchor } from "./artifactState";
import { ArtifactArchitecture } from "./ArtifactArchitecture";
import type { ArtifactText } from "./artifactCopy";
import type { Locale } from "./types";

interface DocumentActions {
  text: ArtifactText;
  onAnchor?: (anchor: ArtifactAnchor) => void;
  onSource?: (source: SourceLink) => void;
}

function ArtifactLines({ body, sectionId, text, onAnchor }: DocumentActions & { body: string; sectionId?: string }) {
  const block = useRef<HTMLPreElement>(null);
  const [selected, setSelected] = useState<ArtifactAnchor | null>(null);
  const [range, setRange] = useState({ first: "1", last: "1" });
  const lines = body.split("\n");
  const rangeAnchor = artifactLineAnchor(body, Number(range.first), Number(range.last), sectionId);
  useEffect(() => {
    if (!onAnchor) return;
    const readSelection = () => {
      const selection = window.getSelection();
      if (!block.current || !selection || selection.isCollapsed ||
        !block.current.contains(selection.anchorNode) || !block.current.contains(selection.focusNode)) {
        setSelected(null);
        return;
      }
      const lineOf = (node: Node | null) => {
        const element = node instanceof Element ? node : node?.parentElement;
        return Number(element?.closest<HTMLElement>("[data-artifact-line]")?.dataset.artifactLine);
      };
      setSelected(artifactLineAnchor(body, lineOf(selection.anchorNode), lineOf(selection.focusNode), sectionId));
    };
    document.addEventListener("selectionchange", readSelection);
    return () => document.removeEventListener("selectionchange", readSelection);
  }, [body, sectionId, onAnchor]);

  return (
    <>
      <pre ref={block} className="wb-artifact-text">{lines.map((line, index) =>
        <span key={index} data-artifact-line={index + 1}>{line}{index < lines.length - 1 ? "\n" : ""}</span>
      )}</pre>
      {onAnchor ? <div className="wb-artifact-line-actions">
        {selected ? <button className="wb-btn" type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => onAnchor(selected)}>
          {text.selected}
        </button> : null}
        <details className="wb-disclosure">
          <summary>{text.lines}</summary>
          <div className="wb-artifact-range">
            <label>{text.fromLine}<input type="number" min={1} max={lines.length} value={range.first}
              onChange={(event) => setRange({ ...range, first: event.currentTarget.value })} /></label>
            <label>{text.toLine}<input type="number" min={1} max={lines.length} value={range.last}
              onChange={(event) => setRange({ ...range, last: event.currentTarget.value })} /></label>
            <button className="wb-btn" type="button" disabled={!rangeAnchor} onClick={() => rangeAnchor && onAnchor(rangeAnchor)}>{text.ask}</button>
          </div>
          {!rangeAnchor ? <p className="wb-artifact-muted">{text.selectionLimit}</p> : null}
        </details>
      </div> : null}
    </>
  );
}

function SourceFiles({ files, onSource, text }: DocumentActions & { files: SourceLink[] }) {
  if (!files.length) return null;
  return (
    <ul className="wb-artifact-sources" aria-label={text.linkedFiles}>
      {files.map((file, index) => {
        const label = [file.path, file.line, file.endLine].filter((value) => value !== undefined).join(":");
        return <li key={label + index}>{onSource ? <button className="wb-btn" type="button" onClick={() => onSource(file)}>{label}</button> : <code>{label}</code>}</li>;
      })}
    </ul>
  );
}

function SectionTitle({ id, label, text, onAnchor }: DocumentActions & { id: string; label: string }) {
  return (
    <header className="wb-artifact-section-title">
      <h3>{label}</h3>
      {onAnchor ? <button className="wb-btn" type="button" onClick={() => onAnchor({ kind: "section", sectionId: id })}>{text.section}</button> : null}
    </header>
  );
}

function InteractiveControl({ control, value, onChange }: { control: Control; value: Cell; onChange: (value: Cell) => void }) {
  if (control.kind === "toggle") {
    return <label className="wb-artifact-toggle"><input type="checkbox" checked={value === true}
      onChange={(event) => onChange(event.currentTarget.checked)} />{control.label}</label>;
  }
  if (control.kind === "select") {
    return <label>{control.label}<PaneSelect label={control.label} value={String(value)} onChange={onChange}>
      {control.options.map((option) => <option key={option}>{option}</option>)}
    </PaneSelect></label>;
  }
  return <label>{control.label}<input type="range" min={control.min} max={control.max} step={control.step}
    value={Number(value)} onChange={(event) => onChange(event.currentTarget.valueAsNumber)} /><output>{Number(value)}</output></label>;
}

function EvaluationView({ view, text, locale }: { view: EvaluatedArtifact["views"][number]; text: ArtifactText; locale: Locale }) {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });
  if (view.kind === "metric") {
    return <p className="wb-artifact-metric">{view.value === null ? text.noValue : number.format(view.value)}</p>;
  }
  if (view.kind === "table") {
    return (
      <div className="wb-artifact-table" tabIndex={0} aria-label={view.title}>
        <table>
          <thead><tr>{view.columns.map((column) => <th scope="col" key={column.id}>{column.label}</th>)}</tr></thead>
          <tbody>{view.rows.map((row, index) => <tr key={index}>{row.map((value, cell) =>
            <td key={cell}>{typeof value === "number" ? number.format(value) : String(value)}</td>)}</tr>)}</tbody>
        </table>
        {!view.rows.length ? <p className="wb-artifact-muted">{text.emptyData}</p> : null}
      </div>
    );
  }
  if (!view.points.length) return <p className="wb-artifact-muted">{text.emptyData}</p>;
  const scale = Math.max(1, ...view.points.map(({ value }) => Math.abs(value)));
  return (
    <ul className="wb-artifact-bars" aria-label={view.title}>
      {view.points.map(({ label, value }, index) => <li key={index}>
        <span>{label}</span><i className="wb-artifact-bar-track" aria-hidden="true">
          <i data-negative={value < 0} style={{ width: `${Math.abs(value) / scale * 100}%` }} />
        </i><output>{number.format(value)}</output>
      </li>)}
    </ul>
  );
}

function InteractiveDocument({ artifact, text, locale, onAnchor, current, evaluates }: DocumentActions & {
  artifact: Extract<ArtifactRecord, { kind: "interactive" }>; locale: Locale; current: boolean; evaluates: boolean;
}) {
  const [values, setValues] = useState<Record<string, Cell>>({});
  const [evaluated, setEvaluated] = useState<EvaluatedArtifact | null>(null);
  const [error, setError] = useState("");
  const evaluate = evaluates ? window.beichen.evaluateWorkbenchArtifact : undefined;
  useEffect(() => {
    if (!current || !evaluate) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void evaluate({ id: artifact.id, revision: artifact.revision, contentHash: artifact.contentHash, controls: values })
        .then((result) => { if (active) { setEvaluated(result); setError(""); } })
        .catch((failure: Error) => { if (active) setError(failure.message); });
    }, 100);
    return () => { active = false; window.clearTimeout(timer); };
  }, [artifact, current, evaluate, values]);

  return (
    <>
      {current && evaluate && artifact.content.controls.length ? (
        <div className="wb-artifact-controls">
          {artifact.content.controls.map((control) => <InteractiveControl key={control.id} control={control}
            value={values[control.id] ?? control.initial} onChange={(value) => setValues((before) => ({ ...before, [control.id]: value }))} />)}
          {Object.keys(values).length ? <button className="wb-btn" type="button" onClick={() => setValues({})}>{text.reset}</button> : null}
        </div>
      ) : null}
      {error ? <p className="wb-error" role="alert">{error}</p> : null}
      {artifact.content.views.map((view) => {
        const result = evaluated?.views.find(({ id }) => id === view.id);
        return <section className="wb-artifact-section" key={view.id}>
          <SectionTitle id={view.id} label={view.title} text={text} onAnchor={onAnchor} />
          {result && current ? <EvaluationView view={result} text={text} locale={locale} /> : null}
        </section>;
      })}
    </>
  );
}

export function ArtifactDocument({ artifact, text, locale, onAnchor, onSource, onRecording, current, evaluates = true }: DocumentActions & {
  artifact: ArtifactRecord; locale: Locale; onRecording?: (id: string) => void; current: boolean;
  /** Interactive views evaluate only for artifacts of the window's own session. */ evaluates?: boolean;
}) {
  const actions = { text, onAnchor, onSource };
  const [selectedNode, setSelectedNode] = useState("");
  const nodeInView = artifact.kind === "architecture" ?
    artifact.content.nodes.find(({ id }) => id === selectedNode) ?? artifact.content.nodes[0] : undefined;
  return (
    <article className="wb-artifact-document">
      {artifact.kind !== "interactive" && artifact.content.overview ? (
        <ArtifactLines body={artifact.content.overview} {...actions} />
      ) : null}
      {artifact.kind === "plan" ? artifact.content.sections.map((section) => (
        <section className="wb-artifact-section" key={section.id}>
          <SectionTitle id={section.id} label={section.title} {...actions} />
          <ArtifactLines body={section.body} sectionId={section.id} {...actions} />
          {section.dependsOn.length ? <p className="wb-artifact-muted">{text.dependencies} {section.dependsOn
            .map((id) => artifact.content.sections.find((item) => item.id === id)?.title ?? id).join(" · ")}</p> : null}
          <SourceFiles files={section.files} {...actions} />
          {section.verification.length ? <><h4>{text.checks}</h4><ul>{section.verification.map((check, index) =>
            <li key={index}>{check}</li>)}</ul></> : null}
          {section.commands?.length ? <><h4>{text.commands}</h4><ul className="wb-artifact-commands">{section.commands.map((command) =>
            <li key={command}><code>{command}</code></li>)}</ul></> : null}
        </section>
      )) : null}
      {artifact.kind === "architecture" ? <>
        <ArtifactArchitecture content={artifact.content} text={text} selection={nodeInView?.id ?? ""} select={setSelectedNode} />
        {nodeInView ? (
          <section className="wb-artifact-section" key={nodeInView.id}>
            <SectionTitle id={nodeInView.id} label={nodeInView.label} {...actions} />
            {nodeInView.description ? <ArtifactLines body={nodeInView.description} sectionId={nodeInView.id} {...actions} /> : null}
            {nodeInView.source ? <SourceFiles files={[nodeInView.source]} {...actions} /> : null}
          </section>
        ) : null}
        {artifact.content.edges.length ? <section className="wb-artifact-section">
          <h3>{text.connections}</h3>
          <ul className="wb-artifact-edges">{artifact.content.edges.map((edge, index) => {
            const label = (id: string) => artifact.content.nodes.find((node) => node.id === id)?.label ?? id;
            return <li key={index}><span>{label(edge.from)}</span><span aria-hidden="true">→</span><span>{label(edge.to)}</span>
              {edge.label ? <small>{edge.label}</small> : null}
            </li>;
          })}</ul>
        </section> : null}
      </> : null}
      {artifact.kind === "interactive" ? <InteractiveDocument key={artifact.revision} artifact={artifact} {...actions}
        current={current} locale={locale} evaluates={evaluates} /> : null}
      {artifact.kind === "verification" ? <>
        {artifact.content.checks.map((check) => <section className="wb-artifact-section" key={check.id}>
          <SectionTitle id={check.id} label={check.label} {...actions} />
          <span className="wb-artifact-check-state" data-state={check.state}>{text[check.state]}</span>
          {check.evidence ? <ArtifactLines body={check.evidence} sectionId={check.id} {...actions} /> : null}
          {check.source ? <SourceFiles files={[check.source]} {...actions} /> : null}
        </section>)}
        {onRecording ? <ul className="wb-artifact-sources">{artifact.content.recordingIds.map((id, index, recordings) => (
          <li key={id}><button className="wb-btn" type="button" onClick={() => onRecording(id)}>
            {text.inspect}{recordings.length > 1 ? ` ${index + 1}` : ""}
          </button></li>
        ))}</ul> : null}
      </> : null}
    </article>
  );
}
