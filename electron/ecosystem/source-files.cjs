"use strict";

const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");

const decoder = new TextDecoder("utf-8", { fatal: true });

class ImportError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function samePath(left, right) {
  return path.relative(left, right) === "";
}

function isMissing(error) {
  return error?.code === "ENOENT" || error?.code === "ENOTDIR";
}

async function directStat(file, kind, optional = false) {
  try {
    const stat = await fs.lstat(file, { bigint: true });
    if (stat.isSymbolicLink() || !samePath(file, await fs.realpath(file))) throw new ImportError("linked_source");
    const expected = kind === "directory" ? stat.isDirectory() : stat.isFile();
    if (!expected) throw new ImportError("unsupported_source");
    if (kind === "file" && stat.nlink !== 1n) throw new ImportError("linked_source");
    return stat;
  } catch (error) {
    if (optional && isMissing(error)) return undefined;
    throw error;
  }
}

async function readSource(file, limit) {
  const expected = await directStat(file, "file", true);
  if (!expected) return undefined;
  if (expected.size > BigInt(limit)) throw new ImportError("source_too_large");
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await fs.open(file, flags);
  try {
    const initial = await handle.stat({ bigint: true });
    if (!sameFile(expected, initial)) throw new ImportError("source_changed");
    const bytes = Buffer.alloc(Number(expected.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await directStat(file, "file");
    if (offset !== Number(expected.size) || !sameFile(expected, after)) throw new ImportError("source_changed");
    return { bytes: bytes.subarray(0, offset), executable: Boolean(expected.mode & 0o111n) };
  } finally {
    await handle.close();
  }
}

function sameFile(left, right) {
  return right.isFile() && left.dev === right.dev && left.ino === right.ino &&
    left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

async function readDirectory(directory, limit) {
  if (!await directStat(directory, "directory", true)) return [];
  const entries = [];
  const stream = await fs.opendir(directory);
  for await (const entry of stream) {
    entries.push(entry.name);
    if (entries.length > limit) throw new ImportError("source_too_large");
  }
  return entries.sort();
}

function textFromBytes(bytes) {
  try {
    return decoder.decode(bytes);
  } catch {
    throw new ImportError("invalid_source_encoding");
  }
}

function portableSegment(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 255 && !/[\x00-\x1f<>:"/\\|?*]/.test(name) &&
    !/[. ]$/.test(name) && !/^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i.test(name);
}

function protectedName(name) {
  return /^(?:\.git|node_modules|\.env(?:\.|$)|auth\.json|credentials\.json|\.codex|\.claude|\.gemini)$/i.test(name) ||
    /^\.env\./i.test(name);
}

function publicIssue(error, vendor, source) {
  const code = error instanceof ImportError ? error.code : "source_unreadable";
  return { vendor, source, code };
}

module.exports = { ImportError, directStat, readDirectory, readSource, textFromBytes, portableSegment, protectedName, publicIssue, samePath };
