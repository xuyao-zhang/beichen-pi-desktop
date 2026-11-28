"use strict";

// Exact line diffs between two stored file images (used by the "this turn"
// review scope, which compares app checkpoints rather than Git objects).
// Myers' O(ND) algorithm finds the shortest edit script; above a bounded edit
// distance it falls back to one replace block for the differing middle, which
// is not minimal but is still exact: applying the hunks to the old image
// always reproduces the new image byte for byte.

const { createHash } = require("node:crypto");

const CONTEXT = 3;
const MAX_EDIT_DISTANCE = 2_000;
const DISPLAY_LINES = 12_000;
const DISPLAY_LINE_LENGTH = 8_000;
const NO_EOL = "\u0000no-eol";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Decodes a file image into comparable line keys, or undefined for binary content. */
function splitLines(data) {
  if (!data?.length) return [];
  let text;
  try { text = utf8.decode(data); } catch { return undefined; }
  if (text.includes("\0")) return undefined;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  else lines[lines.length - 1] += NO_EOL;
  return lines;
}

function shortestEdit(left, right) {
  const n = left.length;
  const m = right.length;
  const max = Math.min(n + m, MAX_EDIT_DISTANCE);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= max; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && left[x] === right[y]) { x += 1; y += 1; }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        trace.push(v.slice(offset - d, offset + d + 1));
        return backtrack(trace, n, m);
      }
    }
    trace.push(v.slice(offset - d, offset + d + 1));
  }
  return undefined;
}

function backtrack(trace, n, m) {
  const ops = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d -= 1) {
    const previous = trace[d - 1];
    const at = (k) => previous[k + d - 1];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const priorK = down ? k + 1 : k - 1;
    const priorX = at(priorK);
    const priorY = priorX - priorK;
    while (x > priorX + (down ? 0 : 1) && y > priorY + (down ? 1 : 0)) { ops.push(["=", x - 1, y - 1]); x -= 1; y -= 1; }
    if (down) { ops.push(["+", x, y - 1]); y -= 1; } else { ops.push(["-", x - 1, y]); x -= 1; }
  }
  while (x > 0 && y > 0) { ops.push(["=", x - 1, y - 1]); x -= 1; y -= 1; }
  return ops.reverse();
}

/** The edit script as ["=" | "-" | "+", oldIndex, newIndex] steps over the full line lists. */
function editScript(before, after) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd -= 1; newEnd -= 1; }
  const ops = [];
  for (let index = 0; index < start; index += 1) ops.push(["=", index, index]);
  const middle = shortestEdit(before.slice(start, oldEnd), after.slice(start, newEnd));
  if (middle) {
    for (const [sign, left, right] of middle) ops.push([sign, left + start, right + start]);
  } else {
    // Bounded fallback: replace the whole differing middle.
    for (let index = start; index < oldEnd; index += 1) ops.push(["-", index, start]);
    for (let index = start; index < newEnd; index += 1) ops.push(["+", oldEnd, index]);
  }
  for (let index = 0; index < before.length - oldEnd; index += 1) ops.push(["=", oldEnd + index, newEnd + index]);
  return ops;
}

function display(key) {
  const raw = key.endsWith(NO_EOL) ? key.slice(0, -NO_EOL.length) : key;
  const text = raw.replace(/\r$/, "");
  return text.length > DISPLAY_LINE_LENGTH ? { text: text.slice(0, DISPLAY_LINE_LENGTH) + "…", cut: true } : { text, cut: false };
}

/**
 * Unified hunks with three lines of context, in the same shape the Git Diff
 * renderer reads: { id, header, lines: [{ kind, text, oldLine?, newLine? }] }.
 */
function diffImages(beforeData, afterData) {
  const before = splitLines(beforeData);
  const after = splitLines(afterData);
  if (!before || !after) return { binary: true, hunks: [], added: 0, removed: 0, truncated: false };
  const ops = editScript(before, after);
  let added = 0;
  let removed = 0;
  for (const [sign] of ops) { if (sign === "+") added += 1; else if (sign === "-") removed += 1; }
  const changed = ops.map(([sign], index) => sign === "=" ? -1 : index).filter((index) => index >= 0);
  const hunks = [];
  let shown = 0;
  let truncated = false;
  for (let cursor = 0; cursor < changed.length;) {
    const first = changed[cursor];
    let last = first;
    while (cursor + 1 < changed.length && changed[cursor + 1] - last <= CONTEXT * 2 + 1) { cursor += 1; last = changed[cursor]; }
    cursor += 1;
    const from = Math.max(0, first - CONTEXT);
    const to = Math.min(ops.length - 1, last + CONTEXT);
    const slice = ops.slice(from, to + 1);
    const oldLines = slice.filter(([sign]) => sign !== "+").length;
    const newLines = slice.filter(([sign]) => sign !== "-").length;
    const oldStart = slice.find(([sign]) => sign !== "+")?.[1] ?? slice[0][1];
    const newStart = slice.find(([sign]) => sign !== "-")?.[2] ?? slice[0][2];
    const header = `@@ -${oldLines ? oldStart + 1 : oldStart}${oldLines === 1 ? "" : "," + oldLines} +${newLines ? newStart + 1 : newStart}${newLines === 1 ? "" : "," + newLines} @@`;
    const lines = [];
    for (const [sign, left, right] of slice) {
      if (shown >= DISPLAY_LINES) { truncated = true; break; }
      const key = sign === "+" ? after[right] : before[left];
      const shownText = display(key);
      if (shownText.cut) truncated = true;
      lines.push({ kind: sign === "+" ? "add" : sign === "-" ? "remove" : "context", text: shownText.text,
        ...(sign !== "+" ? { oldLine: left + 1 } : {}), ...(sign !== "-" ? { newLine: right + 1 } : {}) });
      shown += 1;
      if (key.endsWith(NO_EOL)) lines.push({ kind: "note", text: "\\ No newline at end of file" });
    }
    if (lines.length) hunks.push({ id: createHash("sha256").update(header + "\0" + JSON.stringify(lines)).digest("hex"), header, lines });
    if (truncated) break;
  }
  return { binary: false, hunks, added, removed, truncated };
}

module.exports = { diffImages, editScript, splitLines };
