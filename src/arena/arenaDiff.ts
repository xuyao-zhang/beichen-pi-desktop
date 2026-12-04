export type ArenaDiffKind = "same" | "added" | "removed";

export interface ArenaSideLine {
  lineNumber: number;
  text: string;
  different: boolean;
}

export interface ArenaUnifiedDiffLine {
  kind: ArenaDiffKind;
  text: string;
}

export interface ArenaLineDiffResult {
  leftLines: ArenaSideLine[];
  rightLines: ArenaSideLine[];
  unified: ArenaUnifiedDiffLine[];
  differingCount: number;
}

/**
 * Pure, zero-dependency LCS line-level diff for Multi-Model Arena side-by-side highlighting.
 */
export function computeArenaLineDiff(leftText: string, rightText: string): ArenaLineDiffResult {
  const left = leftText ? leftText.split(/\r?\n/) : [];
  const right = rightText ? rightText.split(/\r?\n/) : [];

  if (left.length === 0 && right.length === 0) {
    return { leftLines: [], rightLines: [], unified: [], differingCount: 0 };
  }

  const maxCells = 120_000;
  if (left.length * right.length > maxCells) {
    const rightSet = new Set(right);
    const leftSet = new Set(left);
    const leftLines: ArenaSideLine[] = left.map((text, idx) => ({
      lineNumber: idx + 1,
      text,
      different: !rightSet.has(text),
    }));
    const rightLines: ArenaSideLine[] = right.map((text, idx) => ({
      lineNumber: idx + 1,
      text,
      different: !leftSet.has(text),
    }));
    const unified: ArenaUnifiedDiffLine[] = [];
    const maxLen = Math.max(left.length, right.length);
    let differingCount = 0;
    for (let i = 0; i < maxLen; i++) {
      if (i < left.length && i < right.length && left[i] === right[i]) {
        unified.push({ kind: "same", text: left[i] });
      } else {
        if (i < left.length) {
          unified.push({ kind: "removed", text: left[i] });
          differingCount++;
        }
        if (i < right.length) {
          unified.push({ kind: "added", text: right[i] });
          differingCount++;
        }
      }
    }
    return { leftLines, rightLines, unified, differingCount };
  }

  const rows = left.length + 1;
  const cols = right.length + 1;
  const dp = new Uint32Array(rows * cols);
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      dp[i * cols + j] = left[i] === right[j]
        ? dp[(i + 1) * cols + (j + 1)] + 1
        : Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)]);
    }
  }

  const leftMatched = new Uint8Array(left.length);
  const rightMatched = new Uint8Array(right.length);
  const unified: ArenaUnifiedDiffLine[] = [];
  let i = 0;
  let j = 0;
  let differingCount = 0;

  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      leftMatched[i] = 1;
      rightMatched[j] = 1;
      unified.push({ kind: "same", text: left[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      unified.push({ kind: "removed", text: left[i] });
      differingCount++;
      i++;
    } else {
      unified.push({ kind: "added", text: right[j] });
      differingCount++;
      j++;
    }
  }
  while (i < left.length) {
    unified.push({ kind: "removed", text: left[i++] });
    differingCount++;
  }
  while (j < right.length) {
    unified.push({ kind: "added", text: right[j++] });
    differingCount++;
  }

  const leftLines: ArenaSideLine[] = left.map((text, idx) => ({
    lineNumber: idx + 1,
    text,
    different: leftMatched[idx] === 0,
  }));
  const rightLines: ArenaSideLine[] = right.map((text, idx) => ({
    lineNumber: idx + 1,
    text,
    different: rightMatched[idx] === 0,
  }));

  return { leftLines, rightLines, unified, differingCount };
}
