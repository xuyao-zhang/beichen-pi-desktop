"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { recoverPatchTransactions, restoreWorkspaceImages } = require("./apply-patch.cjs");
const { captureSnapshot, validateSnapshotSource, inspectSnapshot, indexPath, readGitIndex, readImage, MAX_FILE_BYTES, MAX_SNAPSHOT_BYTES } =
  require("./worktree-snapshot.cjs");
const { pathKey, realDirectory } = require("./workspace-paths.cjs");

const STALE = "The original Git state changed after its backup. Keep the preview receipt and review the checkout.";
const SHARING = new Set(["EPERM", "EBUSY", "EACCES"]);
const WINDOWS_DELAYS = [10, 25, 50, 100, 200];

function sha(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function matches(image, descriptor) {
  return descriptor ? image?.sha === descriptor.sha && image.mode === descriptor.mode : image === null;
}

async function verifiedIndexPath(git, root) {
  const [located, metadata, split] = await Promise.all([
    indexPath(git, root),
    git(root, ["rev-parse", "--absolute-git-dir"]),
    git(root, ["rev-parse", "--shared-index-path"]),
  ]);
  const index = path.join(await realDirectory(metadata.stdout.trimEnd()), "index");
  if (pathKey(index) !== pathKey(located) || split.stdout.trim()) {
    throw new Error("Dirty local preview requires a regular, non-split Git index");
  }
  return index;
}

async function replaceIndex(file, expected, target) {
  const lock = file + ".lock";
  const handle = await fs.open(lock, "wx", 0o600);
  let live = true;
  let published = false;
  try {
    if ((await readGitIndex(file))?.sha !== expected) throw new Error(STALE);
    await handle.writeFile(target);
    await handle.sync();
    await handle.close();
    live = false;
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(lock, file);
        published = true;
        break;
      } catch (error) {
        const backoff = WINDOWS_DELAYS[attempt];
        if (process.platform !== "win32" || !SHARING.has(error.code) || backoff === undefined) throw error;
        await delay(backoff);
      }
    }
  } finally {
    if (live) await handle.close();
    if (!published) await fs.unlink(lock).catch((error) => { if (error.code !== "ENOENT") throw error; });
  }
  if ((await readGitIndex(file))?.sha !== sha(target)) throw new Error(STALE);
}

async function verifyCleanCheckout(git, root, omitted = []) {
  const { stagedPaths, unstagedPaths, untrackedPaths } = await inspectSnapshot(git, root);
  const known = new Set(omitted.map(pathKey));
  return !stagedPaths.length && !unstagedPaths.length && untrackedPaths.every((name) => known.has(pathKey(name)));
}

async function readBaseline(git, state, row, names) {
  const parent = path.join(state.root, "git-preview-baselines");
  await fs.mkdir(parent, { mode: 0o700, recursive: true });
  const folder = await fs.lstat(parent);
  if (!folder.isDirectory() || folder.isSymbolicLink() || pathKey(await realDirectory(parent)) !== pathKey(parent)) {
    throw new Error("Invalid app-owned local preview backup directory");
  }
  const baseline = path.join(parent, row.preview_id);
  await git(row.cwd, ["worktree", "add", "--detach", "--", baseline, row.original_head]);
  try {
    if (pathKey(await realDirectory(baseline)) !== pathKey(baseline)) throw new Error("The preview baseline checkout was replaced");
    const index = await readGitIndex(await verifiedIndexPath(git, baseline), { readBytes: true });
    if (!index) throw new Error("Git did not create a clean baseline index");
    const files = new Map();
    let count = 0;
    for (const name of names) {
      const image = await readImage(baseline, name, MAX_SNAPSHOT_BYTES - count);
      count += image?.data.length ?? 0;
      files.set(name, image);
    }
    return { files, index };
  } finally {
    await git(row.cwd, ["worktree", "remove", "--", baseline]);
  }
}

function descriptor(image) {
  return image ? { sha: image.sha, mode: image.mode } : null;
}

async function prepareBackup(git, state, row, selection) {
  const source = await captureSnapshot(git, row.cwd, selection, row.original_head, row.original_ref);
  const indexFile = await verifiedIndexPath(git, row.cwd);
  const index = await readGitIndex(indexFile, { readBytes: true });
  if (!index || index.sha !== source.source.index) throw new Error(STALE);
  const baseline = await readBaseline(git, state, row, source.files.map((file) => file.path));
  const staged = new Map();
  for (const entry of source.tracked) {
    if (entry.staged && entry.indexMode !== "000000" && !staged.has(entry.indexOid)) {
      const { stdout } = await git(row.cwd, ["cat-file", "blob", entry.indexOid], [], undefined, "buffer");
      staged.set(entry.indexOid, { sha: sha(stdout), data: stdout });
    }
  }
  const stagedBytes = [...staged.values()].reduce((count, file) => count + file.data.length, 0);
  if (stagedBytes > MAX_SNAPSHOT_BYTES || [...staged.values()].some((file) => file.data.length > MAX_FILE_BYTES)) {
    throw new Error("Staged Git blobs exceed the preview backup byte limit");
  }
  const files = source.files.map(({ path: name, image }) => ({ path: name, before: image, clean: baseline.files.get(name) }));
  return { source, indexFile, index, cleanIndex: baseline.index, files, staged };
}

