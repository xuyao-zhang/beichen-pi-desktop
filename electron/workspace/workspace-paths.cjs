"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

async function statIfPresent(file) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }
}

async function realDirectory(directory) {
  const real = await fs.realpath(path.resolve(directory));
  if (!(await fs.lstat(real)).isDirectory()) throw new Error(`Expected a directory: ${directory}`);
  return real;
}

function pathKey(value) {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function relativePath(input) {
  if (typeof input !== "string" || !input || path.isAbsolute(input) || path.win32.isAbsolute(input)) {
    throw new Error("A workspace-relative path is required");
  }
  const portable = input.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  const segments = portable.split("/");
  for (const segment of segments) {
    const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment);
    if (!segment || segment === "." || segment === ".." || segment.toLowerCase() === ".git" ||
      /[<>:"|?*\u0000-\u001f]|[ .]$/.test(segment) || reserved) {
      throw new Error(`Unsafe workspace path: ${input}`);
    }
  }
  return portable;
}

async function inspectWorkspacePath(root, input, kind = "file") {
  const relative = relativePath(input);
  const absolute = path.resolve(root, relative);
  if (!isInside(root, absolute)) throw new Error(`Path is outside the workspace: ${input}`);

  const missingDirectories = [];
  let current = root;
  let prefix = "";
  const segments = relative.split("/");
  for (const segment of segments.slice(0, -1)) {
    prefix = prefix ? `${prefix}/${segment}` : segment;
    current = path.join(current, segment);
    const info = await statIfPresent(current);
    if (!info) {
      missingDirectories.push(prefix);
    } else if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`Unsafe parent for workspace path: ${input}`);
    }
    if (info && process.platform === "win32" && pathKey(await fs.realpath(current)) !== pathKey(current)) {
      throw new Error(`Unsafe Windows directory alias: ${input}`);
    }
  }
  const info = await statIfPresent(absolute);
  const rightKind = info && (kind === "any" ? (info.isFile() || info.isDirectory()) :
    kind === "directory" ? info.isDirectory() : info.isFile());
  if (info && (info.isSymbolicLink() || !rightKind)) throw new Error(`Unsafe workspace ${kind}: ${input}`);
  if (info && process.platform === "win32" && pathKey(await fs.realpath(absolute)) !== pathKey(absolute)) {
    throw new Error(`Unsafe Windows file alias: ${input}`);
  }
  return { relative, absolute, info, missingDirectories };
}

module.exports = { statIfPresent, realDirectory, pathKey, isInside, relativePath, inspectWorkspacePath };
