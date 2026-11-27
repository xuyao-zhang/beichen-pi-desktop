import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { withWorkspaceImageLease } from "../electron/workspace/apply-patch.cjs";
import { createGit, resolveGitExecutable } from "../electron/git-publish/git.cjs";
import { GitCommitService } from "../electron/git-publish/commit.cjs";

async function fixture(t, options = {}) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "beichen-git-publish-test-"));
  const cwd = path.join(root, "source");
  const stateDir = path.join(root, "data");
  const workspaceStateDir = path.join(root, "workbench");
  await fs.mkdir(cwd);
  const git = createGit({ executable: await resolveGitExecutable(), configNoSystem: true, configGlobal: path.join(root, "missing-git-config") });
  const run = (args, extra) => git(cwd, args, extra);
  await run(["init", "--initial-branch=main"]);
  await run(["config", "user.name", "Workbench Fixture"]);
  await run(["config", "user.email", "fixture@invalid"]);
  await run(["config", "core.autocrlf", "false"]);
  const p = (name) => path.join(cwd, name);
  await fs.writeFile(p("selected.txt"), "approved baseline\n");
  await fs.writeFile(p("independent.txt"), "independent baseline\n");
  if (!options.unborn) {
    await run(["add", "--", "selected.txt", "independent.txt"]);
    await run(["commit", "-qm", "Baseline"]);
    await fs.writeFile(p("selected.txt"), "approved staged text\n");
    await fs.writeFile(p("independent.txt"), "independent unfinished work\n");
  }
  await run(["add", "--", "selected.txt"]);
  let service = new GitCommitService({ git, stateDir, workspaceStateDir });
  t.after(async () => {
    service.store.close();
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, cwd, stateDir, workspaceStateDir, git, run, p, scope: { cwd, sessionId: "native-session" },
    get service() { return service; },
    reopen() { service.store.close(); service = new GitCommitService({ git, stateDir, workspaceStateDir }); return service; },
  };
}

test("approval commits the exact staged tree and selected message while preserving native index and independent working files", async (t) => {
  const f = await fixture(t);
  const old = (await f.run(["rev-parse", "HEAD"])).text();
  const nativeIndex = f.p(".git/index");
  const indexBefore = await fs.readFile(nativeIndex);
  const proposal = await f.service.preview(f.scope, { message: "修复 selected file\r\n\r\nReviewed staged change." });
  assert.equal(proposal.status, "preview");
  assert.equal(proposal.head, old);
  assert.equal(proposal.ref, "refs/heads/main");
  assert.deepEqual(proposal.changes, [{ status: "M", path: "selected.txt" }]);
  assert.match(proposal.author, /Workbench Fixture/);
  assert.equal(proposal.message, "修复 selected file\n\nReviewed staged change.\n");
  assert.equal((await f.run(["rev-parse", "HEAD"])).text(), old);
  assert.deepEqual(await fs.readFile(nativeIndex), indexBefore);
  const fakedApproval = { id: proposal.id, fingerprint: "0".repeat(64) };
  await assert.rejects(f.service.confirm(f.scope, fakedApproval), /git_publish_approval_invalid/);
  await assert.rejects(f.service.confirm({ ...f.scope, sessionId: "sibling-session" }, proposal), /git_publish_not_found/);
  await fs.writeFile(f.p("independent.txt"), "external edit retained\n");
  const applied = await f.service.confirm(f.scope, proposal);
  assert.equal(applied.status, "applied", applied.issue);
  assert.equal(applied.receipt.tree, proposal.tree);
  assert.equal(applied.receipt.oid, (await f.run(["rev-parse", "HEAD"])).text());
  const commit = (await f.run(["cat-file", "commit", applied.receipt.oid])).output.toString("utf8");
  assert(commit.endsWith("\n\n" + proposal.message));
  assert(commit.includes("parent " + old));
  assert.equal((await f.run(["show", "HEAD:selected.txt"])).text(), "approved staged text");
  assert.equal((await f.run(["show", "HEAD:independent.txt"])).text(), "independent baseline");
  assert.equal(await fs.readFile(f.p("independent.txt"), "utf8"), "external edit retained\n");
  assert.deepEqual(await fs.readFile(nativeIndex), indexBefore);
  assert.deepEqual(await f.reopen().confirm(f.scope, proposal), applied);
});

test("reviewed index or branch drift, a stale session, and a real workspace lease all fence native ref updates", async (t) => {
  const f = await fixture(t);
  const original = (await f.run(["rev-parse", "HEAD"])).text();
  const first = await f.service.preview(f.scope, { message: "Review staging" });
  await fs.writeFile(f.p("selected.txt"), "new staged bytes require review\n");
  await f.run(["add", "--", "selected.txt"]);
  await assert.rejects(f.service.confirm(f.scope, first), /git_publish_index_or_checkout_changed/);
  const next = await f.service.preview(f.scope, { message: "Review another branch" });
  await f.run(["switch", "-c", "sibling"]);
  await assert.rejects(f.service.confirm(f.scope, next), /git_publish_index_or_checkout_changed/);
  const active = await f.service.preview(f.scope, { message: "Review current branch" });
  await assert.rejects(f.service.confirm({ ...f.scope, assertCurrent() { throw new Error("native session changed"); } }, active), /native session changed/);
  await withWorkspaceImageLease({ cwd: f.cwd, stateDir: f.workspaceStateDir }, async () => {
    await assert.rejects(f.service.confirm(f.scope, active), /Another process is applying or recovering/);
  });
  assert.equal((await f.run(["rev-parse", "refs/heads/main"])).text(), original);
  assert.equal((await f.run(["rev-parse", "refs/heads/sibling"])).text(), original);
});

test("initial branch commits work and configured active Git/signing policy blocks unattended plumbing", async (t) => {
  const f = await fixture(t, { unborn: true });
  const hooks = f.p(".git/hooks/pre-commit");
  await fs.writeFile(hooks, "#!/bin/sh\nexit 9\n", { mode: 0o700 });
  await assert.rejects(f.service.preview(f.scope, { message: "Initial" }), /git_publish_commit_hooks_configured/);
  await fs.unlink(hooks);
  await f.run(["config", "commit.gpgSign", "true"]);
  await assert.rejects(f.service.preview(f.scope, { message: "Initial" }), /git_publish_signing_required/);
  await f.run(["config", "--unset", "commit.gpgSign"]);
  await fs.mkdir(f.p(".ssh"));
  await fs.writeFile(f.p(".ssh/policy-fixture.txt"), "protected fixture bytes");
  await f.run(["add", "--", ".ssh/policy-fixture.txt"]);
  await assert.rejects(f.service.preview(f.scope, { message: "Initial" }), /git_publish_path_unavailable/);
  await f.run(["rm", "--cached", "--", ".ssh/policy-fixture.txt"]);
  const proposal = await f.service.preview(f.scope, { message: "Initial" });
  assert.equal(proposal.head, null);
  const applied = await f.service.confirm(f.scope, proposal);
  assert.equal(applied.status, "applied", applied.issue);
  assert.equal((await f.run(["rev-list", "--count", "HEAD"])).text(), "1");
  assert.deepEqual(proposal.changes, [{ status: "A", path: "selected.txt" }]);
  assert.equal(await fs.readFile(f.p(".ssh/policy-fixture.txt"), "utf8"), "protected fixture bytes");
});
