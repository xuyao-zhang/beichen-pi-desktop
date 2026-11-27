import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import worktrees from "../electron/workspace/worktree-service.cjs";

const { createWorktreeService } = worktrees;
const execute = promisify(execFile);

async function git(cwd, ...args) {
  const { stdout } = await execute("git", ["-C", cwd, ...args], {
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    },
  });
  return stdout.trimEnd();
}

async function fixture(t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-worktrees-test-"));
  const repository = path.join(scratch, "fixture repo");
  const stateDir = path.join(scratch, "workbench user data");
  await fs.mkdir(repository);
  t.after(() => fs.rm(scratch, { recursive: true, force: true }));
  await git(repository, "init", "-b", "primary");
  await git(repository, "config", "user.name", "Workbench Fixture");
  await git(repository, "config", "user.email", "workbench-fixture@example.invalid");
  await git(repository, "config", "commit.gpgsign", "false");
  await git(repository, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(repository, "source.txt"), "baseline\n");
  await fs.writeFile(path.join(repository, ".gitignore"), "private-cache/\n");
  await git(repository, "add", "--", "source.txt", ".gitignore");
  await git(repository, "commit", "-m", "baseline");
  const service = createWorktreeService({ stateDir });
  return { scratch, repository, stateDir, service };
}

test("managed worktrees create independent branches and retain their IDs across service restart", async (t) => {
  const { repository, stateDir, service } = await fixture(t);
  await fs.writeFile(path.join(repository, "source.txt"), "user change\n");
  await fs.writeFile(path.join(repository, "untracked.txt"), "user work\n");
  const originalStatus = await git(repository, "status", "--porcelain=v2");
  const originalHead = await git(repository, "rev-parse", "HEAD");
  const [one, two] = await Promise.all([
    service.create({ cwd: repository, title: "First branch", sessionId: "session-fixture", entryId: "entry-fixture" }),
    service.create({ cwd: repository, title: "Second branch" }),
  ]);

  assert.notEqual(one.workspaceId, two.workspaceId);
  assert.notEqual(one.cwd, two.cwd);
  assert.match(one.branch, /^agent\/task-first-branch-[a-f0-9]{8}$/);
  assert.equal(one.sessionId, "session-fixture");
  assert.equal(one.entryId, "entry-fixture");
  assert.equal(one.baseCommit, originalHead);
  assert.equal(await git(one.cwd, "symbolic-ref", "--short", "HEAD"), one.branch);
  assert.equal(await git(two.cwd, "symbolic-ref", "--short", "HEAD"), two.branch);
  assert.equal(await fs.readFile(path.join(one.cwd, "source.txt"), "utf8"), "baseline\n");

  await fs.writeFile(path.join(one.cwd, "source.txt"), "first worktree\n");
  await fs.writeFile(path.join(two.cwd, "source.txt"), "second worktree\n");
  await fs.writeFile(path.join(two.cwd, "untracked.txt"), "second only\n");
  await git(one.cwd, "add", "--", "source.txt");
  const reopened = createWorktreeService({ stateDir });
  assert.deepEqual((await reopened.list({ cwd: two.cwd })).map(({ workspaceId }) => workspaceId).sort(),
    [one.workspaceId, two.workspaceId].sort());
  const firstStatus = await reopened.status({ workspaceId: one.workspaceId });
  assert.equal(firstStatus.staged, 1);
  assert.equal(firstStatus.unstaged, 0);
  assert.equal(firstStatus.clean, false);
  const secondStatus = await reopened.status({ workspaceId: two.workspaceId });
  assert.equal(secondStatus.unstaged, 1);
  assert.equal(secondStatus.untracked, 1);
  assert.equal(await git(repository, "status", "--porcelain=v2"), originalStatus);
  assert.equal(await git(repository, "rev-parse", "HEAD"), originalHead);
  assert.equal(await fs.readFile(path.join(repository, "source.txt"), "utf8"), "user change\n");
});

