"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { isInside, pathKey, realDirectory, relativePath } = require("../workspace/workspace-paths.cjs");

const PROTECTED = /^(?:\.(?:git|svn|hg|ssh|codex|claude|gemini|pi|beichen|env(?:\..*)?)|node_modules|auth\.json|credentials\.json)$/i;

function issue(code) { return new Error("document_" + code); }

function stamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function revision(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

async function workspaceRoot(cwd) {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd) || pathKey(path.resolve(cwd)) === pathKey(path.parse(cwd).root) ||
      cwd.split(/[\\/]/).some((segment) => PROTECTED.test(segment))) throw issue("scope_unavailable");
  const physical = await realDirectory(cwd).catch(() => { throw issue("scope_unavailable"); });
  if (pathKey(path.resolve(cwd)) !== pathKey(physical)) throw issue("scope_unavailable");
  return physical;
}

function scopedRelative(root, value) {
  if (typeof value !== "string" || value.length > 1024 || value.split(/[\\/]/).some((segment) => segment === "..") ||
      value.startsWith("~") || /^\\\\[?.]\\/.test(value)) throw issue("path_invalid");
  let relative;
  try { relative = relativePath(path.isAbsolute(value) ? path.relative(root, value) : value); }
  catch { throw issue("path_invalid"); }
  if (relative.split("/").some((segment) => PROTECTED.test(segment))) throw issue("path_invalid");
  return relative;
}

async function workspaceSource(cwd, value, signal) {
  signal?.throwIfAborted();
  const root = await workspaceRoot(cwd);
  const relative = scopedRelative(root, value);
  const file = path.join(root, relative);
  let expected;
  try {
    expected = await fs.lstat(file, { bigint: true });
    if (!expected.isFile() || expected.isSymbolicLink() || expected.nlink !== 1n ||
      pathKey(file) !== pathKey(await fs.realpath(file)) || !isInside(root, file) ||
      expected.size > BigInt(Number.MAX_SAFE_INTEGER)) throw issue("path_unavailable");
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw issue("path_unavailable");
  }
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    .catch(() => { throw issue("source_changed"); });
  const expectedStamp = stamp(expected);
  async function verify() {
    try {
      const [opened, actual, physical] = await Promise.all([handle.stat({ bigint: true }),
        fs.lstat(file, { bigint: true }), fs.realpath(file)]);
      if (opened.isFile() && actual.isFile() && actual.nlink === 1n && pathKey(physical) === pathKey(file) &&
          expectedStamp === stamp(opened) && expectedStamp === stamp(actual)) return;
    } catch {}
    throw issue("source_changed");
  }
  try {
    signal?.throwIfAborted();
    await verify();
  } catch (error) {
    await handle.close();
    throw error;
  }
  return {
    path: relative, root, size: Number(expected.size), revision: revision(root + "\0" + relative + "\0" + expectedStamp),
    async readAt(position, length) {
      const amount = Math.max(0, Math.min(Number(expected.size) - position, length));
      const bytes = Buffer.alloc(amount);
      let received = 0;
      while (received < amount) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(bytes, received, amount - received, position + received);
        if (!bytesRead) throw issue("source_changed");
        received += bytesRead;
      }
      return bytes;
    },
    verify,
    close: () => handle.close(),
  };
}

function attachmentSource(input, maxBytes) {
  if (!input || typeof input.name !== "string" || !input.name.trim() || input.name.length > 240 ||
      /[\x00-\x1f\x7f/\\:]/.test(input.name)) throw issue("attachment_name_invalid");
  if (!(input.bytes instanceof Uint8Array || input.bytes instanceof ArrayBuffer) || input.bytes.byteLength > maxBytes) {
    throw issue("attachment_limit");
  }
  const bytes = input.bytes instanceof Uint8Array ? Buffer.from(input.bytes) : Buffer.from(new Uint8Array(input.bytes));
  return {
    path: input.name, size: bytes.length, revision: revision(bytes),
    readAt: async (offset, limit) => bytes.subarray(offset, offset + limit), verify: async () => {},
  };
}

module.exports = { workspaceRoot, workspaceSource, attachmentSource, issue };
