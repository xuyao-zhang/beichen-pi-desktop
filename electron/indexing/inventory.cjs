"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { pathsEqual, isPathInside } = require("../runtime-utils.cjs");

const run = promisify(execFile);
const PROTECTED = /^(?:\.(?:git|svn|hg|codex|claude|gemini|pi|beichen|env(?:\..*)?)|node_modules|auth\.json|credentials\.json)$/i;
const DEVICE = /^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\.|$)/i;
const MAX_FILES = 40_000;
const MAX_DIRECTORIES = 12_000;
const MAX_SOURCE_BYTES = 1024 * 1024;
const CONCURRENCY = 16;
const GIT_BYTES = 10 * 1024 * 1024;
const UTF8 = new TextDecoder("utf-8", { fatal: true });
let gitInstallations;

function indexPath(value) {
  if (typeof value !== "string" || !value || value.length > 768 || /^[\\/]/.test(value)) return undefined;
  const parts = value.replaceAll("\\", "/").split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || PROTECTED.test(part) || DEVICE.test(part) ||
      /[\x00-\x1f\x7f<>:"|?*]|[. ]$/.test(part))) return undefined;
  return parts.join("/");
}

function pathKey(value) {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

async function canonicalRoot(cwd) {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd) || pathsEqual(cwd, path.parse(cwd).root) ||
    cwd.split(/[\\/]/).some((segment) => PROTECTED.test(segment))) throw new Error("index_project_unavailable");
  const [stat, physical] = await Promise.all([fs.lstat(cwd), fs.realpath(cwd)]);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !pathsEqual(cwd, physical)) throw new Error("index_project_unavailable");
  return physical;
}

function gitEnv() {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
    GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1", LC_ALL: "C",
  };
}

async function installedGit(root) {
  gitInstallations ??= Promise.all(String(process.env.PATH ?? "").split(path.delimiter).slice(0, 256).map(async (folder) => {
    const directory = folder.trim().replace(/^"|"$/g, "");
    if (!path.isAbsolute(directory)) return undefined;
    try {
      const absolute = await fs.realpath(path.join(directory, process.platform === "win32" ? "git.exe" : "git"));
      return (await fs.lstat(absolute)).isFile() ? absolute : undefined;
    } catch {
      return undefined;
    }
  }));
  return (await gitInstallations).find((binary) => binary && !isPathInside(root, binary));
}

async function git(root, args, signal, exitCodes = []) {
  const binary = await installedGit(root);
  if (!binary) {
    if (exitCodes.includes("ENOENT")) return undefined;
    throw new Error("index_git_unavailable");
  }
  try {
    const value = await run(binary, ["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false",
      "-C", root, ...args], { signal, windowsHide: true, env: gitEnv(), encoding: "buffer", maxBuffer: GIT_BYTES, timeout: 12_000 });
    return value.stdout;
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (exitCodes.includes(error?.code)) return undefined;
    throw new Error(error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "index_inventory_limit" : "index_git_failed");
  }
}

async function findRepository(root, signal) {
  const output = await git(root, ["rev-parse", "--show-toplevel"], signal, [128, "ENOENT"]);
  if (!output) {
    for (let current = root;; current = path.dirname(current)) {
      try {
        await fs.lstat(path.join(current, ".git"));
        throw new Error("index_git_unavailable");
      } catch (error) {
        if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
      }
      if (path.dirname(current) === current) return undefined;
    }
  }
  const repository = await fs.realpath(output.toString("utf8").replace(/\r?\n$/, ""));
  if (!pathsEqual(repository, root) && !isPathInside(repository, root)) throw new Error("index_git_scope_invalid");
  return repository;
}

async function inspectPath(root, relative, any = false) {
  const file = indexPath(relative);
  if (!file) return undefined;
  try {
    const absolute = path.join(root, file);
    const stat = await fs.lstat(absolute, { bigint: true });
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1n))) return undefined;
    if (!any && !stat.isFile()) return undefined;
    const physical = await fs.realpath(absolute);
    if (!pathsEqual(physical, absolute) || !isPathInside(root, physical)) return undefined;
    return { path: file, key: pathKey(file), absolute, stat,
      stamp: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":"), size: Number(stat.size) };
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EPERM", "EACCES"].includes(error?.code)) return undefined;
    throw error;
  }
}

