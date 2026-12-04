"use strict";

const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { restoreWorkspaceImages } = require("./apply-patch.cjs");
const { parseHashlineAnchor, resolveHashlineAnchor } = require("./hashline.cjs");
const { inspectWorkspacePath, pathKey, realDirectory, relativePath } = require("./workspace-paths.cjs");

const FILE_LIMIT = 32;
const EDIT_LIMIT = 64;
const MAX_MATCHES = 1000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const PROTECTED = /^\.(?:git|ssh|codex|claude|gemini|pi|beichen)$/i;
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const validRevision = /^[a-f0-9]{64}$/;

function issue(code, message, file) {
  return Object.assign(new Error(message + (file ? ` (${file})` : "")), { code });
}

function accepts(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key));
}

function utf8Text(value) { return typeof value === "string" && !value.includes("\0") && value.isWellFormed(); }
function sha(bytes) { return createHash("sha256").update(bytes).digest("hex"); }

function boundedPath(value) {
  let relative;
  try { relative = typeof value === "string" && value.length <= 1024 ? relativePath(value) : undefined; }
  catch { /* Keep unsafe path data out of error messages. */ }
  if (!relative || relative.split("/").some((part) => PROTECTED.test(part))) {
    throw issue("multi_edit_path", "Use a regular file path inside the current workspace.");
  }
  return relative;
}

function parseMultiEdit(input) {
  if (!accepts(input, ["files"]) || !Array.isArray(input.files) || input.files.length < 1 || input.files.length > FILE_LIMIT) {
    throw issue("multi_edit_request", `Supply between 1 and ${FILE_LIMIT} files.`);
  }
  const paths = new Set();
  let operations = 0;
  let contentBytes = 0;
  return input.files.map((group) => {
    if (!accepts(group, ["path", "revision", "edits"]) || !Array.isArray(group.edits) || group.edits.length < 1 ||
        (group.revision !== undefined && (typeof group.revision !== "string" || !validRevision.test(group.revision)))) {
      throw issue("multi_edit_request", "Each file needs an ordered list of edits and may include a SHA-256 revision.");
    }
    const file = boundedPath(group.path);
    const key = pathKey(file);
    if (paths.has(key)) throw issue("multi_edit_duplicate", "Group edits for this file into one list.", file);
    paths.add(key);
    operations += group.edits.length;
    if (operations > EDIT_LIMIT) throw issue("multi_edit_request", `Supply at most ${EDIT_LIMIT} edits.`);
    const edits = group.edits.map((edit) => {
      if (!accepts(edit, ["oldText", "newText", "matches", "anchor"]) || !utf8Text(edit.oldText) || !edit.oldText ||
          !utf8Text(edit.newText) || edit.oldText === edit.newText ||
          (edit.matches !== undefined && (!Number.isSafeInteger(edit.matches) || edit.matches < 1 || edit.matches > MAX_MATCHES)) ||
          (edit.anchor !== undefined && !parseHashlineAnchor(edit.anchor))) {
        throw issue("multi_edit_request", "Each edit needs distinct old and new text and an optional exact match count.", file);
      }
      contentBytes += Buffer.byteLength(edit.oldText) + Buffer.byteLength(edit.newText);
      if (contentBytes > MAX_FILE_BYTES) throw issue("multi_edit_request", "Replacement text exceeds the 1 MiB request limit.");
      return {
        oldText: edit.oldText,
        newText: edit.newText,
        matches: edit.matches ?? 1,
        ...(edit.anchor !== undefined ? { anchor: edit.anchor } : {}),
      };
    });
    return { path: file, revision: group.revision, edits };
  });
}

