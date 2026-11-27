import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { registerWorkspaceLifecycleIpc } from "../electron/workbench/workspace-lifecycle-ipc.cjs";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";

const exec = promisify(execFile);

async function git(cwd, ...args) {
  const result = await exec("git", ["-C", cwd, ...args], {
    windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" },
  });
  return result.stdout.trimEnd();
}

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const scratch = await fs.mkdtemp(path.join(parent, "beichen-worktree-lifecycle-ipc-"));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(scratch)), parent);
    await fs.rm(scratch, { recursive: true, force: true });
  });
  const stateDir = path.join(scratch, "app-owned");
  const service = createWorktreeService({ stateDir });
  async function makeRepo(name) {
    const cwd = path.join(scratch, name);
    const nested = path.join(cwd, "selected");
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(path.join(nested, "file.txt"), name + "\n");
    await git(cwd, "init", "-b", "main");
    await git(cwd, "config", "user.name", "Lifecycle Fixture");
    await git(cwd, "config", "user.email", "fixture@example.invalid");
    await git(cwd, "config", "commit.gpgsign", "false");
    await git(cwd, "config", "core.autocrlf", "false");
    await git(cwd, "add", ".");
    await git(cwd, "commit", "-m", "initial fixture");
    return { cwd, nested };
  }
  const first = await makeRepo("first");
  const second = await makeRepo("second");
  const firstRecord = { config: { cwd: first.nested, surface: "codex", routeTier: "full" } };
  const secondRecord = { config: { cwd: second.nested, surface: "codex", routeTier: "full" } };
  const blocked = new Set();
  const controllers = [];
  const handlers = new Map();
  const dispose = registerWorkspaceLifecycleIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), removeHandler: (name) => handlers.delete(name) },
    recordForEvent(event) {
      if (event.sender.id === 1) return firstRecord;
      if (event.sender.id === 2) return secondRecord;
      throw new Error("unregistered sender");
    },
    getService: () => service,
    async withMutation(record, authority, operation) {
      controllers.push(authority);
      if (blocked.has(authority.workspaceId)) throw new Error("Worktree has an active lease");
      return operation();
    },
  });
  t.after(dispose);
  function invoke(route, input, owner = 1) {
    return handlers.get("workbench:lifecycle-" + route)({ sender: { id: owner } }, input);
  }
  return { first, second, firstRecord, secondRecord, service, blocked, controllers, handlers, dispose, invoke };
}

test("lifecycle IPC derives nested source and selected untracked bytes from the authenticated project", { timeout: 20000 }, async (t) => {
  const f = await fixture(t);
  const source = path.join(f.first.nested, "file.txt");
  await fs.writeFile(source, "original staged\n");
  await git(f.first.cwd, "add", "--", "selected/file.txt");
  await fs.writeFile(source, "original working\n");
  const extra = path.join(f.first.nested, "local.txt");
  await fs.writeFile(extra, "only the selected file");
  const preview = await f.invoke("snapshot-preview");
  assert.deepEqual(preview.stagedPaths, ["selected/file.txt"]);
  assert.deepEqual(preview.unstagedPaths, ["selected/file.txt"]);
  assert.deepEqual(preview.untrackedPaths, ["selected/local.txt"]);
  await assert.rejects(f.invoke("create", { cwd: f.second.cwd, snapshot: {} }), /Invalid Worktree lifecycle request/);
  await assert.rejects(f.invoke("snapshot-preview", undefined, 9), /unregistered sender/);
  const { worktree, selectedCwd } = await f.invoke("create", { title: "IPC fixture", snapshot: { untrackedPaths: ["selected/local.txt"] } });
  assert.equal(selectedCwd, path.join(worktree.cwd, "selected"));
  assert.equal(await fs.readFile(path.join(selectedCwd, "local.txt"), "utf8"), "only the selected file");
  assert.equal(await fs.readFile(source, "utf8"), "original working\n");
  assert.equal(f.controllers[0].projectCwd, f.first.nested);
  await f.dispose();
  assert.equal(f.handlers.size, 0);
});

test("real preview and integration receipts cannot cross sender projects and worktree mutation honors the injected lease", {
  timeout: 25000,
}, async (t) => {
  const f = await fixture(t);
  const first = await f.service.create({ cwd: f.first.cwd, title: "Scoped" });
  const second = await f.service.create({ cwd: f.second.cwd, title: "Independently registered" });
  await fs.writeFile(path.join(first.cwd, "selected", "file.txt"), "task commit\n");
  await git(first.cwd, "add", ".");
  await git(first.cwd, "commit", "-m", "preview");
  await assert.rejects(f.invoke("preview-begin", { workspaceId: second.workspaceId }), /does not belong/);
  f.blocked.add(first.workspaceId);
  await assert.rejects(f.invoke("preview-begin", { workspaceId: first.workspaceId }), /active lease/);
  assert.equal(await git(f.first.cwd, "symbolic-ref", "HEAD"), "refs/heads/main");
  f.blocked.clear();
  const preview = await f.invoke("preview-begin", { workspaceId: first.workspaceId });
  assert.equal(preview.position, "preview");
  assert.equal(f.controllers.at(-1).originalCwd, f.first.cwd);
  assert.equal(f.controllers.at(-1).worktreeCwd, first.cwd);
  assert.deepEqual(await f.invoke("preview-list", undefined, 2), []);
  await assert.rejects(f.invoke("preview-return", { previewId: preview.previewId }, 2), /receipt does not belong/);
  assert.equal((await f.invoke("preview-return", { previewId: preview.previewId })).position, "original");

  const ready = await f.invoke("merge-prepare", { workspaceId: first.workspaceId, strategy: "squash" });
  assert.equal(ready.phase, "ready");
  await assert.rejects(f.invoke("merge-status", { mergeId: ready.mergeId }, 2), /receipt does not belong/);
  f.blocked.add(first.workspaceId);
  await assert.rejects(f.invoke("merge-apply", { mergeId: ready.mergeId }), /active lease/);
  assert.equal(f.controllers.at(-1).integrationCwd, ready.cwd);
  f.blocked.clear();
  assert.equal((await f.invoke("merge-apply", { mergeId: ready.mergeId })).phase, "applied");
  assert.equal((await f.invoke("collect", { workspaceId: first.workspaceId })).removed, true);
  assert.equal(await fs.readFile(path.join(f.first.nested, "file.txt"), "utf8"), "task commit\n");
  assert.equal(await fs.readFile(path.join(f.second.nested, "file.txt"), "utf8"), "second\n");
});
