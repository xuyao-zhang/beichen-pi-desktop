import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import preview from "../electron/workspace/approval-preview.cjs";

const { previewChange, preimagesUnchanged } = preview;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function repository(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "beichen-approval-preview-"));
  t.after(() => {
    const resolved = fs.realpathSync.native(root);
    assert.equal(path.dirname(resolved), parent);
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const a = 1;\r\nexport const b = 2;\r\nexport const c = 3;\r\n");
  fs.writeFileSync(path.join(root, "src", "bom.md"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("# 标题\nline\n")]));
  fs.writeFileSync(path.join(root, "legacy.ini"), Buffer.from([0x5b, 0xd6, 0xd0, 0xce, 0xc4, 0x5d, 0x0d, 0x0a])); // GBK "[中文]"
  git("add", ".");
  git("-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "fixture");
  return { root, git };
}

// The +/- counts on the card match what git reports after the same change is written.
function stat(git) {
  return Object.fromEntries(git("diff", "--numstat").trim().split("\n").filter(Boolean).map((line) => {
    const [added, deleted, file] = line.split("\t");
    return [file, { additions: Number(added), deletions: Number(deleted) }];
  }));
}

test("edit previews show the exact diff, keep CRLF and BOM, and match git after the write", async (t) => {
  const { root, git } = repository(t);
  const file = path.join(root, "src", "app.ts");
  const before = fs.readFileSync(file);
  const shown = await previewChange("edit", { path: file, edits: [{ oldText: "export const b = 2;", newText: "export const b = 20;\nexport const b2 = 21;" }] }, root);
  assert.match(shown.diff, /^diff --git a\/src\/app\.ts b\/src\/app\.ts/m);
  assert.match(shown.diff, /^-export const b = 2;\r$/m);
  assert.match(shown.diff, /^\+export const b = 20;\r$/m, "the file's CRLF ending is kept");
  assert.deepEqual(shown.preimages, [{ path: file, sha: sha(before) }]);
  // Apply the shown diff with git: it reproduces exactly the edit, and the counts agree.
  fs.writeFileSync(path.join(root, "card.patch"), shown.diff + "\n");
  git("apply", "card.patch");
  fs.rmSync(path.join(root, "card.patch"));
  assert.equal(fs.readFileSync(file, "utf8"), "export const a = 1;\r\nexport const b = 20;\r\nexport const b2 = 21;\r\nexport const c = 3;\r\n");
  assert.deepEqual(stat(git)["src/app.ts"], { additions: shown.files[0].additions, deletions: shown.files[0].deletions });
  assert.equal((await preimagesUnchanged(shown.preimages)).changed, file, "the file changed since the card was shown");

  const bom = path.join(root, "src", "bom.md");
  const bomPreview = await previewChange("edit", { path: "src/bom.md", edits: [{ oldText: "line", newText: "行" }] }, root);
  assert.match(bomPreview.diff, /^\+行$/m);
  assert.equal((await preimagesUnchanged(bomPreview.preimages)).changed, undefined);
  // An edit Pi would have to match fuzzily, or that matches twice, is flagged instead of guessed.
  assert.equal((await previewChange("edit", { path: bom, edits: [{ oldText: "missing", newText: "x" }] }, root)).note, "inexact");
  assert.equal((await previewChange("edit", { path: "legacy.ini", edits: [{ oldText: "[", newText: "(" }] }, root)).note, "encoding");
});

test("write previews diff against the file on disk or show a new file, and flag a non-UTF-8 target", async (t) => {
  const { root } = repository(t);
  const created = await previewChange("write", { path: "src/new.ts", content: "export const created = true;\n" }, root);
  assert.equal(created.files[0].action, "add");
  assert.equal(created.files[0].additions, 1);
  assert.deepEqual(created.preimages, [{ path: path.join(root, "src", "new.ts"), sha: null }]);
  fs.writeFileSync(path.join(root, "src", "new.ts"), "raced\n");
  assert.equal((await preimagesUnchanged(created.preimages)).changed, path.join(root, "src", "new.ts"), "a file that appeared is a change");
  const replaced = await previewChange("write", { path: "src/app.ts", content: "export const a = 1;\r\n" }, root);
  assert.deepEqual([replaced.files[0].additions, replaced.files[0].deletions], [0, 2]);
  const legacy = await previewChange("write", { path: "legacy.ini", content: "[en]\n" }, root);
  assert.equal(legacy.note, "encoding");
  await assert.rejects(previewChange("write", { path: path.join(os.tmpdir(), "outside.txt"), content: "x" }, root), /outside the workspace/);
});

test("apply_patch and multi_edit previews are read-only and list every file the change reads", async (t) => {
  const { root, git } = repository(t);
  const before = git("status", "--porcelain");
  const patch = "*** Begin Patch\n*** Update File: src/app.ts\n@@\n-export const c = 3;\r\n+export const c = 30;\r\n*** Add File: src/added.ts\n+export const added = 1;\n*** End Patch";
  const patched = await previewChange("apply_patch", { patch }, root);
  assert.deepEqual(patched.files.map(({ action, path: name, additions, deletions }) => [action, name, additions, deletions]),
    [["update", "src/app.ts", 1, 1], ["add", "src/added.ts", 1, 0]]);
  assert.deepEqual(patched.preimages.map(({ sha: digest }) => digest === null), [false, true]);
  const multi = await previewChange("multi_edit", { files: [{ path: "src/app.ts", edits: [{ oldText: "a = 1", newText: "a = 10" }] }] }, root);
  assert.match(multi.diff, /^\+export const a = 10;\r$/m);
  assert.equal(git("status", "--porcelain"), before, "previews never write");
  // A large diff is cut for the card and says so.
  const big = await previewChange("write", { path: "src/big.ts", content: Array.from({ length: 900 }, (_, index) => `line ${index}`).join("\n") }, root);
  assert.equal(big.truncated, true);
  assert.equal(big.diff.split("\n").length, 400);
  assert.equal(big.files[0].additions, 900);
});