function sameFile(left, right) {
  return right.isFile() && right.nlink === 1n && left.dev === right.dev && left.ino === right.ino &&
    left.size === right.size && left.mode === right.mode && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

async function capture(root, file, signal) {
  const target = await inspectWorkspacePath(root, file);
  if (!target.info || target.info.nlink !== 1) throw issue("multi_edit_file", "Choose an existing file with a single link.", file);
  const original = await fs.lstat(target.absolute, { bigint: true });
  if (!original.isFile() || original.nlink !== 1n) throw issue("multi_edit_file", "Choose an existing file with a single link.", file);
  if (original.size > BigInt(MAX_FILE_BYTES)) throw issue("multi_edit_limit", "File exceeds the 1 MiB edit limit.", file);
  const handle = await fs.open(target.absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!sameFile(original, await handle.stat({ bigint: true }))) throw issue("multi_edit_stale", "File changed during preflight.", file);
    const data = Buffer.alloc(Number(original.size) + 1);
    let received = 0;
    while (received < data.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(data, received, data.length - received, received);
      if (!bytesRead) break;
      received += bytesRead;
    }
    const current = await inspectWorkspacePath(root, file);
    if (!current.info || received !== Number(original.size) || !sameFile(original, await handle.stat({ bigint: true })) ||
        !sameFile(original, await fs.lstat(current.absolute, { bigint: true }))) {
      throw issue("multi_edit_stale", "File changed during preflight.", file);
    }
    const bytes = data.subarray(0, received);
    return { bytes, sha: sha(bytes), mode: process.platform === "win32" ? (original.mode & 0o200n ? 0o666 : 0o444) : Number(original.mode & 0o777n) };
  } finally {
    await handle.close();
  }
}

function splitPreservingEol(text) {
  const lines = [];
  let start = 0;
  for (const ending of text.matchAll(/\r\n|\r|\n/g)) {
    lines.push({ text: text.slice(start, ending.index), eol: ending[0], offset: start, endOffset: ending.index + ending[0].length });
    start = ending.index + ending[0].length;
  }
  if (start < text.length) {
    lines.push({ text: text.slice(start), eol: "", offset: start, endOffset: text.length });
  }
  const defaultEol = lines.find(({ eol }) => eol)?.eol || "\n";
  return { lines, defaultEol };
}