test("only clean merged worktrees are removed from Git and the registry", async (t) => {
  const { repository, service } = await fixture(t);
  const task = await service.create({ cwd: repository, title: "Merge me" });
  const request = { workspaceId: task.workspaceId };
  await fs.writeFile(path.join(task.cwd, "source.txt"), "merged result\n");
  await git(task.cwd, "add", "--", "source.txt");
  await git(task.cwd, "commit", "-m", "task change");
  const taskCommit = await git(task.cwd, "rev-parse", "HEAD");
  assert.equal((await service.status(request)).merged, false);
  await assert.rejects(service.remove(request), /clean, unlocked, merged/);
  assert.equal(await git(task.cwd, "rev-parse", "HEAD"), taskCommit);

  await git(repository, "merge", "--ff-only", task.branch);
  await fs.mkdir(path.join(task.cwd, "private-cache"));
  await fs.writeFile(path.join(task.cwd, "private-cache", "user.txt"), "ignored data");
  const dirty = await service.status(request);
  assert.equal(dirty.ignored, 1);
  assert.equal(dirty.merged, true);
  assert.equal(dirty.clean, false);
  await assert.rejects(service.remove(request), /clean, unlocked, merged/);
  assert.equal(await fs.readFile(path.join(task.cwd, "private-cache", "user.txt"), "utf8"), "ignored data");
  await fs.unlink(path.join(task.cwd, "private-cache", "user.txt"));
  await fs.rmdir(path.join(task.cwd, "private-cache"));

  assert.deepEqual(await service.remove(request), { workspaceId: task.workspaceId, removed: true, branchRemoved: true });
  await assert.rejects(fs.lstat(task.cwd), { code: "ENOENT" });
  await assert.rejects(git(repository, "show-ref", "--verify", "--", `refs/heads/${task.branch}`));
  assert.equal(await git(repository, "rev-parse", "HEAD"), taskCommit);
  assert.equal(await fs.readFile(path.join(repository, "source.txt"), "utf8"), "merged result\n");
  assert.deepEqual(await service.list(), []);
});

test("a locked or substituted worktree cannot be removed through the registry", async (t) => {
  const { repository, scratch, service } = await fixture(t);
  const task = await service.create({ cwd: repository, title: "Protected task" });
  const request = { workspaceId: task.workspaceId };
  await git(repository, "worktree", "lock", task.cwd);
  assert.equal((await service.status(request)).locked, true);
  await assert.rejects(service.remove(request), /clean, unlocked, merged/);
  await git(repository, "worktree", "unlock", task.cwd);

  const outside = path.join(scratch, "unmanaged");
  const moved = `${task.cwd}-fixture-saved`;
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "sentinel.txt"), "outside");
  await fs.rename(task.cwd, moved);
  await fs.symlink(outside, task.cwd, process.platform === "win32" ? "junction" : "dir");
  try {
    await assert.rejects(service.remove(request), /was replaced/);
    assert.equal(await fs.readFile(path.join(outside, "sentinel.txt"), "utf8"), "outside");
  } finally {
    await fs.unlink(task.cwd);
    await fs.rename(moved, task.cwd);
  }
  assert.equal((await service.remove(request)).removed, true);
});

test("managed worktree storage cannot be created inside the source checkout", async (t) => {
  const { repository } = await fixture(t);
  const stateDir = path.join(repository, "user-state");
  const service = createWorktreeService({ stateDir });
  await assert.rejects(service.create({ cwd: repository, title: "Invalid storage" }), /outside the source checkout/);
  await assert.rejects(fs.lstat(stateDir), { code: "ENOENT" });
  assert.equal(await git(repository, "status", "--porcelain=v2"), "");
});

test("a worktree moved by Git keeps its attached branch and files", async (t) => {
  const { repository, service, scratch } = await fixture(t);
  const task = await service.create({ cwd: repository, title: "Moved task" });
  const relocated = path.join(scratch, "relocated");
  await git(repository, "worktree", "move", task.cwd, relocated);
  await assert.rejects(service.remove({ workspaceId: task.workspaceId }), /registered at a different path/);
  assert.equal(await git(relocated, "symbolic-ref", "--short", "HEAD"), task.branch);
  assert.equal(await fs.readFile(path.join(relocated, "source.txt"), "utf8"), "baseline\n");
  assert.equal((await service.list())[0].workspaceId, task.workspaceId);
});
