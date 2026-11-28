"use strict";

// .worktreeinclude: gitignored files a new managed Worktree should start with,
// such as .env. The file at the source checkout's root uses .gitignore syntax.
// A file is copied only when it is untracked, matched by .worktreeinclude AND
// ignored by Git's own rules, so tracked files are never duplicated. Links are
// never followed or copied, nothing outside either root is touched, and an
// existing destination is never overwritten. What was copied is recorded with
// its SHA-256 so the Worktree still counts as clean while the copies are
// unchanged (see worktree-service.cjs).

const { createHash } = require("node:crypto");
const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { inspectWorkspacePath, pathKey, relativePath, statIfPresent } = require("./workspace-paths.cjs");

const INCLUDE_FILE = ".worktreeinclude";
const INCLUDE_LIMIT = 64 * 1024;
const FILE_LIMIT = 16 * 1024 * 1024;
const TOTAL_LIMIT = 64 * 1024 * 1024;
const COUNT_LIMIT = 500;
// Git configuration in the user's repository must not run programs on the host while listing files.
const SAFE_GIT = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false"];

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

function nulList(stdout) {
  return String(stdout).split("\0").filter(Boolean);
}

/** The files .worktreeinclude selects in `source`, or an empty list when there is no include file. */
async function planWorktreeIncludes(git, source) {
  const includeFile = path.join(source, INCLUDE_FILE);
  const info = await statIfPresent(includeFile);
  if (!info) return { files: [], skipped: [] };
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > INCLUDE_LIMIT) {
    return { files: [], skipped: [{ path: INCLUDE_FILE, reason: "include-file-invalid" }] };
  }
  // Untracked files that match .worktreeinclude ...
  const matched = nulList((await git(source, [...SAFE_GIT, "ls-files", "--others", "--ignored", "-z", `--exclude-from=${includeFile}`])).stdout);
  if (!matched.length) return { files: [], skipped: [] };
  // ... that Git's own rules ignore as well.
  const ignored = new Set(nulList((await git(source, [...SAFE_GIT, "check-ignore", "-z", "--stdin"], [1], matched.join("\0") + "\0")).stdout)
    .map((entry) => entry.replaceAll("\\", "/")));
  const files = [];
  const skipped = [];
  for (const entry of matched.map((value) => value.replaceAll("\\", "/"))) {
    if (!ignored.has(entry)) skipped.push({ path: entry, reason: "not-ignored" });
    else if (files.length >= COUNT_LIMIT) skipped.push({ path: entry, reason: "limit" });
    else files.push(entry);
  }
  return { files, skipped };
}

async function readRegularFile(root, relative) {
  const checked = await inspectWorkspacePath(root, relative, "file");
  if (!checked.info) return undefined;
  if (!checked.info.isFile()) throw new Error("not-a-file");
  const handle = await fs.open(checked.absolute, constants.O_RDONLY);
  try {
    const stat = await handle.stat();
    if (stat.ino !== checked.info.ino || stat.size > FILE_LIMIT) throw new Error(stat.size > FILE_LIMIT ? "too-large" : "changed");
    return { data: await handle.readFile(), info: checked.info };
  } finally { await handle.close(); }
}

/** Copies the planned files from `source` into the new Worktree `target`. */
async function copyWorktreeIncludes(git, source, target) {
  const plan = await planWorktreeIncludes(git, source);
  const copied = [];
  const skipped = [...plan.skipped];
  let total = 0;
  for (const entry of plan.files) {
    let relative;
    try { relative = relativePath(entry); } catch { skipped.push({ path: entry, reason: "unsafe-path" }); continue; }
    let file;
    try {
      // inspectWorkspacePath refuses links, junctions and aliases in every component.
      file = await readRegularFile(source, relative);
    } catch (error) {
      skipped.push({ path: relative, reason: ["too-large", "changed", "not-a-file"].includes(error.message) ? error.message : "link-or-unsafe" });
      continue;
    }
    if (!file) { skipped.push({ path: relative, reason: "missing" }); continue; }
    if (total + file.data.length > TOTAL_LIMIT) { skipped.push({ path: relative, reason: "limit" }); continue; }
    let destination;
    try { destination = await inspectWorkspacePath(target, relative, "file"); }
    catch { skipped.push({ path: relative, reason: "unsafe-destination" }); continue; }
    if (destination.info) { skipped.push({ path: relative, reason: "exists" }); continue; }
    let parent = target;
    for (const segment of relative.split("/").slice(0, -1)) {
      parent = path.join(parent, segment);
      try { await fs.mkdir(parent); } catch (error) { if (error.code !== "EEXIST") throw error; }
      const info = await fs.lstat(parent);
      if (!info.isDirectory() || info.isSymbolicLink() || pathKey(await fs.realpath(parent)) !== pathKey(parent)) {
        throw new Error("Unsafe Worktree directory while copying .worktreeinclude files");
      }
    }
    try {
      // "wx" never replaces a file that appeared in the meantime.
      await fs.writeFile(destination.absolute, file.data, { flag: "wx", mode: file.info.mode & 0o777 });
    } catch (error) {
      if (error.code === "EEXIST") { skipped.push({ path: relative, reason: "exists" }); continue; }
      throw error;
    }
    total += file.data.length;
    copied.push({ path: relative, sha256: sha256(file.data), bytes: file.data.length });
  }
  return { copied, skipped };
}

/**
 * Whether an ignored status entry ("! path" or "! dir/") consists only of unchanged .worktreeinclude copies.
 * `includes` maps a lower-cased relative path to its recorded SHA-256.
 */
async function onlyUnchangedIncludes(root, entry, includes) {
  if (!includes.size) return false;
  const files = [];
  if (entry.endsWith("/")) {
    const pending = [entry.slice(0, -1)];
    while (pending.length) {
      const relative = pending.shift();
      let checked;
      try { checked = await inspectWorkspacePath(root, relative, "directory"); } catch { return false; }
      if (!checked.info) return false;
      for (const child of await fs.readdir(checked.absolute, { withFileTypes: true })) {
        const next = `${relative}/${child.name}`;
        if (child.isDirectory()) pending.push(next);
        else if (child.isFile()) files.push(next);
        else return false;
        if (files.length + pending.length > COUNT_LIMIT) return false;
      }
    }
  } else files.push(entry);
  for (const relative of files) {
    const expected = includes.get(relative.toLowerCase());
    if (!expected) return false;
    try {
      const file = await readRegularFile(root, relative);
      if (!file || sha256(file.data) !== expected) return false;
    } catch { return false; }
  }
  return files.length > 0;
}

module.exports = { planWorktreeIncludes, copyWorktreeIncludes, onlyUnchangedIncludes, WORKTREE_INCLUDE_FILE: INCLUDE_FILE };
