import { createElement, useId, useMemo, useRef, useState } from "react";
import { FileCode2, Maximize2, Minus, Plus, RotateCcw } from "lucide-react";
import type { ArchitectureArtifact, SourceLink } from "../../electron/artifacts/contracts";
import type { ArtifactText } from "../artifactCopy";
import { architectureColumns } from "../artifactState";
import { parseFileReference } from "../markdown/fileReferences";
import { parseMermaidDiagram, type SvgNode } from "../markdown/mermaidSvg";
import { clampZoom, dispatchOpenFileReference, extractMermaidNodeFiles } from "./studioHelpers";

export { clampZoom, dispatchOpenFileReference, extractMermaidNodeFiles };

const NODE = { width: 168, height: 48 };
const GUTTER = { x: 58, y: 24 };
const MARGIN = 28;
const WIDTH = NODE.width + GUTTER.x;
const HEIGHT = NODE.height + GUTTER.y;

function toReactSvgAttrs(attrs?: Record<string, string | number>): Record<string, string | number> {
  if (!attrs) return {};
  const mapped: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") mapped.className = value;
    else if (key === "font-family") mapped.fontFamily = value;
    else if (key === "font-size") mapped.fontSize = value;
    else if (key === "font-weight") mapped.fontWeight = value;
    else if (key === "text-anchor") mapped.textAnchor = value;
    else if (key === "dominant-baseline") mapped.dominantBaseline = value;
    else if (key === "stroke-width") mapped.strokeWidth = value;
    else if (key === "stroke-dasharray") mapped.strokeDasharray = value;
    else if (key === "marker-end") mapped.markerEnd = value;
    else mapped[key] = value;
  }
  return mapped;
}

function renderSvgNode(
  node: SvgNode,
  key: string,
  nodeFiles: Map<string, SourceLink>,
  onActivateNode: (nodeId: string, source?: SourceLink) => void,
): React.ReactElement {
  const attrs = toReactSvgAttrs(node.attrs);
  const nodeId = typeof node.attrs?.["data-node-id"] === "string" ? node.attrs["data-node-id"] : undefined;
  let source = nodeId ? nodeFiles.get(nodeId) : undefined;
  if (nodeId && !source) {
    const labelText = collectText(node);
    const parsed = parseFileReference(labelText);
    if (parsed) source = { path: parsed.path, ...(parsed.line !== undefined ? { line: parsed.line } : {}) };
  }
  const extraProps: Record<string, unknown> = {};
  if (nodeId) {
    extraProps.className = `${attrs.className ?? ""} wb-zoom-mermaid-node${source ? " wb-zoom-node-linked" : ""}`.trim();
    extraProps.tabIndex = 0;
    extraProps.role = "button";
    extraProps["data-has-source"] = source ? "true" : "false";
    extraProps.onClick = (event: React.MouseEvent) => {
      event.stopPropagation();
      onActivateNode(nodeId, source);
    };
    extraProps.onKeyDown = (event: React.KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onActivateNode(nodeId, source);
      }
    };
  }
  const children = node.children?.map((child, idx) =>
    typeof child === "string"
      ? child
      : renderSvgNode(child, `${key}-${idx}`, nodeFiles, onActivateNode),
  );
  return createElement(node.tag, { key, ...attrs, ...extraProps }, children);
}

function collectText(node: SvgNode): string {
  if (!node.children) return "";
  return node.children
    .map((child) => (typeof child === "string" ? child : collectText(child)))
    .join(" ")
    .trim();
}

