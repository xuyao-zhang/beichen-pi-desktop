"use strict";

const { parsePatch } = require("./patch-format.cjs");
const { inspectWorkspacePath, pathKey, realDirectory, relativePath } = require("./workspace-paths.cjs");

const PRIVATE = /^(?:\.(?:git|codex|claude|gemini|pi|beichen|env(?:\..*)?)|node_modules|auth\.json|credentials\.json)$/i;
const MAX_SCOPE_BYTES = 16 * 1024;

function scopePath(input) {
  if (typeof input !== "string" || input.length > 1024) throw new Error("Invalid reviewed file scope");
  const relative = relativePath(input);
  if (relative.split("/").some((part) => PRIVATE.test(part))) throw new Error("Invalid reviewed file scope");
  return relative;
}

function normalizeMissionWriteScope(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 50) throw new Error("Invalid reviewed file scope");
  const result = [];
  const seen = new Set();
  for (const entry of input) {
    if (!entry || !["file", "directory"].includes(entry.kind)) throw new Error("Invalid reviewed file scope");
    const file = scopePath(entry.path);
    const key = pathKey(file);
    if (seen.has(key)) throw new Error("Duplicate reviewed file scope");
    seen.add(key);
    result.push({ path: file, kind: entry.kind });
  }
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_SCOPE_BYTES) throw new Error("Reviewed file scope is too large");
  return result;
}

function parseMissionWriteScope(value) {
  if (!value) return undefined;
  if (Buffer.byteLength(value) > MAX_SCOPE_BYTES) throw new Error("Reviewed file scope is too large");
  return normalizeMissionWriteScope(JSON.parse(value));
}

async function assertMissionPatchScope(cwd, patch, scope) {
  const changes = parsePatch(patch);
  const root = await realDirectory(cwd);
  const directories = new Set();
  for (const file of new Set(changes.flatMap(({ file, destination }) => destination ? [file, destination] : [file]))) {
    const relative = scopePath(file);
    const target = pathKey(relative);
    const exact = scope.some((claim) => claim.kind === "file" && pathKey(claim.path) === target);
    if (!exact) {
      const directory = scope.find((claim) => claim.kind === "directory" && target.startsWith(pathKey(claim.path) + "/"));
      if (!directory) throw new Error("Patch changes a path outside the reviewed Workflow file scope: " + relative);
      if (!directories.has(directory.path)) {
        const location = await inspectWorkspacePath(root, directory.path, "directory");
        if (!location.info) throw new Error("The reviewed Workflow directory is unavailable: " + directory.path);
        directories.add(directory.path);
      }
    }
    const location = await inspectWorkspacePath(root, relative);
    if (location.info?.nlink > 1) throw new Error("A scoped Workflow patch cannot change a hard-linked file: " + relative);
  }
}

module.exports = { scopePath, normalizeMissionWriteScope, parseMissionWriteScope, assertMissionPatchScope };
