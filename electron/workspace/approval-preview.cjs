"use strict";

// The exact change a Manual-mode approval card shows before a file tool runs.
//
// For write, edit, multi_edit and apply_patch the preview is computed from the
// bytes on disk at approval time without writing anything: a Git-compatible
// unified diff, +/- counts per file and the SHA-256 of every file it reads
// (null for a file that does not exist yet). The caller keeps those digests
// and refuses the operation when a file changed between approval and write.

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { TextDecoder } = require("node:util");
const { unifiedDiff } = require("./unified-diff.cjs");
const { previewPatch } = require("./apply-patch.cjs");
const { previewMultiEdit } = require("./multi-edit.cjs");
const { realDirectory, isInside, pathKey } = require("./workspace-paths.cjs");

const MAX_PREVIEW_FILE = 4 * 1024 * 1024;
const MAX_SHOWN_LINES = 400;
const MAX_SHOWN_CHARS = 48 * 1024;
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function sha(bytes) { return createHash("sha256").update(bytes).digest("hex"); }

function decodeText(bytes) {
  if (bytes.includes(0)) return undefined;
  try { return utf8.decode(bytes); } catch { return undefined; }
}

async function readExisting(file) {
  let info;
  try { info = await fs.lstat(file); } catch (error) { if (error?.code === "ENOENT") return undefined; throw error; }
  if (!info.isFile()) throw new Error("The target is not a regular file.");
  const bytes = await fs.readFile(file);
  // A very large file is still identified by its digest, but no diff is drawn for it.
  return { bytes: bytes.length > MAX_PREVIEW_FILE ? undefined : bytes, size: bytes.length, sha: sha(bytes),
    ...(bytes.length > MAX_PREVIEW_FILE ? { large: true } : {}) };
}

async function workspaceFile(cwd, value) {
  if (typeof value !== "string" || !value) throw new Error("A file path is required.");
  const root = await realDirectory(cwd);
  const absolute = path.resolve(root, value);
  if (pathKey(absolute) === pathKey(root) || !isInside(root, absolute)) throw new Error("The path is outside the workspace.");
  return { root, absolute, relative: path.relative(root, absolute).replaceAll("\\", "/") };
}

// Pi's edit: every oldText must match the LF-normalized original exactly once,
// edits must not overlap, and the result keeps the file's BOM and line ending.
function applyEdits(bytes, edits) {
  const bom = bytes.subarray(0, 3).equals(UTF8_BOM) ? UTF8_BOM : Buffer.alloc(0);
  const text = decodeText(bytes.subarray(bom.length));
  if (text === undefined) return { note: "encoding" };
  const crlf = /\r\n/.test(text.slice(0, text.indexOf("\n") + 1 || undefined));
  const normalized = text.replace(/\r\n/g, "\n");
  const matched = [];
  for (const edit of edits) {
    const oldText = String(edit.oldText).replace(/\r\n/g, "\n");
    const newText = String(edit.newText).replace(/\r\n/g, "\n");
    const first = oldText ? normalized.indexOf(oldText) : -1;
    if (first < 0 || normalized.indexOf(oldText, first + 1) >= 0) return { note: "inexact" };
    matched.push({ index: first, length: oldText.length, newText });
  }
  matched.sort((a, b) => a.index - b.index);
  for (let index = 1; index < matched.length; index++) {
    if (matched[index - 1].index + matched[index - 1].length > matched[index].index) return { note: "inexact" };
  }
  let result = normalized;
  for (const edit of [...matched].reverse()) result = result.slice(0, edit.index) + edit.newText + result.slice(edit.index + edit.length);
  if (crlf) result = result.replace(/\n/g, "\r\n");
  return { after: Buffer.concat([bom, Buffer.from(result, "utf8")]) };
}

function editList(input) {
  if (Array.isArray(input?.edits)) return input.edits.filter((edit) => typeof edit?.oldText === "string" && typeof edit?.newText === "string");
  if (typeof input?.oldText === "string" && typeof input?.newText === "string") return [{ oldText: input.oldText, newText: input.newText }];
  return [];
}

