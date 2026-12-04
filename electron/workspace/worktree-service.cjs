"use strict";

const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { setTimeout: delay } = require("node:timers/promises");
const { promisify } = require("node:util");
const { isInside, pathKey, realDirectory, statIfPresent } = require("./workspace-paths.cjs");
const { snapshotSelection, inspectSnapshot, captureSnapshot, validateSnapshotSource, applySnapshot } = require("./worktree-snapshot.cjs");
const { createLocalPreviewService } = require("./worktree-local-preview.cjs");
const { createMergeService } = require("./worktree-merge.cjs");
const { createArchiveGc, initializeArchiveGc } = require("./archive-gc.cjs");
const { copyWorktreeIncludes, onlyUnchangedIncludes } = require("./worktree-include.cjs");
const { readGitPointer, verifyGitPointer, worktreeGit } = require("./hardened-git.cjs");

const run = promisify(execFile);
const OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const WORKSPACE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const CONTEXT_ENV = [
  "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_CONFIG",
  "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_EDITOR", "GIT_SEQUENCE_EDITOR",
];

async function git(directory, args, validExitCodes = [], input = undefined, encoding = "utf8") {
  const env = {
    ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never", LC_ALL: "C",
    GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_LFS_SKIP_SMUDGE: "1",
  };
  for (const key of CONTEXT_ENV) delete env[key];
  const hooksPath = process.platform === "win32" ? "NUL" : "/dev/null";
  try {
    const processResult = run("git", ["-C", directory, "-c", `core.hooksPath=${hooksPath}`, "-c", "core.fsmonitor=false", ...args], {
      env, windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding,
    });
    if (input !== undefined) {
      processResult.child.stdin.on("error", () => {});
      processResult.child.stdin.end(input);
    }
    const { stdout } = await processResult;
    return { stdout, code: 0 };
  } catch (error) {
    if (validExitCodes.includes(error.code)) return { stdout: error.stdout, code: error.code };
    const diagnostic = error.stderr?.toString().trim();
    throw new Error(diagnostic || `Git ${args[0]} failed`, { cause: error });
  }
}

function gitLine(stdout) {
  return stdout.replace(/\r?\n$/, "");
}

function worktreeBasePin({ expectedBaseCommit, expectedSourceRef } = {}) {
  if (expectedBaseCommit === undefined && expectedSourceRef === undefined) return undefined;
  if (typeof expectedBaseCommit !== "string" || !OBJECT_ID.test(expectedBaseCommit) || typeof expectedSourceRef !== "string" ||
      !expectedSourceRef.startsWith("refs/heads/") || expectedSourceRef.length <= "refs/heads/".length || expectedSourceRef.length > 1024 ||
      /[\x00-\x20\x7f]/.test(expectedSourceRef)) throw new Error("workflow_ci_base_invalid");
  return { expectedBaseCommit, expectedSourceRef };
}

