import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import review from "../electron/workspace/review-service.cjs";

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-review-test-"));
  const cwd = path.join(root, "project");
  await fs.mkdir(cwd);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  git(cwd, "init", "-b", "main", "-q");
  git(cwd, "config", "user.name", "Workbench review test");
  git(cwd, "config", "user.email", "workbench-review@example.invalid");
  git(cwd, "config", "core.autocrlf", "false");
  const original = Array.from({ length: 36 }, (_, index) => "line " + (index + 1)).join("\n") + "\n";
  const file = path.join(cwd, "test.txt");
  await fs.writeFile(file, original);
  git(cwd, "add", "--", "test.txt");
  git(cwd, "commit", "-qm", "Known initial content");
  return { root, cwd, file, original };
}

test("a worktree edit stages and unstages one authoritative hunk without changing the file", async (t) => {
  const { cwd, file, original } = await fixture(t);
  const changed = original.replace("line 2\n", "modified early\n").replace("line 30\n", "modified later\n");
  await fs.writeFile(file, changed);
  const summary = await review.listWorkspaceChanges(cwd);
  assert.equal(summary.branch, "main");
  assert.deepEqual(summary.entries.map(({ path, added, removed }) => [path, added, removed]), [["test.txt", 2, 2]]);
  const first = await review.readWorkspaceDiff(cwd, { path: "test.txt" });
  assert.equal(first.hunks.length, 2);
  assert.equal(first.canStageHunks, true);
  const finalUnstaged = await review.updateWorkspaceIndex(cwd, {
    path: "test.txt", revision: first.revision, action: "stage", hunkId: first.hunks[0].id,
  });
  assert.equal(finalUnstaged.hunks.length, 1);
  assert.equal(git(cwd, "show", ":test.txt"), original.replace("line 2\n", "modified early\n"));
  assert.equal(await fs.readFile(file, "utf8"), changed);
  await assert.rejects(review.updateWorkspaceIndex(cwd, {
    path: "test.txt", revision: first.revision, action: "stage", hunkId: first.hunks[1].id,
  }), /changed/);

  const staged = await review.readWorkspaceDiff(cwd, { path: "test.txt", staged: true });
  assert.equal(staged.hunks.length, 1);
  await review.updateWorkspaceIndex(cwd, {
    path: "test.txt", staged: true, revision: staged.revision, action: "unstage", hunkId: staged.hunks[0].id,
  });
  assert.equal(git(cwd, "show", ":test.txt"), original);
  assert.equal(await fs.readFile(file, "utf8"), changed);
});

test("review applies a new whole file and preserves it when unstaged", async (t) => {
  const { cwd } = await fixture(t);
  const newFile = path.join(cwd, "new file.txt");
  await fs.writeFile(newFile, "new contents\n");
  const diff = await review.readWorkspaceDiff(cwd, { path: "new file.txt" });
  assert.equal(diff.canUpdateIndex, true);
  assert.equal(diff.canStageHunks, false);
  assert.equal(diff.hunks[0].lines[0].kind, "add");
  await review.updateWorkspaceIndex(cwd, { path: "new file.txt", revision: diff.revision, action: "stage" });
  assert.equal(git(cwd, "show", ":new file.txt"), "new contents\n");
  const staged = await review.readWorkspaceDiff(cwd, { path: "new file.txt", staged: true });
  await review.updateWorkspaceIndex(cwd, { path: "new file.txt", staged: true, revision: staged.revision, action: "unstage" });
  assert.equal(await fs.readFile(newFile, "utf8"), "new contents\n");
  assert.equal(git(cwd, "status", "--porcelain=v1").trim(), '?? "new file.txt"');
});

test("Git review stays in a nested workspace and refuses index updates from a filtered patch", async (t) => {
  const { cwd, file, original } = await fixture(t);
  const nested = path.join(cwd, "child");
  await fs.mkdir(nested);
  await fs.writeFile(path.join(nested, "only.txt"), "first line\n");
  git(cwd, "add", "--", "child");
  git(cwd, "commit", "-qm", "Child document");
  await fs.writeFile(file, original + "outside project\n");
  await fs.writeFile(path.join(nested, "only.txt"), "first   line\nsecond line\n");
  const changes = await review.listWorkspaceChanges(nested);
  assert.deepEqual(changes.entries.map((item) => item.path), ["only.txt"]);
  const filtered = await review.readWorkspaceDiff(nested, { path: "only.txt", ignoreWhitespace: true });
  assert.equal(filtered.canUpdateIndex, false);
  assert.equal(filtered.hunks[0].lines.some((line) => line.text === "second line"), true);
  await assert.rejects(review.updateWorkspaceIndex(nested, {
    path: "only.txt", ignoreWhitespace: true, revision: filtered.revision, action: "stage",
  }), /cannot be changed/);
  await assert.rejects(review.readWorkspaceDiff(nested, { path: "../test.txt" }), /Unsafe/);
});

