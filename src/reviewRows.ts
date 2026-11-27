import type { WorkspaceDiffHunk, WorkspaceDiffLine } from "./reviewTypes.ts";

export type DiffRow =
  | { kind: "hunk"; id: string; header: string }
  | { kind: "line"; id: string; hunkId: string; left?: WorkspaceDiffLine; right?: WorkspaceDiffLine };

export function buildDiffRows(hunks: WorkspaceDiffHunk[], split: boolean): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const hunk of hunks) {
    rows.push({ kind: "hunk", id: hunk.id, header: hunk.header });
    const addRow = (left?: WorkspaceDiffLine, right?: WorkspaceDiffLine) => {
      rows.push({ kind: "line", id: `${hunk.id}-${rows.length}`, hunkId: hunk.id, left, right });
    };
    if (!split) {
      for (const line of hunk.lines) addRow(line);
      continue;
    }
    let removed: WorkspaceDiffLine[] = [];
    let added: WorkspaceDiffLine[] = [];
    const flush = () => {
      for (let index = 0; index < Math.max(removed.length, added.length); index += 1) addRow(removed[index], added[index]);
      removed = [];
      added = [];
    };
    for (const line of hunk.lines) {
      if (line.kind === "remove") removed.push(line);
      else if (line.kind === "add") added.push(line);
      else {
        flush();
        addRow(line, line.kind === "context" ? line : undefined);
      }
    }
    flush();
  }
  return rows;
}