async function repositoryAt(cwd) {
  if (typeof cwd !== "string" || !cwd) throw new Error("A Git workspace directory is required");
  const selected = await realDirectory(cwd);
  const root = await git(selected, ["rev-parse", "--show-toplevel"]);
  const common = await git(selected, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return { root: await realDirectory(gitLine(root.stdout)), common: await realDirectory(gitLine(common.stdout)) };
}

async function initState(stateDir) {
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const root = await realDirectory(stateDir);
  const worktrees = path.join(root, "git-worktrees");
  try {
    await fs.mkdir(worktrees, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const info = await fs.lstat(worktrees);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("Invalid managed worktree location");

  const dbPath = path.join(root, "git-worktrees.sqlite");
  const dbInfo = await statIfPresent(dbPath);
  if (dbInfo && (dbInfo.isSymbolicLink() || !dbInfo.isFile())) throw new Error("Invalid worktree registry path");
  return { root, worktrees, dbPath };
}

async function writeRegistry(operation) {
  const deadline = Date.now() + 4_000;
  for (;;) {
    try {
      return operation();
    } catch (error) {
      if (error.errcode !== 5 || Date.now() >= deadline) throw error;
      await delay(20);
    }
  }
}

function publicRecord(row) {
  return {
    workspaceId: row.workspace_id,
    cwd: row.cwd,
    repository: row.repository,
    branch: row.branch_ref.replace(/^refs\/heads\//, ""),
    targetRef: row.target_ref,
    baseCommit: row.base_commit,
    title: row.title,
    sessionId: row.session_id,
    entryId: row.entry_id,
    phase: row.phase,
    createdAt: row.created_at,
    ...(row.coverage_json ? { snapshot: JSON.parse(row.coverage_json) } : {}),
    ...(row.snapshot_workspace_id && !row.coverage_json ? { snapshotPending: true } : {}),
    ...(row.frozen_reason ? { frozen: true, frozenReason: row.frozen_reason } : {}),
  };
}

const RECORDS = `SELECT w.*, s.workspace_id AS snapshot_workspace_id, s.coverage_json, i.identity_json,
  f.reason AS frozen_reason, f.frozen_at AS frozen_at
  FROM worktrees w LEFT JOIN worktree_snapshots s ON s.workspace_id = w.workspace_id
  LEFT JOIN worktree_identities i ON i.workspace_id = w.workspace_id
  LEFT JOIN worktree_frozen f ON f.workspace_id = w.workspace_id`;

function getRecord(db, workspaceId) {
  if (typeof workspaceId !== "string" || !WORKSPACE_ID.test(workspaceId)) throw new Error("Invalid workspace ID");
  const row = db.prepare(`${RECORDS} WHERE w.workspace_id = ?`).get(workspaceId);
  if (!row) throw new Error("Managed worktree was not found");
  return row;
}

function deleteRecord(db, workspaceId) {
  db.prepare("DELETE FROM worktree_includes WHERE workspace_id = ?").run(workspaceId);
  db.prepare("DELETE FROM worktree_snapshots WHERE workspace_id = ?").run(workspaceId);
  db.prepare("DELETE FROM worktree_identities WHERE workspace_id = ?").run(workspaceId);
  db.prepare("DELETE FROM worktree_frozen WHERE workspace_id = ?").run(workspaceId);
  db.prepare("DELETE FROM worktrees WHERE workspace_id = ?").run(workspaceId);
}

async function registryTransaction(db, operation) {
  await writeRegistry(() => db.exec("BEGIN IMMEDIATE"));
  try {
    const result = await operation();
    await writeRegistry(() => db.exec("COMMIT"));
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function slugFor(title) {
  return title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "") || "work";
}

async function gitWorktrees(record) {
  const { stdout } = await git(record.repository, ["worktree", "list", "--porcelain", "-z"]);
  const worktrees = [];
  for (const group of stdout.split("\0\0")) {
    const fields = group.split("\0");
    const worktree = fields.find((field) => field.startsWith("worktree "))?.slice("worktree ".length);
    if (!worktree) continue;
    worktrees.push({
      cwd: path.resolve(worktree),
      branch: fields.find((field) => field.startsWith("branch "))?.slice("branch ".length),
      locked: fields.some((field) => field === "locked" || field.startsWith("locked ")),
      head: fields.find((field) => field.startsWith("HEAD "))?.slice("HEAD ".length),
    });
  }
  return worktrees;
}

async function linkedWorktree(record) {
  const wanted = pathKey(path.resolve(record.cwd));
  return (await gitWorktrees(record)).find(({ cwd }) => pathKey(cwd) === wanted);
}

async function directoryIdentity(directory) {
  const info = await fs.lstat(directory, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink() || !info.ino ||
    pathKey(await realDirectory(directory)) !== pathKey(directory)) throw new Error("The Git directory identity cannot be verified");
  return info.dev + ":" + info.ino;
}

async function linkedGitDirectory(cwd, common) {
  let directory;
  try { directory = await realDirectory(await readGitPointer(cwd)); } catch { throw new Error("The managed Git registration was replaced"); }
  if (!isInside(path.join(common, "worktrees"), directory)) throw new Error("The managed Git registration was replaced");
  return directory;
}

// r3-safety: a Worktree whose .git pointer no longer names its registered Git directory is frozen: no host Git runs
// in it and no sandbox command starts there until the person deals with it.
function frozenRow(db, workspaceId) {
  return db?.prepare("SELECT reason, frozen_at FROM worktree_frozen WHERE workspace_id = ?").get(workspaceId);
}

async function freeze(db, record, reason) {
  if (!db || frozenRow(db, record.workspace_id)) return;
  await writeRegistry(() => db.prepare("INSERT OR IGNORE INTO worktree_frozen (workspace_id, reason, frozen_at) VALUES (?, ?, ?)")
    .run(record.workspace_id, reason, Date.now()));
}

// The registered Git directory and the pointer check; undefined for a legacy record without an identity.
async function pointerState(record) {
  const identity = record.identity_json ? JSON.parse(record.identity_json) : undefined;
  if (!identity?.gitDirectory) return undefined;
  return { gitDirectory: identity.gitDirectory, ...(await verifyGitPointer(record.cwd, identity.gitDirectory)) };
}

async function captureIdentity(repository, cwd) {
  const gitDirectory = await linkedGitDirectory(cwd, repository.common);
  const [root, admin, origin, common] = await Promise.all([
    directoryIdentity(cwd), directoryIdentity(gitDirectory), directoryIdentity(repository.root), directoryIdentity(repository.common),
  ]);
  return { root, gitDirectory, admin, origin, common };
}

function registrationProof(record, identity = record.identity_json && JSON.parse(record.identity_json)) {
  if (!identity) throw new Error("The Worktree predates verified registration identities");
  return {
    workspaceId: record.workspace_id, cwd: record.cwd, repository: record.repository, common: record.common_dir,
    branchRef: record.branch_ref, targetRef: record.target_ref, baseCommit: record.base_commit,
    identity,
  };
}

async function verifyOriginal(proof) {
  const actual = await repositoryAt(proof.repository);
  if (pathKey(actual.root) !== pathKey(proof.repository) || pathKey(actual.common) !== pathKey(proof.common) ||
    await directoryIdentity(actual.root) !== proof.identity.origin || await directoryIdentity(actual.common) !== proof.identity.common) {
    throw new Error("The original Git checkout or common directory was replaced");
  }
  return actual;
}

async function verifyRegistration(state, record, { allowLegacy = false } = {}) {
  if (allowLegacy && !record.identity_json) {
    const actual = await repositoryAt(record.repository);
    const linked = await linkedWorktree(record);
    if (pathKey(actual.root) !== pathKey(record.repository) || pathKey(actual.common) !== pathKey(record.common_dir) ||
      linked?.branch !== record.branch_ref || !await verifyManagedPath(state, record)) {
      throw new Error("The legacy Worktree registration cannot be verified");
    }
    return registrationProof(record, await captureIdentity(actual, record.cwd));
  }
  const proof = registrationProof(record);
  const repository = await verifyOriginal(proof);
  if (!await verifyManagedPath(state, record)) return proof;
  const pointer = await pointerState(record);
  if (pointer && !pointer.ok) throw new Error(`The managed Worktree Git pointer changed (${pointer.reason}); the Worktree is frozen`);
  if (JSON.stringify(await captureIdentity(repository, record.cwd)) !== record.identity_json) {
    throw new Error("The managed Worktree Git identity changed");
  }
  return proof;
}

async function verifyManagedPath(state, record) {
  const wanted = path.join(state.worktrees, record.workspace_id);
  if (!isInside(state.worktrees, wanted) || pathKey(wanted) !== pathKey(record.cwd)) {
    throw new Error("Worktree is outside managed storage");
  }
  const info = await statIfPresent(wanted);
  if (!info) return false;
  if (info.isSymbolicLink() || !info.isDirectory() || pathKey(await realDirectory(wanted)) !== pathKey(wanted)) {
    throw new Error("Worktree directory was replaced");
  }
  if (record.identity_json && await directoryIdentity(wanted) !== JSON.parse(record.identity_json).root) {
    throw new Error("Worktree directory was replaced");
  }
  return true;
}

async function branchHead(record, ref) {
  const result = await git(record.repository, ["rev-parse", "--verify", "--quiet", ref], [1]);
  if (result.code !== 0) return undefined;
  const head = gitLine(result.stdout);
  if (!OBJECT_ID.test(head)) throw new Error("Git returned an invalid branch object ID");
  return head;
}

async function mergedIntoOriginal(record, head, db) {
  const target = record.target_ref ? await branchHead(record, record.target_ref) : record.base_commit;
  if (!target || !head || !OBJECT_ID.test(head)) return false;
  const { code } = await git(record.repository, ["merge-base", "--is-ancestor", head, target], [1]);
  if (code === 0) return true;
  if (!db || !record.target_ref) return false;
  const receipts = db.prepare(`SELECT merge_id, result_head FROM worktree_merges
    WHERE workspace_id = ? AND task_head = ? AND target_ref = ? AND phase = 'applied'`)
    .all(record.workspace_id, head, record.target_ref);
  for (const { merge_id: receiptId, result_head: integrated } of receipts) {
    if (OBJECT_ID.test(integrated) &&
      await branchHead(record, "refs/beichen/landed/" + receiptId) === head &&
      (await git(record.repository, ["merge-base", "--is-ancestor", integrated, target], [1, 128])).code === 0) return true;
  }
  return false;
}

function statusCounts(porcelain) {
  const counts = { staged: 0, unstaged: 0, untracked: 0, ignored: 0, conflicts: 0 };
  const records = porcelain.split("\0");
  for (let i = 0; i < records.length; i++) {
    const entry = records[i];
    if (entry.startsWith("? ")) counts.untracked++;
    if (entry.startsWith("! ")) counts.ignored++;
    if (entry.startsWith("u ")) counts.conflicts++;
    if (entry.startsWith("1 ") || entry.startsWith("2 ")) {
      if (entry[2] !== ".") counts.staged++;
      if (entry[3] !== ".") counts.unstaged++;
      if (entry.startsWith("2 ")) i++; // porcelain v2 has a second NUL-delimited name for a rename
    }
  }
  return counts;
}

async function actualStatus(state, record, db) {
  const exists = await verifyManagedPath(state, record);
  const registration = await linkedWorktree(record);
  const branchMatches = registration?.branch === record.branch_ref;
  if (!exists || !registration || !branchMatches) {
    const frozen = frozenRow(db, record.workspace_id);
    return {
      exists, registered: Boolean(registration), branchMatches, clean: false, merged: false,
      ...(frozen ? { frozen: true, frozenReason: frozen.reason } : {}),
    };
  }
  // r3-safety: Git in the Worktree runs only with its registered Git directory, after the pointer was checked.
  const pointer = await pointerState(record);
  const frozen = frozenRow(db, record.workspace_id);
  if (frozen || (pointer && !pointer.ok)) {
    const reason = frozen?.reason ?? pointer.reason;
    if (!frozen) await freeze(db, record, reason);
    return { exists, registered: true, branchMatches, clean: false, merged: false, frozen: true, frozenReason: reason };
  }
  const statusArgs = ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignored=matching"];
  const { stdout } = pointer
    ? await worktreeGit({ gitDir: pointer.gitDirectory, workTree: record.cwd }, statusArgs)
    : await git(record.cwd, statusArgs);
  const counts = statusCounts(stdout);
  // Unchanged copies of .worktreeinclude files (for example .env) do not make a Worktree dirty.
  if (counts.ignored && db) {
    const includes = new Map(db.prepare("SELECT path, sha256 FROM worktree_includes WHERE workspace_id = ?").all(record.workspace_id)
      .map((row) => [row.path.toLowerCase(), row.sha256]));
    for (const entry of stdout.split("\0").filter((item) => item.startsWith("! ")).map((item) => item.slice(2))) {
      if (await onlyUnchangedIncludes(record.cwd, entry, includes)) counts.ignored--;
    }
  }
  return {
    exists, registered: true, branchMatches, locked: registration.locked,
    head: registration.head, ...counts,
    clean: Object.values(counts).every((count) => count === 0),
    merged: await mergedIntoOriginal(record, registration.head, db),
  };
}

function createWorktreeService({ stateDir } = {}) {
  if (typeof stateDir !== "string" || !stateDir) throw new Error("An app-owned worktree state directory is required");
  const storage = path.resolve(stateDir);

  async function withRegistry(callback) {
    const state = await initState(storage);
    const db = new DatabaseSync(state.dbPath);
    try {
      await writeRegistry(() => db.exec(`
        CREATE TABLE IF NOT EXISTS worktrees (
          workspace_id TEXT PRIMARY KEY,
          cwd TEXT NOT NULL UNIQUE,
          repository TEXT NOT NULL,
          common_dir TEXT NOT NULL,
          branch_ref TEXT NOT NULL,
          target_ref TEXT,
          base_commit TEXT NOT NULL,
          title TEXT NOT NULL,
          session_id TEXT,
          entry_id TEXT,
          phase TEXT NOT NULL CHECK (phase IN ('creating', 'active')),
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS worktree_snapshots (
          workspace_id TEXT PRIMARY KEY,
          coverage_json TEXT
        );
        CREATE TABLE IF NOT EXISTS worktree_frozen (
          workspace_id TEXT PRIMARY KEY,
          reason TEXT NOT NULL,
          frozen_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS worktree_audit (
          audit_id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          action TEXT NOT NULL,
          reason TEXT,
          detail TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS worktree_identities (
          workspace_id TEXT PRIMARY KEY,
          identity_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS worktree_includes (
          workspace_id TEXT NOT NULL,
          path TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          PRIMARY KEY (workspace_id, path)
        );
        CREATE TABLE IF NOT EXISTS worktree_previews (
          preview_id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          source_key TEXT NOT NULL,
          cwd TEXT NOT NULL,
          common_dir TEXT NOT NULL,
          original_head TEXT NOT NULL,
          original_ref TEXT,
          preview_head TEXT NOT NULL,
          phase TEXT NOT NULL CHECK (phase IN ('prepared', 'active', 'returned')),
          created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS worktree_preview_source ON worktree_previews(source_key) WHERE phase <> 'returned';
        CREATE TABLE IF NOT EXISTS worktree_preview_backups (
          preview_id TEXT PRIMARY KEY,
          manifest TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS worktree_preview_data (
          preview_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          name TEXT NOT NULL,
          data BLOB NOT NULL,
          PRIMARY KEY (preview_id, kind, name)
        );
        CREATE TABLE IF NOT EXISTS worktree_preview_saves (
          preview_id TEXT PRIMARY KEY,
          backup_id TEXT NOT NULL UNIQUE,
          workspace_id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS worktree_merges (
          merge_id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          cwd TEXT NOT NULL UNIQUE,
          repository TEXT NOT NULL,
          common_dir TEXT NOT NULL,
          task_head TEXT NOT NULL,
          target_ref TEXT NOT NULL,
          target_head TEXT NOT NULL,
          strategy TEXT NOT NULL CHECK (strategy IN ('squash', 'rebase')),
          message TEXT NOT NULL,
          phase TEXT NOT NULL CHECK (phase IN ('preparing', 'conflicts', 'ready', 'applied', 'abandoned')),
          result_head TEXT,
          created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS worktree_current_merge ON worktree_merges(workspace_id)
          WHERE phase IN ('preparing', 'conflicts', 'ready');
      `));
      await writeRegistry(() => initializeArchiveGc(db));
      return await callback(db, state);
    } finally {
      db.close();
    }
  }

  async function create({ cwd, title, sessionId, entryId, snapshot, expectedBaseCommit, expectedSourceRef }) {
    const selection = snapshotSelection(snapshot);
    const basePin = worktreeBasePin({ expectedBaseCommit, expectedSourceRef });
    const repository = await repositoryAt(cwd);
    if (isInside(repository.root, storage) || pathKey(repository.root) === pathKey(storage)) {
      throw new Error("Worktree storage must be outside the source checkout");
    }
    const head = gitLine((await git(repository.root, ["rev-parse", "--verify", "HEAD^{commit}"])).stdout);
    if (!OBJECT_ID.test(head)) throw new Error("Git returned an invalid checkout commit");
    const target = await git(repository.root, ["symbolic-ref", "--quiet", "HEAD"], [1]);
    const targetRef = target.code === 0 ? gitLine(target.stdout) : null;
    if (basePin && (head !== basePin.expectedBaseCommit || targetRef !== basePin.expectedSourceRef)) {
      throw new Error("workflow_ci_base_changed");
    }
    const plan = selection && await captureSnapshot(git, repository.root, selection, head, targetRef);
    return publishWorktree({ repository, head, targetRef, plan, title, sessionId, entryId, basePin,
      verifySource: plan ? () => validateSnapshotSource(git, repository.root, plan) : undefined });
  }

  async function publishWorktree({ repository, head, targetRef, plan, title, sessionId, entryId, verifySource, basePin }) {
    const label = typeof title === "string" ? title.trim() || "Worktree" : "Worktree";
    const workspaceId = randomUUID();
    const branch = `agent/task-${slugFor(label)}-${workspaceId.slice(0, 8)}`;
    const branchRef = `refs/heads/${branch}`;

    return withRegistry(async (db, state) => {
      if (isInside(repository.root, state.root) || pathKey(repository.root) === pathKey(state.root) ||
        isInside(repository.common, state.root) || pathKey(repository.common) === pathKey(state.root)) {
        throw new Error("Worktree storage must be outside the source checkout");
      }
      const targetPath = path.join(state.worktrees, workspaceId);
      const created = new Date().toISOString();
      await registryTransaction(db, () => {
        db.prepare("INSERT INTO worktrees VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'creating', ?)")
          .run(workspaceId, targetPath, repository.root, repository.common, branchRef, targetRef, head,
            label, typeof sessionId === "string" ? sessionId : null, typeof entryId === "string" ? entryId : null, created);
        if (plan) db.prepare("INSERT INTO worktree_snapshots (workspace_id) VALUES (?)").run(workspaceId);
      });
      let added = false;
      let included;
      try {
        await git(repository.root, ["worktree", "add", "--no-track", "-b", branch, "--", targetPath, head]);
        added = true;
        const identity = await captureIdentity(repository, targetPath);
        await writeRegistry(() => db.prepare("INSERT INTO worktree_identities VALUES (?, ?)").run(workspaceId, JSON.stringify(identity)));
        if (basePin && (await linkedWorktree(getRecord(db, workspaceId)))?.head !== basePin.expectedBaseCommit) {
          throw new Error("workflow_ci_base_changed");
        }
        if (plan) {
          const record = getRecord(db, workspaceId);
          const actual = await actualStatus(state, record);
          if (!actual.clean || actual.locked || actual.head !== head) throw new Error("New managed Worktree changed before the snapshot could be installed");
          await verifySource?.();
          await applySnapshot(git, targetPath, storage, plan);
        }
        // Gitignored files listed in .worktreeinclude, copied (never linked, never overwriting).
        included = await copyWorktreeIncludes(git, repository.root, targetPath);
        await registryTransaction(db, () => {
          for (const file of included.copied) {
            db.prepare("INSERT OR REPLACE INTO worktree_includes VALUES (?, ?, ?)").run(workspaceId, file.path, file.sha256);
          }
          if (plan) db.prepare("UPDATE worktree_snapshots SET coverage_json = ? WHERE workspace_id = ?")
            .run(JSON.stringify(plan.coverage), workspaceId);
          db.prepare("UPDATE worktrees SET phase = 'active' WHERE workspace_id = ?").run(workspaceId);
        });
      } catch (error) {
        const record = getRecord(db, workspaceId);
        if (added && (plan || basePin)) {
          try {
            await remove({ workspaceId });
          } catch (cleanup) {
            throw new AggregateError([error, cleanup], `${error.message} Unfinished snapshot retained in managed Worktree ${workspaceId}.`);
          }
        } else if (!await linkedWorktree(record) && !await statIfPresent(targetPath) && !await branchHead(record, branchRef)) {
          await registryTransaction(db, () => deleteRecord(db, workspaceId));
        }
        throw error;
      }
      return { ...publicRecord(getRecord(db, workspaceId)),
        includes: { copied: included.copied.map((file) => file.path), skipped: included.skipped } };
    });
  }

  async function list({ cwd } = {}) {
    const repository = cwd ? await repositoryAt(cwd) : null;
    return withRegistry(async (db) => {
      const rows = db.prepare(`${RECORDS} ORDER BY w.created_at DESC, w.workspace_id DESC`).all();
      const filtered = rows.filter((row) => !repository || pathKey(row.common_dir) === pathKey(repository.common));
      const results = [];
      for (const row of filtered) {
        if (!row.frozen_reason && row.phase === "active" && row.identity_json) {
          const pointer = await pointerState(row);
          if (pointer && !pointer.ok) {
            await freeze(db, row, pointer.reason);
            row.frozen_reason = pointer.reason;
          }
        }
        results.push(publicRecord(row));
      }
      return results;
    });
  }

  async function status({ workspaceId }) {
    return withRegistry(async (db, state) => {
      const record = getRecord(db, workspaceId);
      const actual = await actualStatus(state, record, db);
      if (record.phase === "creating" && !record.snapshot_workspace_id && actual.exists && actual.registered && actual.branchMatches) {
        await writeRegistry(() => db.prepare("UPDATE worktrees SET phase = 'active' WHERE workspace_id = ?").run(workspaceId));
        record.phase = "active";
      }
      return { ...publicRecord(record), ...actual };
    });
  }

  async function remove({ workspaceId, expected }) {
    return withRegistry(async (db, state) => {
      await writeRegistry(() => db.exec("BEGIN IMMEDIATE"));
      try {
        const record = getRecord(db, workspaceId);
        if (expected && JSON.stringify(await verifyRegistration(state, record)) !== JSON.stringify(expected.registration)) {
          throw new Error("The Worktree registration changed before collection");
        }
        if (db.prepare("SELECT 1 FROM worktree_previews WHERE workspace_id = ? AND phase <> 'returned'").get(workspaceId)) {
          throw new Error("Return the active local preview before removing this managed Worktree");
        }
        if (db.prepare(`SELECT 1 FROM worktree_merges WHERE workspace_id = ? AND phase IN ('preparing', 'conflicts', 'ready')`).get(workspaceId)) {
          throw new Error("Finish the active integration before removing this managed Worktree");
        }
        const actual = await actualStatus(state, record, db);
        const currentHead = await branchHead(record, record.branch_ref);
        if (expected && currentHead && currentHead !== expected.head) throw new Error("The Worktree branch changed before collection");
        if (actual.exists || actual.registered) {
          if (!actual.exists || !actual.registered || !actual.branchMatches || actual.locked || !actual.clean || !actual.merged ||
            actual.head !== currentHead) {
            throw new Error("Only a clean, unlocked, merged worktree can be removed");
          }
          // Git independently checks its worktree's dirtiness again. This is
          // never a force-removal and the verified path is app-managed.
          await verifyManagedPath(state, record);
          await git(record.repository, ["worktree", "remove", "--", record.cwd]);
        } else if (record.phase === "creating") {
          throw new Error("The managed worktree has not finished being created");
        }
        if (currentHead) {
          if ((await gitWorktrees(record)).some(({ branch }) => branch === record.branch_ref)) {
            throw new Error("Worktree branch is registered at a different path");
          }
          if (!await mergedIntoOriginal(record, currentHead, db)) throw new Error("Worktree branch still has unmerged commits");
          await git(record.repository, ["update-ref", "-d", record.branch_ref, currentHead]);
        }
        deleteRecord(db, workspaceId);
        await writeRegistry(() => db.exec("COMMIT"));
        return { workspaceId, removed: true, branchRemoved: Boolean(currentHead) };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  const localPreview = createLocalPreviewService({ withRegistry, registryTransaction, git, getRecord, actualStatus, repositoryAt, createWorktree: create });
  const integration = createMergeService({ withRegistry, registryTransaction, git, getRecord, actualStatus, repositoryAt, gitWorktrees });
  const archiveGc = createArchiveGc({
    withRegistry, registryTransaction, git, getRecord, actualStatus, registrationProof, verifyOriginal,
    verifyRegistration, gitWorktrees, branchHead, publishWorktree, remove, integration, repositoryAt, directoryIdentity,
  });
  // r3-safety: the registered Git directory for a directory inside an app-managed Worktree, for host Git that
  // must not read the Worktree's .git pointer. Undefined outside managed storage (or for a legacy registration);
  // a frozen Worktree, or one whose pointer changed (it is frozen now), is refused.
  async function resolveGitBinding({ cwd }) {
    const directory = await realDirectory(cwd);
    return withRegistry(async (db, state) => {
      if (!isInside(state.worktrees, directory)) return undefined;
      const workspaceId = path.relative(state.worktrees, directory).split(path.sep)[0];
      if (!WORKSPACE_ID.test(workspaceId)) return undefined;
      const record = getRecord(db, workspaceId);
      const frozen = frozenRow(db, workspaceId);
      const pointer = await pointerState(record);
      if (!frozen && !pointer) return undefined;
      if (frozen || !pointer.ok) {
        if (!frozen) await freeze(db, record, pointer.reason);
        throw Object.assign(new Error("The managed Worktree Git pointer changed; the Worktree is frozen"), { code: "worktree_frozen" });
      }
      return { root: record.cwd, gitDir: pointer.gitDirectory };
    });
  }

  // r3-safety: the pointer check alone (no Git), after each sandbox run.
  async function checkPointer({ workspaceId }) {
    return withRegistry(async (db) => {
      const record = getRecord(db, workspaceId);
      const frozen = frozenRow(db, workspaceId);
      if (frozen) return { frozen: true, frozenReason: frozen.reason };
      const pointer = await pointerState(record);
      if (pointer && !pointer.ok) {
        await freeze(db, record, pointer.reason);
        return { frozen: true, frozenReason: pointer.reason };
      }
      return { frozen: false };
    });
  }

  // P1-4: safely verify the registered Git directory, restore the canonical `gitdir:` pointer,
  // unfreeze the worktree, and record an audit entry.
  async function repairWorktree({ workspaceId }) {
    return withRegistry(async (db, state) => {
      const record = getRecord(db, workspaceId);
      const proof = registrationProof(record);
      const repository = await verifyOriginal(proof);
      const exists = await verifyManagedPath(state, record);
      if (!exists) throw new Error("The managed Worktree directory is missing and cannot be repaired");
      const gitDirectory = proof.identity.gitDirectory;
      if (typeof gitDirectory !== "string" || !path.isAbsolute(gitDirectory) ||
        !isInside(path.join(repository.common, "worktrees"), gitDirectory)) {
        throw new Error("The registered Worktree Git directory is outside the repository");
      }
      if (await directoryIdentity(gitDirectory) !== proof.identity.admin) {
        throw new Error("The registered Worktree Git directory identity changed and cannot be trusted");
      }
      const registration = await linkedWorktree(record);
      if (!registration || registration.branch !== record.branch_ref) {
        throw new Error("The Worktree is no longer registered on its managed branch");
      }
      const frozen = frozenRow(db, workspaceId);
      const before = await pointerState(record);
      const previousReason = frozen?.reason ?? (before && !before.ok ? before.reason : "healthy");
      const pointerPath = path.join(record.cwd, ".git");
      const canonicalGitDir = await realDirectory(gitDirectory);
      const canonicalLine = `gitdir: ${canonicalGitDir.replaceAll("\\", "/")}\n`;
      if (!before?.ok) {
        const current = await statIfPresent(pointerPath);
        if (current) {
          if (current.isSymbolicLink() || current.isFile()) {
            if (current.isFile()) await fs.chmod(pointerPath, 0o666).catch(() => undefined);
            await fs.unlink(pointerPath);
          } else if (current.isDirectory()) {
            await fs.rm(pointerPath, { recursive: true, force: false });
          } else {
            throw new Error("Unsupported .git entry in managed Worktree");
          }
        }
        await fs.writeFile(pointerPath, canonicalLine, { encoding: "utf8", flag: "wx", mode: 0o644 });
      }
      const verified = await verifyGitPointer(record.cwd, gitDirectory);
      if (!verified.ok) throw new Error(`Restored Git pointer failed verification (${verified.reason})`);
      if (JSON.stringify(await captureIdentity(repository, record.cwd)) !== record.identity_json) {
        throw new Error("The managed Worktree Git identity changed");
      }
      const auditId = randomUUID();
      const repairedAt = new Date().toISOString();
      await registryTransaction(db, () => {
        db.prepare("DELETE FROM worktree_frozen WHERE workspace_id = ?").run(workspaceId);
        db.prepare("INSERT INTO worktree_audit (audit_id, workspace_id, action, reason, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(auditId, workspaceId, "repair_pointer", previousReason, canonicalGitDir, repairedAt);
      });
      return { ok: true, workspaceId, previousReason, auditId, repairedAt };
    });
  }

  async function listAuditEntries({ workspaceId } = {}) {
    return withRegistry(async (db) => {
      const rows = workspaceId
        ? db.prepare("SELECT * FROM worktree_audit WHERE workspace_id = ? ORDER BY created_at DESC").all(workspaceId)
        : db.prepare("SELECT * FROM worktree_audit ORDER BY created_at DESC LIMIT 100").all();
      return rows.map((row) => ({
        auditId: row.audit_id, workspaceId: row.workspace_id, action: row.action,
        reason: row.reason, detail: row.detail, createdAt: row.created_at,
      }));
    });
  }

  return Object.freeze({
    ...localPreview,
    ...integration,
    ...archiveGc,
    create, list, status, remove, checkPointer, resolveGitBinding, repairWorktree, listAuditEntries,
    async inspectSnapshot({ cwd }) {
      return inspectSnapshot(git, (await repositoryAt(cwd)).root);
    },
    async collectMerged({ workspaceId, isInUse = () => false }) {
      if (await isInUse(workspaceId)) throw new Error("The task Worktree is still in use");
      const record = await status({ workspaceId });
      if (!record.clean || !record.merged || record.locked) throw new Error("Only a clean, unlocked, merged worktree can be collected");
      for (const receipt of await integration.listMerges({ workspaceId })) {
        if (receipt.phase === "applied") await integration.closeMerge(receipt);
      }
      if (await isInUse(workspaceId)) throw new Error("The task Worktree is still in use");
      return remove({ workspaceId });
    },
  });
}

module.exports = { createWorktreeService, worktreeBasePin };