function bounded(diff) {
  const lines = diff.split("\n");
  let shown = lines.slice(0, MAX_SHOWN_LINES).join("\n");
  let truncated = lines.length > MAX_SHOWN_LINES;
  if (shown.length > MAX_SHOWN_CHARS) { shown = shown.slice(0, MAX_SHOWN_CHARS); truncated = true; }
  return { diff: shown.replace(/\n+$/, ""), truncated, totalLines: lines.filter(Boolean).length };
}

/**
 * Builds the preview for a file tool, or returns undefined for other tools.
 * Paths in `input` may be workspace-relative or absolute inside `cwd`.
 *
 * Result: { diff, truncated, totalLines, files: [{ path, action, additions, deletions, binary? }],
 *   preimages: [{ path (absolute), sha (null when the file does not exist) }], note? }
 * `note` is "encoding" (not UTF-8 text), "inexact" (Pi will match fuzzily or
 * refuse) or "large" when no diff could be computed.
 */
async function previewChange(tool, input, cwd) {
  if (tool === "write") {
    const target = await workspaceFile(cwd, input?.path ?? input?.file_path);
    const before = await readExisting(target.absolute);
    const after = Buffer.from(typeof input?.content === "string" ? input.content : "", "utf8");
    const preimages = [{ path: target.absolute, sha: before?.sha ?? null }];
    if (before?.large) return { diff: "", truncated: false, totalLines: 0, files: [], preimages, note: "large" };
    const encoding = before?.bytes && decodeText(before.bytes.subarray(before.bytes.subarray(0, 3).equals(UTF8_BOM) ? 3 : 0)) === undefined;
    const { diff, files } = unifiedDiff([{ action: before ? "update" : "add", path: target.relative, before: before?.bytes, after }]);
    return { ...bounded(diff), files, preimages, ...(encoding ? { note: "encoding" } : {}) };
  }
  if (tool === "edit") {
    const target = await workspaceFile(cwd, input?.path ?? input?.file_path);
    const before = await readExisting(target.absolute);
    if (!before) throw new Error("The file to edit does not exist.");
    const preimages = [{ path: target.absolute, sha: before.sha ?? null }];
    if (before.large) return { diff: "", truncated: false, totalLines: 0, files: [], preimages, note: "large" };
    const applied = applyEdits(before.bytes, editList(input));
    if (!applied.after) return { diff: "", truncated: false, totalLines: 0, files: [], preimages, note: applied.note };
    const { diff, files } = unifiedDiff([{ action: "update", path: target.relative, before: before.bytes, after: applied.after }]);
    return { ...bounded(diff), files, preimages };
  }
  if (tool === "multi_edit") {
    const preview = await previewMultiEdit({ cwd, input });
    return { ...bounded(preview.diff), files: preview.files, preimages: preview.preimages };
  }
  if (tool === "apply_patch") {
    const preview = await previewPatch({ cwd, patch: input?.patch });
    return { ...bounded(preview.diff), files: preview.files, preimages: preview.preimages };
  }
  return undefined;
}

/** True when every file still has the bytes it had when the preview was approved. */
async function preimagesUnchanged(preimages) {
  for (const { path: file, sha: expected } of preimages ?? []) {
    const current = await readExisting(file).catch(() => ({ sha: "unreadable" }));
    if ((current?.sha ?? null) !== expected) return { changed: file };
  }
  return { changed: undefined };
}

/** True when `file` exists and is not UTF-8 text (binary, GBK, UTF-16, ...): replacing it needs explicit approval. */
async function replacesNonText(file) {
  if (typeof file !== "string" || !path.isAbsolute(file)) return false;
  const existing = await readExisting(file).catch(() => undefined);
  if (!existing) return false;
  if (!existing.bytes) return true;
  const body = existing.bytes.subarray(0, 3).equals(UTF8_BOM) ? existing.bytes.subarray(3) : existing.bytes;
  return decodeText(body) === undefined;
}

module.exports = { previewChange, preimagesUnchanged, replacesNonText, applyEdits };
