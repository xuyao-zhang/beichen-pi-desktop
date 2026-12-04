import type { ArchitectureArtifact, Cell, Column, SourceLink, ViewSort } from "../../electron/artifacts/contracts";
import { parseFileReference, type FileReference } from "../markdown/fileReferences.ts";

const MIN_ZOOM = 0.45;
const MAX_ZOOM = 2.4;

export function clampZoom(value: number): number {
  return Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value)) * 100) / 100;
}

export function computeTicks(minVal: number, maxVal: number, count = 4): { min: number; max: number; ticks: number[] } {
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    return { min: 0, max: 1, ticks: [0, 0.5, 1] };
  }
  let lo = minVal;
  let hi = maxVal;
  if (lo === hi) {
    const pad = lo === 0 ? 1 : Math.abs(lo) * 0.2;
    lo -= pad;
    hi += pad;
  }
  const span = hi - lo;
  const rawStep = span / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;
  const start = Math.floor(lo / step) * step;
  const end = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step * 0.001 && ticks.length < 10; v += step) {
    ticks.push(Math.round(v * 1e9) / 1e9);
  }
  return { min: ticks[0] ?? lo, max: ticks[ticks.length - 1] ?? hi, ticks };
}

export function sortGridRows(
  rows: Cell[][],
  columns: Column[],
  sort: ViewSort | null,
): Cell[][] {
  if (!sort) return rows;
  const colIndex = columns.findIndex((c) => c.id === sort.columnId);
  if (colIndex < 0) return rows;
  const colType = columns[colIndex].type;
  const factor = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = a[colIndex];
    const right = b[colIndex];
    if (left === right) return 0;
    if (colType === "number") return ((Number(left) || 0) - (Number(right) || 0)) * factor;
    if (colType === "boolean") return ((left === true ? 1 : 0) - (right === true ? 1 : 0)) * factor;
    return String(left).localeCompare(String(right)) * factor;
  });
}

export function filterGridRows(rows: Cell[][], query: string): Cell[][] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) => row.some((cell) => String(cell).toLowerCase().includes(needle)));
}

export function dispatchOpenFileReference(source: SourceLink, onSource?: (source: SourceLink) => void): boolean {
  const raw = source.line !== undefined ? `${source.path}:${source.line}` : source.path;
  const detail: FileReference = {
    raw,
    path: source.path,
    ...(source.line !== undefined ? { line: source.line } : {}),
  };
  let prevented = false;
  if (typeof window !== "undefined") {
    const event = new CustomEvent<FileReference>("beichen:open-file-reference", {
      detail,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    prevented = event.defaultPrevented;
  }
  if (!prevented && onSource) {
    onSource(source);
    return true;
  }
  return prevented;
}

/**
 * Extracts nodeId -> SourceLink bindings from Mermaid `click nodeId "path/to/file.ts:42"`
 * lines and from ArchitectureArtifact nodes that share the same node ID.
 */
export function extractMermaidNodeFiles(
  mermaidSource: string,
  nodes?: ArchitectureArtifact["nodes"],
): Map<string, SourceLink> {
  const map = new Map<string, SourceLink>();
  if (nodes) {
    for (const node of nodes) {
      if (node.source) map.set(node.id, node.source);
    }
  }
  const clickRe = /^\s*click\s+([A-Za-z0-9_.-]+)\s+"([^"]+)"/gm;
  for (let match = clickRe.exec(mermaidSource); match; match = clickRe.exec(mermaidSource)) {
    const ref = parseFileReference(match[2]);
    if (ref) map.set(match[1], { path: ref.path, ...(ref.line !== undefined ? { line: ref.line } : {}) });
  }
  return map;
}
