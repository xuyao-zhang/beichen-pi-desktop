import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyMultiEdit, parseMultiEdit } from "../electron/workspace/multi-edit.cjs";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";
import { createPowerShellHost } from "../electron/workbench/powershell-host.cjs";

const revision = (data) => createHash("sha256").update(data).digest("hex");

async function fixture(t) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "beichen-multi-edit-"));
  const cwd = path.join(root, "project");
  const stateDir = path.join(root, "state");
  await Promise.all([fs.mkdir(cwd), fs.mkdir(stateDir)]);
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  return { cwd, stateDir };
}

function editFile(file, oldText, newText, matches) {
  return { path: file, edits: [{ oldText, newText, ...(matches === undefined ? {} : { matches }) }] };
}

test("exact ordered MultiEdit preserves UTF-8 BOM, original line endings and file modes in one transaction", async (t) => {
  const current = await fixture(t);
  const a = path.join(current.cwd, "甲.txt");
  const b = path.join(current.cwd, "other.txt");
  const original = Buffer.from("\ufeff标题\r\ncolour\r\n尾\r\n");
  await fs.writeFile(a, original);
  await fs.writeFile(b, "red|red\n");
  if (process.platform !== "win32") await fs.chmod(a, 0o751);
  const mode = (await fs.stat(a)).mode;
  let checkpoint;
  const result = await applyMultiEdit({ ...current, input: { files: [
    { path: "甲.txt", revision: revision(original), edits: [
      { oldText: "标题\r\ncolour", newText: "标题\r\n颜色" },
      { oldText: "颜色\r\n尾", newText: "新行 🧪\r\n尾" },
    ] },
    editFile("other.txt", "red", "$&", 2),
  ] }, beforeCommit: (entry) => { checkpoint = entry; } });
  assert.deepEqual(checkpoint, { cwd: current.cwd, paths: ["甲.txt", "other.txt"] });
  const bytes = await fs.readFile(a);
  assert.deepEqual(bytes, Buffer.from("\ufeff标题\r\n新行 🧪\r\n尾\r\n"));
  assert.equal((await fs.stat(a)).mode, mode);
  assert.equal(await fs.readFile(b, "utf8"), "$&|$&\n");
  assert.deepEqual(result.changes, [
    { path: "甲.txt", replacements: 2, revision: revision(bytes) },
    { path: "other.txt", replacements: 2, revision: revision("$&|$&\n") },
  ]);
});

test("missing, ambiguous and overlapping exact contexts abort before any file changes", async (t) => {
  const current = await fixture(t);
  const first = path.join(current.cwd, "first.txt");
  const second = path.join(current.cwd, "second.txt");
  await fs.writeFile(first, "pass\n");
  await fs.writeFile(second, "aaa\nred\nred\n");
  for (const later of [editFile("second.txt", "missing", "new"), editFile("second.txt", "red", "blue"), editFile("second.txt", "aa", "b", 2)]) {
    await assert.rejects(applyMultiEdit({ ...current, input: { files: [editFile("first.txt", "pass", "done"), later] },
      beforeCommit: () => assert.fail("Preflight failure reached checkpoint") }), { code: "multi_edit_context" });
    assert.equal(await fs.readFile(first, "utf8"), "pass\n");
    assert.equal(await fs.readFile(second, "utf8"), "aaa\nred\nred\n");
  }
  const duplicate = [editFile("first.txt", "pass", "ok"), editFile("./first.txt", "pass", "done")];
  assert.throws(() => parseMultiEdit({ files: duplicate }), { code: "multi_edit_duplicate" });
  await assert.rejects(applyMultiEdit({ ...current, input: { files: [{ ...duplicate[0], revision: "0".repeat(64) }] } }), { code: "multi_edit_stale" });
  assert.equal(await fs.readFile(first, "utf8"), "pass\n");
});

test("recoverable MultiEdit preserves independently changed bytes and aborts before commit", async (t) => {
  const current = await fixture(t);
  const first = path.join(current.cwd, "first.txt");
  const second = path.join(current.cwd, "second.txt");
  await fs.writeFile(first, "pass\n");
  await fs.writeFile(second, "second\n");
  const input = { files: [editFile("first.txt", "pass", "done"), editFile("second.txt", "second", "changed")] };
  await assert.rejects(applyMultiEdit({ ...current, input, beforeCommit: () => fs.writeFile(second, "external\n") }), /changed after preview/);
  assert.equal(await fs.readFile(first, "utf8"), "pass\n");
  assert.equal(await fs.readFile(second, "utf8"), "external\n");
  const signal = new AbortController();
  await assert.rejects(applyMultiEdit({ ...current, signal: signal.signal, input: { files: [input.files[0]] },
    beforeCommit: () => signal.abort() }), { name: "AbortError" });
  assert.equal(await fs.readFile(first, "utf8"), "pass\n");
  assert.throws(() => parseMultiEdit({ files: [editFile(".codex/sessions/private.txt", "x", "y")] }), { code: "multi_edit_path" });
  const target = path.join(current.stateDir, "private.txt");
  await fs.writeFile(target, "pass\n");
  await fs.link(target, path.join(current.cwd, "link.txt"));
  await assert.rejects(applyMultiEdit({ ...current, input: { files: [editFile("link.txt", "pass", "oops")] } }), { code: "multi_edit_file" });
  assert.equal(await fs.readFile(target, "utf8"), "pass\n");
});

test("MultiEdit shares the real Windows managed Worktree lease with native shell", {
  skip: process.platform !== "win32" || process.arch !== "x64",
}, async (t) => {
  const current = await fixture(t);
  const git = (...args) => execFileSync("git", args, { cwd: current.cwd, windowsHide: true, stdio: "pipe", env: {
    ...process.env, GIT_CONFIG_GLOBAL: "NUL", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
  } });
  git("init", "--initial-branch=main");
  await fs.writeFile(path.join(current.cwd, "code.txt"), "original code\n");
  git("add", "code.txt");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "commit", "-m", "Fixture");
  const worktree = await createWorktreeService({ stateDir: current.stateDir }).create({ cwd: current.cwd, title: "MultiEdit fixture" });
  const helperPath = path.join(current.stateDir, "native", "beichen-windows-sandbox.exe");
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const build = fileURLToPath(new URL("../tools/build-windows-sandbox.ps1", import.meta.url));
  execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", build, "-OutputPath", helperPath],
    { windowsHide: true, stdio: "pipe", timeout: 15_000 });
  const host = createPowerShellHost({ stateDir: current.stateDir, sessionDatabase: path.join(current.stateDir, "unused.sqlite"),
    helperPath });
  const staged = path.join(worktree.cwd, "code.txt");
  const original = await fs.readFile(staged);
  const input = { files: [editFile("code.txt", "original", "updated")] };
  const command = () => applyMultiEdit({ ...current, cwd: worktree.cwd, input, withNativeLease: host.withWorkspaceWriteLease });
  await host.withManagedWorktreeLease(worktree.workspaceId, async () => {
    await assert.rejects(command(), /already has a running sandbox command/);
    assert.deepEqual(await fs.readFile(staged), original);
  });
  assert.equal((await command()).changes[0].path, "code.txt");
  assert.equal((await fs.readFile(staged, "utf8")).trim(), "updated code");
  assert.equal((await fs.readFile(path.join(current.cwd, "code.txt"), "utf8")).trim(), "original code");
});
