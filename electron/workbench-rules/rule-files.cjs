"use strict";

const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { inspectWorkspacePath, isInside, pathKey, relativePath, statIfPresent } = require("../workspace/workspace-paths.cjs");

const run = promisify(execFile);
const utf8 = new TextDecoder("utf-8", { fatal: true });
const NOFOLLOW = process.platform === "win32" ? 0 : (constants.O_NOFOLLOW || 0);
const PROFILES = new Set([".git", ".codex", ".claude", ".gemini", ".pi", ".agents"]);
const MAX_FILE_BYTES = 24 * 1024;
const MAX_LEVELS = 32;
const MAX_TARGETS = 24;
const MAX_DIRECTORY_ENTRIES = 256;
const MAX_RULE_DIRECTORIES = 48;
const MAX_RULE_FILES = 128;
const MAX_CLAUDE_DEPTH = 6;

const LOCAL_FILES = [
  ["GEMINI.md", "gemini", 0],
  [".claude/CLAUDE.md", "claude", 0],
  ["CLAUDE.md", "claude", 1],
  ["CLAUDE.local.md", "claude", 3],
  ["AGENTS.md", "agents", 0],
  ["AGENTS.override.md", "agents", 1],
  ["GUARDRAILS.md", "guardrails", 0],
];

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function within(root, candidate) {
  return pathKey(root) === pathKey(candidate) || isInside(root, candidate);
}

function hasProfileComponent(value) {
  return value.split(/[\\/]/).some((part) => PROFILES.has(part.toLowerCase()));
}

async function physicalDirectory(input) {
  if (typeof input !== "string" || !path.isAbsolute(input)) throw new Error("A selected project directory is required");
  const normalized = path.resolve(input);
  if (hasProfileComponent(normalized) || within(normalized, os.homedir())) throw new Error("A bounded project directory is required");
  const volume = path.parse(normalized).root;
  const inspected = await inspectWorkspacePath(volume, path.relative(volume, normalized), "directory");
  if (!inspected.info || pathKey(await fs.realpath(normalized)) !== pathKey(normalized)) {
    throw new Error("The selected project directory cannot be verified");
  }
  return normalized;
}

async function gitRoot(cwd) {
  let boundary = cwd;
  for (;;) {
    if (boundary === path.parse(boundary).root || within(boundary, os.homedir())) return cwd;
    const metadata = await statIfPresent(path.join(boundary, ".git"));
    if (metadata) {
      if (metadata.isSymbolicLink() || (!metadata.isDirectory() && !metadata.isFile())) throw new Error("Unsafe project Git metadata");
      break;
    }
    boundary = path.dirname(boundary);
  }
  const binary = await gitExecutable(boundary);
  if (!binary) return cwd;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^git_/i.test(name)));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C",
  });
  try {
    const { stdout } = await run(binary, ["-C", cwd, "rev-parse", "--show-toplevel"], {
      env, timeout: 4_000, windowsHide: true, maxBuffer: 16 * 1024,
    });
    const verified = await physicalDirectory(stdout.replace(/\r?\n$/, ""));
    if (pathKey(verified) !== pathKey(boundary)) throw new Error("Git returned a different checkout boundary");
    return verified;
  } catch (error) {
    if (error.code === "ENOENT" || (error.code === 128 && /not a git repository/i.test(error.stderr || ""))) return cwd;
    throw new Error("The selected Git repository boundary cannot be verified", { cause: error });
  }
}

async function gitExecutable(root) {
  const executable = process.platform === "win32" ? "git.exe" : "git";
  for (const folder of (process.env.PATH || "").split(path.delimiter).slice(0, 256)) {
    const location = folder.replace(/^"|"$/g, "");
    if (!path.isAbsolute(location) || within(root, location) || hasProfileComponent(location)) continue;
    try {
      const file = await fs.realpath(path.join(location, executable));
      if (!within(root, file) && !hasProfileComponent(file) && (await fs.stat(file)).isFile()) return file;
    } catch {
      // Check the next absolute installation path without searching the checkout.
    }
  }
  return undefined;
}

