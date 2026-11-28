import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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

function numstat(cwd, ...args) {
  const result = spawnSync("git", ["diff", "--no-ext-diff", "--no-textconv", "--numstat", ...args], { cwd, encoding: "utf8" });
  assert(result.status === 0 || result.status === 1, result.stderr);
  return result.stdout.trim().split("\n").filter(Boolean).map((row) => row.split("\t"))
    .map(([added, removed, file]) => ({ file, added: added === "-" ? 0 : Number(added), removed: removed === "-" ? 0 : Number(removed), binary: added === "-" }));
}

function diffLineCounts(diff) {
  const lines = diff.hunks.flatMap((hunk) => hunk.lines);
  return { added: lines.filter((line) => line.kind === "add").length, removed: lines.filter((line) => line.kind === "remove").length };
}

test("change badges follow Git numstat per side and count untracked files like git diff --no-index", async (t) => {
  const { cwd, file, original } = await fixture(t);
  await fs.writeFile(path.join(cwd, ".gitattributes"), "*.dat binary\n");
  git(cwd, "add", ".gitattributes");
  git(cwd, "commit", "-qm", "Attributes");
  const changed = original.replace("line 2\n", "modified early\n").replace("line 30\n", "modified later\nextra later\n");
  await fs.writeFile(file, changed);
  const first = await review.readWorkspaceDiff(cwd, { path: "test.txt" });
  await review.updateWorkspaceIndex(cwd, { path: "test.txt", revision: first.revision, action: "stage", hunkId: first.hunks[0].id });
  await fs.writeFile(path.join(cwd, "notes.md"), "alpha\r\nbeta\r\ngamma");
  await fs.writeFile(path.join(cwd, "empty.txt"), "");
  await fs.writeFile(path.join(cwd, "image.bin"), Buffer.from([1, 0, 2, 3]));
  await fs.writeFile(path.join(cwd, "table.dat"), "plain text but marked binary\n");
  await fs.mkdir(path.join(cwd, "nested"));
  await fs.writeFile(path.join(cwd, "nested", "deep.ts"), "export const deep = 1;\n");

  const summary = await review.listWorkspaceChanges(cwd);
  const byPath = new Map(summary.entries.map((entry) => [entry.path, entry]));
  const [staged] = numstat(cwd, "--cached");
  const [unstaged] = numstat(cwd);
  assert.deepEqual(byPath.get("test.txt").indexStats, { added: staged.added, removed: staged.removed, binary: false });
  assert.deepEqual(byPath.get("test.txt").worktreeStats, { added: unstaged.added, removed: unstaged.removed, binary: false });
  assert.equal(byPath.get("test.txt").added, staged.added + unstaged.added);
  assert.deepEqual(diffLineCounts(await review.readWorkspaceDiff(cwd, { path: "test.txt", staged: true })), { added: staged.added, removed: staged.removed });
  assert.deepEqual(diffLineCounts(await review.readWorkspaceDiff(cwd, { path: "test.txt" })), { added: unstaged.added, removed: unstaged.removed });
  for (const name of ["notes.md", "empty.txt", "image.bin", "table.dat", "nested/deep.ts"]) {
    const rows = numstat(cwd, "--no-index", "--", process.platform === "win32" ? "NUL" : "/dev/null", name);
    const expected = rows[0] ?? { added: 0, removed: 0, binary: false };
    assert.deepEqual(byPath.get(name).worktreeStats, { added: expected.added, removed: expected.removed, binary: expected.binary }, name);
    assert.equal(byPath.get(name).indexStats, undefined);
  }
  assert.equal(byPath.get("notes.md").added, 3);
  assert.equal(byPath.get("table.dat").binary, true);
  const sum = summary.entries.reduce((total, entry) => ({ added: total.added + (entry.added ?? 0), removed: total.removed + (entry.removed ?? 0) }), { added: 0, removed: 0 });
  assert.deepEqual(summary.totals, { files: summary.entries.length, ...sum, binary: 2, uncounted: 0 });

  await fs.appendFile(path.join(cwd, "notes.md"), "\ndelta\n");
  const live = await review.listWorkspaceChanges(cwd);
  assert.equal(live.entries.find((entry) => entry.path === "notes.md").added, 4);
  assert.equal(live.totals.added, summary.totals.added + 1);
});

