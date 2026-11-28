import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const { createWorkflowIntegration } = require("../electron/workflows/integration.cjs");
const run = promisify(execFile);

async function git(cwd, ...args) {
  return (await run("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function fixture(t) {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-workflow-integration-test-"));
  t.after(async () => {
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), temporary);
    assert.match(path.basename(resolved), /^beichen-workflow-integration-test-/);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const project = path.join(root, "project");
  const state = path.join(root, "state");
  await fs.mkdir(path.join(project, "src"), { recursive: true });
  await git(root, "init", "-b", "main", project);
  await git(project, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(project, "src", "a.ts"), "export const a = 1;\nexport const keep = true;\n");
  await fs.writeFile(path.join(project, "README.md"), "Fixture\n");
  await git(project, "add", "--", ".");
  await git(project, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "base");
  const base = await git(project, "rev-parse", "HEAD");
  const checkout = async (name) => {
    const directory = path.join(root, "checkouts", name);
    await git(project, "worktree", "add", "-b", "task/" + name, "--", directory, base);
    return directory;
  };
  return { root, project, state, base, checkout, integration: createWorkflowIntegration({ stateDirectory: state }) };
}

test("checkouts combine into one reviewed change that applies to the project all at once, leaving the sources untouched", async (t) => {
  const f = await fixture(t);
  const first = await f.checkout("core");
  const second = await f.checkout("docs");
  await fs.writeFile(path.join(first, "src", "a.ts"), "export const a = 2;\nexport const keep = true;\n");
  await fs.writeFile(path.join(first, "new.txt"), "untracked addition\n");
  await fs.mkdir(path.join(second, "docs"));
  await fs.writeFile(path.join(second, "docs", "b.md"), "# Notes\n");
  const statusBefore = [await git(first, "status", "--porcelain"), await git(second, "status", "--porcelain")];
  const id = randomUUID();
  const ready = await f.integration.prepare({ id, project: f.project, base: f.base, title: "Feature",
    checkouts: [{ root: first, label: "core" }, { root: second, label: "docs" }] });
  assert.equal(ready.state, "ready");
  assert.deepEqual(ready.files.map(({ path: file, added, removed }) => [file, added, removed]),
    [["docs/b.md", 1, 0], ["new.txt", 1, 0], ["src/a.ts", 1, 1]]);
  assert.match(ready.patchSha256, /^[a-f\d]{64}$/);
  assert.equal(await git(ready.directory, "rev-parse", "HEAD"), ready.head);
  assert.equal(await git(ready.directory, "rev-list", "--count", f.base + ".." + ready.head), "1", "one combined commit");
  // The sources' index, files and refs are exactly as the workers left them.
  assert.deepEqual([await git(first, "status", "--porcelain"), await git(second, "status", "--porcelain")], statusBefore);
  assert.equal(await git(f.project, "status", "--porcelain"), "", "nothing changes in the project before apply");

  const applied = await f.integration.apply({ id, project: f.project, base: f.base, head: ready.head, patchSha256: ready.patchSha256 });
  assert.deepEqual(applied, { applied: true });
  assert.equal(await fs.readFile(path.join(f.project, "src", "a.ts"), "utf8"), "export const a = 2;\nexport const keep = true;\n");
  assert.equal(await fs.readFile(path.join(f.project, "docs", "b.md"), "utf8"), "# Notes\n");
  assert.equal(await fs.readFile(path.join(f.project, "new.txt"), "utf8"), "untracked addition\n");
  assert.equal(await git(f.project, "diff", "--cached", "--name-only"), "", "the project index is untouched");

  await f.integration.discard({ id, project: f.project });
  await assert.rejects(fs.stat(ready.directory), { code: "ENOENT" });
  assert.equal(await git(f.project, "for-each-ref", "refs/beichen/"), "");
  assert(!(await git(f.project, "worktree", "list", "--porcelain")).includes(id));
  // A tampered or unknown integration id is refused.
  await assert.rejects(f.integration.apply({ id: "../escape", project: f.project, base: f.base, head: ready.head, patchSha256: ready.patchSha256 }),
    /workflow_integration_invalid/);
});

test("overlapping checkouts stop with the conflicting paths, and a conflicting project edit refuses the apply without changes", async (t) => {
  const f = await fixture(t);
  const left = await f.checkout("left");
  const right = await f.checkout("right");
  await fs.writeFile(path.join(left, "src", "a.ts"), "export const a = 10;\nexport const keep = true;\n");
  await fs.writeFile(path.join(right, "src", "a.ts"), "export const a = 20;\nexport const keep = true;\n");
  const conflictId = randomUUID();
  const conflicted = await f.integration.prepare({ id: conflictId, project: f.project, base: f.base, title: "Overlap",
    checkouts: [{ root: left, label: "left" }, { root: right, label: "right" }] });
  assert.equal(conflicted.state, "conflicts");
  assert.deepEqual(conflicted.conflicts, [{ path: "src/a.ts", from: "right" }]);
  assert.equal(await git(f.project, "status", "--porcelain"), "");
  await f.integration.discard({ id: conflictId, project: f.project });

  const id = randomUUID();
  const ready = await f.integration.prepare({ id, project: f.project, base: f.base, title: "Left only", checkouts: [{ root: left, label: "left" }] });
  assert.equal(ready.state, "ready");
  await fs.writeFile(path.join(f.project, "src", "a.ts"), "export const a = 99;\nexport const keep = true;\n");
  await fs.writeFile(path.join(f.project, "README.md"), "Local edit\n");
  const refused = await f.integration.apply({ id, project: f.project, base: f.base, head: ready.head, patchSha256: ready.patchSha256 });
  assert.deepEqual(refused, { applied: false, conflicts: ["src/a.ts"] });
  assert.equal(await fs.readFile(path.join(f.project, "src", "a.ts"), "utf8"), "export const a = 99;\nexport const keep = true;\n");
  assert.equal(await fs.readFile(path.join(f.project, "README.md"), "utf8"), "Local edit\n");
  // The reviewed patch is pinned: a changed integration checkout is refused.
  await fs.writeFile(path.join(ready.directory, "src", "a.ts"), "tampered\n");
  await git(ready.directory, "-c", "user.name=X", "-c", "user.email=x@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qam", "tamper");
  await assert.rejects(f.integration.apply({ id, project: f.project, base: f.base, head: ready.head, patchSha256: ready.patchSha256 }), /workflow_integration_changed/);
  await f.integration.discard({ id, project: f.project });

  const emptyId = randomUUID();
  const untouched = await f.checkout("untouched");
  const empty = await f.integration.prepare({ id: emptyId, project: f.project, base: f.base, title: "Nothing", checkouts: [{ root: untouched, label: "untouched" }] });
  assert.equal(empty.state, "empty");
  await f.integration.discard({ id: emptyId, project: f.project });
});
