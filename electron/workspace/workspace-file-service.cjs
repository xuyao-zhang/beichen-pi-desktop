"use strict";

const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { inspectWorkspacePath, pathKey, realDirectory, relativePath } = require("./workspace-paths.cjs");

const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_DIRECTORY_ENTRIES = 500;
const MAX_DIRECTORY_SCAN = 4000;
const writes = new Map();

function contentRevision(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function hasUtf8Bom(bytes) {
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

function decodeText(bytes) {
  if (bytes.includes(0)) throw new Error("This file contains binary data.");
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("This file uses an encoding other than UTF-8.");
  }
  const hasCrlf = text.includes("\r\n");
  const withoutCrlf = text.replace(/\r\n/g, "");
  const mixed = withoutCrlf.includes("\r") || (hasCrlf && withoutCrlf.includes("\n"));
  return { text, bom: hasUtf8Bom(bytes), eol: mixed ? "mixed" : hasCrlf ? "crlf" : "lf", readOnly: mixed };
}

async function readTextAt(root, requestedPath) {
  const target = await inspectWorkspacePath(root, requestedPath);
  if (!target.info) throw new Error("File does not exist in this workspace.");
  const handle = await fs.open(target.absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const initial = await handle.stat();
    if (!initial.isFile() || initial.size > MAX_TEXT_BYTES) throw new Error("File is larger than the text editor limit.");
    const data = Buffer.alloc(initial.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const final = await handle.stat();
    if (offset !== initial.size || final.size !== initial.size || final.mtimeMs !== initial.mtimeMs) {
      throw new Error("File changed during reading. Reload it before editing.");
    }
    const bytes = data.subarray(0, offset);
    return { target, mode: initial.mode & 0o777, modifiedAt: initial.mtimeMs, revision: contentRevision(bytes), ...decodeText(bytes) };
  } finally {
    await handle.close();
  }
}

function publicFile(file) {
  const { target, mode, ...metadata } = file;
  return { path: target.relative, ...metadata };
}

async function listWorkspaceFiles(cwd, options = {}) {
  const root = await realDirectory(cwd);
  const location = options.path ? await inspectWorkspacePath(root, options.path, "directory") : null;
  if (location && !location.info) throw new Error("This workspace directory does not exist.");
  const limit = Number.isInteger(options.limit) ? Math.max(1, Math.min(options.limit, MAX_DIRECTORY_ENTRIES)) : MAX_DIRECTORY_ENTRIES;
  const directory = await fs.opendir(location?.absolute ?? root);
  const entries = [];
  let scanned = 0;
  let truncated = false;
  for await (const item of directory) {
    scanned += 1;
    if (scanned > MAX_DIRECTORY_SCAN || entries.length >= limit) {
      truncated = true;
      break;
    }
    if (!item.isFile() && !item.isDirectory()) continue;
    const candidate = location ? location.relative + "/" + item.name : item.name;
    try {
      relativePath(candidate);
    } catch {
      continue;
    }
    entries.push({ path: candidate, name: item.name, kind: item.isDirectory() ? "directory" : "file" });
  }
  entries.sort((left, right) => Number(right.kind === "directory") - Number(left.kind === "directory") || left.name.localeCompare(right.name));
  return { path: location?.relative ?? "", entries, truncated };
}

async function readWorkspaceFile(cwd, { path: requestedPath }) {
  return publicFile(await readTextAt(await realDirectory(cwd), requestedPath));
}

async function saveWorkspaceFile(cwd, { path: requestedPath, revision, text }) {
  if (typeof text !== "string" || text.includes("\0") || typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) {
    throw new Error("A valid text document and revision are required.");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_TEXT_BYTES) throw new Error("File is larger than the text editor limit.");
  const root = await realDirectory(cwd);
  const relative = relativePath(requestedPath);
  const key = pathKey(path.join(root, relative));
  const prior = writes.get(key) ?? Promise.resolve();
  const operation = prior.catch(() => undefined).then(async () => {
    const original = await readTextAt(root, relative);
    if (original.revision !== revision) throw new Error("File changed. Reload before saving.");
    if (original.readOnly) throw new Error("Mixed line endings require an editor that preserves them.");
    const normalized = text.replace(/\r\n|\r/g, "\n");
    const encoded = Buffer.from((original.bom ? "\uFEFF" : "") + (original.eol === "crlf" ? normalized.replace(/\n/g, "\r\n") : normalized), "utf8");
    if (encoded.length > MAX_TEXT_BYTES) throw new Error("File is larger than the text editor limit.");
    if (contentRevision(encoded) === revision) return publicFile(original);

    const temp = path.join(path.dirname(original.target.absolute), ".beichen-write-" + randomUUID());
    let created = false;
    try {
      const handle = await fs.open(temp, "wx", original.mode);
      created = true;
      try {
        await handle.writeFile(encoded);
        await handle.chmod(original.mode);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const current = await readTextAt(root, relative);
      if (current.revision !== revision) throw new Error("File changed. Reload before saving.");
      await fs.rename(temp, current.target.absolute);
      created = false;
      return publicFile(await readTextAt(root, relative));
    } finally {
      if (created) await fs.unlink(temp).catch(() => undefined);
    }
  });
  writes.set(key, operation);
  return operation.finally(() => {
    if (writes.get(key) === operation) writes.delete(key);
  });
}

module.exports = { listWorkspaceFiles, readWorkspaceFile, saveWorkspaceFile };