test("discarding one worktree hunk restores only that range and keeps staged content", async (t) => {
  const { cwd, file, original } = await fixture(t);
  const staged = original.replace("line 2\n", "staged early\n");
  await fs.writeFile(file, staged);
  git(cwd, "add", "test.txt");
  const indexBlob = git(cwd, "rev-parse", ":test.txt").trim();
  const worktree = staged.replace("line 12\n", "worktree middle\n").replace("line 31\n", "worktree late\n");
  await fs.writeFile(file, worktree);
  const diff = await review.readWorkspaceDiff(cwd, { path: "test.txt" });
  assert.equal(diff.hunks.length, 2);
  assert.equal(diff.canDiscard, true);
  assert.equal(diff.canDiscardHunks, true);
  assert.equal((await review.readWorkspaceDiff(cwd, { path: "test.txt", staged: true })).canDiscard, false);
  await assert.rejects(review.discardWorkspaceChange(cwd, { path: "test.txt", staged: true, revision: diff.revision }), /Unstage the change first/);
  await assert.rejects(review.discardWorkspaceChange(cwd, { path: "test.txt", ignoreWhitespace: true, revision: diff.revision }), /Ignore whitespace/);
  await assert.rejects(review.discardWorkspaceChange(cwd, { path: "test.txt", revision: "0".repeat(64), hunkId: diff.hunks[0].id }), /diff changed/);

  const remaining = await review.discardWorkspaceChange(cwd, { path: "test.txt", revision: diff.revision, hunkId: diff.hunks[1].id });
  assert.equal(await fs.readFile(file, "utf8"), staged.replace("line 12\n", "worktree middle\n"));
  assert.equal(git(cwd, "rev-parse", ":test.txt").trim(), indexBlob);
  assert.equal(remaining.hunks.length, 1);
  assert.equal(remaining.hunks[0].lines.some((line) => line.text === "worktree middle"), true);
  await assert.rejects(review.discardWorkspaceChange(cwd, { path: "test.txt", revision: diff.revision, hunkId: diff.hunks[0].id }), /diff changed/);

  const whole = await review.discardWorkspaceChange(cwd, { path: "test.txt", revision: remaining.revision });
  assert.deepEqual(whole.hunks, []);
  assert.equal(await fs.readFile(file, "utf8"), staged);
  assert.equal(git(cwd, "rev-parse", ":test.txt").trim(), indexBlob);
  assert.equal(git(cwd, "status", "--porcelain=v1").trim(), "M  test.txt");
});

test("discard keeps CRLF bytes, recreates a deleted file and removes only a verified new file", async (t) => {
  const { cwd, file, original } = await fixture(t);
  git(cwd, "config", "core.autocrlf", "true");
  const windows = path.join(cwd, "windows.txt");
  const crlf = Array.from({ length: 20 }, (_, index) => "row " + (index + 1)).join("\r\n") + "\r\n";
  await fs.writeFile(windows, crlf);
  git(cwd, "add", "windows.txt");
  git(cwd, "commit", "-qm", "CRLF document");
  await fs.writeFile(windows, crlf.replace("row 3\r\n", "changed three\r\n").replace("row 17\r\n", "changed seventeen\r\n"));
  const lines = await review.readWorkspaceDiff(cwd, { path: "windows.txt" });
  assert.equal(lines.hunks.length, 2);
  await review.discardWorkspaceChange(cwd, { path: "windows.txt", revision: lines.revision, hunkId: lines.hunks[0].id });
  assert.equal(await fs.readFile(windows, "utf8"), crlf.replace("row 17\r\n", "changed seventeen\r\n"));

  await fs.rm(file);
  const deleted = await review.readWorkspaceDiff(cwd, { path: "test.txt" });
  assert.equal(deleted.canDiscardHunks, false);
  await review.discardWorkspaceChange(cwd, { path: "test.txt", revision: deleted.revision });
  // core.autocrlf=true is active, so Git writes the restored blob with CRLF exactly like a checkout.
  assert.equal(await fs.readFile(file, "utf8"), original.replaceAll("\n", "\r\n"));
  assert.equal(git(cwd, "diff", "--", "test.txt"), "");

  const fresh = path.join(cwd, "draft.md");
  await fs.writeFile(fresh, "draft one\n");
  const added = await review.readWorkspaceDiff(cwd, { path: "draft.md" });
  assert.equal(added.untracked, true);
  assert.equal(added.canDiscardHunks, false);
  await assert.rejects(review.discardWorkspaceChange(cwd, { path: "draft.md", revision: added.revision, hunkId: added.hunks[0].id }), /whole new file/);
  await fs.writeFile(fresh, "draft two\n");
  await assert.rejects(review.discardWorkspaceChange(cwd, { path: "draft.md", revision: added.revision }), /diff changed/);
  assert.equal(await fs.readFile(fresh, "utf8"), "draft two\n");
  const current = await review.readWorkspaceDiff(cwd, { path: "draft.md" });
  await review.discardWorkspaceChange(cwd, { path: "draft.md", revision: current.revision });
  await assert.rejects(fs.stat(fresh), { code: "ENOENT" });
  assert.equal(git(cwd, "status", "--porcelain=v1", "--", "draft.md"), "");
});

