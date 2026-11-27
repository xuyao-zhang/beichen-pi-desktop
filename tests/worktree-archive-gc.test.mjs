import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";
import { createWorkspaceLifecycleEvents } from "../electron/workspace/archive-gc.cjs";
import { createSandboxRunner } from "../electron/sandbox/windows-sandbox.cjs";
import { WorkbenchStore } from "../electron/workbench/store.cjs";
import { registerWorktreeArchiveIpc } from "../electron/workbench/worktree-archive-ipc.cjs";

const exec = promisify(execFile);
const isWindows = process.platform === "win32" && process.arch === "x64";
const windows = process.env.SystemRoot || "C:\\Windows";
const script = fileURLToPath(new URL("../tools/build-windows-sandbox.ps1", import.meta.url));

function sha(bytes) { return createHash("sha256").update(bytes).digest("hex"); }

async function git(cwd, ...args) {
  const { stdout } = await exec("git", ["-C", cwd, ...args], {
    windowsHide: true, env: {
      ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    },
  });
  return stdout.trimEnd();
}

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const scratch = await fs.mkdtemp(path.join(parent, "beichen-worktree-archive-"));
  const repo = path.join(scratch, "source fixture");
  const stateDir = path.join(scratch, "app-state", "workspace");
  await fs.mkdir(repo);
  await git(repo, "init", "-b", "main");
  await git(repo, "config", "user.name", "Archive Fixture");
  await git(repo, "config", "user.email", "archive@example.invalid");
  await git(repo, "config", "commit.gpgsign", "false");
  await git(repo, "config", "core.autocrlf", "false");
  await fs.mkdir(path.join(repo, "nested"));
  await fs.writeFile(path.join(repo, "nested", "base.txt"), "base fixture\n");
  await fs.writeFile(path.join(repo, ".gitignore"), "private-output/\n");
  await git(repo, "add", ".");
  await git(repo, "commit", "-m", "fixture baseline");
  const services = [];
  t.after(async () => {
    await Promise.allSettled(services.map((value) => value.dispose()));
    assert.equal(path.dirname(await fs.realpath(scratch)), parent);
    await fs.rm(scratch, { recursive: true, force: true });
  });
  const workspace = createWorktreeService({ stateDir });
  const binding = new Map();
  const checkout = async (title) => {
    const sessionId = randomUUID();
    const value = await workspace.create({ cwd: repo, title, sessionId });
    binding.set(sessionId, { workspaceId: value.workspaceId, cwd: path.join(value.cwd, "nested") });
    return value;
  };
  function events(service, withCollectionFence, options = {}) {
    const event = createWorkspaceLifecycleEvents({
      workspace: service, withCollectionFence, resolveSessionWorkspace: (sessionId) => binding.get(sessionId), ...options,
    });
    services.push(event);
    return event;
  }
  return { scratch, repo, stateDir, workspace, checkout, events };
}