function normalPath(input) {
  const portable = relativePath(input);
  if (hasProfileComponent(portable)) throw new Error("The rule target is outside the project rule scope");
  return portable;
}

function isRuleFile(file) {
  return /\.(?:md|markdown)$/i.test(file);
}

function safeImport(from, input) {
  if (typeof input !== "string" || input.includes(":") || /^[\\/]/.test(input) || !isRuleFile(input)) return undefined;
  const portable = input.replaceAll("\\", "/");
  if (portable.split("/").some((part) => part !== "." && part !== ".." && !isSafeSegment(part))) return undefined;
  const file = path.posix.join(path.posix.dirname(from), portable);
  // The standard discovery paths are allowlisted separately. Includes never enter vendor-state directories.
  try { return normalPath(file); } catch { return undefined; }
}

function isSafeSegment(value) {
  try { return relativePath(value) === value && !hasProfileComponent(value); } catch { return false; }
}

async function workspaceScope({ cwd: requestedCwd, projectRoot, targetPaths = [], tolerateUnsafeTargets = false }) {
  if (!Array.isArray(targetPaths) || targetPaths.length > MAX_TARGETS) throw new Error("Too many project rule targets");
  const cwd = await physicalDirectory(requestedCwd);
  const root = projectRoot === undefined ? await gitRoot(cwd) : await physicalDirectory(projectRoot);
  if (!within(root, cwd)) throw new Error("The selected directory is outside its project");
  const targets = [];
  const issues = [];
  const seen = new Set();
  for (const value of targetPaths) {
    let portable;
    try {
      portable = normalPath(value);
      const { info } = await inspectWorkspacePath(root, portable, "any");
      const key = pathKey(portable);
      if (!seen.has(key)) targets.push({ path: portable, directory: info?.isDirectory() ? portable : dirname(portable) });
      seen.add(key);
    } catch (error) {
      if (!tolerateUnsafeTargets) throw error;
      issues.push({ ...(portable ? { file: portable } : {}), reason: "unsafe-target" });
    }
  }
  targets.sort((a, b) => compareText(a.path, b.path));
  const selected = path.relative(root, cwd).split(path.sep).join("/");
  if (selected) normalPath(selected);
  return { root, cwd, selected, targets, issues };
}

const at = (directory, name) => directory ? `${directory}/${name}` : name;
const dirname = (file) => path.posix.dirname(file) === "." ? "" : path.posix.dirname(file);
const depthOf = (directory) => directory ? directory.split("/").length : 0;

function isBelow(directory, subpath) {
  const ancestor = pathKey(directory);
  const candidate = pathKey(subpath);
  return !directory || candidate === ancestor || candidate.startsWith(`${ancestor}/`);
}

function scopeDirectories(scope) {
  const result = new Map();
  for (const directory of [scope.selected, ...scope.targets.map((item) => item.directory)]) {
    if (depthOf(directory) >= MAX_LEVELS) throw new Error("The project rule directory depth exceeds its limit");
    let atDirectory = directory;
    while (!result.has(pathKey(atDirectory))) {
      result.set(pathKey(atDirectory), atDirectory);
      if (!atDirectory) break;
      atDirectory = dirname(atDirectory);
    }
  }
  if (result.size > MAX_LEVELS) throw new Error("The selected targets span too many project rule directories");
  return [...result.values()].sort((a, b) => depthOf(b) - depthOf(a) || compareText(a, b));
}

