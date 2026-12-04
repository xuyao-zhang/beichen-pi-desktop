import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import {
  computeLineDiff,
  hasExternalFileConflict,
  isFileConflictError,
  toSideBySideRows,
} from "../src/ambient/fileConflictDiff.ts";

const require = createRequire(import.meta.url);
const { readWorkspaceFile, saveWorkspaceFile } = require("../electron/workspace/workspace-file-service.cjs");

function makeSandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-conflict-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return fs.realpathSync.native(dir);
}

test("detects external on-disk conflict via SHA-256 revision mismatch and conflict error message", async (t) => {
  const workspace = makeSandbox(t);
  const filePath = path.join(workspace, "notes.txt");
  fs.writeFileSync(filePath, "line 1\nline 2\nline 3\n", "utf8");

  const initial = await readWorkspaceFile(workspace, { path: "notes.txt" });
  const localDraft = "line 1\nline 2 edited locally\nline 3\n";

  // External process modifies the file on disk while the editor holds unsaved changes.
  fs.writeFileSync(filePath, "line 1\nline 2 edited externally\nline 3\nline 4\n", "utf8");

  let caught = null;
  try {
    await saveWorkspaceFile(workspace, {
      path: "notes.txt",
      revision: initial.revision,
      text: localDraft,
    });
  } catch (error) {
    caught = error;
  }

  assert.ok(caught, "saving with stale revision must throw");
  assert.equal(isFileConflictError(caught), true, "conflict error recognized");

  // Re-read disk copy to feed Conflict Resolution Dialog.
  const disk = await readWorkspaceFile(workspace, { path: "notes.txt" });
  assert.equal(hasExternalFileConflict(initial, disk), true);
  assert.equal(hasExternalFileConflict(disk, disk), false);

  // Overwrite Disk resolution succeeds using the fresh disk revision.
  const overwritten = await saveWorkspaceFile(workspace, {
    path: "notes.txt",
    revision: disk.revision,
    text: localDraft,
  });
  assert.equal(overwritten.text, localDraft);
  assert.equal(fs.readFileSync(filePath, "utf8"), localDraft);
});

test("computes accurate unified and side-by-side diffs with CRLF normalization", () => {
  const disk = "alpha\r\nbeta disk\r\ngamma\r\ndelta\r\n";
  const local = "alpha\nbeta local\ngamma\nepsilon\n";

  const diff = computeLineDiff(disk, local);
  assert.equal(diff.identical, false);
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 2);

  const kinds = diff.rows.map((r) => `${r.kind}:${r.text}`);
  assert.deepEqual(kinds, [
    "context:alpha",
    "remove:beta disk",
    "add:beta local",
    "context:gamma",
    "remove:delta",
    "add:epsilon",
    "context:",
  ]);

  const split = toSideBySideRows(diff.rows);
  assert.equal(split[0].left?.text, "alpha");
  assert.equal(split[0].right?.text, "alpha");
  assert.equal(split[1].left?.kind, "remove");
  assert.equal(split[1].left?.text, "beta disk");
  assert.equal(split[1].right?.kind, "add");
  assert.equal(split[1].right?.text, "beta local");
});

test("reports identical when disk and local draft match after line-ending normalization", () => {
  const diff = computeLineDiff("one\r\ntwo\r\n", "one\ntwo\n");
  assert.equal(diff.identical, true);
  assert.equal(diff.added, 0);
  assert.equal(diff.removed, 0);
});
