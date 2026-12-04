"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { setTimeout: delay } = require("node:timers/promises");
const path = require("node:path");
const { applyHunksWithMeta, parsePatchWithMeta } = require("./patch-format.cjs");
const { unifiedDiff } = require("./unified-diff.cjs");
const { inspectWorkspacePath, isInside, pathKey, realDirectory, relativePath, statIfPresent } = require("./workspace-paths.cjs");

const EMPTY = Buffer.alloc(0);
const NOFOLLOW = process.platform === "win32" ? 0 : (constants.O_NOFOLLOW || 0);
const PENDING = "pending";
const SHARING_ERRORS = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_RETRY_MILLISECONDS = [10, 25, 50];

function digest(data) {
  return createHash("sha256").update(data).digest("hex");
}

function descriptor(image) {
  return image ? { sha: image.sha, mode: image.mode } : null;
}

function matches(image, expected) {
  return expected === null ? !image : image?.sha === expected.sha && image.mode === expected.mode;
}

function fileMode(mode) {
  if (process.platform === "win32") return mode & 0o200 ? 0o666 : 0o444;
  return mode & 0o777;
}

async function flushDirectory(directory) {
  if (process.platform === "win32") return;
  const handle = await fs.open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function writeDurable(file, data, mode = 0o600) {
  const handle = await fs.open(file, "wx", mode | 0o200);
  try {
    await handle.writeFile(data);
    await handle.chmod(mode);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readImage(root, relative) {
  const target = await inspectWorkspacePath(root, relative);
  if (!target.info) return undefined;
  const handle = await fs.open(target.absolute, constants.O_RDONLY | NOFOLLOW);
  try {
    const initial = await handle.stat();
    if (!initial.isFile() || initial.dev !== target.info.dev || initial.ino !== target.info.ino) {
      throw new Error(`Workspace file was replaced: ${relative}`);
    }
    const data = await handle.readFile();
    const current = await handle.stat();
    if (current.size !== data.length || current.mtimeMs !== initial.mtimeMs || current.ctimeMs !== initial.ctimeMs) {
      throw new Error(`Workspace file changed while reading: ${relative}`);
    }
    return { data, sha: digest(data), mode: fileMode(initial.mode) };
  } finally {
    await handle.close();
  }
}

async function prevalidate(root, operations, patchMeta = {}) {
  const files = new Map();
  const changes = [];
  const fuzzyTags = new Set();
  const fuzzyMatches = [];
  if (patchMeta.strippedFence) fuzzyTags.add("fuzzy-fence");

  async function get(file) {
    const relative = relativePath(file);
    const key = pathKey(relative);
    const prior = files.get(key);
    if (prior) {
      if (prior.relative !== relative) throw new Error(`Conflicting file aliases: ${prior.relative} and ${file}`);
      return prior;
    }
    const target = await inspectWorkspacePath(root, relative);
    const before = await readImage(root, relative);
    const entry = { relative, before, after: before, missingDirectories: target.missingDirectories };
    files.set(key, entry);
    return entry;
  }

  for (const operation of operations) {
    const file = await get(operation.file);
    if (operation.action === "add") {
      if (file.after) throw new Error(`Cannot add an existing file: ${file.relative}`);
      const data = operation.data;
      file.after = { data, sha: digest(data), mode: fileMode(0o666 & ~process.umask()) };
    } else {
      if (!file.after) throw new Error(`File does not exist: ${file.relative}`);
      if (operation.action === "delete") {
        file.after = undefined;
      } else {
        const applied = applyHunksWithMeta(file.after.data, operation.hunks, file.relative, patchMeta);
        for (const tag of applied.fuzzyTags) fuzzyTags.add(tag);
        if (applied.matchMode !== "exact") {
          fuzzyMatches.push({ path: file.relative, matchMode: applied.matchMode, fuzzyTags: applied.fuzzyTags });
        }
        const next = { data: applied.data, sha: digest(applied.data), mode: file.after.mode };
        if (operation.action === "move") {
          const destination = await get(operation.destination);
          if (destination.after) throw new Error(`Move destination already exists: ${destination.relative}`);
          destination.after = next;
          file.after = undefined;
          changes.push({ action: "move", from: file.relative, path: destination.relative });
          continue;
        }
        file.after = next;
      }
    }
    changes.push({ action: operation.action, path: file.relative });
  }

  const plan = finalizePlan(files, changes);
  const tags = [...fuzzyTags];
  const matchMode = tags.find((t) => t === "fuzzy-indent")
    || tags.find((t) => t === "fuzzy-ws")
    || tags.find((t) => t === "fuzzy-eol")
    || tags.find((t) => t === "fuzzy-fence")
    || tags.find((t) => t === "hashline")
    || "exact";
  return { ...plan, matchMode, fuzzyTags: tags, fuzzyMatches };
}

function finalizePlan(files, changes) {
  for (const { relative } of files.values()) {
    const parts = relative.split("/");
    for (let i = 1; i < parts.length; i++) {
      if (files.has(pathKey(parts.slice(0, i).join("/")))) {
        throw new Error(`A patch file is also a parent of ${relative}`);
      }
    }
  }
  const effective = [...files.values()].filter(({ before, after }) => !matches(after, descriptor(before)));
  const directories = new Map();
  for (const file of effective) {
    if (file.after) {
      for (const directory of file.missingDirectories) directories.set(pathKey(directory), directory);
    }
  }
  return { files: effective, directories: [...directories.values()].sort((a, b) => a.split("/").length - b.split("/").length), changes };
}

function transactionName(parent, name) {
  const result = path.join(parent, name);
  if (!isInside(parent, result) || path.dirname(result) !== parent) throw new Error("Invalid transaction file location");
  return result;
}

async function stateDirectory(parent, name) {
  const result = transactionName(parent, name);
  try {
    await fs.mkdir(result, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const info = await fs.lstat(result);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid patch state directory");
  return result;
}

async function withWorkspaceLock(cwd, stateDir, run) {
  if (typeof cwd !== "string" || !cwd || typeof stateDir !== "string" || !stateDir) {
    throw new Error("The workspace and app-owned state directory are required");
  }
  const root = await realDirectory(cwd);
  const storage = path.resolve(stateDir);
  if (pathKey(root) === pathKey(storage) || isInside(root, storage)) throw new Error("Patch state must be outside the workspace");
  await fs.mkdir(storage, { recursive: true, mode: 0o700 });
  const realStorage = await realDirectory(storage);
  if (pathKey(root) === pathKey(realStorage) || isInside(root, realStorage)) throw new Error("Patch state must be outside the workspace");
  const transactions = await stateDirectory(realStorage, "patch-transactions");
  const workspaceState = await stateDirectory(transactions, digest(pathKey(root)));
  const lockPath = transactionName(workspaceState, "workspace.sqlite");
  const existing = await statIfPresent(lockPath);
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) throw new Error("Invalid patch lock file");

  // An OS-backed SQLite write lease is released by the kernel if the process dies.
  const lock = new DatabaseSync(lockPath);
  let acquired = false;
  try {
    try {
      lock.exec("BEGIN IMMEDIATE");
      acquired = true;
    } catch (error) {
      if (error.errcode !== 5) throw error;
      throw new Error("Another process is applying or recovering this workspace patch", { cause: error });
    }
    return await run(root, workspaceState);
  } finally {
    try {
      if (acquired) lock.exec("ROLLBACK");
    } finally {
      lock.close();
    }
  }
}

async function installJournal(root, state, plan) {
  const stage = await fs.mkdtemp(path.join(state, "preparing-"));
  const pending = transactionName(state, PENDING);
  const manifest = {
    version: 1,
    root,
    id: randomUUID(),
    directories: plan.directories,
    files: plan.files.map(({ relative, before, after }) => ({ relative, before: descriptor(before), after: descriptor(after) })),
  };
  try {
    for (const [index, file] of plan.files.entries()) {
      if (file.before) await writeDurable(transactionName(stage, `before-${index}`), file.before.data);
    }
    await writeDurable(transactionName(stage, "journal.json"), Buffer.from(JSON.stringify(manifest)));
    await flushDirectory(stage);
    await fs.rename(stage, pending);
    await flushDirectory(state);
  } catch (error) {
    await fs.rm(stage, { recursive: true, force: true });
    throw error;
  }
  return { pending, manifest };
}

function validDescriptor(value) {
  return value === null || (value && /^[a-f0-9]{64}$/.test(value.sha) &&
    Number.isInteger(value.mode) && value.mode >= 0 && value.mode <= 0o777);
}

async function readJournal(root, pending) {
  const journal = transactionName(pending, "journal.json");
  const info = await fs.lstat(journal);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error("Invalid patch journal");
  const data = JSON.parse(await fs.readFile(journal, "utf8"));
  if (data?.version !== 1 || data.root !== root || !/^[a-f0-9-]{36}$/.test(data.id) ||
    !Array.isArray(data.files) || !Array.isArray(data.directories)) throw new Error("Invalid patch journal");
  for (const file of data.files) {
    if (!file || file.relative !== relativePath(file.relative) || !validDescriptor(file.before) || !validDescriptor(file.after)) {
      throw new Error("Invalid patch journal entry");
    }
  }
  for (const directory of data.directories) {
    if (directory !== relativePath(directory)) throw new Error("Invalid patch journal directory");
  }
  return data;
}

function temporaryPath(relative, manifest, index) {
  const parent = path.posix.dirname(relative);
  return path.posix.join(parent, `.beichen-patch-${manifest.id}-${index}.tmp`);
}

async function mark(pending, name, payload = EMPTY) {
  const marker = transactionName(pending, name);
  if (payload.length) {
    const staged = transactionName(pending, `${name}.next`);
    await writeDurable(staged, payload);
    await fs.rename(staged, marker);
  } else {
    await writeDurable(marker, payload);
  }
  await flushDirectory(pending);
}

function temporaryDirectory(relative, manifest, index) {
  return path.posix.join(path.posix.dirname(relative), `.beichen-directory-${manifest.id}-${index}`);
}

async function directoryIdentity(absolute) {
  const info = await fs.lstat(absolute, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink() || !info.ino) {
    throw new Error(`Cannot establish directory ownership: ${path.basename(absolute)}`);
  }
  return `${info.dev}:${info.ino}`;
}

async function installDirectory(root, pending, manifest, relative, index) {
  const destination = await inspectWorkspacePath(root, relative, "directory");
  if (destination.info) return;

  // Windows rename refuses to replace an existing directory. The staging
  // directory stays on the same volume, and its identity survives the move.
  const windows = process.platform === "win32";
  const stage = windows
    ? await inspectWorkspacePath(root, temporaryDirectory(relative, manifest, index), "directory")
    : destination;
  await fs.mkdir(stage.absolute);
  await mark(pending, `directory-${index}.json`, Buffer.from(JSON.stringify(await directoryIdentity(stage.absolute))));
  if (windows) {
    try {
      await fs.rename(stage.absolute, destination.absolute);
    } catch (error) {
      const existing = await inspectWorkspacePath(root, relative, "directory");
      if (!existing.info) throw error;
      // Another writer owns this destination. Use it without acquiring
      // ownership, and remove only the unused staging directory.
      await fs.rmdir(stage.absolute);
    }
  }
  await flushDirectory(path.dirname(destination.absolute));
}

async function rollbackDirectory(root, pending, manifest, index) {
  const relative = manifest.directories[index];
  const markPath = transactionName(pending, `directory-${index}.json`);
  const marker = await statIfPresent(markPath);
  if (marker && (!marker.isFile() || marker.isSymbolicLink())) throw new Error("Invalid directory ownership journal");
  const owner = marker ? JSON.parse(await fs.readFile(markPath, "utf8")) : null;
  if (owner !== null && (typeof owner !== "string" || !/^\d+:\d+$/.test(owner))) {
    throw new Error("Invalid directory ownership journal");
  }
  const paths = [];
  if (owner !== null) paths.push({ relative, owner });
  if (process.platform === "win32") paths.push({ relative: temporaryDirectory(relative, manifest, index), owner });
  for (const item of paths) {
    try {
      const directory = await inspectWorkspacePath(root, item.relative, "directory");
      if (!directory.info || (item.owner !== null && await directoryIdentity(directory.absolute) !== item.owner)) continue;
      await fs.rmdir(directory.absolute);
      await flushDirectory(path.dirname(directory.absolute));
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTEMPTY") throw error;
    }
  }
}

async function removeTemporary(root, relative) {
  const target = await inspectWorkspacePath(root, relative);
  if (!target.info) return;
  try {
    await fs.unlink(target.absolute);
  } catch (error) {
    if (process.platform !== "win32" || error.code !== "EPERM") throw error;
    await fs.chmod(target.absolute, 0o600);
    await fs.unlink(target.absolute);
  }
}

async function renameWithRetry(root, relative, expected, source, destination) {
  for (let attempt = 0; ; attempt++) {
    if (!matches(await readImage(root, relative), expected)) throw new Error(`Workspace file changed: ${relative}`);
    try {
      await fs.rename(source, destination);
      return;
    } catch (error) {
      const wait = RENAME_RETRY_MILLISECONDS[attempt];
      if (process.platform !== "win32" || !SHARING_ERRORS.has(error.code) || wait === undefined) throw error;
      await delay(wait);
    }
  }
}

async function replaceImage(root, relative, image, expected, temporary) {
  const file = await inspectWorkspacePath(root, relative);
  const current = await readImage(root, relative);
  if (!matches(current, expected)) throw new Error(`Workspace file changed: ${relative}`);
  if (image && current?.sha === image.sha) {
    const handle = await fs.open(file.absolute, constants.O_RDONLY | NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (stat.dev !== file.info.dev || stat.ino !== file.info.ino || fileMode(stat.mode) !== current.mode || digest(await handle.readFile()) !== current.sha) {
        throw new Error(`Workspace file changed: ${relative}`);
      }
      await handle.chmod(image.mode);
    } finally {
      await handle.close();
    }
    await flushDirectory(path.dirname(file.absolute));
    return;
  }
  if (!image) {
    if (file.info) await fs.unlink(file.absolute);
  } else {
    const stage = await inspectWorkspacePath(root, temporary);
    if (stage.info || stage.missingDirectories.length) throw new Error(`Cannot stage patch file: ${relative}`);
    try {
      await writeDurable(stage.absolute, image.data, image.mode);
      await renameWithRetry(root, relative, expected, stage.absolute, file.absolute);
    } catch (error) {
      if (error.code !== "EEXIST") await removeTemporary(root, temporary);
      throw error;
    }
  }
  await flushDirectory(path.dirname(file.absolute));
}

async function recover(root, state) {
  // Under the lease, a preparation directory can only be left by an
  // interrupted attempt that had not published any workspace mutations.
  for (const info of await fs.readdir(state, { withFileTypes: true })) {
    if (info.isDirectory() && !info.isSymbolicLink() && /^preparing-[a-zA-Z0-9]{6}$/.test(info.name)) {
      await fs.rm(transactionName(state, info.name), { recursive: true, force: true });
    }
  }
  const pending = transactionName(state, PENDING);
  const existing = await statIfPresent(pending);
  if (!existing) return false;
  if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error("Invalid pending patch directory");
  const manifest = await readJournal(root, pending);
  if (!await statIfPresent(transactionName(pending, "committed"))) {
    const failures = [];
    for (let index = manifest.files.length - 1; index >= 0; index--) {
      const file = manifest.files[index];
      if (!await statIfPresent(transactionName(pending, `file-${index}`))) continue;
      const temporary = temporaryPath(file.relative, manifest, index);
      try {
        await removeTemporary(root, temporary);
        const current = await readImage(root, file.relative);
        if (matches(current, file.before)) continue;
        if (!matches(current, file.after)) throw new Error(`External changes preserved at ${file.relative}`);
        let original;
        if (file.before) {
          const backup = transactionName(pending, `before-${index}`);
          const info = await fs.lstat(backup);
          if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Invalid backup for ${file.relative}`);
          const data = await fs.readFile(backup);
          if (digest(data) !== file.before.sha) throw new Error(`Invalid backup for ${file.relative}`);
          original = { ...file.before, data };
        }
        await replaceImage(root, file.relative, original, file.after, temporary);
      } catch (error) {
        failures.push(error);
      }
    }
    for (let index = manifest.directories.length - 1; index >= 0; index--) {
      try {
        await rollbackDirectory(root, pending, manifest, index);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, `Patch recovery incomplete: ${failures.map(({ message }) => message).join("; ")}`);
  }
  await fs.rm(pending, { recursive: true, force: true });
  await flushDirectory(state);
  return true;
}

async function recoverPatchTransactions({ cwd, stateDir }) {
  return withWorkspaceLock(cwd, stateDir, async (root, state) => ({ recovered: await recover(root, state) }));
}

async function withWorkspaceImageLease({ cwd, stateDir }, operation) {
  return withWorkspaceLock(cwd, stateDir, async (root, state) => {
    await recover(root, state);
    return operation();
  });
}

// The net change of each touched file, in the order the patch first touches it,
// rendered as a git-compatible diff of the committed transaction.
function planDiff(plan) {
  const byPath = new Map(plan.files.map((file) => [pathKey(file.relative), file]));
  const done = new Set();
  const entries = [];
  const net = (file) => {
    const key = pathKey(file.relative);
    if (done.has(key)) return;
    done.add(key);
    entries.push({ action: file.before ? (file.after ? "update" : "delete") : "add", path: file.relative,
      before: file.before?.data, after: file.after?.data });
  };
  for (const change of plan.changes) {
    const target = byPath.get(pathKey(change.path));
    const source = change.action === "move" ? byPath.get(pathKey(change.from)) : undefined;
    if (source && target && source.before && !source.after && !target.before && target.after &&
      !done.has(pathKey(source.relative)) && !done.has(pathKey(target.relative))) {
      done.add(pathKey(source.relative));
      done.add(pathKey(target.relative));
      entries.push({ action: "move", from: source.relative, path: target.relative, before: source.before.data, after: target.after.data });
      continue;
    }
    if (source) net(source);
    if (target) net(target);
  }
  for (const file of plan.files) net(file);
  return unifiedDiff(entries);
}

// Read-only: the diff the patch would produce against the current files and
// the SHA-256 of each file it reads (null for one that does not exist yet).
async function previewPatch({ cwd, patch }) {
  const parsed = parsePatchWithMeta(patch);
  const root = await realDirectory(cwd);
  const plan = await prevalidate(root, parsed.operations, parsed);
  return {
    ...planDiff(plan),
    preimages: plan.files.map((file) => ({ path: path.join(root, file.relative), sha: file.before?.sha ?? null })),
    matchMode: plan.matchMode,
    fuzzyTags: plan.fuzzyTags,
    fuzzyMatches: plan.fuzzyMatches,
  };
}

async function applyPatch({ cwd, patch, stateDir }) {
  const parsed = parsePatchWithMeta(patch);
  return withWorkspaceLock(cwd, stateDir, async (root, state) => {
    await recover(root, state);
    const plan = await prevalidate(root, parsed.operations, parsed);
    const result = await executePlan(root, state, plan);
    return {
      ...result,
      ...planDiff(plan),
      matchMode: plan.matchMode,
      fuzzyTags: plan.fuzzyTags,
      fuzzyMatches: plan.fuzzyMatches,
    };
  });
}

async function executePlan(root, state, plan, afterApply) {
  if (!plan.files.length) {
    await afterApply?.();
    return { changes: plan.changes };
  }
  const { pending, manifest } = await installJournal(root, state, plan);
  try {
    for (const [index, relative] of plan.directories.entries()) {
      await installDirectory(root, pending, manifest, relative, index);
    }
    for (const [index, file] of plan.files.entries()) {
      await mark(pending, `file-${index}`);
      await replaceImage(root, file.relative, file.after, descriptor(file.before), temporaryPath(file.relative, manifest, index));
    }
    await afterApply?.();
    await mark(pending, "committed");
  } catch (error) {
    try {
      await recover(root, state);
    } catch (recoveryError) {
      throw new AggregateError([error, recoveryError], `${error.message}. ${recoveryError.message}`);
    }
    throw error;
  }
  await recover(root, state);
  return { changes: plan.changes };
}

// Internal, binary-capable restore path. Checkpoint data already comes from
// the app-owned store and passes the same path/ownership and journal checks.
async function restoreWorkspaceImages({ cwd, stateDir, files, afterApply }) {
  return withWorkspaceLock(cwd, stateDir, async (root, state) => {
    await recover(root, state);
    const images = new Map();
    const changes = [];
    for (const { path: file, expected, target } of files) {
      const relative = relativePath(file);
      const key = pathKey(relative);
      if (images.has(key) || !validDescriptor(expected)) throw new Error(`Invalid restore image: ${relative}`);
      if (target !== null && (!Buffer.isBuffer(target?.data) || !Number.isInteger(target.mode) || target.mode < 0 || target.mode > 0o777)) {
        throw new Error(`Invalid restore target: ${relative}`);
      }
      const location = await inspectWorkspacePath(root, relative);
      const before = await readImage(root, relative);
      if (!matches(before, expected)) throw new Error(`Workspace file changed after preview: ${relative}`);
      const after = target === null ? undefined : { data: target.data, sha: digest(target.data), mode: fileMode(target.mode) };
      images.set(key, { relative, before, after, missingDirectories: location.missingDirectories });
      changes.push({ action: after ? (before ? "update" : "add") : "delete", path: relative });
    }
    return executePlan(root, state, finalizePlan(images, changes), afterApply);
  });
}

module.exports = { applyPatch, previewPatch, recoverPatchTransactions, restoreWorkspaceImages, withWorkspaceImageLease };
