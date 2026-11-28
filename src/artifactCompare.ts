import type { ArtifactRecord } from "../electron/artifacts/contracts";

export type CompareLine = { kind: "same" | "added" | "removed"; text: string };
export type CompareBlock = {
  id: string;
  title: string;
  status: "added" | "removed" | "changed" | "same";
  lines: CompareLine[];
  added: number;
  removed: number;
};

const MAX_LINES = 2_000;

// A bounded longest-common-subsequence line diff. Past the bound the whole
// block is shown as replaced, which is still exact, only less compact.
export function lineDiff(before: string, after: string): CompareLine[] {
  const left = before.split("\n");
  const right = after.split("\n");
  if (left.length > MAX_LINES || right.length > MAX_LINES) {
    return [...left.map((text) => ({ kind: "removed" as const, text })), ...right.map((text) => ({ kind: "added" as const, text }))];
  }
  const rows = left.length + 1;
  const columns = right.length + 1;
  const table = new Uint32Array(rows * columns);
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      table[i * columns + j] = left[i] === right[j] ? table[(i + 1) * columns + j + 1] + 1
        : Math.max(table[(i + 1) * columns + j], table[i * columns + j + 1]);
    }
  }
  const output: CompareLine[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) { output.push({ kind: "same", text: left[i] }); i++; j++; }
    else if (table[(i + 1) * columns + j] >= table[i * columns + j + 1]) output.push({ kind: "removed", text: left[i++] });
    else output.push({ kind: "added", text: right[j++] });
  }
  while (i < left.length) output.push({ kind: "removed", text: left[i++] });
  while (j < right.length) output.push({ kind: "added", text: right[j++] });
  return output;
}

function block(id: string, title: string, before: string | undefined, after: string | undefined): CompareBlock {
  const lines = before === undefined ? (after ?? "").split("\n").map((text) => ({ kind: "added" as const, text }))
    : after === undefined ? before.split("\n").map((text) => ({ kind: "removed" as const, text }))
      : lineDiff(before, after);
  const added = lines.filter(({ kind }) => kind === "added").length;
  const removed = lines.filter(({ kind }) => kind === "removed").length;
  const status = before === undefined ? "added" : after === undefined ? "removed" : added || removed ? "changed" : "same";
  return { id, title, status, lines, added, removed };
}

function planText(section: Extract<ArtifactRecord, { kind: "plan" }>["content"]["sections"][number]) {
  return [section.body,
    ...(section.dependsOn.length ? ["", "Depends on: " + section.dependsOn.join(", ")] : []),
    ...(section.files.length ? ["", ...section.files.map((file) => "File: " + file.path + (file.line ? ":" + file.line : ""))] : []),
    ...(section.verification.length ? ["", ...section.verification.map((check) => "Check: " + check)] : []),
  ].join("\n");
}

/** Section-by-section comparison of two revisions of one artifact. */
export function compareArtifacts(previous: ArtifactRecord, current: ArtifactRecord): CompareBlock[] {
  if (previous.kind !== current.kind || previous.id !== current.id) return [];
  const blocks: CompareBlock[] = [];
  if (previous.title !== current.title) blocks.push(block("title", "", previous.title, current.title));
  if (previous.kind === "plan" && current.kind === "plan") {
    blocks.push(block("overview", "", previous.content.overview, current.content.overview));
    const before = new Map(previous.content.sections.map((section) => [section.id, section]));
    const after = new Map(current.content.sections.map((section) => [section.id, section]));
    for (const section of current.content.sections) {
      const old = before.get(section.id);
      blocks.push(block(section.id, section.title, old ? planText(old) : undefined, planText(section)));
    }
    for (const section of previous.content.sections) {
      if (!after.has(section.id)) blocks.push(block(section.id, section.title, planText(section), undefined));
    }
    return blocks;
  }
  blocks.push(block("content", "", JSON.stringify(previous.content, null, 2), JSON.stringify(current.content, null, 2)));
  return blocks;
}
