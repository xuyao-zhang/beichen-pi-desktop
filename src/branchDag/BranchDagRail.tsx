import type { Locale } from "../types";
import { branchDagCopy, type BranchDagTreeView } from "./branchDagCopy";
import "./branchDag.css";

export interface BranchDagRailProps {
  tree: BranchDagTreeView | null;
  locale: Locale;
  onOpen: () => void;
}

/**
 * Subtle right-edge 1.5px SVG cubic-bezier branch rail.
 * Calm progressive disclosure: returns null on linear 1-branch sessions (zero chrome!).
 */
export function BranchDagRail({ tree, locale, onOpen }: BranchDagRailProps) {
  if (!tree || tree.branchCount < 2 || tree.nodes.length === 0) return null;

  const copy = branchDagCopy(locale);
  const visibleNodes = tree.nodes.slice(-18);
  const rowStep = 14;
  const laneStep = 7;
  const maxLane = Math.min(3, visibleNodes.reduce((m, n) => Math.max(m, n.lane), 0));
  const width = Math.max(20, 12 + maxLane * laneStep);
  const height = Math.max(28, visibleNodes.length * rowStep + 6);

  const indexById = new Map<string, number>();
  visibleNodes.forEach((node, idx) => indexById.set(node.id, idx));

  const xForLane = (lane: number) => 6 + Math.min(3, lane) * laneStep;
  const yForIdx = (idx: number) => 8 + idx * rowStep;

  const edges = tree.edges.filter((e) => indexById.has(e.fromId) && indexById.has(e.toId));

  return (
    <button
      type="button"
      className="wb-branch-rail"
      data-branch-dag-rail="true"
      data-branch-count={String(tree.branchCount)}
      aria-label={copy.railLabel}
      title={`${copy.railLabel} · ${copy.pillBranches(tree.branchCount)}`}
      onClick={onOpen}
    >
      <svg
        className="wb-branch-rail-svg"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-hidden="true"
      >
        {edges.map((edge) => {
          const fromIdx = indexById.get(edge.fromId) ?? 0;
          const toIdx = indexById.get(edge.toId) ?? 0;
          const x1 = xForLane(edge.fromLane);
          const y1 = yForIdx(fromIdx);
          const x2 = xForLane(edge.toLane);
          const y2 = yForIdx(toIdx);
          const midY = (y1 + y2) / 2;
          const d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
          return (
            <path
              key={`${edge.fromId}->${edge.toId}`}
              d={d}
              className={edge.active ? "wb-branch-rail-edge wb-branch-rail-edge--active" : "wb-branch-rail-edge"}
            />
          );
        })}
        {visibleNodes.map((node, idx) => (
          <circle
            key={node.id}
            cx={xForLane(node.lane)}
            cy={yForIdx(idx)}
            r={node.active ? 3 : 2.5}
            className={node.active ? "wb-branch-rail-dot wb-branch-rail-dot--active" : "wb-branch-rail-dot"}
          />
        ))}
      </svg>
    </button>
  );
}

export default BranchDagRail;