function storeBackup(db, previewId, backup) {
  const manifest = {
    indexPath: backup.indexFile, beforeIndex: backup.index.sha, cleanIndex: backup.cleanIndex.sha,
    omitted: backup.source.omittedUntrackedPaths,
    files: backup.files.map((file) => ({ path: file.path, before: descriptor(file.before), clean: descriptor(file.clean) })),
    staged: [...backup.staged].map(([oid, blob]) => ({ oid, sha: blob.sha })),
  };
  db.prepare("INSERT INTO worktree_preview_backups VALUES (?, ?)").run(previewId, JSON.stringify(manifest));
  const add = db.prepare("INSERT INTO worktree_preview_data VALUES (?, ?, ?, ?)");
  add.run(previewId, "index", "before", backup.index.bytes);
  add.run(previewId, "index", "clean", backup.cleanIndex.bytes);
  for (const file of backup.files) {
    if (file.before) add.run(previewId, "working", file.path, file.before.data);
    if (file.clean) add.run(previewId, "baseline", file.path, file.clean.data);
  }
  for (const [oid, blob] of backup.staged) add.run(previewId, "staged", oid, blob.data);
}

function loadBackup(db, previewId) {
  const found = db.prepare("SELECT manifest FROM worktree_preview_backups WHERE preview_id = ?").get(previewId);
  if (!found) return undefined;
  const manifest = JSON.parse(found.manifest);
  const get = db.prepare("SELECT data FROM worktree_preview_data WHERE preview_id = ? AND kind = ? AND name = ?");
  const read = (kind, name, checksum) => {
    const value = get.get(previewId, kind, name)?.data;
    if (!value || sha(value) !== checksum) throw new Error("The saved local preview backup failed read-back verification");
    return Buffer.from(value);
  };
  const restoreImage = (kind, name, expected) => expected && { ...expected, data: read(kind, name, expected.sha) };
  return {
    indexPath: manifest.indexPath, omitted: manifest.omitted,
    beforeIndex: { sha: manifest.beforeIndex, data: read("index", "before", manifest.beforeIndex) },
    cleanIndex: { sha: manifest.cleanIndex, data: read("index", "clean", manifest.cleanIndex) },
    files: manifest.files.map(({ path: name, before, clean }) => ({
      path: name, before: restoreImage("working", name, before), clean: restoreImage("baseline", name, clean),
    })),
    staged: manifest.staged.map(({ oid, sha: digest }) => ({ oid, data: read("staged", oid, digest) })),
  };
}

function discardBackup(db, previewId) {
  db.prepare("DELETE FROM worktree_preview_data WHERE preview_id = ?").run(previewId);
  db.prepare("DELETE FROM worktree_preview_backups WHERE preview_id = ?").run(previewId);
}

async function applyBackup(git, state, row, backup, direction, { allowRecovery = false, verifyAuthority }) {
  const restoring = direction === "return";
  await recoverPatchTransactions({ cwd: row.cwd, stateDir: state.root });
  const index = await verifiedIndexPath(git, row.cwd);
  if (pathKey(index) !== pathKey(backup.indexPath)) throw new Error(STALE);
  const initialIndex = await readGitIndex(index);
  if (!initialIndex || (allowRecovery
    ? ![backup.beforeIndex.sha, backup.cleanIndex.sha].includes(initialIndex.sha)
    : !restoring && initialIndex.sha !== backup.beforeIndex.sha)) throw new Error(STALE);
  const files = [];
  for (const file of backup.files) {
    const prior = restoring ? file.clean : file.before;
    const target = restoring ? file.before : file.clean;
    const current = await readImage(row.cwd, file.path, MAX_FILE_BYTES);
    if (!matches(current, prior) && (!allowRecovery || !matches(current, target))) throw new Error(STALE);
    files.push({ path: file.path, expected: descriptor(current), target: target && { data: target.data, mode: target.mode } });
  }
  if (restoring) {
    for (const { oid, data } of backup.staged) {
      const available = await git(row.cwd, ["cat-file", "-e", oid + "^{blob}"], [1, 128]);
      if (available.code !== 0) {
        const written = await git(row.cwd, ["hash-object", "-t", "blob", "-w", "--stdin"], [], data);
        if (written.stdout.trimEnd() !== oid) throw new Error("Saved Git blob ID verification failed");
      }
    }
  }
  const targetIndex = restoring ? backup.beforeIndex : backup.cleanIndex;
  await restoreWorkspaceImages({
    cwd: row.cwd, stateDir: state.root, files,
    afterApply: async () => {
      await verifyAuthority();
      if (initialIndex.sha !== targetIndex.sha) await replaceIndex(index, initialIndex.sha, targetIndex.data);
      else if ((await readGitIndex(index))?.sha !== initialIndex.sha) throw new Error(STALE);
    },
  });
  return targetIndex.sha;
}

module.exports = { prepareBackup, storeBackup, loadBackup, discardBackup, applyBackup, verifyCleanCheckout };