test("session archive restores exact staged and working bytes from SQLite and an immutable Git base on reopen", {
  timeout: 30_000,
}, async (t) => {
  const f = await fixture(t);
  const task = await f.checkout("Archive dirty state");
  await fs.writeFile(path.join(task.cwd, "task.txt"), "committed only in archived task\n");
  await git(task.cwd, "add", ".");
  await git(task.cwd, "commit", "-m", "task history");
  const archivedHead = await git(task.cwd, "rev-parse", "HEAD");
  const stage = Buffer.from([0, 23, 255, 13, 10, 0, 32]);
  const working = Buffer.from([0, 128, 13, 10, 99, 0]);
  const file = path.join(task.cwd, "nested", "base.txt");
  await fs.writeFile(file, stage);
  await git(task.cwd, "add", "--", "nested/base.txt");
  const index = await git(task.cwd, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const untouchedIndex = await fs.readFile(index);
  const stageOid = await git(task.cwd, "rev-parse", ":nested/base.txt");
  await fs.writeFile(file, working);
  await fs.writeFile(path.join(task.cwd, "nested", "chosen.txt"), "selected bytes\r\n");
  await fs.writeFile(path.join(task.cwd, "left.txt"), "unselected bytes");
  await fs.mkdir(path.join(task.cwd, "private-output"));
  await fs.writeFile(path.join(task.cwd, "private-output", "ignored.txt"), "ignored bytes");
  await fs.writeFile(path.join(f.repo, "nested", "base.txt"), "untouched dirty source\n");
  const originalIndex = await fs.readFile(path.join(f.repo, ".git", "index"));

  let archiving = false;
  const withArchiveFence = async (_authority, archive) => {
    assert.equal(archiving, false);
    archiving = true;
    try { return await archive(); } finally { archiving = false; }
  };
  const rejected = f.events(f.workspace, () => assert.fail("Failed session publication must not request removal"), {
    withArchiveFence,
    publishArchive() { throw new Error("Fixture metadata transaction was rejected"); },
  });
  const snapshot = { untrackedPaths: ["nested/chosen.txt"] };
  await assert.rejects(rejected.sessionArchived({ sessionId: task.sessionId, snapshot }), /metadata transaction/);
  assert.deepEqual(await f.workspace.listWorktreeCollections({ workspaceId: task.workspaceId }), []);
  const bridge = f.events(f.workspace, (_target, collect) => {
    assert.equal(archiving, false);
    return collect();
  }, { withArchiveFence, publishArchive() { assert.equal(archiving, true); } });
  const { archive, collection } = await bridge.sessionArchived({
    sessionId: task.sessionId, snapshot,
  });
  assert.equal(archive.head, archivedHead);
  const alternateRepo = path.join(f.scratch, "separate-project");
  await fs.mkdir(alternateRepo);
  await git(alternateRepo, "init", "-b", "main");
  assert.deepEqual(await f.workspace.listWorktreeArchives({ cwd: alternateRepo }), []);
  assert.deepEqual(await f.workspace.listWorktreeCollections({ cwd: alternateRepo }), []);
  await assert.rejects(f.workspace.restoreWorktreeArchive({ archiveId: archive.archiveId, projectCwd: alternateRepo }), /different Git project/);
  assert.deepEqual(await f.workspace.listWorktreeArchives({ cwd: f.repo }), [archive]);
  assert.deepEqual(await f.workspace.listWorktreeArchives({ cwd: task.cwd }), [archive]);
  assert.match(archive.checksum, /^[a-f\d]{64}$/);
  assert.deepEqual(archive.snapshot.stagedPaths, ["nested/base.txt"]);
  assert.deepEqual(archive.snapshot.unstagedPaths, ["nested/base.txt"]);
  assert.deepEqual(archive.snapshot.untrackedPaths, ["nested/chosen.txt"]);
  assert.equal(archive.snapshot.omittedUntrackedCount, 1);
  assert.equal(collection.state, "refused");
  assert.equal(collection.reason, "checkout-dirty");
  assert.deepEqual(await fs.readFile(index), untouchedIndex);
  assert.deepEqual(await fs.readFile(file), working);
  assert.equal(await git(f.repo, "rev-parse", "refs/beichen/archives/" + archive.archiveId), archivedHead);

  const repeated = await f.workspace.archiveWorktree({ workspaceId: task.workspaceId, sessionId: task.sessionId,
    sessionCwd: path.join(task.cwd, "nested"), snapshot: { untrackedPaths: ["nested/chosen.txt"] } });
  assert.equal(repeated.archiveId, archive.archiveId);
  await assert.rejects(f.workspace.archiveWorktree({ workspaceId: task.workspaceId, snapshot: { untrackedPaths: ["private-output/ignored.txt"] } }), /unignored untracked/);
  await fs.writeFile(file, "independent edit after archive");
  await git(task.cwd, "add", "--", "nested/base.txt");
  await git(task.cwd, "commit", "-m", "later task history");
  const later = await git(task.cwd, "rev-parse", "HEAD");
  assert.notEqual(later, archivedHead);
  const loose = path.join(f.repo, ".git", "objects", stageOid.slice(0, 2), stageOid.slice(2));
  assert.ok((await fs.stat(loose)).isFile());
  await fs.unlink(loose);

  const reopened = createWorktreeService({ stateDir: f.stateDir });
  assert.deepEqual(await reopened.listWorktreeArchives({ workspaceId: task.workspaceId }), [archive]);
  const { worktree, selectedCwd } = await reopened.restoreWorktreeArchive({ archiveId: archive.archiveId });
  assert.notEqual(worktree.workspaceId, task.workspaceId);
  assert.equal(await git(worktree.cwd, "rev-parse", "HEAD"), archivedHead);
  assert.equal(selectedCwd, path.join(worktree.cwd, "nested"));
  assert.equal(await git(worktree.cwd, "rev-parse", ":nested/base.txt"), stageOid);
  assert.equal(sha(await fs.readFile(path.join(worktree.cwd, "nested", "base.txt"))), sha(working));
  assert.equal(await fs.readFile(path.join(worktree.cwd, "nested", "chosen.txt"), "utf8"), "selected bytes\r\n");
  await assert.rejects(fs.lstat(path.join(worktree.cwd, "left.txt")), { code: "ENOENT" });
  await assert.rejects(fs.lstat(path.join(worktree.cwd, "private-output")), { code: "ENOENT" });
  assert.deepEqual(await fs.readFile(path.join(f.repo, ".git", "index")), originalIndex);
  assert.equal(await fs.readFile(path.join(f.repo, "nested", "base.txt"), "utf8"), "untouched dirty source\n");
  assert.equal(await git(task.cwd, "rev-parse", "HEAD"), later);
  const database = new DatabaseSync(path.join(f.stateDir, "git-worktrees.sqlite"));
  try {
    database.prepare("UPDATE worktree_archive_data SET data=? WHERE archive_id=? AND kind='working' AND name=?")
      .run(Buffer.from("corrupted fixture bytes"), archive.archiveId, "nested/base.txt");
  } finally { database.close(); }
  const beforeRefusal = await git(f.repo, "worktree", "list", "--porcelain");
  await assert.rejects(reopened.restoreWorktreeArchive({ archiveId: archive.archiveId }), /read-back verification/);
  assert.equal(await git(f.repo, "worktree", "list", "--porcelain"), beforeRefusal);
});

test("durable auto-collection resumes after reload and waits for all lifecycle holders", { timeout: 25_000 }, async (t) => {
  const f = await fixture(t);
  const task = await f.checkout("Merged task");
  await fs.writeFile(path.join(task.cwd, "result.txt"), "preserve merged result\n");
  await git(task.cwd, "add", ".");
  await git(task.cwd, "commit", "-m", "merge fixture");
  const integration = await f.workspace.prepareMerge({ workspaceId: task.workspaceId, strategy: "squash" });
  const completed = await f.workspace.applyMerge({ mergeId: integration.mergeId });
  const archived = await f.workspace.archiveWorktree({ workspaceId: task.workspaceId });

  const holders = new Set(["foreground", "mission", "terminal", "native"]);
  const fence = async (authority, collect) => {
    assert.equal(authority.workspaceId, task.workspaceId);
    assert.equal(authority.cwd, task.cwd);
    for (const holder of holders) return { held: holder };
    return collect();
  };
  const initial = f.events(f.workspace, fence);
  const closed = await initial.sessionClosed({ sessionId: task.sessionId });
  assert.equal(closed.state, "held");
  assert.equal(closed.reason, "foreground");
  await initial.dispose();

  const reopened = createWorktreeService({ stateDir: f.stateDir });
  const resumed = f.events(reopened, fence);
  assert.equal((await resumed.start())[0].collectionId, closed.collectionId);
  const order = [...holders];
  for (const [index, holder] of order.entries()) {
    holders.delete(holder);
    const receipt = await resumed.released({ workspaceId: task.workspaceId, holder });
    assert.equal(receipt.state, index + 1 === order.length ? "collected" : "held");
    if (holders.size) {
      assert.equal(receipt.reason, order[index + 1]);
      assert.ok((await fs.stat(task.cwd)).isDirectory());
    }
  }
  const [saved] = await reopened.listWorktreeCollections({ workspaceId: task.workspaceId });
  assert.equal(saved.state, "collected");
  assert.equal(saved.collectionId, closed.collectionId);
  await assert.rejects(fs.lstat(task.cwd), { code: "ENOENT" });
  await assert.rejects(fs.lstat(integration.cwd), { code: "ENOENT" });
  await assert.rejects(git(f.repo, "show-ref", "--verify", "--", "refs/heads/" + task.branch));
  assert.equal(await git(f.repo, "rev-parse", "HEAD"), completed.resultHead);
  assert.equal(await fs.readFile(path.join(f.repo, "result.txt"), "utf8"), "preserve merged result\n");
  assert.equal((await reopened.listWorktreeArchives({ workspaceId: task.workspaceId }))[0].archiveId, archived.archiveId);
  const restored = await reopened.restoreWorktreeArchive({ archiveId: archived.archiveId });
  assert.equal(await git(restored.worktree.cwd, "rev-parse", "HEAD"), archived.head);
});

test("auto-collection refuses unmerged code and a physically replaced but still registered checkout", {
  timeout: 25_000,
}, async (t) => {
  const f = await fixture(t);
  const unmerged = await f.checkout("Unmerged");
  await fs.writeFile(path.join(unmerged.cwd, "result.txt"), "keep unmerged bytes");
  await git(unmerged.cwd, "add", ".");
  await git(unmerged.cwd, "commit", "-m", "unmerged");
  const replaced = await f.checkout("Replacement");
  const saved = path.join(f.scratch, "real original Worktree folder");
  await fs.rename(replaced.cwd, saved);
  await fs.mkdir(replaced.cwd);
  await fs.copyFile(path.join(saved, ".git"), path.join(replaced.cwd, ".git"));
  const canary = path.join(replaced.cwd, "unmanaged.txt");
  await fs.writeFile(canary, "independent physical checkout");

  const bridge = f.events(f.workspace, (_authority, collect) => collect());
  const [one, two] = await Promise.all([
    bridge.sessionClosed({ sessionId: unmerged.sessionId }),
    bridge.sessionClosed({ sessionId: replaced.sessionId }),
  ]);
  assert.equal(one.state, "refused");
  assert.equal(one.reason, "branch-unmerged");
  assert.equal(two.state, "refused");
  assert.equal(two.reason, "identity-or-operation-changed");
  assert.equal(await fs.readFile(path.join(unmerged.cwd, "result.txt"), "utf8"), "keep unmerged bytes");
  assert.equal(await fs.readFile(canary, "utf8"), "independent physical checkout");
  assert.ok((await fs.stat(path.join(saved, ".git"))).isFile());
  assert.ok((await git(f.repo, "worktree", "list", "--porcelain")).includes(replaced.branch));

  await git(f.repo, "merge", "--ff-only", unmerged.branch);
  const closedLater = await bridge.sessionClosed({ sessionId: unmerged.sessionId });
  assert.equal(closedLater.state, "collected");
  await assert.rejects(fs.stat(unmerged.cwd), { code: "ENOENT" });
  assert.equal(await fs.readFile(path.join(f.repo, "result.txt"), "utf8"), "keep unmerged bytes");
  assert.equal(await fs.readFile(canary, "utf8"), "independent physical checkout");
});

test("a real Windows native Worktree lease fences automatic removal until released", {
  skip: !isWindows, timeout: 25_000,
}, async (t) => {
  const f = await fixture(t);
  const task = await f.checkout("Native lease");
  const helperPath = path.join(f.scratch, "beichen-windows-sandbox.exe");
  const shell = path.join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await exec(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-OutputPath", helperPath], { windowsHide: true });
  const native = createSandboxRunner({
    stateDir: path.join(f.stateDir, "native-isolation"), helperPath,
    managedWorktrees: { root: path.join(f.stateDir, "git-worktrees"), status: f.workspace.status },
  });
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  const lease = native.withManagedWorktreeLease(task.workspaceId, async () => {
    entered.resolve();
    await released.promise;
  });
  const bridge = f.events(f.workspace, async ({ workspaceId }, run) => {
    try { return await native.withManagedWorktreeLease(workspaceId, run); }
    catch (error) { if (/running sandbox command/.test(error.message)) return { held: "native" }; throw error; }
  });
  try {
    await Promise.race([entered.promise, lease]);
    const held = await bridge.sessionClosed({ sessionId: task.sessionId });
    assert.equal(held.state, "held");
    assert.equal(held.reason, "native");
    assert.ok((await fs.stat(task.cwd)).isDirectory());
  } finally {
    released.resolve();
    await lease;
  }
  const deleted = await bridge.released({ workspaceId: task.workspaceId, holder: "native" });
  assert.equal(deleted.state, "collected");
  await assert.rejects(fs.lstat(task.cwd), { code: "ENOENT" });
});

test("app collection holds a real clean checkout until the authoritative background stores become readable", {
  timeout: 20_000,
}, async (t) => {
  const f = await fixture(t);
  const task = await f.checkout("Background recovery proof");
  const nativeSession = { id: task.sessionId, cwd: path.join(task.cwd, "nested") };
  const store = new WorkbenchStore(path.join(f.scratch, "sessions.sqlite"));
  store.addManagedSession(nativeSession.id, { workspaceId: task.workspaceId, title: task.title });
  let authority = "unknown";
  const handlers = new Map();
  const workbench = { workspace: { lifecycle: f.workspace }, store, removingWorktrees: new Set(), catalog: { find: () => nativeSession },
    isShuttingDown: () => false, hasWindowInWorkspace: () => false, hasWorkspaceMutation: () => false,
    withWorkspaceDirectories: (_directories, operation) => operation() };
  const controller = registerWorktreeArchiveIpc({ ipcMain: { handle: (name, handler) => handlers.set(name, handler), removeHandler: (name) => handlers.delete(name) },
    recordForEvent: () => undefined, getWorkbench: () => workbench, withNativeWorktreeLeases: (_ids, operation) => operation(),
    missionUses: () => false, terminalUses: () => false, readBackgroundLease() {
      if (authority === "corrupt") throw new Error("The fixture's background database cannot be read yet");
      return authority === "unknown" ? undefined : authority === "held";
    } });
  try {
    await controller.foregroundClosed(nativeSession.id);
    const receipt = async () => (await f.workspace.listWorktreeCollections({ workspaceId: task.workspaceId }))[0];
    assert.equal((await receipt()).reason, "authority");
    assert.ok((await fs.stat(task.cwd)).isDirectory());
    authority = "corrupt";
    await controller.foregroundClosed(nativeSession.id);
    assert.equal((await receipt()).state, "held");
    assert.ok((await fs.stat(task.cwd)).isDirectory());
    authority = "held";
    await controller.foregroundClosed(nativeSession.id);
    assert.equal((await receipt()).reason, "mission");
    authority = "released";
    controller.wake();
    const end = Date.now() + 8_000;
    while ((await receipt()).state !== "collected" && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal((await receipt()).state, "collected");
    assert.ok((await f.workspace.listWorktreeArchives({ cwd: f.repo })).some((archive) => archive.sessionId === nativeSession.id));
    await assert.rejects(fs.stat(task.cwd), { code: "ENOENT" });
  } finally {
    await controller.dispose();
    store.close();
  }
});