function stripOuterCodeFence(value) {
  const normalized = value.replace(/\r\n/g, "\n");
  const match = /^`{3,}[^\n`]*\n([\s\S]*?)\n`{3,}[ \t]*$/.exec(normalized);
  return match ? match[1] : null;
}

function rtrimWs(value) {
  return value.replace(/[ \t]+$/, "");
}

function leadingWs(value) {
  let i = 0;
  while (i < value.length && (value[i] === " " || value[i] === "\t")) i++;
  return value.slice(0, i);
}

function matchUniformIndentDelta(fileLines, start, oldLines) {
  let delta = null;
  let sawNonEmpty = false;
  for (let offset = 0; offset < oldLines.length; offset++) {
    const expected = oldLines[offset];
    const actual = fileLines[start + offset].text;
    const expTrim = expected.trim();
    const actTrim = actual.trim();
    if (!expTrim && !actTrim) continue;
    if (expTrim !== actTrim) return null;
    sawNonEmpty = true;

    const expWs = leadingWs(expected);
    const actWs = leadingWs(actual);
    let lineDelta;
    if (actWs.startsWith(expWs)) {
      lineDelta = { direction: "add", prefix: actWs.slice(expWs.length) };
    } else if (expWs.startsWith(actWs)) {
      lineDelta = { direction: "remove", prefix: expWs.slice(actWs.length) };
    } else {
      return null;
    }
    if (delta === null) delta = lineDelta;
    else if (delta.direction !== lineDelta.direction || delta.prefix !== lineDelta.prefix) return null;
  }
  if (!sawNonEmpty || !delta || delta.prefix.length === 0) return null;
  return delta;
}

function applyIndentDeltaToLine(lineText, delta) {
  if (!delta || !delta.prefix || !lineText.trim()) return lineText;
  if (delta.direction === "add") return delta.prefix + lineText;
  if (lineText.startsWith(delta.prefix)) return lineText.slice(delta.prefix.length);
  return lineText;
}

function exactLocate(text, needle, matches, file) {
  const locations = [];
  for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + 1)) {
    if (locations.length >= matches || (locations.length && index < locations.at(-1) + needle.length)) {
      throw issue("multi_edit_context", "Found excess or overlapping exact matches.", file);
    }
    locations.push(index);
  }
  return locations;
}

function spliceExact(text, locations, oldLen, replacement, file, bom) {
  if (bom.length + Buffer.byteLength(text) + locations.length * (Buffer.byteLength(replacement) - oldLen) > MAX_FILE_BYTES) {
    throw issue("multi_edit_limit", "File would exceed the 1 MiB edit limit.", file);
  }
  let offset = 0;
  const parts = [];
  for (const index of locations) {
    parts.push(text.slice(offset, index), replacement);
    offset = index + oldLen;
  }
  parts.push(text.slice(offset));
  return parts.join("");
}

function spliceLineSpan(text, fileLines, startLine, oldLineCount, newLines, defaultEol, hadTrailingNewline, file, bom) {
  const endLine = startLine + oldLineCount - 1;
  const startOffset = fileLines[startLine].offset;
  const lastMatched = fileLines[endLine];
  const endOffset = hadTrailingNewline ? lastMatched.endOffset : lastMatched.offset + lastMatched.text.length;
  const eol = fileLines[startLine].eol || lastMatched.eol || defaultEol;

  let rendered = newLines.join(eol);
  if (hadTrailingNewline) rendered += lastMatched.eol || eol;

  const replaced = text.slice(0, startOffset) + rendered + text.slice(endOffset);
  if (bom.length + Buffer.byteLength(replaced) > MAX_FILE_BYTES) {
    throw issue("multi_edit_limit", "File would exceed the 1 MiB edit limit.", file);
  }
  return replaced;
}

function replaceWithMeta(text, edit, file, bom) {
  const { oldText, newText, matches, anchor } = edit;

  // Optional Hashline anchor narrow-down when provided.
  if (anchor) {
    const parsed = splitPreservingEol(text);
    const resolved = resolveHashlineAnchor(parsed.lines, anchor);
    if (!resolved.ok) {
      throw issue("multi_edit_context", `Hashline anchor failed (${resolved.error}).`, file);
    }
    const oldNorm = oldText.replace(/\r\n/g, "\n");
    const newNorm = newText.replace(/\r\n/g, "\n");
    const oldLines = oldNorm.endsWith("\n") ? oldNorm.slice(0, -1).split("\n") : oldNorm.split("\n");
    const newLines = newNorm.endsWith("\n") ? newNorm.slice(0, -1).split("\n") : newNorm.split("\n");
    const endLine = resolved.index + oldLines.length - 1;
    if (endLine >= parsed.lines.length) {
      throw issue("multi_edit_context", "Hashline anchor range exceeds file length.", file);
    }
    const matchesAtAnchor = oldLines.every((row, off) => rtrimWs(row) === rtrimWs(parsed.lines[resolved.index + off].text));
    if (!matchesAtAnchor) {
      throw issue("multi_edit_context", "Text at hashline anchor does not match oldText.", file);
    }
    return {
      text: spliceLineSpan(text, parsed.lines, resolved.index, oldLines.length, newLines, parsed.defaultEol, oldNorm.endsWith("\n"), file, bom),
      matchMode: "hashline",
    };
  }

  // Pass 0: Exact literal match.
  const exactLocations = exactLocate(text, oldText, matches, file);
  if (exactLocations.length === matches) {
    return { text: spliceExact(text, exactLocations, oldText.length, newText, file, bom), matchMode: "exact" };
  }
  if (exactLocations.length > 0) {
    throw issue("multi_edit_context", "The exact text does not match the requested count.", file);
  }

  // Pass 1: Accidental outer Markdown code fence strip (strictly matches === 1).
  if (matches === 1) {
    const unwrappedOld = stripOuterCodeFence(oldText);
    if (unwrappedOld && unwrappedOld !== oldText) {
      const unwrappedNew = stripOuterCodeFence(newText) ?? newText;
      const dominantEol = text.includes("\r\n") ? "\r\n" : "\n";
      const candidateOld = dominantEol === "\r\n" ? unwrappedOld.replace(/\r?\n/g, "\r\n") : unwrappedOld;
      const candidateNew = dominantEol === "\r\n" ? unwrappedNew.replace(/\r?\n/g, "\r\n") : unwrappedNew;
      const fenceLocations = exactLocate(text, candidateOld, 1, file);
      if (fenceLocations.length === 1) {
        return { text: spliceExact(text, fenceLocations, candidateOld.length, candidateNew, file, bom), matchMode: "fuzzy-fence" };
      }
    }
  }

  // Pass 2: Windows CRLF/LF EOL auto-alignment preserving original file line endings.
  const dominantEol = text.includes("\r\n") ? "\r\n" : "\n";
  const alignedOld = oldText.replace(/\r\n|\n/g, dominantEol);
  if (alignedOld !== oldText) {
    const alignedNew = newText.replace(/\r\n|\n/g, dominantEol);
    const eolLocations = exactLocate(text, alignedOld, matches, file);
    if (eolLocations.length === matches) {
      return { text: spliceExact(text, eolLocations, alignedOld.length, alignedNew, file, bom), matchMode: "fuzzy-eol" };
    }
    if (eolLocations.length > 0) {
      throw issue("multi_edit_context", "The EOL-aligned text does not match the requested count.", file);
    }
  }

  // Passes 3 & 4 (BINDING VETO-4): strictly matches === 1 fail-closed!
  if (matches !== 1) {
    throw issue("multi_edit_context", "The exact text does not match the requested count.", file);
  }

  const parsed = splitPreservingEol(text);
  const oldNorm = oldText.replace(/\r\n/g, "\n");
  const newNorm = newText.replace(/\r\n/g, "\n");
  const hadTrailingNewline = oldNorm.endsWith("\n");
  const oldLines = hadTrailingNewline ? oldNorm.slice(0, -1).split("\n") : oldNorm.split("\n");
  const newLines = (hadTrailingNewline && newNorm.endsWith("\n") ? newNorm.slice(0, -1) : newNorm).split("\n");
  const maxStart = parsed.lines.length - oldLines.length;

  if (oldLines.length >= 1 && maxStart >= 0) {
    // Pass 3: Trailing-whitespace-tolerant unique match (strictly matches === 1).
    const wsMatches = [];
    for (let i = 0; i <= maxStart; i++) {
      if (oldLines.every((row, off) => rtrimWs(row) === rtrimWs(parsed.lines[i + off].text))) {
        wsMatches.push(i);
      }
    }
    if (wsMatches.length === 1) {
      return {
        text: spliceLineSpan(text, parsed.lines, wsMatches[0], oldLines.length, newLines, parsed.defaultEol, hadTrailingNewline, file, bom),
        matchMode: "fuzzy-ws",
      };
    }
    if (wsMatches.length > 1) {
      throw issue("multi_edit_context", "Ambiguous trailing-whitespace match (matches >= 2).", file);
    }

    // Pass 4: Uniform indentation-delta unique match (strictly matches === 1).
    const indentMatches = [];
    for (let i = 0; i <= maxStart; i++) {
      const delta = matchUniformIndentDelta(parsed.lines, i, oldLines);
      if (delta) indentMatches.push({ start: i, delta });
    }
    if (indentMatches.length === 1) {
      const { start, delta } = indentMatches[0];
      const reindented = newLines.map((row) => applyIndentDeltaToLine(row, delta));
      return {
        text: spliceLineSpan(text, parsed.lines, start, oldLines.length, reindented, parsed.defaultEol, hadTrailingNewline, file, bom),
        matchMode: "fuzzy-indent",
      };
    }
    if (indentMatches.length > 1) {
      throw issue("multi_edit_context", "Ambiguous indentation-delta match (matches >= 2).", file);
    }
  }

  throw issue("multi_edit_context", "The exact text does not match the requested count.", file);
}

function rewriteWithMeta(bytes, edits, file) {
  const bom = bytes.subarray(0, 3).equals(UTF8_BOM) ? UTF8_BOM : Buffer.alloc(0);
  let text;
  try {
    text = decode.decode(bytes.subarray(bom.length));
    if (bytes.includes(0)) throw new Error("binary");
  } catch {
    throw issue("multi_edit_encoding", "Choose a UTF-8 text file.", file);
  }
  const fuzzyTags = new Set();
  for (const edit of edits) {
    const next = replaceWithMeta(text, edit, file, bom);
    text = next.text;
    if (next.matchMode !== "exact") fuzzyTags.add(next.matchMode);
  }
  const tags = [...fuzzyTags];
  const matchMode = tags.find((t) => t === "fuzzy-indent")
    || tags.find((t) => t === "fuzzy-ws")
    || tags.find((t) => t === "fuzzy-eol")
    || tags.find((t) => t === "fuzzy-fence")
    || tags.find((t) => t === "hashline")
    || "exact";
  return { data: Buffer.concat([bom, Buffer.from(text)]), matchMode, fuzzyTags: tags };
}

function pickPrimaryMatchMode(tags) {
  return tags.find((t) => t === "fuzzy-indent")
    || tags.find((t) => t === "fuzzy-ws")
    || tags.find((t) => t === "fuzzy-eol")
    || tags.find((t) => t === "fuzzy-fence")
    || tags.find((t) => t === "hashline")
    || "exact";
}

async function applyMultiEdit({ cwd, stateDir, input, signal, withNativeLease, beforeCommit }) {
  const groups = parseMultiEdit(input);
  signal?.throwIfAborted();
  const root = await realDirectory(cwd);
  if (!path.isAbsolute(cwd) || pathKey(path.resolve(cwd)) !== pathKey(root) || pathKey(path.parse(root).root) === pathKey(root) ||
      root.split(/[\\/]/).some((part) => PROTECTED.test(part))) {
    throw issue("multi_edit_scope", "Choose the canonical root of the current workspace.");
  }

  async function run() {
    const files = [];
    const changes = [];
    const fuzzyTags = new Set();
    const fuzzyMatches = [];
    let budget = 0;
    for (const group of groups) {
      const file = group.path;
      const original = await capture(root, file, signal);
      if (group.revision && group.revision !== original.sha) throw issue("multi_edit_stale", "File revision is stale.", file);
      const rewritten = rewriteWithMeta(original.bytes, group.edits, file);
      const data = rewritten.data;
      for (const tag of rewritten.fuzzyTags) fuzzyTags.add(tag);
      if (rewritten.matchMode !== "exact") {
        fuzzyMatches.push({ path: file, matchMode: rewritten.matchMode, fuzzyTags: rewritten.fuzzyTags });
      }
      budget += original.bytes.length + data.length;
      if (budget > MAX_TOTAL_BYTES) throw issue("multi_edit_limit", "Transaction exceeds the 8 MiB combined image limit.");
      const revision = sha(data);
      const mode = original.mode;
      files.push({ path: file, expected: { sha: original.sha, mode }, target: { data, mode } });
      if (revision !== original.sha) {
        changes.push({ path: file, replacements: group.edits.reduce((total, edit) => total + edit.matches, 0), revision });
      }
    }
    signal?.throwIfAborted();
    const tags = [...fuzzyTags];
    const matchMode = pickPrimaryMatchMode(tags);
    if (!changes.length) return { changes: [], matchMode, fuzzyTags: tags, fuzzyMatches };
    await beforeCommit?.({ cwd: root, paths: changes.map((file) => file.path) });
    signal?.throwIfAborted();
    await restoreWorkspaceImages({ cwd: root, stateDir, files, afterApply: () => signal?.throwIfAborted() });
    return { changes, matchMode, fuzzyTags: tags, fuzzyMatches };
  }

  return withNativeLease ? withNativeLease(root, run) : run();
}

// Read-only: the diff multi_edit would produce and each file's current SHA-256.
async function previewMultiEdit({ cwd, input, signal }) {
  const { unifiedDiff } = require("./unified-diff.cjs");
  const groups = parseMultiEdit(input);
  const root = await realDirectory(cwd);
  const entries = [];
  const preimages = [];
  const fuzzyTags = new Set();
  const fuzzyMatches = [];
  for (const group of groups) {
    const original = await capture(root, group.path, signal);
    const rewritten = rewriteWithMeta(original.bytes, group.edits, group.path);
    for (const tag of rewritten.fuzzyTags) fuzzyTags.add(tag);
    if (rewritten.matchMode !== "exact") {
      fuzzyMatches.push({ path: group.path, matchMode: rewritten.matchMode, fuzzyTags: rewritten.fuzzyTags });
    }
    preimages.push({ path: path.join(root, group.path), sha: original.sha });
    if (!rewritten.data.equals(original.bytes)) entries.push({ action: "update", path: group.path, before: original.bytes, after: rewritten.data });
  }
  const tags = [...fuzzyTags];
  return {
    ...unifiedDiff(entries),
    preimages,
    matchMode: pickPrimaryMatchMode(tags),
    fuzzyTags: tags,
    fuzzyMatches,
  };
}

module.exports = { parseMultiEdit, applyMultiEdit, previewMultiEdit };
