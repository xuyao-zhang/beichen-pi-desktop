"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { restoreWorkspaceImages } = require("./apply-patch.cjs");
const { inspectWorkspacePath, pathKey, relativePath } = require("./workspace-paths.cjs");

const MiB = 1024 * 1024;
const MAX_FILE_BYTES = 32 * MiB;
const MAX_SNAPSHOT_BYTES = 256 * MiB;
const MAX_PATHS = 12_000;
const NOFOLLOW = process.platform === "win32" ? 0 : (constants.O_NOFOLLOW || 0);
const OID = /^(?:[a-f\d]{40}|[a-f\d]{64})$/;
const MODES = new Set(["000000", "100644", "100755"]);
const SOURCE_CHANGED = "Source Git working tree changed while preparing the snapshot. Review the current changes and retry.";
const STATUS_OPTIONS = ["status", "--branch", "--porcelain=v2", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=none"];

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function oneLine(stdout) {
  return stdout.replace(/\r?\n$/, "");
}

function snapshotSelection(input) {
  if (input === undefined || input === false) return undefined;
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some((key) => key !== "untrackedPaths")) {
    throw new Error("Invalid Git Worktree snapshot options");
  }
  const listed = input.untrackedPaths ?? [];
  if (!Array.isArray(listed) || listed.length > MAX_PATHS) throw new Error("Invalid untracked file selection");
  return new Set(listed.map((file) => pathKey(relativePath(file))));
}

function parseStatus(status) {
  const tracked = [];
  const untracked = new Map();
  let baseCommit;
  let branch;
  for (const entry of status.split("\0")) {
    if (!entry) continue;
    if (entry.startsWith("# branch.oid ")) baseCommit = entry.slice(13);
    else if (entry.startsWith("# branch.head ")) branch = entry.slice(14);
    else if (entry.startsWith("? ")) {
      const name = relativePath(entry.slice(2));
      const key = pathKey(name);
      if (untracked.has(key)) throw new Error("Git returned ambiguous untracked file paths");
      untracked.set(key, name);
    } else {
      const fields = /^1 ([.MADT]{2}) (N\.\.\.) (\d{6}) (\d{6}) (\d{6}) ([a-f\d]+) ([a-f\d]+) ([\s\S]+)$/.exec(entry);
      if (!fields || ![fields[3], fields[4], fields[5]].every((mode) => MODES.has(mode)) || !OID.test(fields[7])) {
        throw new Error("Worktree snapshots require a resolved index and regular file changes");
      }
      tracked.push({
        path: relativePath(fields[8]),
        staged: fields[1][0] !== ".",
        unstaged: fields[1][1] !== ".",
        intent: fields[1] === ".A" && fields[4] === "000000",
        indexMode: fields[4], workingMode: fields[5], indexOid: fields[7],
      });
    }
  }
  if (!OID.test(baseCommit) || !branch) throw new Error("Worktree snapshots require a committed Git HEAD");
  return { baseCommit, branch, tracked, untracked };
}

async function indexPath(git, root) {
  const result = await git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  return path.resolve(oneLine(result.stdout));
}

async function readGitIndex(index, { readBytes = false } = {}) {
  const info = await fs.lstat(index, { bigint: true }).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1n || pathKey(await fs.realpath(index)) !== pathKey(index)) {
    throw new Error("The source Git index path cannot be verified");
  }
  const handle = await fs.open(index, constants.O_RDONLY | NOFOLLOW);
  try {
    const opened = await handle.stat({ bigint: true });
    if (stamp(opened) !== stamp(info)) throw new Error(SOURCE_CHANGED);
    if (readBytes && opened.size > BigInt(MAX_FILE_BYTES)) throw new Error("The Git index exceeds the backup byte limit");
    const hash = createHash("sha256");
    const chunks = [];
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      hash.update(chunk);
      if (readBytes) chunks.push(chunk);
    }
    if (stamp(await handle.stat({ bigint: true })) !== stamp(opened)) throw new Error(SOURCE_CHANGED);
    return { sha: hash.digest("hex"), ...(readBytes ? { bytes: Buffer.concat(chunks) } : {}) };
  } finally {
    await handle.close();
  }
}

async function probeSource(git, root) {
  const file = await indexPath(git, root);
  const index = (await readGitIndex(file))?.sha ?? null;
  const { stdout } = await git(root, STATUS_OPTIONS);
  if (((await readGitIndex(file))?.sha ?? null) !== index) throw new Error(SOURCE_CHANGED);
  return { index, status: stdout };
}

function modeFor(stat) {
  const mode = Number(stat.mode);
  return process.platform === "win32" ? (mode & 0o200 ? 0o666 : 0o444) : mode & 0o777;
}

function stamp(info) {
  return [info.dev, info.ino, info.size, info.mode, info.nlink, info.mtimeNs, info.ctimeNs].join(":");
}

