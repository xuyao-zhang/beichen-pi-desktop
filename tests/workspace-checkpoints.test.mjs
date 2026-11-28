import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { WorkspaceCheckpoints } from "../electron/workspace/checkpoints.cjs";

const exec = promisify(execFile);
const scope = { sessionId: "fixture-pi-session" };

async function fixture(t, limits) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-checkpoint-test-"));
  const cwd = path.join(root, "project");
  const stateDir = path.join(root, "data", "workspace");
  await fs.mkdir(cwd);
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true });
  });
  const storage = new WorkspaceCheckpoints({ stateDir, limits });
  return { root, cwd, stateDir, storage, scope: { ...scope, cwd }, file: (relative) => path.join(cwd, relative) };
}

function git(cwd, ...args) {
  return exec("git", ["-C", cwd, ...args], { windowsHide: true, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } });
}

test("an ordered 120-checkpoint timeline survives SQLite reopen and deduplicates unchanged bytes", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(f.file("fixture.dat"), Buffer.from([0, 255, 17, 22]));
  const ids = [];
  for (let index = 0; index < 120; index++) {
    ids.push((await f.storage.capture({ ...f.scope, entryId: `node-${index}`, reason: "prompt", label: `Turn ${index}` })).id);
  }
  const reopened = new WorkspaceCheckpoints({ stateDir: f.stateDir });
  assert.deepEqual((await reopened.list(f.scope)).map(({ id }) => id), ids.reverse());
  const db = new DatabaseSync(path.join(f.stateDir, "file-checkpoints.sqlite"));
  try {
    assert.equal(db.prepare("SELECT count(*) AS count FROM checkpoint_blobs").get().count, 1);
    assert.equal(db.prepare("SELECT count(*) AS count FROM checkpoint_manifests").get().count, 1);
  } finally {
    db.close();
  }
  assert.deepEqual(await reopened.list({ ...f.scope, sessionId: "different-session" }), []);
});

test("preview returns exact text deltas, byte counts and binary status; restore retains an undo", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(f.file("layout.txt"), "committed\nunchanged\n");
  await fs.writeFile(f.file("deleted.txt"), "recovered\r\n");
  await fs.writeFile(f.file("image.bin"), Buffer.from([0, 255, 7, 8]));
  await fs.writeFile(f.file("mode.txt"), "same bytes\n");
  const originalMode = (await fs.stat(f.file("mode.txt"))).mode & 0o777;
  const point = await f.storage.capture({ ...f.scope, reason: "prompt", label: "Before editing" });
  assert.equal(point.entryId, null);
  await Promise.all([
    fs.writeFile(f.file("layout.txt"), "discard one\ndiscard two\nunchanged\n"),
    fs.unlink(f.file("deleted.txt")),
    fs.writeFile(f.file("image.bin"), Buffer.from([0, 1, 2])),
    fs.writeFile(f.file("new.txt"), "new only\n"),
    fs.chmod(f.file("mode.txt"), 0o444),
  ]);
  const preview = await f.storage.preview({ ...f.scope, id: point.id });
  assert.deepEqual(preview.totals, { adds: 1, deletes: 1, updates: 3, addedLines: 2, removedLines: 3, unmeasuredFiles: 1 });
  assert.deepEqual(preview.changes.find((change) => change.path === "layout.txt"), {
    path: "layout.txt", action: "update", bytesBefore: 34, bytesAfter: 20, addedLines: 1, removedLines: 2, lineStatus: "text",
  });
  assert.equal(preview.changes.find((change) => change.path === "image.bin").lineStatus, "binary");
  const restored = await f.storage.restore({ ...f.scope, id: point.id, revision: preview.revision, undoEntryId: "before-rewind" });
  assert.equal(restored.changedFiles, 5);
  assert.ok(restored.undoCheckpointId);
  assert.equal(await fs.readFile(f.file("layout.txt"), "utf8"), "committed\nunchanged\n");
  assert.equal(await fs.readFile(f.file("deleted.txt"), "utf8"), "recovered\r\n");
  assert.deepEqual(await fs.readFile(f.file("image.bin")), Buffer.from([0, 255, 7, 8]));
  assert.equal((await fs.stat(f.file("mode.txt"))).mode & 0o777, originalMode);
  await assert.rejects(fs.lstat(f.file("new.txt")), { code: "ENOENT" });
  const undo = await f.storage.preview({ ...f.scope, id: restored.undoCheckpointId });
  await f.storage.restore({ ...f.scope, id: restored.undoCheckpointId, revision: undo.revision });
  assert.equal(await fs.readFile(f.file("new.txt"), "utf8"), "new only\n");
  await fs.chmod(f.file("mode.txt"), originalMode);
});

test("stale preview rejects external writes and failed companion action rolls back code", async (t) => {
  const f = await fixture(t);
  const file = f.file("file.bin");
  await fs.writeFile(file, Buffer.from([0, 1]));
  const point = await f.storage.capture({ ...f.scope, reason: "tool", entryId: "before-tool" });
  await fs.writeFile(file, Buffer.from([0, 2]));
  const stale = await f.storage.preview({ ...f.scope, id: point.id });
  await fs.writeFile(file, Buffer.from([0, 3]));
  await assert.rejects(f.storage.restore({ ...f.scope, id: point.id, revision: stale.revision }), /预览后已变更/);
  assert.deepEqual(await fs.readFile(file), Buffer.from([0, 3]));
  const fresh = await f.storage.preview({ ...f.scope, id: point.id });
  await assert.rejects(f.storage.restore({ ...f.scope, id: point.id, revision: fresh.revision, afterApply: async () => {
    assert.deepEqual(await fs.readFile(file), Buffer.from([0, 1]));
    throw new Error("Pi rejected the companion operation");
  } }), /Pi rejected/);
  assert.deepEqual(await fs.readFile(file), Buffer.from([0, 3]));
});

