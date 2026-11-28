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

test("an opt-in dirty local preview restores the exact Git index and dirty bytes from its durable verified backup", { timeout: 30000 }, async (t) => {
  const { repository, stateDir, service } = await fixture(t);
  const task = await service.create({ cwd: repository, title: "Local trial" });
  const originalHead = await git(repository, "rev-parse", "HEAD");
  const previewHead = await commitText(task.cwd, "source.txt", "task checkout\n", "task preview");
  const sourceFile = path.join(repository, "source.txt");
  const picked = path.join(repository, "picked.txt");
  const left = path.join(repository, "left-untracked.txt");
  const staged = Buffer.from([0, 10, 13, 255, 0, 3]);
  const working = Buffer.from([0, 128, 13, 10, 0, 4]);
  await fs.writeFile(sourceFile, staged);
  await git(repository, "add", "--", "source.txt");
  await fs.writeFile(sourceFile, working);
  await fs.writeFile(picked, "exact selected untracked bytes\r\n");
  await fs.writeFile(left, "leave this location alone\n");
  const sourceIndex = await git(repository, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const indexBytes = await fs.readFile(sourceIndex);
  const status = await git(repository, "status", "--porcelain=v2", "--untracked-files=all");
  const prior = await service.beginLocalPreview({ workspaceId: task.workspaceId, snapshot: { untrackedPaths: ["picked.txt"] } });
  assert.equal(prior.position, "preview");
  assert.equal(prior.hasDirtyBackup, true);
  assert.equal(prior.unselectedUntrackedCount, 1);
  assert.equal(await git(repository, "rev-parse", "HEAD"), previewHead);
  assert.equal(await fs.readFile(sourceFile, "utf8"), "task checkout\n");
  await assert.rejects(fs.lstat(picked), { code: "ENOENT" });
  assert.equal(await fs.readFile(left, "utf8"), "leave this location alone\n");
  assert.equal(await git(task.cwd, "symbolic-ref", "--short", "HEAD"), task.branch);

  const resumed = createWorktreeService({ stateDir });
  const previewEdit = "save this independently created preview edit";
  await fs.writeFile(sourceFile, previewEdit);
  await assert.rejects(resumed.returnLocalPreview({ previewId: prior.previewId }), /Save your changes/);
  assert.equal(await fs.readFile(sourceFile, "utf8"), previewEdit);
  assert.equal(await git(repository, "rev-parse", "HEAD"), previewHead);
  assert.equal((await resumed.localPreviewStatus({ previewId: prior.previewId })).hasDirtyBackup, true);
  const savedEdit = path.join(stateDir, "user-saved-preview-edit.txt");
  await fs.copyFile(sourceFile, savedEdit);
  await fs.writeFile(sourceFile, "task checkout\n");

  const returned = await resumed.returnLocalPreview({ previewId: prior.previewId });
  assert.equal(returned.phase, "returned");
  assert.equal(returned.position, "original");
  assert.equal(await git(repository, "symbolic-ref", "HEAD"), "refs/heads/primary");
  assert.equal(await git(repository, "rev-parse", "HEAD"), originalHead);
  assert.deepEqual(await fs.readFile(sourceIndex), indexBytes);
  assert.deepEqual(await fs.readFile(sourceFile), working);
  assert.equal(await fs.readFile(picked, "utf8"), "exact selected untracked bytes\r\n");
  assert.equal(await fs.readFile(left, "utf8"), "leave this location alone\n");
  assert.equal(await fs.readFile(savedEdit, "utf8"), previewEdit);
  assert.equal(await git(repository, "status", "--porcelain=v2", "--untracked-files=all"), status);
  assert.deepEqual(await resumed.listLocalPreviews(), []);
});

test("a refused native checkout restores the parked original without touching the conflicting ignored file", { timeout: 25000 }, async (t) => {
  const { repository, stateDir, service } = await fixture(t);
  const task = await service.create({ cwd: repository, title: "Ignored file conflict" });
  const local = path.join(repository, "private-cache", "local.cfg");
  const target = path.join(task.cwd, "private-cache", "local.cfg");
  await Promise.all([fs.mkdir(path.dirname(local)), fs.mkdir(path.dirname(target))]);
  await fs.writeFile(local, "independent ignored bytes");
  await fs.writeFile(target, "task fixture data");
  await git(task.cwd, "add", "-f", "--", "private-cache/local.cfg");
  await git(task.cwd, "commit", "-m", "tracked path collides with ignored file");
  const original = path.join(repository, "source.txt");
  await fs.writeFile(original, "source index image\n");
  await git(repository, "add", "--", "source.txt");
  await fs.writeFile(original, "source working image\r\n");
  const index = await git(repository, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const indexBytes = await fs.readFile(index);
  await assert.rejects(service.beginLocalPreview({ workspaceId: task.workspaceId, snapshot: {} }), /would be overwritten/);
  assert.equal(await git(repository, "symbolic-ref", "HEAD"), "refs/heads/primary");
  assert.equal(await fs.readFile(original, "utf8"), "source working image\r\n");
  assert.deepEqual(await fs.readFile(index), indexBytes);
  assert.equal(await fs.readFile(local, "utf8"), "independent ignored bytes");
  assert.deepEqual(await createWorktreeService({ stateDir }).listLocalPreviews(), []);
});

test("return can separately park new preview-time edits in a verified recovery Worktree", { timeout: 35000 }, async (t) => {
  const { repository, stateDir, service } = await fixture(t);
  const task = await service.create({ cwd: repository, title: "Return with new edits" });
  const base = await git(repository, "rev-parse", "HEAD");
  const previewHead = await commitText(task.cwd, "source.txt", "task base\n", "task preview");
  const source = path.join(repository, "source.txt");
  await fs.writeFile(source, "original staged\n");
  await git(repository, "add", "--", "source.txt");
  await fs.writeFile(source, "original working\r\n");
  const sourceIndex = await git(repository, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const savedIndex = await fs.readFile(sourceIndex);
  const preview = await service.beginLocalPreview({ workspaceId: task.workspaceId, snapshot: {} });
  await fs.writeFile(source, Buffer.from([1, 0, 255, 13, 10]));
  await git(repository, "add", "--", "source.txt");
  const previewStage = await git(repository, "rev-parse", ":source.txt");
  const previewWorking = Buffer.from([2, 0, 129, 10, 13]);
  await fs.writeFile(source, previewWorking);
  const picked = path.join(repository, "preview-pick.txt");
  await fs.writeFile(picked, "new untracked work\n");
  const saved = await service.returnLocalPreview({ previewId: preview.previewId, savePreviewEdits: {
    untrackedPaths: ["preview-pick.txt"],
  } });
  assert.equal(saved.phase, "returned");
  assert.equal(saved.position, "original");
  assert.ok(saved.recoveryWorkspaceId);
  assert.notEqual(saved.recoveryWorkspaceId, task.workspaceId);
  assert.equal(await git(repository, "symbolic-ref", "HEAD"), "refs/heads/primary");
  assert.equal(await git(repository, "rev-parse", "HEAD"), base);
  assert.equal(await fs.readFile(source, "utf8"), "original working\r\n");
  assert.deepEqual(await fs.readFile(sourceIndex), savedIndex);
  await assert.rejects(fs.lstat(picked), { code: "ENOENT" });
  assert.equal(await fs.readFile(path.join(task.cwd, "source.txt"), "utf8"), "task base\n");
  const reopened = createWorktreeService({ stateDir });
  const recovered = await reopened.status({ workspaceId: saved.recoveryWorkspaceId });
  assert.equal(recovered.baseCommit, previewHead);
  assert.equal(await git(recovered.cwd, "rev-parse", ":source.txt"), previewStage);
  assert.deepEqual(await fs.readFile(path.join(recovered.cwd, "source.txt")), previewWorking);
  assert.equal(await fs.readFile(path.join(recovered.cwd, "preview-pick.txt"), "utf8"), "new untracked work\n");
  assert.equal((await reopened.localPreviewStatus({ previewId: preview.previewId })).recoveryWorkspaceId, recovered.workspaceId);
});

async function commitText(cwd, file, text, message) {
  await fs.writeFile(path.join(cwd, file), text);
  await git(cwd, "add", "--", file);
  await git(cwd, "commit", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

test("squash publishes one reviewed commit and collects only the clean applied Worktree", { timeout: 30000 }, async (t) => {
  const { repository, stateDir, service, scratch } = await fixture(t);
  const task = await service.create({ cwd: repository, title: "Two squashed commits" });
  await commitText(task.cwd, "source.txt", "task source\n", "first task change");
  const taskHead = await commitText(task.cwd, "task.txt", "task work\n", "second task change");
  const targetHead = await commitText(repository, "target.txt", "target only\n", "advanced target");
  const originalFile = path.join(repository, "source.txt");
  await fs.writeFile(originalFile, "dirty original checkout\n");

  const ready = await service.prepareMerge({ workspaceId: task.workspaceId, strategy: "squash", message: "Reviewed squash" });
  assert.equal(ready.phase, "ready");
  assert.equal(ready.targetHead, targetHead);
  assert.equal(ready.taskHead, taskHead);
  assert.notEqual(ready.resultHead, taskHead);
  assert.equal(await git(ready.cwd, "rev-list", "--count", targetHead + "..HEAD"), "1");
  assert.equal(await git(ready.cwd, "log", "-1", "--format=%s"), "Reviewed squash");
  assert.equal(await fs.readFile(path.join(ready.cwd, "target.txt"), "utf8"), "target only\n");
  assert.equal(await fs.readFile(originalFile, "utf8"), "dirty original checkout\n");
  await assert.rejects(service.applyMerge({ mergeId: ready.mergeId }), /clean original working tree/);
  assert.equal(await git(repository, "rev-parse", "HEAD"), targetHead);
  await assert.rejects(service.remove({ workspaceId: task.workspaceId }), /active integration/);
  await fs.writeFile(originalFile, "baseline\n");

  const resumed = createWorktreeService({ stateDir });
  const applied = await resumed.applyMerge({ mergeId: ready.mergeId });
  assert.equal(applied.phase, "applied");
  assert.equal(await git(repository, "rev-parse", "HEAD"), ready.resultHead);
  assert.equal(await git(repository, "rev-parse", "HEAD^"), targetHead);
  assert.equal(await fs.readFile(originalFile, "utf8"), "task source\n");
  assert.equal(await fs.readFile(path.join(repository, "task.txt"), "utf8"), "task work\n");
  assert.equal(await git(task.cwd, "rev-parse", "HEAD"), taskHead);
  assert.equal((await resumed.status({ workspaceId: task.workspaceId })).merged, true);
  assert.equal((await resumed.applyMerge({ mergeId: ready.mergeId })).resultHead, applied.resultHead);

  await assert.rejects(resumed.collectMerged({ workspaceId: task.workspaceId, isInUse: () => true }), /still in use/);
  await fs.writeFile(path.join(task.cwd, "keep.txt"), "protect this independent file\n");
  await assert.rejects(resumed.collectMerged({ workspaceId: task.workspaceId }), /clean, unlocked, merged/);
  await fs.unlink(path.join(task.cwd, "keep.txt"));
  const independentHead = await commitText(ready.cwd, "candidate-only.txt", "save this independent commit\n", "outside receipt");
  await assert.rejects(resumed.collectMerged({ workspaceId: task.workspaceId }), /independently created commits/);
  assert.equal(await git(ready.cwd, "rev-parse", "HEAD"), independentHead);
  await git(ready.cwd, "reset", "--keep", ready.resultHead);
  const canary = path.join(scratch, "unmanaged-canary.txt");
  await fs.writeFile(canary, "unmanaged");
  assert.equal((await resumed.collectMerged({ workspaceId: task.workspaceId })).removed, true);
  await assert.rejects(fs.lstat(task.cwd), { code: "ENOENT" });
  await assert.rejects(fs.lstat(ready.cwd), { code: "ENOENT" });
  assert.equal(await fs.readFile(canary, "utf8"), "unmanaged");
  assert.equal(await git(repository, "rev-parse", "refs/beichen/landed/" + ready.mergeId), taskHead);
  assert.equal((await resumed.mergeStatus({ mergeId: ready.mergeId })).phase, "applied");
});

test("rebase preserves the task commit sequence and refuses to overwrite an advanced target", { timeout: 30000 }, async (t) => {
  const { repository, service } = await fixture(t);
  const task = await service.create({ cwd: repository, title: "Replay two changes" });
  await commitText(task.cwd, "source.txt", "rebase first\n", "one");
  const taskHead = await commitText(task.cwd, "task.txt", "rebase second\n", "two");
  const firstTarget = await commitText(repository, "target.txt", "first target\n", "target one");
  const old = await service.prepareMerge({ workspaceId: task.workspaceId, strategy: "rebase" });
  assert.equal(old.phase, "ready");
  assert.equal(await git(old.cwd, "log", "--reverse", "--format=%s", firstTarget + "..HEAD"), "one\ntwo");
  const newTarget = await commitText(repository, "target.txt", "advanced after review\n", "target two");
  await assert.rejects(service.applyMerge({ mergeId: old.mergeId }), /unchanged target branch/);
  assert.equal(await git(repository, "rev-parse", "HEAD"), newTarget);
  assert.equal((await service.closeMerge({ mergeId: old.mergeId })).phase, "abandoned");
  const fresh = await service.prepareMerge({ workspaceId: task.workspaceId, strategy: "rebase" });
  assert.equal(fresh.phase, "ready");
  assert.equal(await git(fresh.cwd, "log", "--reverse", "--format=%s", newTarget + "..HEAD"), "one\ntwo");
  assert.equal(await git(fresh.cwd, "rev-parse", "HEAD~2"), newTarget);
  const applied = await service.applyMerge({ mergeId: fresh.mergeId });
  assert.equal(await git(repository, "rev-parse", "HEAD"), applied.resultHead);
  assert.equal(await fs.readFile(path.join(repository, "target.txt"), "utf8"), "advanced after review\n");
  assert.equal(await fs.readFile(path.join(repository, "task.txt"), "utf8"), "rebase second\n");
  assert.equal(await git(task.cwd, "rev-parse", "HEAD"), taskHead);
});

for (const strategy of ["squash", "rebase"]) {
  test(`${strategy} resumes an actual conflict after native Git index resolution`, { timeout: 30000 }, async (t) => {
    const { repository, stateDir, service } = await fixture(t);
    const task = await service.create({ cwd: repository, title: "Conflict wording" });
    await commitText(task.cwd, "source.txt", "task side\n", "task owns line");
    const targetHead = await commitText(repository, "source.txt", "target side\n", "target owns line");
    const pending = await service.prepareMerge({ workspaceId: task.workspaceId, strategy });
    assert.equal(pending.phase, "conflicts");
    assert.deepEqual(pending.conflicts, [{ path: "source.txt", base: true, target: true, task: true }]);
    assert.equal((await git(pending.cwd, "ls-files", "--unmerged")).split("\n").length, 3);
    await assert.rejects(service.applyMerge({ mergeId: pending.mergeId }), /completed integration/);
    await assert.rejects(service.closeMerge({ mergeId: pending.mergeId }), /Save pending integration edits/);
    const reopened = createWorktreeService({ stateDir });
    assert.deepEqual((await reopened.mergeStatus({ mergeId: pending.mergeId })).conflicts, pending.conflicts);
    const scope = { mergeId: pending.mergeId, path: "source.txt" };
    await assert.rejects(reopened.resolveMerge({ ...scope, path: "../source.txt", choice: "task" }), /Unsafe workspace path/);
    if (strategy === "squash") {
      await fs.writeFile(path.join(pending.cwd, "source.txt"), "verified edited resolution\n");
      await reopened.resolveMerge({ ...scope, choice: "working" });
    } else {
      await reopened.resolveMerge({ ...scope, choice: "task" });
    }
    assert.equal(await git(pending.cwd, "ls-files", "--unmerged"), "");
    const ready = await reopened.continueMerge({ mergeId: pending.mergeId });
    assert.equal(ready.phase, "ready");
    assert.equal(await git(repository, "rev-parse", "HEAD"), targetHead);
    assert.equal(await fs.readFile(path.join(repository, "source.txt"), "utf8"), "target side\n");
    const landed = await reopened.applyMerge({ mergeId: pending.mergeId });
    assert.equal(landed.phase, "applied");
    assert.equal(await fs.readFile(path.join(repository, "source.txt"), "utf8"),
      strategy === "squash" ? "verified edited resolution\n" : "task side\n");
  });
}

test(".worktreeinclude copies gitignored files into a new Worktree, never links, tracked files or overwrites, and keeps it clean", async (t) => {
  const { repository, scratch, service } = await fixture(t);
  await fs.writeFile(path.join(repository, ".gitignore"), "private-cache/\n.env\n.env.*\nsecrets/\nbuild/\n");
  await git(repository, "add", "--", ".gitignore");
  await git(repository, "commit", "-m", "ignore local files");
  await fs.writeFile(path.join(repository, ".worktreeinclude"), "# local configuration\n.env\nsecrets/\nnot-ignored.txt\nsource.txt\n");
  await fs.writeFile(path.join(repository, ".env"), "API_TOKEN=fixture\n");
  await fs.writeFile(path.join(repository, ".env.local"), "not included\n");
  await fs.mkdir(path.join(repository, "secrets", "nested"), { recursive: true });
  await fs.writeFile(path.join(repository, "secrets", "key.txt"), "key\n");
  await fs.writeFile(path.join(repository, "secrets", "nested", "cert.pem"), "cert\n");
  await fs.mkdir(path.join(repository, "build"));
  await fs.writeFile(path.join(repository, "build", "out.js"), "built\n");
  await fs.writeFile(path.join(repository, "not-ignored.txt"), "untracked but not ignored\n");
  // A junction inside an included folder that points outside the checkout.
  const outside = path.join(scratch, "outside-secrets");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "host-only.txt"), "outside\n");
  await fs.symlink(outside, path.join(repository, "secrets", "linked"), "junction");

  const created = await service.create({ cwd: repository, title: "Include files" });
  assert.deepEqual(created.includes.copied.sort(), [".env", "secrets/key.txt", "secrets/nested/cert.pem"]);
  assert.ok(created.includes.skipped.some((item) => item.path === "not-ignored.txt" && item.reason === "not-ignored"));
  assert.equal(await fs.readFile(path.join(created.cwd, ".env"), "utf8"), "API_TOKEN=fixture\n");
  assert.equal(await fs.readFile(path.join(created.cwd, "secrets", "nested", "cert.pem"), "utf8"), "cert\n");
  for (const absent of [".env.local", "build", "not-ignored.txt", path.join("secrets", "linked")]) {
    await assert.rejects(fs.lstat(path.join(created.cwd, absent)), { code: "ENOENT" }, absent);
  }
  // Unchanged copies keep the Worktree clean; a changed copy makes it dirty again.
  const clean = await service.status({ workspaceId: created.workspaceId });
  assert.equal(clean.ignored, 0);
  assert.equal(clean.clean, true);
  await fs.writeFile(path.join(created.cwd, ".env"), "API_TOKEN=changed\n");
  const changed = await service.status({ workspaceId: created.workspaceId });
  assert.equal(changed.ignored, 1);
  assert.equal(changed.clean, false);
  await fs.writeFile(path.join(created.cwd, ".env"), "API_TOKEN=fixture\n");
  await fs.writeFile(path.join(created.cwd, "secrets", "extra.txt"), "not a copy\n");
  assert.equal((await service.status({ workspaceId: created.workspaceId })).clean, false, "an extra file in an included folder counts");
  await fs.unlink(path.join(created.cwd, "secrets", "extra.txt"));
  assert.equal((await service.status({ workspaceId: created.workspaceId })).clean, true);
  // The source checkout is unchanged.
  assert.equal(await fs.readFile(path.join(repository, ".env"), "utf8"), "API_TOKEN=fixture\n");
  assert.equal(await git(repository, "status", "--porcelain", "--", ".env"), "");

  // Copying never replaces a file that already exists at the destination.
  const { copyWorktreeIncludes } = (await import("../electron/workspace/worktree-include.cjs")).default;
  const target = path.join(scratch, "existing-target");
  await fs.mkdir(target);
  await fs.writeFile(path.join(target, ".env"), "KEEP=mine\n");
  const runGit = async (directory, args, valid = [], input) => {
    const child = execFile("git", ["-C", directory, ...args], { windowsHide: true, encoding: "utf8" });
    if (input !== undefined) child.stdin.end(input);
    return new Promise((resolve, reject) => {
      let stdout = "";
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.on("close", (code) => (code === 0 || valid.includes(code) ? resolve({ stdout, code }) : reject(new Error("git " + code))));
    });
  };
  const second = await copyWorktreeIncludes(runGit, repository, target);
  assert.ok(second.skipped.some((item) => item.path === ".env" && item.reason === "exists"));
  assert.equal(await fs.readFile(path.join(target, ".env"), "utf8"), "KEEP=mine\n");
  assert.ok(second.copied.some((item) => item.path === "secrets/key.txt"));
});
