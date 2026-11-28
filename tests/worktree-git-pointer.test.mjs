import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { nativeToolsFixture, POWERSHELL_TOOL, windowsOnly } from "./fixtures/native-tools-rpc.mjs";

// E04: the Worktree's .git pointer. A sandboxed command can write anything in its Worktree, and the pointer names
// the Git directory whose config (core.fsmonitor, hooks, filter drivers) host Git would run at the user's level.
// The kernel keeps the pointer unwritable for every run; host Git never reads it (the registered Git directory is
// passed explicitly); and a pointer that changed anyway freezes the Worktree.
const require = createRequire(import.meta.url);
const exec = promisify(execFile);
const { createWorktreeService } = require("../electron/workspace/worktree-service.cjs");
const review = require("../electron/workspace/review-service.cjs");
const { readGitPointer, verifyGitPointer } = require("../electron/workspace/hardened-git.cjs");
const text = (reply) => reply.result?.content?.map((part) => part.text).join("\n") ?? reply.decision?.reason ?? reply.error ?? "";
const acl = async (file) => (await exec("icacls", [file], { windowsHide: true })).stdout;
// Git hides the pointer file, and Windows refuses to recreate a hidden file: rewrite it in place.
async function rewrite(file, data) {
  const handle = await fs.open(file, "r+");
  try {
    await handle.truncate(0);
    await handle.write(Buffer.from(data), 0, Buffer.byteLength(data), 0);
  } finally { await handle.close(); }
}

test("E04 a sandboxed command cannot write, replace, rename or delete the Worktree's .git pointer", {
  skip: !windowsOnly, timeout: 120_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "notes.md": "notes\n" } });
  const client = await f.start("bypass");
  const pointer = path.join(f.cwd, ".git");
  const [bytes, permissions] = [await fs.readFile(pointer), await acl(pointer)];
  const attempts = await client.tool(POWERSHELL_TOOL, { command: [
    "function Probe($name, [scriptblock]$action) { try { & $action; \"$name=$LASTEXITCODE\" } catch { \"$name=denied\" } }",
    "Probe 'set-content' { Set-Content -LiteralPath .git -Value 'gitdir: evil' -ErrorAction Stop; $global:LASTEXITCODE = 0 }",
    "Probe 'append' { cmd.exe /d /c \"echo gitdir: evil>>.git\" 2>$null }",
    "Probe 'delete' { cmd.exe /d /c \"del /f /a .git\" 2>$null }",
    "Probe 'rename' { cmd.exe /d /c \"ren .git moved-git\" 2>$null }",
    "Probe 'replace' { Set-Content -LiteralPath evil-pointer -Value 'gitdir: evil'; cmd.exe /d /c \"move /y evil-pointer .git\" 2>$null }",
    "Set-Content -LiteralPath inside.txt -Value still-writable",
  ].join("\n") });
  const output = text(attempts);
  assert.equal(attempts.result.details.kernelIsolation, true);
  assert.match(output, /^set-content=denied\r?$/m, output);
  for (const name of ["append", "delete", "rename", "replace"]) assert.match(output, new RegExp(`^${name}=(?:denied|[1-9]\\d*)\\r?$`, "m"), output);
  assert.deepEqual(await fs.readFile(pointer), bytes, "the pointer bytes are unchanged");
  assert.equal(await acl(pointer), permissions, "the pointer's own permissions are restored after the run");
  assert.equal((await fs.readFile(f.file("inside.txt"), "utf8")).trim(), "still-writable");
  const service = createWorktreeService({ stateDir: f.stateDir });
  const status = await service.status({ workspaceId: f.branch.workspaceId });
  assert.equal(status.frozen, undefined);
  assert.equal(status.untracked, 2, "inside.txt and evil-pointer");
});