async function childRuleFiles(root, start, issues, scan, depth = 0) {
  if (scan.directories >= MAX_RULE_DIRECTORIES || depth > MAX_CLAUDE_DEPTH) {
    issues.push({ file: start, reason: "directory-limit" });
    return [];
  }
  let directory;
  try {
    directory = await inspectWorkspacePath(root, start, "directory");
    if (!directory.info) return [];
    scan.directories++;
  } catch {
    issues.push({ file: start, reason: "unsafe-directory" });
    return [];
  }

  const entries = [];
  try {
    for await (const entry of await fs.opendir(directory.absolute)) {
      if (entries.length >= MAX_DIRECTORY_ENTRIES) {
        issues.push({ file: start, reason: "directory-limit" });
        return [];
      }
      entries.push(entry);
    }
    const checked = await inspectWorkspacePath(root, start, "directory");
    if (!checked.info || !sameIdentity(directory.info, checked.info)) throw new Error("Directory changed");
  } catch {
    issues.push({ file: start, reason: "unsafe-directory" });
    return [];
  }

  const result = [];
  for (const entry of entries.sort((a, b) => compareText(a.name, b.name))) {
    const relative = at(start, entry.name);
    if (!isSafeSegment(entry.name) || entry.isSymbolicLink()) {
      issues.push({ file: relative, reason: "unsafe-path" });
    } else if (entry.isDirectory()) {
      result.push(...await childRuleFiles(root, relative, issues, scan, depth + 1));
    } else if (entry.isFile() && isRuleFile(entry.name)) {
      result.push(relative);
    }
  }
  return result;
}

async function projectCandidates(scope, issues) {
  const result = [];
  const scan = { directories: 0 };
  let ruleFiles = 0;
  for (const directory of scopeDirectories(scope)) {
    const selected = isBelow(directory, scope.selected);
    const targets = scope.targets.filter((item) => isBelow(directory, item.directory)).map((item) => item.path);
    for (const [file, standard, order] of LOCAL_FILES) {
      result.push({ file: at(directory, file), directory, standard, order, selected, targets });
    }
    const clauses = await childRuleFiles(scope.root, at(directory, ".claude/rules"), issues, scan);
    if (clauses.length + ruleFiles > MAX_RULE_FILES) {
      issues.push({ file: at(directory, ".claude/rules"), reason: "rule-limit" });
      continue;
    }
    ruleFiles += clauses.length;
    for (const file of clauses) result.push({ file, directory, standard: "claude", order: 2, selected, targets, pathRule: true });
  }
  return result;
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.birthtimeMs === right.birthtimeMs;
}

function sameImage(left, right) {
  return sameIdentity(left, right) && left.size === right.size && left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs && left.nlink === right.nlink;
}

async function readRule(root, file, budget) {
  let handle;
  try {
    const candidate = await inspectWorkspacePath(root, file);
    if (!candidate.info) return { state: "missing" };
    if (candidate.info.nlink !== 1) return { state: "refused", reason: "unsafe-path" };
    if (candidate.info.size > MAX_FILE_BYTES) return { state: "refused", reason: "file-limit" };
    if (budget.read < candidate.info.size) return { state: "refused", reason: "read-limit" };
    budget.read -= candidate.info.size;
    handle = await fs.open(candidate.absolute, constants.O_RDONLY | NOFOLLOW);
    const opened = await handle.stat();
    const verified = await inspectWorkspacePath(root, file);
    if (!opened.isFile() || !sameImage(candidate.info, opened) || !verified.info || !sameImage(opened, verified.info)) {
      return { state: "refused", reason: "changed" };
    }
    const bytes = Buffer.alloc(opened.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const finalPath = await inspectWorkspacePath(root, file);
    if (length !== opened.size || !sameImage(opened, await handle.stat()) || !finalPath.info || !sameImage(opened, finalPath.info)) {
      return { state: "refused", reason: "changed" };
    }
    const image = bytes.subarray(0, length);
    let text;
    try { text = utf8.decode(image); } catch { return { state: "refused", reason: "encoding" }; }
    if (text.includes("\0")) return { state: "refused", reason: "encoding" };
    return { state: text.trim() ? "available" : "empty", text, bytes: length, sha256: hash(image) };
  } catch {
    return { state: "refused", reason: "unsafe-path" };
  } finally {
    await handle?.close();
  }
}

module.exports = {
  MAX_FILE_BYTES, at, compareText, depthOf, hash, isBelow, projectCandidates, readRule, safeImport, workspaceScope,
};
