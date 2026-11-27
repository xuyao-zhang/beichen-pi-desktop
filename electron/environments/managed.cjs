"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createWorktreeService } = require("../workspace/worktree-service.cjs");
const { inspectWorkspacePath, isInside, pathKey, realDirectory, statIfPresent } = require("../workspace/workspace-paths.cjs");
const { fault } = require("./process.cjs");

const SESSION = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
const WORKTREE = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const PROTECTED = /^(?:\.git|\.codex|\.claude|\.gemini|\.pi|\.ssh)$/i;
const MAX_ENTRIES = 80_000;

async function ownedDirectory(target) {
  if (!path.isAbsolute(target ?? "")) throw fault("environment_storage_invalid");
  const location = path.resolve(target);
  const volume = path.parse(location).root;
  const parts = path.relative(volume, location).split(path.sep);
  if (!parts[0] || parts.some((part) => PROTECTED.test(part))) throw fault("environment_storage_invalid");
  let current = volume;
  for (const part of parts) {
    current = path.join(current, part);
    try { await fs.mkdir(current, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") throw error; }
    const stat = await fs.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink() || pathKey(await fs.realpath(current)) !== pathKey(current)) {
      throw fault("environment_storage_invalid");
    }
  }
  return current;
}

async function temporaryScope(stateDir, operation) {
  const parent = await ownedDirectory(stateDir);
  const root = await fs.mkdtemp(path.join(parent, "run-"));
  try { return await operation(root); }
  finally {
    const stat = await statIfPresent(root);
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || pathKey(await fs.realpath(root)) !== pathKey(root))) {
      throw fault("environment_scratch_changed");
    }
    if (stat && isInside(parent, root)) await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
}

async function verifyTree(directory) {
  const pending = [directory];
  let visited = 0;
  while (pending.length) {
    const current = pending.pop();
    for await (const entry of await fs.opendir(current)) {
      if (++visited > MAX_ENTRIES) throw fault("environment_workspace_limit");
      const location = path.join(current, entry.name);
      const info = await fs.lstat(location);
      if (info.isSymbolicLink() || (info.isDirectory() && pathKey(await fs.realpath(location)) !== pathKey(location)) ||
        (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))) throw fault("environment_unsafe_workspace_entry");
      if (info.isDirectory()) pending.push(location);
    }
  }
}

function createManagedEnvironmentScope({ workspaceStateDir, sessionDatabase, stateDir }) {
  if (![workspaceStateDir, sessionDatabase, stateDir].every((file) => typeof file === "string" && path.isAbsolute(file))) {
    throw fault("environment_storage_invalid");
  }
  const registry = createWorktreeService({ stateDir: workspaceStateDir });
  const managedRoot = path.join(workspaceStateDir, "git-worktrees");

  async function resolve({ sessionId, cwd } = {}) {
    if (typeof sessionId !== "string" || !SESSION.test(sessionId) || typeof cwd !== "string" || !path.isAbsolute(cwd)) {
      throw fault("environment_session_required");
    }
    const file = await statIfPresent(sessionDatabase);
    if (!file?.isFile() || file.nlink !== 1 || file.isSymbolicLink() || pathKey(await fs.realpath(sessionDatabase)) !== pathKey(sessionDatabase)) {
      throw fault("environment_session_required");
    }
    const db = new DatabaseSync(sessionDatabase, { readOnly: true, timeout: 2_000 });
    let workspaceId;
    try { workspaceId = db.prepare("SELECT workspace_id FROM session_metadata WHERE id=?").get(sessionId)?.workspace_id; }
    finally { db.close(); }
    if (!WORKTREE.test(workspaceId ?? "")) throw fault("environment_managed_worktree_required");
    const status = await registry.status({ workspaceId });
    const root = path.join(managedRoot, workspaceId);
    if (!status.exists || !status.registered || !status.branchMatches || status.locked || pathKey(status.cwd) !== pathKey(root) ||
      pathKey(await realDirectory(root)) !== pathKey(root)) throw fault("environment_managed_worktree_required");
    const selected = path.resolve(cwd);
    const relativeCwd = path.relative(root, selected);
    if (relativeCwd && !(await inspectWorkspacePath(root, relativeCwd, "directory")).info) throw fault("environment_checkout_invalid");
    return { sessionId, workspaceId, root, cwd: selected, relativeCwd };
  }

  async function withLease(workspaceId, operation) {
    if (!WORKTREE.test(workspaceId ?? "")) throw fault("environment_managed_worktree_required");
    const base = await ownedDirectory(path.join(stateDir, "leases"));
    const target = path.join(base, `${workspaceId}.sqlite`);
    for (const suffix of ["", "-journal", "-shm", "-wal"]) {
      const stat = await statIfPresent(target + suffix);
      if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) throw fault("environment_lease_invalid");
    }
    const db = new DatabaseSync(target, { timeout: 0 });
    let locked = false;
    try {
      try { db.exec("BEGIN IMMEDIATE"); locked = true; } catch { throw fault("environment_checkout_busy"); }
      return await operation();
    } finally {
      if (locked && db.isTransaction) db.exec("ROLLBACK");
      db.close();
    }
  }

  async function run(input, operation) {
    const scope = await resolve(input);
    return withLease(scope.workspaceId, async () => {
      const current = await resolve(input);
      if (current.workspaceId !== scope.workspaceId || pathKey(current.cwd) !== pathKey(scope.cwd)) throw fault("environment_checkout_invalid");
      await verifyTree(current.root);
      return temporaryScope(path.join(stateDir, "scratch"), (scratch) => operation(current, scratch));
    });
  }

  return { resolve, run, withLease };
}

module.exports = { createManagedEnvironmentScope, ownedDirectory, temporaryScope, verifyTree };
