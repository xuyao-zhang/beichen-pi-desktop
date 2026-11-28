"use strict";

const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { restoreWorkspaceImages } = require("./apply-patch.cjs");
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
      if (!accepts(edit, ["oldText", "newText", "matches"]) || !utf8Text(edit.oldText) || !edit.oldText ||
          !utf8Text(edit.newText) || edit.oldText === edit.newText ||
          (edit.matches !== undefined && (!Number.isSafeInteger(edit.matches) || edit.matches < 1 || edit.matches > MAX_MATCHES))) {
        throw issue("multi_edit_request", "Each edit needs distinct old and new text and an optional exact match count.", file);
      }
      contentBytes += Buffer.byteLength(edit.oldText) + Buffer.byteLength(edit.newText);
      if (contentBytes > MAX_FILE_BYTES) throw issue("multi_edit_request", "Replacement text exceeds the 1 MiB request limit.");
      return { oldText: edit.oldText, newText: edit.newText, matches: edit.matches ?? 1 };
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

function replace(text, edit, file, bom) {
  const { oldText, newText, matches } = edit;
  const locations = [];
  for (let index = text.indexOf(oldText); index !== -1; index = text.indexOf(oldText, index + 1)) {
    if (locations.length >= matches || (locations.length && index < locations.at(-1) + oldText.length)) {
      throw issue("multi_edit_context", "Found excess or overlapping exact matches.", file);
    }
    locations.push(index);
  }
  if (locations.length !== matches) throw issue("multi_edit_context", "The exact text does not match the requested count.", file);
  if (bom.length + Buffer.byteLength(text) + matches * (Buffer.byteLength(newText) - Buffer.byteLength(oldText)) > MAX_FILE_BYTES) {
    throw issue("multi_edit_limit", "File would exceed the 1 MiB edit limit.", file);
  }
  let offset = 0;
  const parts = [];
  for (const index of locations) {
    parts.push(text.slice(offset, index), newText);
    offset = index + oldText.length;
  }
  parts.push(text.slice(offset));
  return parts.join("");
}

function rewrite(bytes, edits, file) {
  const bom = bytes.subarray(0, 3).equals(UTF8_BOM) ? UTF8_BOM : Buffer.alloc(0);
  let text;
  try {
    text = decode.decode(bytes.subarray(bom.length));
    if (bytes.includes(0)) throw new Error("binary");
  } catch {
    throw issue("multi_edit_encoding", "Choose a UTF-8 text file.", file);
  }
  for (const edit of edits) text = replace(text, edit, file, bom);
  return Buffer.concat([bom, Buffer.from(text)]);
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
    let budget = 0;
    for (const group of groups) {
      const file = group.path;
      const original = await capture(root, file, signal);
      if (group.revision && group.revision !== original.sha) throw issue("multi_edit_stale", "File revision is stale.", file);
      const data = rewrite(original.bytes, group.edits, file);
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
    if (!changes.length) return { changes: [] };
    await beforeCommit?.({ cwd: root, paths: changes.map((file) => file.path) });
    signal?.throwIfAborted();
    await restoreWorkspaceImages({ cwd: root, stateDir, files, afterApply: () => signal?.throwIfAborted() });
    return { changes };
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
  for (const group of groups) {
    const original = await capture(root, group.path, signal);
    const data = rewrite(original.bytes, group.edits, group.path);
    preimages.push({ path: path.join(root, group.path), sha: original.sha });
    if (!data.equals(original.bytes)) entries.push({ action: "update", path: group.path, before: original.bytes, after: data });
  }
  return { ...unifiedDiff(entries), preimages };
}

module.exports = { parseMultiEdit, applyMultiEdit, previewMultiEdit };
