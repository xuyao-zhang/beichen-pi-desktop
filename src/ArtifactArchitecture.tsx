import { useId, useMemo, useState } from "react";
import { PaneSelect } from "./design/MenuSelect";
import type { ArchitectureArtifact } from "../electron/artifacts/contracts";
import type { ArtifactText } from "./artifactCopy";
import { architectureColumns } from "./artifactState";

const NODE = { width: 156, height: 44 };
const GUTTER = { x: 54, y: 22 };
const MARGIN = 28;
const WIDTH = NODE.width + GUTTER.x;
const HEIGHT = NODE.height + GUTTER.y;

export function ArtifactArchitecture({ content, text, selection, select }: {
  content: ArchitectureArtifact; text: ArtifactText; selection: string; select: (id: string) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const marker = useId();
  const positions = useMemo(() => {
    const columns = architectureColumns(content);
    const rows = new Map<number, number>();
    return new Map(content.nodes.map(({ id }) => {
      const column = columns.get(id) ?? 0;
      const row = rows.get(column) ?? 0;
      rows.set(column, row + 1);
      return [id, { x: MARGIN + column * WIDTH, y: MARGIN + row * HEIGHT }];
    }));
  }, [content]);
  if (!positions.size) return null;
  const width = Math.max(...Array.from(positions.values(), ({ x }) => x)) + NODE.width + MARGIN;
  const height = Math.max(...Array.from(positions.values(), ({ y }) => y)) + NODE.height + MARGIN;
  const related = new Set([selection]);
  for (const { from, to } of content.edges) {
    if (from === selection) related.add(to);
    if (to === selection) related.add(from);
  }
  return (
    <div className="wb-artifact-map">
      <label>{text.zoom}
        <PaneSelect label={text.zoom} value={zoom} onChange={(next) => setZoom(Number(next))}>
          {[0.75, 1, 1.25, 1.5].map((value) => <option value={value} key={value}>{value * 100}%</option>)}
        </PaneSelect>
      </label>
      <div className="wb-artifact-map-scroll" tabIndex={0} aria-label={text.architecture}>
        <div className="wb-artifact-map-size" style={{ width: width * zoom, height: height * zoom }}>
          <div className="wb-artifact-map-stage" style={{ width, height, transform: `scale(${zoom})` }}>
            <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true">
              <defs>
                <marker id={marker} markerUnits="strokeWidth" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto">
                  <path d="M 0 1 L 7 4 L 0 7 z" fill="context-stroke" />
                </marker>
              </defs>
              {content.edges.map(({ from, to }, index) => {
                const start = positions.get(from), end = positions.get(to);
                if (!start || !end) return null;
                const x = start.x + NODE.width, y = start.y + NODE.height / 2;
                const targetY = end.y + NODE.height / 2;
                const forward = end.x > start.x;
                const handle = forward ? (end.x - x) / 2 : 24;
                const d = forward
                  ? `M ${x} ${y} C ${x + handle} ${y} ${end.x - handle} ${targetY} ${end.x - 4} ${targetY}`
                  : `M ${x} ${y} H ${x + handle} V ${end.y - 12} H ${end.x - handle} V ${targetY} H ${end.x - 4}`;
                return <path key={index} d={d} data-related={from === selection || to === selection} markerEnd={`url(#${marker})`} />;
              })}
            </svg>
            {content.nodes.map((node) => {
              const position = positions.get(node.id)!;
              return <button type="button" key={node.id} style={{ left: position.x, top: position.y, width: NODE.width, height: NODE.height }}
                aria-pressed={node.id === selection} data-related={related.has(node.id)} title={node.label} onClick={() => select(node.id)}>
                {node.label}
              </button>;
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