test("a follow-up maps each selected comment to one labelled item with its revision", async (t) => {
  const { root, cwd, file, original } = await fixture(t);
  const database = path.join(root, "app-data", "review.sqlite");
  await fs.writeFile(file, original.replace("line 4\n", "first candidate\n").replace("line 28\n", "second candidate\n"));
  await fs.writeFile(path.join(cwd, "Other File.md"), "other\n");
  const store = new review.WorkspaceReviewComments(database);
  const concurrent = new review.WorkspaceReviewComments(database);
  try {
  const diff = await review.readWorkspaceDiff(cwd, { path: "test.txt" });
  const other = await review.readWorkspaceDiff(cwd, { path: "Other File.md" });
  const anchor = (source, text) => {
    const hunk = source.hunks.find((item) => item.lines.some((line) => line.text === text));
    return { hunkId: hunk.id, side: "new", line: hunk.lines.find((line) => line.text === text).newLine };
  };
  const one = await store.save(cwd, { path: "test.txt", revision: diff.revision, ...anchor(diff, "first candidate"), body: "Rename this." });
  const two = await store.save(cwd, { path: "test.txt", revision: diff.revision, ...anchor(diff, "second candidate"), body: "Explain\nthis branch." });
  const three = await concurrent.save(cwd, { path: "Other File.md", revision: other.revision, ...anchor(other, "other"), body: "Document it." });
  assert.deepEqual((await store.listAll(cwd)).map(({ id, path }) => [id, path]), [[one.id, "test.txt"], [two.id, "test.txt"], [three.id, "Other File.md"]]);

  const follow = await store.followUp(cwd, { ids: [two.id, one.id, three.id], locale: "en" });
  assert.deepEqual(follow.items.map(({ ref, commentId, current }) => [ref, commentId, current]), [["R1", two.id, true], ["R2", one.id, true], ["R3", three.id, true]]);
  assert.deepEqual(follow.items[0], { ref: "R1", commentId: two.id, path: "test.txt", staged: false, revision: diff.revision, hunkId: two.hunkId,
    side: "new", line: two.line, lineText: "second candidate", body: "Explain\nthis branch.", current: true });
  assert.match(follow.text, new RegExp(`R1 · test\\.txt:${two.line} · new line · worktree · revision ${diff.revision.slice(0, 12)}\\n> second candidate\\nExplain\\nthis branch\\.`));
  assert.match(follow.text, /R3 · Other File\.md:1 /);
  assert.equal(follow.text.split(/\n\n(?=R\d+ · )/).length, 4);
  const listed = await store.list(cwd, { path: "test.txt" });
  assert.deepEqual(listed.map(({ id, followUp }) => [id, followUp]).sort(), [[one.id, { id: follow.id, ref: "R2" }], [two.id, { id: follow.id, ref: "R1" }]].sort());

  await fs.writeFile(file, original.replace("line 4\n", "agent revision\n"));
  const revised = await concurrent.followUp(cwd, { ids: [one.id], locale: "zh" });
  assert.equal(revised.items[0].current, false);
  assert.match(revised.text, /^请逐条处理以下审查批注/);
  assert.match(revised.text, /R1 · test\.txt:\d+ · 新行 · 工作区 · 版本 [a-f0-9]{12}（较早版本）/);
  await assert.rejects(store.followUp(cwd, { ids: [] }), /Select between 1 and 50/);
  await assert.rejects(store.followUp(cwd, { ids: [one.id, one.id] }), /Select between 1 and 50/);
  await assert.rejects(store.followUp(cwd, { ids: ["00000000-0000-4000-8000-000000000000"] }), /no longer available/);
  const outsider = path.join(root, "outside");
  await fs.mkdir(outsider);
  git(outsider, "init", "-q");
  await assert.rejects(store.followUp(outsider, { ids: [one.id] }), /no longer available/);
  } finally { store.close(); concurrent.close(); }
});

