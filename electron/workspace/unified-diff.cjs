"use strict";

// Git-compatible unified diffs for workspace transactions.
//
// The output is a patch that `git apply` accepts against the pre-transaction
// tree, so a caller can check exactly which bytes a tool changed. Lines keep
// their LF terminator: a CR stays part of its line, a UTF-8 BOM stays part of
// line 1, and "x" at EOF compares unequal to "x" followed by LF, which yields
// git's missing-newline marker without special cases.

const { TextDecoder } = require("node:util");

const CONTEXT = 3;
const MAX_EDIT_DISTANCE = 2000;
const NO_NEWLINE = "\\ No newline at end of file";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function textImage(data) {
  if (!data) return { lines: [], binary: false };
  let text;
  try {
    text = utf8.decode(data);
  } catch {
    return { binary: true };
  }
  if (text.includes("\u0000")) return { binary: true };
  return { lines: text.match(/[^\n]*\n|[^\n]+$/g) ?? [], binary: false };
}

// Myers' O(ND) shortest edit script over common-prefix/suffix trimmed input.
// Returns [kind, line] pairs: " " equal, "-" removed, "+" added.
function editScript(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const prefix = a.slice(0, start).map((line) => [" ", line]);
  const suffix = a.slice(endA).map((line) => [" ", line]);
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  const n = x.length;
  const m = y.length;
  const replace = () => [...prefix, ...x.map((line) => ["-", line]), ...y.map((line) => ["+", line]), ...suffix];
  if (!n || !m) return replace();

  const max = Math.min(n + m, MAX_EDIT_DISTANCE);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let px = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let py = px - k;
      while (px < n && py < m && x[px] === y[py]) { px++; py++; }
      v[offset + k] = px;
      if (px >= n && py >= m) { found = d; break; }
    }
  }
  // Too many differences for an exact minimal script: replace the region.
  if (found < 0) return replace();
  const middle = [];
  let px = n;
  let py = m;
  for (let d = found; d > 0; d--) {
    const row = trace[d];
    const at = (k) => row[k + d + 1];
    const k = px - py;
    const previous = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const previousX = at(previous);
    const previousY = previousX - previous;
    while (px > previousX && py > previousY) { middle.push([" ", x[--px]]); py--; }
    if (px === previousX) middle.push(["+", y[--py]]);
    else middle.push(["-", x[--px]]);
  }
  while (px > 0 && py > 0) { middle.push([" ", x[--px]]); py--; }
  middle.reverse();
  return [...prefix, ...middle, ...suffix];
}

const SPECIAL = /["\\\u0000-\u001f\u007f]/;
const SPECIAL_ALL = /["\\\u0000-\u001f\u007f]/g;
const NAMED = { "\"": "\\\"", "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r" };

// Git C-quotes names that contain quotes, backslashes or control characters.
function quotePath(value) {
  if (!SPECIAL.test(value)) return value;
  const escaped = value.replace(SPECIAL_ALL, (character) =>
    NAMED[character] ?? `\\${character.charCodeAt(0).toString(8).padStart(3, "0")}`);
  return `"${escaped}"`;
}

function side(prefix, file) {
  return quotePath(`${prefix}/${file}`);
}

function hunks(before, after) {
  const script = editScript(before.lines, after.lines);
  const output = [];
  let additions = 0;
  let deletions = 0;
  const positions = [];
  let oldLine = 1;
  let newLine = 1;
  for (const [kind] of script) {
    positions.push([oldLine, newLine]);
    if (kind !== "+") oldLine++;
    if (kind !== "-") newLine++;
  }
  const changed = [];
  script.forEach(([kind], index) => { if (kind !== " ") changed.push(index); });
  let cursor = 0;
  while (cursor < changed.length) {
    const first = changed[cursor];
    let last = first;
    while (cursor + 1 < changed.length && changed[cursor + 1] - last <= CONTEXT * 2 + 1) last = changed[++cursor];
    cursor++;
    const from = Math.max(0, first - CONTEXT);
    const to = Math.min(script.length - 1, last + CONTEXT);
    let oldCount = 0;
    let newCount = 0;
    const body = [];
    for (let index = from; index <= to; index++) {
      const [kind, line] = script[index];
      const terminated = line.endsWith("\n");
      body.push(kind + (terminated ? line.slice(0, -1) : line));
      if (!terminated) body.push(NO_NEWLINE);
      if (kind !== "+") oldCount++;
      if (kind !== "-") newCount++;
      if (kind === "+") additions++;
      if (kind === "-") deletions++;
    }
    const [oldStart, newStart] = positions[from];
    const range = (start, count) => count === 0 ? `${start - 1},0` : count === 1 ? `${start}` : `${start},${count}`;
    output.push(`@@ -${range(oldStart, oldCount)} +${range(newStart, newCount)} @@`, ...body);
  }
  return { lines: output, additions, deletions };
}

function fileDiff({ action, path: file, from, before, after }) {
  const source = action === "move" ? from : file;
  const header = [`diff --git ${side("a", source)} ${side("b", file)}`];
  if (action === "add") header.push("new file mode 100644");
  if (action === "delete") header.push("deleted file mode 100644");
  if (action === "move") {
    const same = Boolean(before && after && Buffer.compare(before, after) === 0);
    if (same) header.push("similarity index 100%");
    header.push(`rename from ${quotePath(from)}`, `rename to ${quotePath(file)}`);
    if (same) return { text: header.join("\n"), additions: 0, deletions: 0, binary: false };
  }
  const oldImage = textImage(before);
  const newImage = textImage(after);
  if (oldImage.binary || newImage.binary) {
    const left = action === "add" ? "/dev/null" : side("a", source);
    const right = action === "delete" ? "/dev/null" : side("b", file);
    header.push(`Binary files ${left} and ${right} differ`);
    return { text: header.join("\n"), additions: 0, deletions: 0, binary: true };
  }
  const result = hunks(oldImage, newImage);
  header.push(`--- ${action === "add" ? "/dev/null" : side("a", source)}`, `+++ ${action === "delete" ? "/dev/null" : side("b", file)}`);
  return { text: [...header, ...result.lines].join("\n"), additions: result.additions, deletions: result.deletions, binary: false };
}

// changes: [{ action, path, from?, before?: Buffer, after?: Buffer }]
function unifiedDiff(changes) {
  const files = [];
  const parts = [];
  for (const change of changes) {
    const rendered = fileDiff(change);
    parts.push(rendered.text);
    files.push({ action: change.action, path: change.path, ...(change.from ? { from: change.from } : {}),
      additions: rendered.additions, deletions: rendered.deletions, ...(rendered.binary ? { binary: true } : {}) });
  }
  return { diff: parts.length ? parts.join("\n") + "\n" : "", files };
}

module.exports = { unifiedDiff, editScript, textImage, quotePath };
