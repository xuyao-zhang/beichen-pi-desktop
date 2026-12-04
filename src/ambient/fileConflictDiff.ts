// Pure external-modification conflict detector and unified/side-by-side line diff engine
// used by `src/WorkbenchFileEditor.tsx` and tested directly in `tests/file-editor-conflict.test.mjs`.

export interface FileRevisionStamp {
  revision: string;
  modifiedAt: number;
  text: string;
}

export interface ConflictDiffRow {
  kind: "context" | "add" | "remove";
  diskLine?: number;
  localLine?: number;
  text: string;
}

export interface ConflictSideBySideRow {
  left?: { line: number; text: string; kind: "context" | "remove" };
  right?: { line: number; text: string; kind: "context" | "add" };
}

export interface ConflictDiffResult {
  rows: ConflictDiffRow[];
  added: number;
  removed: number;
  identical: boolean;
}

const MAX_LCS_CELLS = 400_000;

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n|\r/g, "\n");
}

/**
 * Returns true when the on-disk file snapshot diverged from the base revision loaded into the editor.
 */
export function hasExternalFileConflict(
  base: Pick<FileRevisionStamp, "revision" | "modifiedAt">,
  disk: Pick<FileRevisionStamp, "revision" | "modifiedAt">,
): boolean {
  if (!base || !disk) return false;
  if (base.revision !== disk.revision) return true;
  return false;
}

/**
 * Detects whether an error thrown by `saveWorkbenchFile` indicates an on-disk modification conflict.
 */
export function isFileConflictError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /file changed\b|reload before saving|changed during reading/i.test(message);
}

/**
 * Computes a clean line-level diff comparing the latest on-disk file (`diskText`)
 * against the user's unsaved editor draft (`localText`).
 * - `"remove"` lines exist on disk and would be removed if overwriting disk with local draft.
 * - `"add"` lines exist in the local draft and would be added if overwriting disk.
 */
export function computeLineDiff(diskText: string, localText: string): ConflictDiffResult {
  const diskNorm = normalizeLineEndings(diskText);
  const localNorm = normalizeLineEndings(localText);
  if (diskNorm === localNorm) {
    const lines = diskNorm === "" ? [] : diskNorm.split("\n");
    return {
      rows: lines.map((line, index) => ({ kind: "context", diskLine: index + 1, localLine: index + 1, text: line })),
      added: 0,
      removed: 0,
      identical: true,
    };
  }

  const a = diskNorm === "" ? [] : diskNorm.split("\n");
  const b = localNorm === "" ? [] : localNorm.split("\n");

  // Trim shared prefix and suffix to shrink the DP matrix for large files.
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const rows: ConflictDiffRow[] = [];
  for (let i = 0; i < prefix; i++) {
    rows.push({ kind: "context", diskLine: i + 1, localLine: i + 1, text: a[i] });
  }

  let added = 0;
  let removed = 0;

  if (aMid.length * bMid.length <= MAX_LCS_CELLS) {
    const n = aMid.length;
    const m = bMid.length;
    const dp = new Uint32Array((n + 1) * (m + 1));
    const stride = m + 1;

    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (aMid[i] === bMid[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && aMid[i] === bMid[j]) {
        rows.push({ kind: "context", diskLine: prefix + i + 1, localLine: prefix + j + 1, text: aMid[i] });
        i++;
        j++;
      } else if (i < n && (j === m || dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)])) {
        rows.push({ kind: "remove", diskLine: prefix + i + 1, text: aMid[i] });
        removed++;
        i++;
      } else {
        rows.push({ kind: "add", localLine: prefix + j + 1, text: bMid[j] });
        added++;
        j++;
      }
    }
  } else {
    // Bounded fallback for very large files: emit removed disk block then added local block.
    for (let i = 0; i < aMid.length; i++) {
      rows.push({ kind: "remove", diskLine: prefix + i + 1, text: aMid[i] });
      removed++;
    }
    for (let j = 0; j < bMid.length; j++) {
      rows.push({ kind: "add", localLine: prefix + j + 1, text: bMid[j] });
      added++;
    }
  }

  const aSuffixStart = a.length - suffix;
  const bSuffixStart = b.length - suffix;
  for (let k = 0; k < suffix; k++) {
    rows.push({
      kind: "context",
      diskLine: aSuffixStart + k + 1,
      localLine: bSuffixStart + k + 1,
      text: a[aSuffixStart + k],
    });
  }

  return { rows, added, removed, identical: added === 0 && removed === 0 };
}

/**
 * Converts unified diff rows into paired side-by-side rows (Disk on the left, Local Draft on the right).
 */
export function toSideBySideRows(rows: ConflictDiffRow[]): ConflictSideBySideRow[] {
  const result: ConflictSideBySideRow[] = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i];
    if (row.kind === "context") {
      result.push({
        left: { line: row.diskLine ?? 0, text: row.text, kind: "context" },
        right: { line: row.localLine ?? 0, text: row.text, kind: "context" },
      });
      i++;
      continue;
    }

    const removes: ConflictDiffRow[] = [];
    const adds: ConflictDiffRow[] = [];
    while (i < rows.length && rows[i].kind !== "context") {
      if (rows[i].kind === "remove") removes.push(rows[i]);
      else adds.push(rows[i]);
      i++;
    }

    const span = Math.max(removes.length, adds.length);
    for (let k = 0; k < span; k++) {
      const rem = removes[k];
      const add = adds[k];
      result.push({
        ...(rem ? { left: { line: rem.diskLine ?? 0, text: rem.text, kind: "remove" as const } } : {}),
        ...(add ? { right: { line: add.localLine ?? 0, text: add.text, kind: "add" as const } } : {}),
      });
    }
  }
  return result;
}