test("a live Diff refresh answers with the revision alone until Git reports different content", async (t) => {
  const { cwd, file, original } = await fixture(t);
  await fs.writeFile(file, original.replace("line 4\n", "first live edit\n"));
  const first = await review.readWorkspaceDiff(cwd, { path: "test.txt" });
  const same = await review.pollWorkspaceDiff(cwd, { path: "test.txt", knownRevision: first.revision });
  assert.deepEqual(same, { path: "test.txt", staged: false, ignoreWhitespace: false, revision: first.revision, unchanged: true });
  // Same line count and numstat, different bytes: the revision still changes.
  await fs.writeFile(file, original.replace("line 4\n", "other live edit\n"));
  const next = await review.pollWorkspaceDiff(cwd, { path: "test.txt", knownRevision: first.revision });
  assert.equal(next.unchanged, undefined);
  assert.notEqual(next.revision, first.revision);
  assert.equal(next.hunks[0].lines.find((line) => line.kind === "add").text, "other live edit");
  assert.equal((await review.listWorkspaceChanges(cwd)).totals.added, 1);
  await assert.rejects(review.pollWorkspaceDiff(cwd, { path: "test.txt", knownRevision: "not-a-revision" }), /Invalid diff revision/);
  const ignored = await review.pollWorkspaceDiff(cwd, { path: "test.txt", ignoreWhitespace: true, knownRevision: next.revision });
  assert.equal(ignored.unchanged, undefined, "an ignore-whitespace Diff is a different revision");
});

test("the workspace comment list keeps the newest 200 comments in reading order", async (t) => {
  const { root, cwd, file, original } = await fixture(t);
  await fs.writeFile(file, original.replace("line 1\n", "commented line\n"));
  const database = path.join(root, "app", "comments.sqlite");
  const comments = new review.WorkspaceReviewComments(database);
  try {
    const diff = await review.readWorkspaceDiff(cwd, { path: "test.txt" });
    const [hunk] = diff.hunks;
    const target = hunk.lines.find((line) => line.kind === "add");
    const saved = await comments.save(cwd, { path: "test.txt", revision: diff.revision, hunkId: hunk.id, side: "new", line: target.newLine, body: "note 0" });
    const { DatabaseSync } = await import("node:sqlite");
    const raw = new DatabaseSync(database);
    try {
      const row = raw.prepare("SELECT * FROM review_comments WHERE id = ?").get(saved.id);
      const insert = raw.prepare("INSERT INTO review_comments (id, workspace, file, staged, revision, hunk_id, side, line, line_text, body, created_at, display_path) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
      raw.exec("BEGIN");
      for (let index = 1; index < 205; index += 1) {
        insert.run(crypto.randomUUID(), row.workspace, row.file, row.staged, row.revision, row.hunk_id, row.side, row.line, row.line_text,
          "note " + index, row.created_at + index, row.display_path);
      }
      raw.exec("COMMIT");
    } finally { raw.close(); }
    const listed = await comments.listAll(cwd);
    assert.equal(listed.length, 200);
    assert.equal(listed[0].body, "note 5");
    assert.equal(listed.at(-1).body, "note 204");
    assert(listed.every((note, index) => index === 0 || note.createdAt > listed[index - 1].createdAt));
  } finally { comments.close(); }
});