test("file editor preserves the selected UTF-8, BOM and CRLF format and rejects obsolete saves", async (t) => {
  const { cwd } = await fixture(t);
  const file = path.join(cwd, "editor.txt");
  await fs.writeFile(file, "\uFEFFfirst\r\nsecond\r\n");
  const listing = await review.listWorkspaceFiles(cwd);
  assert.equal(listing.entries.some((entry) => entry.path === "editor.txt" && entry.kind === "file"), true);
  assert.equal(listing.entries.some((entry) => entry.name === ".git"), false);
  const opened = await review.readWorkspaceFile(cwd, { path: "editor.txt" });
  assert.equal(opened.text, "first\r\nsecond\r\n");
  assert.equal(opened.bom, true);
  assert.equal(opened.eol, "crlf");
  const saved = await review.saveWorkspaceFile(cwd, { path: "editor.txt", revision: opened.revision, text: "first\nreplacement\n" });
  assert.notEqual(saved.revision, opened.revision);
  assert.equal(await fs.readFile(file, "utf8"), "\uFEFFfirst\r\nreplacement\r\n");
  await assert.rejects(review.saveWorkspaceFile(cwd, { path: "editor.txt", revision: opened.revision, text: "do not overwrite" }), /changed/);
  await assert.rejects(review.readWorkspaceFile(cwd, { path: ".git/config" }), /Unsafe/);
});

test("file editor protects mixed endings and binary data", async (t) => {
  const { cwd } = await fixture(t);
  const mixed = path.join(cwd, "mixed.txt");
  await fs.writeFile(mixed, "lf\ncrlf\r\n");
  const file = await review.readWorkspaceFile(cwd, { path: "mixed.txt" });
  assert.equal(file.readOnly, true);
  await assert.rejects(review.saveWorkspaceFile(cwd, {
    path: "mixed.txt", revision: file.revision, text: "replacement line",
  }), /Mixed line endings/);
  assert.equal(await fs.readFile(mixed, "utf8"), "lf\ncrlf\r\n");
  await fs.writeFile(path.join(cwd, "binary.bin"), Buffer.from([0, 8, 1]));
  await assert.rejects(review.readWorkspaceFile(cwd, { path: "binary.bin" }), /binary/);
});

test("review comments anchor to an exact hunk and persist across database reopen", async (t) => {
  const { root, cwd, file, original } = await fixture(t);
  const database = path.join(root, "app-data", "review.sqlite");
  await fs.writeFile(file, original.replace("line 9\n", "review candidate\n"));
  const diff = await review.readWorkspaceDiff(cwd, { path: "test.txt" });
  const newLine = diff.hunks[0].lines.find((line) => line.kind === "add").newLine;
  const store = new review.WorkspaceReviewComments(database);
  const input = { path: "test.txt", revision: diff.revision, hunkId: diff.hunks[0].id, side: "new", line: newLine, body: "Check this branch." };
  const saved = await store.save(cwd, input);
  assert.equal(saved.lineText, "review candidate");
  store.close();
  const opened = new review.WorkspaceReviewComments(database);
  try {
    assert.deepEqual(await opened.list(cwd, { path: "test.txt" }), [saved]);
    await fs.writeFile(file, original.replace("line 9\n", "different candidate\n"));
    await assert.rejects(opened.save(cwd, input), /diff changed/);
    const outsider = path.join(root, "another-project");
    await fs.mkdir(outsider);
    assert.equal(await opened.remove(outsider, { id: saved.id }), false);
    assert.equal(await opened.remove(cwd, { id: saved.id }), true);
    assert.deepEqual(await opened.list(cwd, { path: "test.txt" }), []);
  } finally {
    opened.close();
  }
});
