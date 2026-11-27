"use strict";

const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { pathKey, statIfPresent } = require("./workspace-paths.cjs");

const OPERATIONS = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge", "sequencer", "BISECT_LOG"];
const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const BRANCH = "refs/heads/";

function gitLine(stdout) {
  return stdout.replace(/\r?\n$/, "");
}

async function inspectCheckout(git, cwd) {
  const [head, symbolic, status, metadata] = await Promise.all([
    git(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]),
    git(cwd, ["symbolic-ref", "--quiet", "HEAD"], [1]),
    git(cwd, ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=none"]),
    git(cwd, ["rev-parse", "--path-format=absolute", "--absolute-git-dir"]),
  ]);
  const ref = symbolic.code === 0 ? gitLine(symbolic.stdout) : null;
  if (ref && !ref.startsWith(BRANCH)) throw new Error("The original Git branch cannot be verified");
  for (const marker of OPERATIONS) {
    if (await statIfPresent(path.join(gitLine(metadata.stdout), marker))) {
      return { head: gitLine(head.stdout), ref, clean: false };
    }
  }
  return { head: gitLine(head.stdout), ref, clean: status.stdout.length === 0 };
}

function originalPosition(row, checkout) {
  if (row.original_head === checkout.head && row.original_ref === checkout.ref) return "original";
  if (row.preview_head === checkout.head && checkout.ref === null) return "preview";
  return "changed";
}

function previewView(row, checkout) {
  return {
    previewId: row.preview_id, workspaceId: row.workspace_id, cwd: row.cwd,
    originalHead: row.original_head, originalRef: row.original_ref, previewHead: row.preview_head,
    phase: row.phase, position: originalPosition(row, checkout), hasLocalChanges: !checkout.clean,
  };
}

function getPreview(db, previewId) {
  if (typeof previewId !== "string" || !UUID.test(previewId)) throw new Error("Invalid local preview ID");
  const row = db.prepare("SELECT * FROM worktree_previews WHERE preview_id = ?").get(previewId);
  if (!row) throw new Error("Local Worktree preview was not found");
  return row;
}

function createLocalPreviewService({ withRegistry, registryTransaction, git, getRecord, actualStatus, repositoryAt }) {
  async function verifyRoot(cwd, common) {
    const repository = await repositoryAt(cwd);
    if (pathKey(repository.root) !== pathKey(cwd) || pathKey(repository.common) !== pathKey(common)) {
      throw new Error("The original Git checkout was moved or replaced");
    }
  }

  async function observe(row) {
    await verifyRoot(row.cwd, row.common_dir);
    return inspectCheckout(git, row.cwd);
  }

  async function beginLocalPreview({ workspaceId }) {
    return withRegistry(async (db, state) => {
      const task = getRecord(db, workspaceId);
      if (task.phase !== "active") throw new Error("The managed Worktree is not ready for preview");
      const taskStatus = await actualStatus(state, task);
      if (!taskStatus.exists || !taskStatus.registered || !taskStatus.branchMatches || !taskStatus.clean || taskStatus.locked) {
        throw new Error("Commit or save the task Worktree changes before previewing its committed code locally");
      }
      await verifyRoot(task.repository, task.common_dir);
      const original = await inspectCheckout(git, task.repository);
      if (!original.clean) throw new Error("The original checkout has local changes or a Git operation in progress");
      if (!original.ref && original.head === taskStatus.head) throw new Error("The original checkout is already at the requested detached revision");
      const previewId = randomUUID();
      await registryTransaction(db, () => {
        if (db.prepare("SELECT 1 FROM worktree_previews WHERE source_key = ? AND phase <> 'returned'").get(pathKey(task.repository))) {
          throw new Error("Return the existing local preview before starting a new one");
        }
        db.prepare("INSERT INTO worktree_previews VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'prepared', ?)")
          .run(previewId, workspaceId, pathKey(task.repository), task.repository, task.common_dir,
            original.head, original.ref, taskStatus.head, new Date().toISOString());
      });
      try {
        return await registryTransaction(db, async () => {
          const row = getPreview(db, previewId);
          const current = await observe(row);
          if (row.phase !== "prepared" || !current.clean || originalPosition(row, current) !== "original") {
            throw new Error("The original checkout changed before the local preview started");
          }
          await git(row.cwd, ["switch", "--no-overwrite-ignore", "--no-recurse-submodules", "--detach", row.preview_head]);
          const switched = await observe(row);
          if (originalPosition(row, switched) !== "preview" || !switched.clean) {
            throw new Error("The local preview changed during checkout");
          }
          db.prepare("UPDATE worktree_previews SET phase = 'active' WHERE preview_id = ?").run(previewId);
          return previewView({ ...row, phase: "active" }, switched);
        });
      } catch (error) {
        const row = getPreview(db, previewId);
        const current = await observe(row).catch(() => undefined);
        if (row.phase === "prepared" && current?.clean && originalPosition(row, current) === "original") {
          await registryTransaction(db, () => db.prepare("DELETE FROM worktree_previews WHERE preview_id = ? AND phase = 'prepared'").run(previewId));
        }
        throw error;
      }
    });
  }

  async function localPreviewStatus({ previewId }) {
    return withRegistry(async (db) => {
      const row = getPreview(db, previewId);
      return previewView(row, await observe(row));
    });
  }

  async function listLocalPreviews({ workspaceId } = {}) {
    return withRegistry(async (db) => {
      const pending = db.prepare("SELECT * FROM worktree_previews WHERE phase <> 'returned' ORDER BY created_at DESC").all();
      const views = [];
      for (const row of pending) {
        if (workspaceId && row.workspace_id !== workspaceId) continue;
        try {
          views.push(previewView(row, await observe(row)));
        } catch {
          views.push({ ...previewView(row, { clean: false }), position: "changed" });
        }
      }
      return views;
    });
  }

  async function returnLocalPreview({ previewId }) {
    return withRegistry((db) => registryTransaction(db, async () => {
      const row = getPreview(db, previewId);
      const current = await observe(row);
      if (row.phase === "returned") return previewView(row, current);
      const position = originalPosition(row, current);
      if (!current.clean || position === "changed") {
        throw new Error("Local preview checkout changed. Save your changes before returning to the original revision.");
      }
      if (position === "preview") {
        if (row.original_ref) {
          const branch = await git(row.cwd, ["rev-parse", "--verify", row.original_ref]);
          if (gitLine(branch.stdout) !== row.original_head) throw new Error("The original branch moved during the local preview");
          await git(row.cwd, ["switch", "--no-overwrite-ignore", "--no-recurse-submodules", "--no-guess", "--", row.original_ref.slice(BRANCH.length)]);
        } else {
          await git(row.cwd, ["switch", "--no-overwrite-ignore", "--no-recurse-submodules", "--detach", row.original_head]);
        }
      }
      const restored = await observe(row);
      if (originalPosition(row, restored) !== "original" || !restored.clean) throw new Error("The original checkout could not be verified after return");
      db.prepare("UPDATE worktree_previews SET phase = 'returned' WHERE preview_id = ?").run(previewId);
      return previewView({ ...row, phase: "returned" }, restored);
    }));
  }

  return { beginLocalPreview, localPreviewStatus, listLocalPreviews, returnLocalPreview };
}

module.exports = { createLocalPreviewService, inspectCheckout };
