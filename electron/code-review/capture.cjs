"use strict";

const path = require("node:path");
const { isPathInside, pathsEqual } = require("../runtime-utils.cjs");
const { inspectWorkspacePath, pathKey, realDirectory, relativePath } = require("../workspace/workspace-paths.cjs");
const { listWorkspaceChanges, readWorkspaceDiff } = require("../workspace/review-service.cjs");

const MODES = new Set(["all", "staged", "unstaged"]);
const PRIVATE = /^(?:\.(?:git|ssh|codex|claude|gemini|pi|beichen|env(?:\..*)?)|node_modules|auth\.json|credentials\.json)$/i;
const MAX_DIFFS = 48;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 512 * 1024;
const { digest, issue, HASH, KEY } = require("./protocol.cjs");

function safePath(value) {
  let file;
  try { file = typeof value === "string" && value.length <= 1024 ? relativePath(value) : undefined; } catch {}
  if (!file || file.split("/").some((part) => PRIVATE.test(part))) throw issue("path_unavailable");
  return file;
}

async function reviewScope(cwd, sessionId) {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd) || typeof sessionId !== "string" || !KEY.test(sessionId)) throw issue("scope_unavailable");
  const root = await realDirectory(cwd).catch(() => { throw issue("scope_unavailable"); });
  if (!pathsEqual(root, cwd) || pathsEqual(path.parse(root).root, root) || root.split(/[\\/]/).some((part) => PRIVATE.test(part))) {
    throw issue("scope_unavailable");
  }
  return { cwd: root, sessionId };
}

function normalizeSelection(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => !["mode", "paths"].includes(key))) {
    throw issue("selection_invalid");
  }
  const mode = input.mode ?? "all";
  if (!MODES.has(mode) || (input.paths !== undefined && (!Array.isArray(input.paths) || input.paths.length < 1 || input.paths.length > MAX_DIFFS))) {
    throw issue("selection_invalid");
  }
  if (!input.paths) return { mode };
  const paths = input.paths.map(safePath);
  if (new Set(paths.map(pathKey)).size !== paths.length) throw issue("selection_invalid");
  return { mode, paths: paths.toSorted() };
}

function sides(entry, mode) {
  const result = [];
  if (mode !== "unstaged" && entry.indexStatus !== " " && entry.indexStatus !== "?") result.push(true);
  if (mode !== "staged" && entry.worktreeStatus !== " ") result.push(false);
  return result;
}

async function captureReview(scope, request, { signal } = {}) {
  const { cwd } = scope;
  const selection = normalizeSelection(request);
  signal?.throwIfAborted();
  const changes = await listWorkspaceChanges(cwd);
  if (!changes.repository || (!pathsEqual(changes.repository, cwd) && !isPathInside(changes.repository, cwd))) throw issue("git_required");
  if (changes.truncated) throw issue("too_many_changes");
  const selected = new Set(selection.paths?.map(pathKey));
  const entries = changes.entries.filter((entry) => !selection.paths || selected.has(pathKey(entry.path)));
  if (selection.paths && entries.length !== selected.size) throw issue("path_unavailable");
  const work = entries.flatMap((entry) => sides(entry, selection.mode).map((staged) => ({ entry, staged })));
  if (work.length > MAX_DIFFS) throw issue("too_many_changes");

  const files = [];
  const skipped = [];
  let bytes = 0;
  for (const { entry, staged } of work) {
    signal?.throwIfAborted();
    try {
      safePath(entry.path);
      if (entry.previousPath) safePath(entry.previousPath);
    } catch {
      // Protected path names and contents stay out of the review snapshot.
      skipped.push({ staged, reason: "protected" });
      continue;
    }
    if (entry.conflicted) { skipped.push({ path: entry.path, staged, reason: "conflicted" }); continue; }
    try {
      for (const file of [entry.path, entry.previousPath].filter(Boolean)) {
        const location = await inspectWorkspacePath(cwd, file);
        if (location.info?.nlink > 1) throw issue("path_unavailable");
      }
    } catch { skipped.push({ staged, reason: "protected" }); continue; }
    const diff = await readWorkspaceDiff(cwd, { path: entry.path, staged });
    signal?.throwIfAborted();
    if (pathKey(diff.path) !== pathKey(entry.path) || typeof diff.revision !== "string" || !HASH.test(diff.revision)) throw issue("source_changed");
    const reason = diff.binary ? "binary" : diff.conflicted ? "conflicted" : diff.truncated ? "truncated" : !diff.hunks.length ? "no_lines" : undefined;
    if (reason) { skipped.push({ path: diff.path, staged, revision: diff.revision, reason }); continue; }
    const file = { id: digest([diff.path, staged, diff.revision]), path: diff.path, staged, revision: diff.revision,
      ...(diff.previousPath ? { previousPath: diff.previousPath } : {}), hunks: diff.hunks };
    const size = Buffer.byteLength(JSON.stringify(file));
    if (size > MAX_FILE_BYTES || bytes + size > MAX_BYTES) throw issue("snapshot_limit");
    bytes += size;
    files.push(file);
  }
  if (!files.length) throw issue("no_reviewable_changes");
  const definition = { branch: changes.branch, selection, files, skipped, bytes };
  return { ...definition, fingerprint: digest(definition) };
}

module.exports = { captureReview, normalizeSelection, reviewScope };