export function ZoomableGraph({
  content,
  text,
  selection,
  select,
  onSource,
}: {
  content: ArchitectureArtifact;
  text: ArtifactText;
  selection: string;
  select: (id: string) => void;
  onSource?: (source: SourceLink) => void;
}) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [mode, setMode] = useState<"graph" | "mermaid">(content.mermaid ? "mermaid" : "graph");
  const dragOrigin = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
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

  const mermaidDiagram = useMemo(() => {
    if (!content.mermaid) return null;
    return parseMermaidDiagram(content.mermaid);
  }, [content.mermaid]);

  const mermaidNodeFiles = useMemo(() => {
    if (!content.mermaid) return new Map<string, SourceLink>();
    return extractMermaidNodeFiles(content.mermaid, content.nodes);
  }, [content.mermaid, content.nodes]);

  if (!positions.size && !mermaidDiagram) return null;

  const graphWidth = positions.size
    ? Math.max(...Array.from(positions.values(), ({ x }) => x)) + NODE.width + MARGIN
    : 320;
  const graphHeight = positions.size
    ? Math.max(...Array.from(positions.values(), ({ y }) => y)) + NODE.height + MARGIN
    : 180;

  const related = new Set([selection]);
  for (const { from, to } of content.edges) {
    if (from === selection) related.add(to);
    if (to === selection) related.add(from);
  }

  const resetViewport = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleNodeClick = (nodeId: string, source?: SourceLink) => {
    select(nodeId);
    if (source) {
      dispatchOpenFileReference(source, onSource);
    }
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, [role='button']")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    dragOrigin.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragOrigin.current) return;
    setPan({
      x: dragOrigin.current.panX + (event.clientX - dragOrigin.current.x),
      y: dragOrigin.current.panY + (event.clientY - dragOrigin.current.y),
    });
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragOrigin.current) return;
    dragOrigin.current = null;
    setDragging(false);
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
  };

  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const delta = event.deltaY > 0 ? -0.15 : 0.15;
    setZoom((prev) => clampZoom(prev + delta));
  };

  const activeMermaid = mode === "mermaid" && mermaidDiagram;

  return (
    <div className="wb-artifact-map wb-zoom-graph" data-graph-mode={activeMermaid ? "mermaid" : "graph"}>
      <div className="wb-zoom-toolbar">
        {content.mermaid ? (
          <div className="wb-segmented" role="group" aria-label={text.graphViewMode}>
            <button
              type="button"
              className="wb-btn"
              aria-pressed={mode === "graph"}
              onClick={() => { setMode("graph"); resetViewport(); }}
            >
              {text.graphModeNodes}
            </button>
            <button
              type="button"
              className="wb-btn"
              aria-pressed={mode === "mermaid"}
              onClick={() => { setMode("mermaid"); resetViewport(); }}
            >
              {text.graphModeMermaid}
            </button>
          </div>
        ) : null}
        <span className="wb-zoom-hint">{text.graphPanHint}</span>
        <div className="wb-zoom-controls">
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={text.zoomOut}
            title={text.zoomOut}
            onClick={() => setZoom((z) => clampZoom(z - 0.2))}
          >
            <Minus size={13} aria-hidden="true" />
          </button>
          <span className="wb-zoom-readout" data-zoom-percent={Math.round(zoom * 100)}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={text.zoomIn}
            title={text.zoomIn}
            onClick={() => setZoom((z) => clampZoom(z + 0.2))}
          >
            <Plus size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={text.zoomReset}
            title={text.zoomReset}
            onClick={resetViewport}
          >
            <RotateCcw size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="wb-icon-btn"
            aria-label={text.zoomFit}
            title={text.zoomFit}
            onClick={() => { setZoom(0.85); setPan({ x: 0, y: 0 }); }}
          >
            <Maximize2 size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        className="wb-artifact-map-scroll wb-zoom-viewport"
        data-dragging={dragging}
        tabIndex={0}
        aria-label={text.architecture}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        onKeyDown={(event) => {
          if (event.key === "+" || event.key === "=") { event.preventDefault(); setZoom((z) => clampZoom(z + 0.2)); }
          else if (event.key === "-") { event.preventDefault(); setZoom((z) => clampZoom(z - 0.2)); }
          else if (event.key === "0") { event.preventDefault(); resetViewport(); }
        }}
      >
        <div
          className="wb-zoom-transform"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: "top left",
          }}
        >
          {activeMermaid ? (
            <svg
              className="wb-zoom-mermaid-svg"
              viewBox={mermaidDiagram.viewBox}
              width={mermaidDiagram.width}
              height={mermaidDiagram.height}
              role="img"
              aria-label={text.architecture}
            >
              {mermaidDiagram.defs?.length ? (
                <defs>
                  {mermaidDiagram.defs.map((def, idx) =>
                    renderSvgNode(def, `def-${idx}`, mermaidNodeFiles, handleNodeClick),
                  )}
                </defs>
              ) : null}
              {mermaidDiagram.nodes.map((node, idx) =>
                renderSvgNode(node, `node-${idx}`, mermaidNodeFiles, handleNodeClick),
              )}
            </svg>
          ) : (
            <div className="wb-artifact-map-stage wb-zoom-arch-stage" style={{ width: graphWidth, height: graphHeight }}>
              <svg viewBox={`0 0 ${graphWidth} ${graphHeight}`} width={graphWidth} height={graphHeight} aria-hidden="true">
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
                const hasSource = Boolean(node.source);
                return (
                  <button
                    type="button"
                    key={node.id}
                    className="wb-zoom-arch-node"
                    style={{ left: position.x, top: position.y, width: NODE.width, height: NODE.height }}
                    aria-pressed={node.id === selection}
                    data-related={related.has(node.id)}
                    data-node-id={node.id}
                    data-has-source={hasSource ? "true" : "false"}
                    title={hasSource ? `${node.label} (${node.source!.path})` : node.label}
                    onClick={() => handleNodeClick(node.id, node.source)}
                  >
                    <span className="wb-zoom-arch-node-label">{node.label}</span>
                    {hasSource ? <FileCode2 size={12} className="wb-zoom-arch-node-icon" aria-hidden="true" /> : null}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