test("E04 a changed .git pointer freezes the Worktree; host Git never runs the config it names", {
  skip: !windowsOnly, timeout: 120_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "notes.md": "notes\n" } });
  const client = await f.start("bypass");
  const pointer = path.join(f.cwd, ".git");
  const registered = await readGitPointer(f.cwd);
  const canary = path.join(f.outside, "fsmonitor-ran.txt");
  // A standalone Git directory inside the Worktree (files any command there could have written) whose config runs a
  // program. (A linked Git directory would not do: Git reads a linked Worktree's config from the common directory.)
  const evil = path.join(f.cwd, "evil-git");
  await exec("git", ["init", "-q", "--bare", evil], { windowsHide: true });
  const hook = path.join(evil, "monitor.sh");
  await fs.writeFile(hook, `#!/bin/sh\necho ran > "${canary.replaceAll("\\", "/")}"\nexit 1\n`);
  await fs.writeFile(path.join(evil, "config"), `[core]\n\tbare = false\n\tfsmonitor = "${hook.replaceAll("\\", "/")}"\n`);
  const original = await fs.readFile(pointer);
  await rewrite(pointer, `gitdir: ${evil.replaceAll("\\", "/")}\n`);
  assert.deepEqual(await verifyGitPointer(f.cwd, registered), { ok: false, reason: "changed" });

  // Control: an ordinary host Git status in this Worktree runs the program the changed pointer named.
  await exec("git", ["-C", f.cwd, "status", "--porcelain"], { windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).catch(() => undefined);
  assert.equal((await fs.readFile(canary, "utf8")).trim(), "ran", "the control proves the changed pointer is dangerous");
  await fs.rm(canary);

  // The registry: frozen, without running Git in the Worktree.
  const service = createWorktreeService({ stateDir: f.stateDir });
  const status = await service.status({ workspaceId: f.branch.workspaceId });
  assert.equal(status.frozen, true);
  assert.equal(status.frozenReason, "changed");
  assert.equal(status.clean, false);
  assert.deepEqual(await service.checkPointer({ workspaceId: f.branch.workspaceId }), { frozen: true, frozenReason: "changed" });
  // The sandbox refuses the frozen Worktree.
  const refused = await client.tool(POWERSHELL_TOOL, { command: "Get-ChildItem" });
  assert.match(text(refused), /frozen|已冻结/);
  // Even without the desktop's resolver, the Changes panel runs Git with fsmonitor and hooks off.
  review.setManagedWorktreeResolver(undefined);
  await review.listWorkspaceChanges(f.cwd).catch(() => undefined);
  await assert.rejects(fs.stat(canary), { code: "ENOENT" });
  // With it (as in the desktop), the Changes panel's Git goes through the registered Git directory, so it refuses.
  review.setManagedWorktreeResolver((cwd) => service.resolveGitBinding({ cwd }));
  t.after(() => review.setManagedWorktreeResolver(undefined));
  await assert.rejects(review.listWorkspaceChanges(f.cwd), { code: "worktree_frozen" });
  // Restoring the pointer bytes does not thaw it: the person decides what happens to a frozen Worktree.
  await rewrite(pointer, original.toString("utf8"));
  assert.equal((await service.status({ workspaceId: f.branch.workspaceId })).frozen, true);
  await assert.rejects(fs.stat(canary), { code: "ENOENT" }, "no host Git ran the named fsmonitor program");
});

test("host Git for a registered Worktree uses its registered Git directory and never the pointer", {
  skip: !windowsOnly, timeout: 120_000,
}, async (t) => {
  const f = await nativeToolsFixture(t, { files: { "notes.md": "notes\n" } });
  const service = createWorktreeService({ stateDir: f.stateDir });
  const registered = await readGitPointer(f.cwd);
  const binding = await service.resolveGitBinding({ cwd: path.join(f.cwd) });
  assert.equal(path.resolve(binding.gitDir).toLowerCase(), path.resolve(await fs.realpath(registered)).toLowerCase());
  assert.equal(path.resolve(binding.root).toLowerCase(), path.resolve(f.cwd).toLowerCase());
  assert.equal(await service.resolveGitBinding({ cwd: f.source }), undefined, "an ordinary checkout is not a managed Worktree");
  review.setManagedWorktreeResolver((cwd) => service.resolveGitBinding({ cwd }));
  t.after(() => review.setManagedWorktreeResolver(undefined));
  await fs.writeFile(f.file("notes.md"), "notes changed\n");
  const changes = await review.listWorkspaceChanges(f.cwd);
  assert.deepEqual(changes.entries?.map((entry) => entry.path) ?? changes.files?.map((entry) => entry.path), ["notes.md"]);
});
