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
      GIT_OPTIONAL_LOCKS: "0",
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

test("opt-in snapshots preserve exact staged, unstaged and selected untracked bytes without refreshing the source index", async (t) => {
  const { repository, stateDir, service } = await fixture(t);
  const nested = path.join(repository, "sub dir");
  await fs.mkdir(nested);
  const stage = Buffer.from([0, 0xff, 0x20, 0x0d, 0x0a, 0x11]);
  const working = Buffer.from([0, 0x80, 0x22, 0x00, 0x0d, 0x0a]);
  await fs.writeFile(path.join(nested, "二进制.bin"), stage);
  await git(repository, "add", "--", "sub dir/二进制.bin");
  await git(repository, "rm", "--", "source.txt");
  await fs.writeFile(path.join(repository, "source.txt"), "deliberately untracked after staged deletion\n");
  await fs.writeFile(path.join(nested, "二进制.bin"), working);
  await fs.writeFile(path.join(nested, "intent.txt"), "still unstaged\n");
  await git(repository, "add", "--intent-to-add", "--", "sub dir/intent.txt");
  await fs.writeFile(path.join(nested, "explicit.txt"), Buffer.from([0, 9, 10, 13, 255]));
  await fs.writeFile(path.join(nested, "omitted.txt"), "not selected\n");
  await fs.mkdir(path.join(repository, "private-cache"));
  await fs.writeFile(path.join(repository, "private-cache", "outside-selection.txt"), "ignored\n");

  const originalHead = await git(repository, "rev-parse", "HEAD");
  const originalStatus = await git(repository, "status", "--porcelain=v2", "--untracked-files=all");
  const sourceIndex = await git(repository, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const indexBytes = await fs.readFile(sourceIndex);
  const sourceIndexEntries = await git(repository, "ls-files", "--stage");
  const preview = await service.inspectSnapshot({ cwd: nested });
  assert.deepEqual(preview, {
    baseCommit: originalHead,
    stagedPaths: ["source.txt", "sub dir/二进制.bin"],
    unstagedPaths: ["sub dir/intent.txt", "sub dir/二进制.bin"],
    untrackedPaths: ["source.txt", "sub dir/explicit.txt", "sub dir/omitted.txt"],
  });
  await assert.rejects(service.create({
    cwd: nested, snapshot: { untrackedPaths: ["private-cache/outside-selection.txt"] },
  }), /currently unignored untracked/);
  const result = await service.create({
    cwd: nested, title: "Snapshot", sessionId: "session-snapshot", entryId: "entry-snapshot",
    snapshot: { untrackedPaths: ["source.txt", "sub dir/explicit.txt"] },
  });
  assert.equal(result.baseCommit, originalHead);
  assert.deepEqual(result.snapshot, {
    ...preview, untrackedPaths: ["source.txt", "sub dir/explicit.txt"], omittedUntrackedCount: 1,
    workingBytes: working.length + Buffer.byteLength("still unstaged\n") +
      Buffer.byteLength("deliberately untracked after staged deletion\n") + 5,
  });
  assert.equal(await git(result.cwd, "ls-files", "--stage"), sourceIndexEntries);
  assert.deepEqual(await fs.readFile(path.join(result.cwd, "sub dir", "二进制.bin")), working);
  assert.equal(await fs.readFile(path.join(result.cwd, "source.txt"), "utf8"), "deliberately untracked after staged deletion\n");
  assert.deepEqual(await fs.readFile(path.join(result.cwd, "sub dir", "explicit.txt")), Buffer.from([0, 9, 10, 13, 255]));
  await assert.rejects(fs.lstat(path.join(result.cwd, "sub dir", "omitted.txt")), { code: "ENOENT" });
  await assert.rejects(fs.lstat(path.join(result.cwd, "private-cache")), { code: "ENOENT" });
  assert.deepEqual((await createWorktreeService({ stateDir }).status({ workspaceId: result.workspaceId })).snapshot, result.snapshot);
  assert.equal(await git(repository, "rev-parse", "HEAD"), originalHead);
  assert.equal(await git(repository, "status", "--porcelain=v2", "--untracked-files=all"), originalStatus);
  assert.deepEqual(await fs.readFile(sourceIndex), indexBytes);
  assert.deepEqual(await fs.readFile(path.join(nested, "二进制.bin")), working);
});

test("a concurrent same-status source edit aborts a snapshot and removes only its untouched new Worktree", { timeout: 15000 }, async (t) => {
  const { repository, stateDir, service } = await fixture(t);
  const file = path.join(repository, "source.txt");
  const index = await git(repository, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const originalIndex = await fs.readFile(index);
  const originalWorktrees = await git(repository, "worktree", "list", "--porcelain");
  const originalBranches = await git(repository, "branch", "--format=%(refname)");
  await fs.writeFile(file, "previous uncommitted bytes\n");
  const target = path.join(stateDir, "git-worktrees");
  await fs.mkdir(target, { recursive: true });
  const observation = new AbortController();
  t.after(() => observation.abort());
  const edit = (async () => {
    for await (const change of fs.watch(target, { signal: observation.signal })) {
      if (change.eventType === "rename" && /^[a-f\d-]{36}$/.test(change.filename || "")) {
        await fs.writeFile(file, "concurrent uncommitted edit\n");
        return;
      }
    }
  })();
  await assert.rejects(service.create({ cwd: repository, snapshot: {} }), /working tree changed while preparing the snapshot/);
  await edit;
  assert.deepEqual(await fs.readFile(index), originalIndex);
  assert.equal(await fs.readFile(file, "utf8"), "concurrent uncommitted edit\n");
  assert.deepEqual(await service.list(), []);
  assert.equal(await git(repository, "worktree", "list", "--porcelain"), originalWorktrees);
  assert.equal(await git(repository, "branch", "--format=%(refname)"), originalBranches);
});

test("local preview checks out the task in the actual source checkout and returns using a reopened receipt", { timeout: 20000 }, async (t) => {
  const { repository, stateDir, service } = await fixture(t);
  const task = await service.create({ cwd: repository, title: "Preview task" });
  const original = await git(repository, "rev-parse", "HEAD");
  await fs.writeFile(path.join(task.cwd, "source.txt"), "task preview\n");
  await git(task.cwd, "add", "--", "source.txt");
  await git(task.cwd, "commit", "-m", "preview task");
  const taskHead = await git(task.cwd, "rev-parse", "HEAD");
  const sourceFile = path.join(repository, "source.txt");

  await fs.writeFile(sourceFile, "protect dirty original\n");
  await assert.rejects(service.beginLocalPreview({ workspaceId: task.workspaceId }), /original checkout has local changes/);
  assert.equal(await fs.readFile(sourceFile, "utf8"), "protect dirty original\n");
  assert.equal(await git(repository, "symbolic-ref", "HEAD"), "refs/heads/primary");
  await fs.writeFile(sourceFile, "baseline\n");

  const preview = await service.beginLocalPreview({ workspaceId: task.workspaceId });
  assert.equal(preview.cwd, repository);
  assert.equal(preview.originalHead, original);
  assert.equal(preview.previewHead, taskHead);
  assert.equal(preview.phase, "active");
  assert.equal(preview.position, "preview");
  await assert.rejects(git(repository, "symbolic-ref", "--quiet", "HEAD"));
  assert.equal(await git(repository, "rev-parse", "HEAD"), taskHead);
  assert.equal(await git(task.cwd, "symbolic-ref", "--short", "HEAD"), task.branch);
  assert.equal(await fs.readFile(sourceFile, "utf8"), "task preview\n");
  await assert.rejects(service.remove({ workspaceId: task.workspaceId }), /active local preview/);

  const reopened = createWorktreeService({ stateDir });
  assert.deepEqual(await reopened.listLocalPreviews({ workspaceId: task.workspaceId }), [preview]);
  await fs.writeFile(sourceFile, "protect a new local edit\n");
  await assert.rejects(reopened.returnLocalPreview({ previewId: preview.previewId }), /Save your changes/);
  assert.equal(await fs.readFile(sourceFile, "utf8"), "protect a new local edit\n");
  await fs.writeFile(sourceFile, "task preview\n");
  const returned = await reopened.returnLocalPreview({ previewId: preview.previewId });
  assert.equal(returned.phase, "returned");
  assert.equal(returned.position, "original");
  assert.equal(await git(repository, "symbolic-ref", "HEAD"), "refs/heads/primary");
  assert.equal(await git(repository, "rev-parse", "HEAD"), original);
  assert.equal(await fs.readFile(sourceFile, "utf8"), "baseline\n");
  assert.equal(await fs.readFile(path.join(task.cwd, "source.txt"), "utf8"), "task preview\n");
  assert.deepEqual(await reopened.listLocalPreviews(), []);
});
