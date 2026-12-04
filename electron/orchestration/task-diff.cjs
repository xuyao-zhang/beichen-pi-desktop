"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { runHardenedGit } = require("../workspace/hardened-git.cjs");
const { isInside } = require("../workspace/workspace-paths.cjs");

const MAX_FILES = 100;
const MAX_DIFF_CHARS = 64 * 1024;
const MAX_UNTRACKED_BYTES = 128 * 1024;

function truncateDiff(text) {
  if (typeof text !== "string") return "";
  if (text.length <= MAX_DIFF_CHARS) return text;
  return text.slice(0, MAX_DIFF_CHARS) + "\n... [diff truncated]\n";
}

function parseNumstat(output) {
  const stats = new Map();
  if (!output) return stats;
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const added = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
    const removed = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
    const filePath = parts.slice(2).join("\t");
    stats.set(filePath, { added, removed });
  }
  return stats;
}

function parseNameStatus(output) {
  const statuses = new Map();
  if (!output) return statuses;
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 2) continue;
    const code = parts[0][0];
    const filePath = parts.length >= 3 ? parts[2] : parts[1];
    const status = code === "A" ? "added"
      : code === "D" ? "deleted"
        : code === "R" ? "renamed"
          : "modified";
    statuses.set(filePath, status);
  }
  return statuses;
}

function splitUnifiedDiffByFile(rawDiff) {
  const byFile = new Map();
  if (!rawDiff) return byFile;
  const sections = rawDiff.split(/^diff --git /m);
  for (const section of sections) {
    if (!section.trim()) continue;
    const full = "diff --git " + section;
    const firstLine = section.slice(0, section.indexOf("\n") === -1 ? section.length : section.indexOf("\n"));
    const match = /^a\/(.+?)\s+b\/(.+?)\s*$/.exec(firstLine);
    const key = match ? match[2] : firstLine.trim();
    if (key) byFile.set(key, truncateDiff(full));
  }
  return byFile;
}

async function readUntrackedFileDiff(cwd, relPath) {
  const realRoot = await fs.realpath(cwd).catch(() => undefined);
  if (!realRoot) return null;
  const target = path.resolve(realRoot, relPath);
  const stat = await fs.lstat(target).catch(() => undefined);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return null;
  const realTarget = await fs.realpath(target).catch(() => undefined);
  if (!realTarget || !isInside(realRoot, realTarget)) return null;
  if (stat.size > MAX_UNTRACKED_BYTES) {
    return {
      path: relPath,
      status: "added",
      added: 0,
      removed: 0,
      diff: `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +0,0 @@\n[File larger than ${Math.round(MAX_UNTRACKED_BYTES / 1024)} KB omitted]`,
    };
  }
  const buffer = await fs.readFile(realTarget);
  if (buffer.includes(0)) {
    return {
      path: relPath,
      status: "added",
      added: 0,
      removed: 0,
      diff: `--- /dev/null\n+++ b/${relPath}\nBinary file (${buffer.length} bytes)`,
    };
  }
  const content = buffer.toString("utf8");
  const lines = content === "" ? [] : content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const body = lines.map((line) => `+${line}`).join("\n");
  const diff = `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n${body}`;
  return {
    path: relPath,
    status: "added",
    added: lines.length,
    removed: 0,
    diff: truncateDiff(diff),
  };
}

/**
 * Reads a Mission task's real worktree Git diff strictly through hardened-git.cjs
 * (registered --git-dir / --work-tree bindings, hooks/fsmonitor disabled, scrubbed env).
 */
async function readMissionTaskDiff({ cwd, seedCommit, resultCommit } = {}) {
  if (typeof cwd !== "string" || !path.isAbsolute(cwd)) {
    return { files: [] };
  }
  const oidRe = /^(?:[a-f\d]{40}|[a-f\d]{64})$/i;
  const hasRecordedRange = oidRe.test(seedCommit || "") && oidRe.test(resultCommit || "");

  if (hasRecordedRange) {
    const [numstatRes, statusRes, diffRes] = await Promise.all([
      runHardenedGit(cwd, ["diff", "--numstat", `${seedCommit}..${resultCommit}`], { accept: [0, 1] }),
      runHardenedGit(cwd, ["diff", "--name-status", `${seedCommit}..${resultCommit}`], { accept: [0, 1] }),
      runHardenedGit(cwd, ["diff", "--no-color", "--unified=3", `${seedCommit}..${resultCommit}`], { accept: [0, 1] }),
    ]);
    const stats = parseNumstat(numstatRes.stdout);
    const statuses = parseNameStatus(statusRes.stdout);
    const diffs = splitUnifiedDiffByFile(diffRes.stdout);
    const allPaths = [...new Set([...statuses.keys(), ...stats.keys(), ...diffs.keys()])].slice(0, MAX_FILES);
    return {
      files: allPaths.map((filePath) => ({
        path: filePath,
        status: statuses.get(filePath) ?? "modified",
        added: stats.get(filePath)?.added ?? 0,
        removed: stats.get(filePath)?.removed ?? 0,
        diff: diffs.get(filePath) ?? "",
      })),
    };
  }

  // Working tree diff against HEAD + untracked files.
  const [numstatRes, statusRes, diffRes, porcelainRes] = await Promise.all([
    runHardenedGit(cwd, ["diff", "--numstat", "HEAD"], { accept: [0, 1, 128] }),
    runHardenedGit(cwd, ["diff", "--name-status", "HEAD"], { accept: [0, 1, 128] }),
    runHardenedGit(cwd, ["diff", "--no-color", "--unified=3", "HEAD"], { accept: [0, 1, 128] }),
    runHardenedGit(cwd, ["status", "--porcelain=v1", "-uall"], { accept: [0, 1, 128] }),
  ]);

  const files = [];
  const seen = new Set();
  const stats = parseNumstat(numstatRes.stdout);
  const statuses = parseNameStatus(statusRes.stdout);
  const diffs = splitUnifiedDiffByFile(diffRes.stdout);

  for (const filePath of [...new Set([...statuses.keys(), ...stats.keys(), ...diffs.keys()])]) {
    if (files.length >= MAX_FILES) break;
    seen.add(filePath);
    files.push({
      path: filePath,
      status: statuses.get(filePath) ?? "modified",
      added: stats.get(filePath)?.added ?? 0,
      removed: stats.get(filePath)?.removed ?? 0,
      diff: diffs.get(filePath) ?? "",
    });
  }

  for (const line of (porcelainRes.stdout || "").split(/\r?\n/)) {
    if (files.length >= MAX_FILES) break;
    if (!line.startsWith("?? ")) continue;
    const relPath = line.slice(3).trim();
    if (!relPath || seen.has(relPath)) continue;
    seen.add(relPath);
    const entry = await readUntrackedFileDiff(cwd, relPath).catch(() => null);
    if (entry) files.push(entry);
  }

  return { files };
}

module.exports = {
  readMissionTaskDiff,
  parseNumstat,
  parseNameStatus,
  splitUnifiedDiffByFile,
};