function equalFile(left, right) {
  return right?.isFile() && left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
    left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

async function readIndexText(root, file, limit = MAX_SOURCE_BYTES, signal) {
  signal?.throwIfAborted();
  if (!file?.stat.isFile() || file.stat.size > BigInt(limit)) return undefined;
  const handle = await fs.open(file.absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!equalFile(file.stat, await handle.stat({ bigint: true }))) return undefined;
    const data = Buffer.alloc(file.size + 1);
    let offset = 0;
    while (offset < data.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== file.size || !equalFile(file.stat, (await inspectPath(root, file.path))?.stat)) return undefined;
    const raw = data.subarray(0, offset);
    if (raw.includes(0)) return undefined;
    try { return UTF8.decode(raw); } catch { return undefined; }
  } finally {
    await handle.close();
  }
}

async function walk(root, scopes, signal) {
  const pending = scopes?.length ? scopes : [""];
  const files = new Set();
  const directories = new Set();
  let reached = false;
  const queue = [...pending].reverse();
  while (queue.length && !reached) {
    signal?.throwIfAborted();
    const current = queue.pop();
    if (current) {
      const entry = await inspectPath(root, current, true);
      if (!entry) continue;
      if (entry.stat.isFile()) {
        files.add(current);
        reached = files.size > MAX_FILES;
        continue;
      }
      directories.add(current);
      if (directories.size > MAX_DIRECTORIES) break;
    }
    try {
      const dir = await fs.opendir(path.join(root, current));
      for await (const entry of dir) {
        signal?.throwIfAborted();
        if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile())) continue;
        const relative = indexPath(current ? current + "/" + entry.name : entry.name);
        if (!relative) continue;
        if (entry.isDirectory()) {
          queue.push(relative);
          reached = queue.length + directories.size > MAX_DIRECTORIES;
        } else {
          files.add(relative);
          reached = files.size > MAX_FILES;
        }
        if (reached) break;
      }
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error?.code)) throw error;
    }
  }
  return { names: [...files], directories: [...directories], truncated: reached || directories.size > MAX_DIRECTORIES };
}

async function gitInventory(root, scopes, signal) {
  const names = new Set();
  const groups = [];
  if (!scopes?.length) groups.push(["."]);
  else for (let index = 0; index < scopes.length; index += 16) groups.push(scopes.slice(index, index + 16));
  for (const selected of groups) {
    const output = await git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...selected], signal);
    for (const candidate of output.toString("utf8").split("\0")) {
      const relative = indexPath(candidate);
      if (relative) names.add(relative);
    }
    if (names.size > MAX_FILES) break;
  }
  return { names: [...names], directories: [], truncated: names.size > MAX_FILES };
}

async function inventory(root, repository, scopes, signal) {
  if (!pathsEqual(root, await canonicalRoot(root))) throw new Error("index_project_unavailable");
  const result = repository ? await gitInventory(root, scopes, signal) : await walk(root, scopes, signal);
  const candidates = [...new Map(result.names.sort().map((file) => [pathKey(file), file])).values()].slice(0, MAX_FILES);
  const files = [];
  for (let start = 0; start < candidates.length; start += CONCURRENCY) {
    signal?.throwIfAborted();
    const checked = await Promise.all(candidates.slice(start, start + CONCURRENCY).map((relative) => inspectPath(root, relative)));
    files.push(...checked.filter(Boolean));
  }
  return { files, directories: result.directories.slice(0, MAX_DIRECTORIES), truncated: result.truncated };
}

async function branches(root, repository, signal) {
  if (!repository) return [];
  const refs = await git(root, ["for-each-ref", "--count=2000", "--format=%(refname)%00%(objectname)", "refs/heads", "refs/remotes"], signal);
  return refs.toString("utf8").split(/\r?\n/).filter(Boolean).flatMap((record) => {
    const [ref, commit] = record.split("\0");
    if (!/^refs\/(?:heads|remotes)\/[^\x00-\x1f]+$/.test(ref) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) return [];
    return [{ ref, name: ref.replace(/^refs\/(?:heads|remotes)\//, ""), commit }];
  });
}

module.exports = { inventory, findRepository, branches, indexPath, pathKey, canonicalRoot, inspectPath, readIndexText, MAX_FILES, MAX_SOURCE_BYTES };
