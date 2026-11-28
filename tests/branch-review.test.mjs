import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const { branchChanges, branchDiff } = require("../electron/workspace/branch-review.cjs");
const run = promisify(execFile);

async function git(cwd, ...args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}
const commit = (cwd, message) => git(cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", message);

test("the Branch scope lists every change since the merge base, committed or not, and matches Git's numstat", async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-branch-review-test-"));
  t.after(async () => {
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  await git(root, "init", "-b", "main");
  await git(root, "config", "core.autocrlf", "false");
  await fs.mkdir(path.join(root, "src"));
  await fs.writeFile(path.join(root, "src", "a.ts"), "one\ntwo\nthree\n");
  await fs.writeFile(path.join(root, "old.txt"), "old\n");
  await git(root, "add", "-A");
  await commit(root, "base");
  assert.deepEqual((await branchChanges(root)).base, null, "on main there is no other base yet");
  await git(root, "checkout", "-q", "-b", "feature");
  await fs.writeFile(path.join(root, "src", "a.ts"), "one\n2\nthree\nfour\n");
  await fs.rm(path.join(root, "old.txt"));
  await fs.writeFile(path.join(root, "src", "b.ts"), "new\n");
  await git(root, "add", "-A");
  await commit(root, "feature work");
  // Main moves on independently; the merge base stays at "base".
  await git(root, "checkout", "-q", "main");
  await fs.writeFile(path.join(root, "main-only.txt"), "main\n");
  await git(root, "add", "-A");
  await commit(root, "main work");
  await git(root, "checkout", "-q", "feature");
  // Uncommitted and untracked work on the branch is included too.
  await fs.writeFile(path.join(root, "src", "b.ts"), "new\nmore\n");
  await fs.writeFile(path.join(root, "notes.md"), "# Notes\nline\n");

  const changes = await branchChanges(root);
  assert.equal(changes.branch, "refs/heads/feature");
  assert.deepEqual(changes.bases, ["refs/heads/main"]);
  assert.equal(changes.base.ref, "refs/heads/main");
  const mergeBase = await git(root, "merge-base", "HEAD", "main");
  assert.equal(changes.base.mergeBase, mergeBase);
  assert.deepEqual(changes.entries.map(({ path: file, worktreeStatus, added, removed }) => [file, worktreeStatus, added, removed]), [
    ["notes.md", "A", 2, 0], ["old.txt", "D", 0, 1], ["src/a.ts", "M", 2, 1], ["src/b.ts", "A", 2, 0],
  ]);
  assert.deepEqual(changes.totals, { files: 4, added: 6, removed: 2, binary: 0, uncounted: 0 });
  // The tracked part equals Git's own numstat against the merge base.
  const numstat = (await git(root, "diff", "--numstat", mergeBase)).split("\n").map((row) => row.split("\t"));
  for (const [added, removed, file] of numstat) {
    const entry = changes.entries.find((item) => item.path === file);
    assert.deepEqual([entry.added, entry.removed], [Number(added), Number(removed)], file);
  }
  assert(!changes.entries.some((entry) => entry.path === "main-only.txt"), "the base branch's own work is not part of this branch");

  const diff = await branchDiff(root, { path: "src/a.ts" });
  assert.deepEqual(diff.hunks.flatMap((hunk) => hunk.lines.map(({ kind, text }) => kind[0] + text)), ["cone", "rtwo", "a2", "cthree", "afour"]);
  assert.equal(diff.canUpdateIndex || diff.canDiscard, false);
  assert.deepEqual(await branchDiff(root, { path: "src/a.ts", knownRevision: diff.revision }),
    { scope: "branch", path: "src/a.ts", staged: false, ignoreWhitespace: false, revision: diff.revision, unchanged: true });
  const fresh = await branchDiff(root, { path: "notes.md" });
  assert.equal(fresh.untracked, true);
  assert.deepEqual(fresh.hunks[0].lines.map(({ text }) => text), ["# Notes", "line"]);
  await assert.rejects(branchDiff(root, { path: "src/a.ts", base: "refs/heads/../../evil" }), /listed base/);
  await assert.rejects(branchDiff(root, { path: "../outside.txt" }));
});
