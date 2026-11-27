"use strict";

const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { inspectCheckout } = require("./worktree-local-preview.cjs");
const { inspectWorkspacePath, pathKey, realDirectory, relativePath, statIfPresent } = require("./workspace-paths.cjs");

const OID = /^(?:[a-f\d]{40}|[a-f\d]{64})$/;
const MERGE_ID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const GIT_CONFIG = ["-c", "core.editor=true", "-c", "sequence.editor=true", "-c", "commit.gpgSign=false", "-c", "submodule.recurse=false"];

function singleLine(stdout) {
  return stdout.replace(/\r?\n$/, "");
}

function getMerge(db, mergeId) {
  if (typeof mergeId !== "string" || !MERGE_ID.test(mergeId)) throw new Error("Invalid Worktree integration ID");
  const row = db.prepare("SELECT * FROM worktree_merges WHERE merge_id = ?").get(mergeId);
  if (!row) throw new Error("Worktree integration was not found");
  return row;
}

function mergeView(row, conflicts = []) {
  return {
    mergeId: row.merge_id, workspaceId: row.workspace_id, strategy: row.strategy, cwd: row.cwd,
    taskHead: row.task_head, targetRef: row.target_ref, targetHead: row.target_head,
    phase: row.phase, resultHead: row.result_head, conflicts,
  };
}