test("tracked Git, ignored tool paths, excluded trees and scoped storage limits stay separate", async (t) => {
  const f = await fixture(t, { maxFiles: 6, maxFileBytes: 1_024 });
  await git(f.cwd, "init", "-b", "fixture");
  await fs.writeFile(f.file("tracked.txt"), "tracked");
  await fs.writeFile(f.file(".gitignore"), "ignored.txt\n");
  await fs.writeFile(f.file("ignored.txt"), "explicitly checkpointed");
  await fs.mkdir(f.file(".codex"));
  await fs.writeFile(f.file(".codex/session.jsonl"), "excluded history bytes");
  await fs.mkdir(f.file("dist"));
  await fs.writeFile(f.file("dist/generated"), "excluded generated bytes");
  await git(f.cwd, "add", "--", "tracked.txt", ".gitignore", ".codex/session.jsonl", "dist/generated");
  const standard = await f.storage.capture({ ...f.scope, reason: "prompt" });
  assert.equal(standard.fileCount, 2);
  const explicit = await f.storage.capture({ ...f.scope, reason: "tool", paths: ["ignored.txt"] });
  assert.equal(explicit.fileCount, 3);
  await assert.rejects(f.storage.capture({ ...f.scope, reason: "tool", paths: [".codex/session.jsonl"] }), /检查点范围/);
  await assert.rejects(f.storage.capture({ ...f.scope, reason: "tool", paths: ["../unrelated.txt"] }), /Unsafe workspace path/);
  await assert.rejects(f.storage.capture({ ...f.scope, cwd: f.file(".codex"), reason: "prompt" }), /检查点范围/);
  await fs.writeFile(f.file("oversized.txt"), Buffer.alloc(1_025));
  await assert.rejects(f.storage.capture({ ...f.scope, reason: "prompt" }), /文件超过检查点容量/);
  assert.equal((await f.storage.list(f.scope)).length, 2);
  assert.equal(await fs.readFile(f.file(".codex/session.jsonl"), "utf8"), "excluded history bytes");
});

test("retention keeps each session's newest checkpoints and keeps the store under its byte budget", async (t) => {
  const f = await fixture(t, { maxCheckpointsPerSession: 5, maxStoreBytes: 64 * 1024 });
  const ids = [];
  for (let index = 0; index < 8; index++) {
    await fs.writeFile(f.file("notes.txt"), `revision ${index}\n`);
    ids.push((await f.storage.capture({ ...f.scope, reason: "prompt", label: `Turn ${index}` })).id);
  }
  assert.deepEqual((await f.storage.list(f.scope)).map(({ id }) => id), ids.slice(-5).reverse());
  const db = () => new DatabaseSync(path.join(f.stateDir, "file-checkpoints.sqlite"));
  let handle = db();
  try {
    // Bytes only the dropped checkpoints referenced are gone.
    assert.equal(handle.prepare("SELECT count(*) AS count FROM checkpoint_blobs").get().count, 5);
    assert.equal(handle.prepare("SELECT count(*) AS count FROM checkpoint_manifests").get().count, 5);
  } finally { handle.close(); }
  // The oldest kept checkpoint still restores exactly.
  const oldest = ids.at(-5);
  const preview = await f.storage.preview({ ...f.scope, id: oldest });
  await f.storage.restore({ ...f.scope, id: oldest, revision: preview.revision });
  assert.equal(await fs.readFile(f.file("notes.txt"), "utf8"), "revision 3\n");

  // Over the byte budget the oldest checkpoints of any session go first, never the one being saved.
  const other = { ...f.scope, sessionId: "other-session" };
  await fs.writeFile(f.file("large.bin"), Buffer.alloc(40 * 1024, 7));
  const kept = await f.storage.capture({ ...other, reason: "prompt", label: "large" });
  await fs.writeFile(f.file("large.bin"), Buffer.alloc(40 * 1024, 9));
  const newest = await f.storage.capture({ ...f.scope, reason: "prompt", label: "after large" });
  handle = db();
  try {
    const bytes = handle.prepare(`SELECT (SELECT COALESCE(SUM(length(data)), 0) FROM checkpoint_blobs)
      + (SELECT COALESCE(SUM(length(CAST(entries AS BLOB))), 0) FROM checkpoint_manifests) AS bytes`).get().bytes;
    assert.ok(bytes <= 64 * 1024, `store bytes ${bytes}`);
  } finally { handle.close(); }
  assert.equal((await f.storage.list(f.scope))[0].id, newest.id);
  assert.deepEqual((await f.storage.list(other)).map(({ id }) => id), [], "the older checkpoint of another session was dropped");
  assert.ok(kept.id);
  // A single checkpoint larger than the whole budget is refused, and nothing else is lost for it.
  const before = (await f.storage.list(f.scope)).map(({ id }) => id);
  await fs.writeFile(f.file("huge.bin"), Buffer.alloc(80 * 1024, 3));
  await assert.rejects(f.storage.capture({ ...f.scope, reason: "prompt" }), /checkpoint store is full/);
  assert.deepEqual((await f.storage.list(f.scope)).map(({ id }) => id), before);
});