async function readImage(root, name, remaining) {
  const location = await inspectWorkspacePath(root, name);
  if (!location.info) return null;
  const inspected = await fs.lstat(location.absolute, { bigint: true });
  const handle = await fs.open(location.absolute, constants.O_RDONLY | NOFOLLOW);
  try {
    const initial = await handle.stat({ bigint: true });
    if (!initial.isFile() || initial.nlink !== 1n || !inspected.isFile() ||
        Number(inspected.ino) !== location.info.ino || Number(inspected.dev) !== location.info.dev || stamp(initial) !== stamp(inspected)) {
      throw new Error("Snapshot file is linked or was replaced: " + name);
    }
    const size = Number(initial.size);
    if (size > Math.min(MAX_FILE_BYTES, remaining)) throw new Error("Worktree snapshot byte limit exceeded: " + name);
    const data = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await handle.read(data, offset, size - offset, offset);
      if (!bytesRead) throw new Error(SOURCE_CHANGED);
      offset += bytesRead;
    }
    const disk = await fs.lstat(location.absolute, { bigint: true });
    if (stamp(await handle.stat({ bigint: true })) !== stamp(initial) || stamp(disk) !== stamp(initial)) throw new Error(SOURCE_CHANGED);
    return { data, mode: modeFor(initial), sha: digest(data), witness: stamp(initial) };
  } finally {
    await handle.close();
  }
}

function describe(parsed) {
  return {
    baseCommit: parsed.baseCommit,
    stagedPaths: parsed.tracked.filter((file) => file.staged).map((file) => file.path).sort(),
    unstagedPaths: parsed.tracked.filter((file) => file.unstaged).map((file) => file.path).sort(),
    untrackedPaths: [...parsed.untracked.values()].sort(),
  };
}

async function inspectSnapshot(git, root) {
  const observed = await probeSource(git, root);
  return describe(parseStatus(observed.status));
}

async function captureSnapshot(git, root, selection, baseCommit, targetRef) {
  const source = await probeSource(git, root);
  const parsed = parseStatus(source.status);
  if (parsed.baseCommit !== baseCommit || (targetRef ? "refs/heads/" + parsed.branch !== targetRef : parsed.branch !== "(detached)")) {
    throw new Error(SOURCE_CHANGED);
  }
  for (const item of selection) {
    if (!parsed.untracked.has(item)) throw new Error("Select only currently unignored untracked files in the source repository");
  }
  if (parsed.tracked.length + selection.size > MAX_PATHS) throw new Error("Worktree snapshot file limit exceeded");
  const files = new Map();
  for (const entry of parsed.tracked) {
    const key = pathKey(entry.path);
    if (files.has(key)) throw new Error("Git returned ambiguous tracked file paths");
    files.set(key, { path: entry.path, present: entry.workingMode !== "000000" });
  }
  for (const key of selection) {
    const name = parsed.untracked.get(key);
    if (files.has(key) && files.get(key).path !== name) throw new Error("Git returned a conflicting file alias");
    files.set(key, { path: name, present: true });
  }
  let workingBytes = 0;
  for (const file of files.values()) {
    file.image = file.present ? await readImage(root, file.path, MAX_SNAPSHOT_BYTES - workingBytes) : null;
    if (file.present && !file.image) throw new Error(SOURCE_CHANGED);
    workingBytes += file.image?.data.length ?? 0;
  }
  const advertised = describe(parsed);
  const untrackedPaths = [...selection].map((key) => parsed.untracked.get(key)).sort();
  return {
    source, files: [...files.values()], tracked: parsed.tracked,
    omittedUntrackedPaths: advertised.untrackedPaths.filter((name) => !selection.has(pathKey(name))),
    coverage: {
      ...advertised, untrackedPaths, omittedUntrackedCount: parsed.untracked.size - untrackedPaths.length,
      workingBytes,
    },
  };
}

async function validateSnapshotSource(git, root, plan) {
  const current = await probeSource(git, root);
  if (current.index !== plan.source.index || current.status !== plan.source.status) throw new Error(SOURCE_CHANGED);
  for (const { path: name, image } of plan.files) {
    if (!image) continue;
    const location = await inspectWorkspacePath(root, name);
    if (!location.info || stamp(await fs.lstat(location.absolute, { bigint: true })) !== image.witness) throw new Error(SOURCE_CHANGED);
  }
}

async function applySnapshot(git, cwd, stateDir, plan) {
  const files = [];
  for (const { path: name, image } of plan.files) {
    const before = await readImage(cwd, name, MAX_FILE_BYTES);
    files.push({
      path: name,
      expected: before && { sha: before.sha, mode: before.mode },
      target: image && { data: image.data, mode: image.mode },
    });
  }
  const staged = plan.tracked.filter((entry) => entry.staged);
  const remove = staged.filter((entry) => entry.indexMode === "000000");
  const add = staged.filter((entry) => entry.indexMode !== "000000");
  const indexRecords = [...remove, ...add].map((entry) => entry.indexMode + " " + entry.indexOid + "\t" + entry.path + "\0");
  const intents = plan.tracked.filter((entry) => entry.intent).map((entry) => entry.path + "\0");
  await restoreWorkspaceImages({
    cwd, stateDir, files,
    afterApply: async () => {
      if (indexRecords.length) await git(cwd, ["update-index", "-z", "--index-info"], [], indexRecords.join(""));
      if (intents.length) {
        await git(cwd, ["--literal-pathspecs", "add", "--intent-to-add", "--pathspec-from-file=-", "--pathspec-file-nul"], [], intents.join(""));
      }
    },
  });
  const actual = await inspectSnapshot(git, cwd);
  if (actual.baseCommit !== plan.coverage.baseCommit || ["stagedPaths", "unstagedPaths", "untrackedPaths"].some((field) =>
    JSON.stringify(actual[field]) !== JSON.stringify(plan.coverage[field]))) {
    throw new Error("The new Worktree does not match the captured Git snapshot");
  }
}

module.exports = {
  snapshotSelection, inspectSnapshot, captureSnapshot, validateSnapshotSource, applySnapshot,
  indexPath, readGitIndex, readImage, MAX_FILE_BYTES, MAX_SNAPSHOT_BYTES,
};