function createMergeService({ withRegistry, registryTransaction, git, getRecord, actualStatus, repositoryAt, gitWorktrees }) {
  async function candidateParent(state) {
    const parent = path.join(state.root, "git-merges");
    await fs.mkdir(parent, { mode: 0o700, recursive: true });
    const info = await fs.lstat(parent);
    if (!info.isDirectory() || info.isSymbolicLink() || pathKey(await realDirectory(parent)) !== pathKey(parent)) throw new Error("Invalid managed integration directory");
    return parent;
  }

  async function verifyCandidate(state, row, { optional = false } = {}) {
    const wanted = path.join(await candidateParent(state), row.merge_id);
    if (pathKey(wanted) !== pathKey(row.cwd)) throw new Error("Integration path is outside managed storage");
    const physical = await statIfPresent(wanted);
    const entry = (await gitWorktrees(row)).find((item) => pathKey(item.cwd) === pathKey(wanted));
    if (!physical && !entry && optional) return false;
    if (!physical || !physical.isDirectory() || physical.isSymbolicLink() || entry?.branch || !OID.test(entry?.head) || entry.locked ||
      pathKey(await realDirectory(wanted)) !== pathKey(wanted)) throw new Error("The integration checkout was moved, replaced or locked");
    const identity = await repositoryAt(wanted);
    if (pathKey(identity.root) !== pathKey(wanted) || pathKey(identity.common) !== pathKey(row.common_dir)) throw new Error("The integration Git metadata was replaced");
    return true;
  }

  async function conflictsAt(cwd) {
    const { stdout } = await git(cwd, ["ls-files", "--unmerged", "-z"]);
    const paths = new Map();
    for (const line of stdout.split("\0")) {
      if (!line) continue;
      const fields = /^(100644|100755) ([a-f\d]+) ([1-3])\t([\s\S]+)$/.exec(line);
      if (!fields || !OID.test(fields[2])) throw new Error("Only regular file conflicts can be resolved here");
      const file = relativePath(fields[4]);
      const record = paths.get(file) ?? { path: file, base: false, target: false, task: false };
      record[["", "base", "target", "task"][Number(fields[3])]] = true;
      paths.set(file, record);
    }
    return [...paths.values()].sort((left, right) => left.path.localeCompare(right.path));
  }

  async function finishCandidate(db, row) {
    const state = await inspectCheckout(git, row.cwd);
    if (!state.clean || state.ref !== null || !OID.test(state.head)) throw new Error("The integration result has uncommitted edits or an unfinished Git operation");
    const ancestry = await git(row.cwd, ["merge-base", "--is-ancestor", row.target_head, state.head], [1]);
    if (ancestry.code !== 0) throw new Error("The integration result is not based on the selected target");
    if (row.strategy === "squash" && state.head !== row.target_head) {
      const { stdout } = await git(row.cwd, ["rev-list", "--count", row.target_head + ".." + state.head]);
      if (singleLine(stdout) !== "1") throw new Error("Squash must produce exactly one target commit");
    }
    db.prepare("UPDATE worktree_merges SET phase = 'ready', result_head = ? WHERE merge_id = ?").run(state.head, row.merge_id);
    return mergeView({ ...row, phase: "ready", result_head: state.head });
  }

  async function finishSquash(row) {
    const working = await git(row.cwd, ["diff", "--quiet", "--no-ext-diff"], [1]);
    const untracked = await git(row.cwd, ["ls-files", "--others", "--exclude-standard", "-z"]);
    if (working.code !== 0 || untracked.stdout) throw new Error("Stage or save any remaining changes in the integration checkout");
    const staged = await git(row.cwd, ["diff", "--cached", "--quiet", "--no-ext-diff"], [1]);
    if (staged.code !== 0) await git(row.cwd, [...GIT_CONFIG, "commit", "--no-gpg-sign", "-m", row.message]);
  }

  async function awaitCandidate(db, row, exit) {
    const conflicts = await conflictsAt(row.cwd);
    if (conflicts.length) {
      db.prepare("UPDATE worktree_merges SET phase = 'conflicts' WHERE merge_id = ?").run(row.merge_id);
      return mergeView({ ...row, phase: "conflicts" }, conflicts);
    }
    if (exit.code !== 0) throw new Error("Git stopped without a file conflict. Inspect the preserved integration checkout.");
    if (row.strategy === "squash") await finishSquash(row);
    return finishCandidate(db, row);
  }

  async function prepareMerge({ workspaceId, strategy, message }) {
    if (strategy !== "squash" && strategy !== "rebase") throw new Error("Choose Squash or Rebase");
    if (message !== undefined && (typeof message !== "string" || !message.trim() || message.length > 4096 || message.includes("\0"))) {
      throw new Error("Invalid squash commit message");
    }
    return withRegistry(async (db, state) => {
      const task = getRecord(db, workspaceId);
      const status = await actualStatus(state, task);
      if (task.phase !== "active" || !task.target_ref?.startsWith("refs/heads/") || !status.clean || status.locked || !OID.test(status.head)) {
        throw new Error("Integration needs a clean registered task Worktree and a local target branch");
      }
      const revision = await git(task.repository, ["rev-parse", "--verify", task.target_ref + "^{commit}"]);
      const targetHead = singleLine(revision.stdout);
      if (!OID.test(targetHead)) throw new Error("Invalid target Git commit");
      const bases = (await git(task.repository, ["merge-base", "--all", targetHead, status.head])).stdout.trim().split(/\r?\n/);
      if (bases.length !== 1 || !OID.test(bases[0])) throw new Error("Review the histories before integrating divergent merge bases");
      const mergeId = randomUUID();
      const cwd = path.join(await candidateParent(state), mergeId);
      await registryTransaction(db, () => {
        if (db.prepare("SELECT 1 FROM worktree_merges WHERE workspace_id = ? AND phase IN ('preparing', 'conflicts', 'ready')").get(workspaceId)) {
          throw new Error("Finish or discard the existing Worktree integration first");
        }
        db.prepare("INSERT INTO worktree_merges VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'preparing', NULL, ?)")
          .run(mergeId, workspaceId, cwd, task.repository, task.common_dir, status.head, task.target_ref, targetHead, strategy,
            message?.trim() ?? ("Integrate " + task.title), new Date().toISOString());
      });
      return registryTransaction(db, async () => {
        const row = getMerge(db, mergeId);
        const start = strategy === "squash" ? targetHead : row.task_head;
        await git(task.repository, ["worktree", "add", "--detach", "--", cwd, start]);
        await verifyCandidate(state, row);
        const args = strategy === "squash"
          ? ["merge", "--squash", "--no-commit", "--no-autostash", "--no-overwrite-ignore", row.task_head]
          : ["rebase", "--no-autostash", "--no-update-refs", "--no-autosquash", "--rebase-merges", "--onto", targetHead, bases[0]];
        return awaitCandidate(db, row, await git(cwd, [...GIT_CONFIG, ...args], [1]));
      });
    });
  }

  async function mergeStatus({ mergeId }) {
    return withRegistry(async (db, state) => {
      const row = getMerge(db, mergeId);
      if (row.phase === "applied" || row.phase === "abandoned" || !await verifyCandidate(state, row, { optional: true })) return mergeView(row);
      return mergeView(row, await conflictsAt(row.cwd));
    });
  }

  async function lookupMerge({ mergeId }) {
    return withRegistry((db) => mergeView(getMerge(db, mergeId)));
  }

  async function resolveMerge({ mergeId, path: file, choice }) {
    const name = relativePath(file);
    if (!["target", "task", "working"].includes(choice)) throw new Error("Choose a conflict side or stage the edited file");
    return withRegistry((db, state) => registryTransaction(db, async () => {
      const row = getMerge(db, mergeId);
      if (!["conflicts", "preparing"].includes(row.phase)) throw new Error("This integration has no pending conflict resolution");
      await verifyCandidate(state, row);
      const conflict = (await conflictsAt(row.cwd)).find((entry) => entry.path === name);
      if (!conflict) throw new Error("The file has no unresolved Git index stages");
      const scoped = await inspectWorkspacePath(row.cwd, name);
      if (scoped.info?.nlink > 1) throw new Error("Conflict file is hard-linked");
      if (choice !== "working" && !conflict[choice] || choice === "working" && !scoped.info) {
        await git(row.cwd, ["--literal-pathspecs", "rm", "-f", "--", name]);
      } else {
        if (choice !== "working") await git(row.cwd, ["--literal-pathspecs", "checkout", choice === "target" ? "--ours" : "--theirs", "--", name]);
        await git(row.cwd, ["--literal-pathspecs", "add", "--", name]);
      }
      db.prepare("UPDATE worktree_merges SET phase = 'conflicts' WHERE merge_id = ?").run(mergeId);
      return mergeView({ ...row, phase: "conflicts" }, await conflictsAt(row.cwd));
    }));
  }

  async function continueMerge({ mergeId }) {
    return withRegistry((db, state) => registryTransaction(db, async () => {
      const row = getMerge(db, mergeId);
      if (row.phase === "ready") return mergeView(row);
      if (!["conflicts", "preparing"].includes(row.phase)) throw new Error("This integration cannot continue");
      await verifyCandidate(state, row);
      const conflicts = await conflictsAt(row.cwd);
      if (conflicts.length) return mergeView({ ...row, phase: "conflicts" }, conflicts);
      if (row.phase === "preparing") throw new Error("Inspect the unfinished integration checkout before starting a new integration");
      if (row.strategy === "rebase") {
        const current = await inspectCheckout(git, row.cwd);
        if (current.clean) {
          if (current.head === row.task_head && row.task_head !== row.target_head &&
              (await git(row.cwd, ["merge-base", "--is-ancestor", row.target_head, current.head], [1])).code !== 0) {
            throw new Error("The pending Git rebase has no applied result");
          }
        } else {
          return awaitCandidate(db, row, await git(row.cwd, [...GIT_CONFIG, "rebase", "--continue"], [1]));
        }
      } else {
        await finishSquash(row);
      }
      return finishCandidate(db, row);
    }));
  }

  async function applyMerge({ mergeId }) {
    return withRegistry((db, state) => registryTransaction(db, async () => {
      const row = getMerge(db, mergeId);
      if (row.phase === "applied") return mergeView(row);
      if (row.phase !== "ready" || !OID.test(row.result_head)) throw new Error("Review a completed integration result before applying it");
      const task = getRecord(db, row.workspace_id);
      const taskStatus = await actualStatus(state, task);
      if (!taskStatus.clean || taskStatus.locked || taskStatus.head !== row.task_head) throw new Error("The task Worktree changed after integration preparation");
      await verifyCandidate(state, row);
      const candidate = await inspectCheckout(git, row.cwd);
      if (!candidate.clean || candidate.head !== row.result_head || candidate.ref !== null) throw new Error("The integration checkout changed after review");
      if (db.prepare("SELECT 1 FROM worktree_previews WHERE source_key = ? AND phase <> 'returned'").get(pathKey(row.repository))) {
        throw new Error("Return the active local preview before applying integration");
      }
      const original = await repositoryAt(row.repository);
      if (pathKey(original.root) !== pathKey(row.repository) || pathKey(original.common) !== pathKey(row.common_dir)) {
        throw new Error("The original checkout was moved or replaced");
      }
      const checked = await inspectCheckout(git, row.repository);
      if (!checked.clean || checked.ref !== row.target_ref || ![row.target_head, row.result_head].includes(checked.head)) {
        throw new Error("Check out the unchanged target branch with a clean original working tree before applying");
      }
      const archiveRef = "refs/beichen/landed/" + mergeId;
      const prior = await git(row.repository, ["rev-parse", "--verify", "--quiet", archiveRef], [1]);
      if (prior.code === 1) await git(row.repository, ["update-ref", archiveRef, row.task_head, "0".repeat(row.task_head.length)]);
      else if (singleLine(prior.stdout) !== row.task_head) throw new Error("The integration history receipt has changed");
      if (checked.head !== row.result_head) {
        await git(row.repository, [...GIT_CONFIG, "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", row.result_head]);
      }
      const applied = await inspectCheckout(git, row.repository);
      if (applied.head !== row.result_head || applied.ref !== row.target_ref || !applied.clean) {
        throw new Error("Git target changed during integration. The reviewed result remains available for inspection.");
      }
      db.prepare("UPDATE worktree_merges SET phase = 'applied' WHERE merge_id = ?").run(mergeId);
      return mergeView({ ...row, phase: "applied" });
    }));
  }

  async function closeMerge({ mergeId }) {
    return withRegistry((db, state) => registryTransaction(db, async () => {
      const row = getMerge(db, mergeId);
      if (row.phase === "abandoned") return mergeView(row);
      if (await verifyCandidate(state, row, { optional: true })) {
        const { stdout } = await git(row.cwd, ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignored=matching"]);
        const checkout = await inspectCheckout(git, row.cwd);
        if (stdout || !checkout.clean) {
          throw new Error("Save pending integration edits before removing this checkout");
        }
        const expected = row.result_head ?? (row.strategy === "squash" ? row.target_head : row.task_head);
        if (checkout.head !== expected) throw new Error("The integration checkout contains independently created commits");
        await git(row.repository, ["worktree", "remove", "--", row.cwd]);
      }
      if (row.phase === "applied") return mergeView(row);
      db.prepare("UPDATE worktree_merges SET phase = 'abandoned' WHERE merge_id = ?").run(mergeId);
      return mergeView({ ...row, phase: "abandoned" });
    }));
  }

  async function listMerges({ workspaceId } = {}) {
    return withRegistry((db) => {
      const rows = workspaceId ? db.prepare("SELECT * FROM worktree_merges WHERE workspace_id = ? ORDER BY created_at DESC").all(workspaceId)
        : db.prepare("SELECT * FROM worktree_merges ORDER BY created_at DESC").all();
      return rows.map((row) => mergeView(row));
    });
  }

  return { prepareMerge, lookupMerge, mergeStatus, resolveMerge, continueMerge, applyMerge, closeMerge, listMerges };
}

module.exports = { createMergeService };
