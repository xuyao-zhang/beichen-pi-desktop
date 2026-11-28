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

// ---- Targeted capture, cheap baselines and age cleanup ----

/** Counts calls on paths inside the project (the store reads node:fs/promises at call time). */
function countFs(t, cwd) {
  const names = ["open", "lstat", "realpath", "readdir", "readFile"];
  const counts = Object.fromEntries(names.map((name) => [name, 0]));
  const originals = Object.fromEntries(names.map((name) => [name, fs[name]]));
  const inside = (target) => typeof target === "string" && path.resolve(target).toLowerCase().startsWith(path.resolve(cwd).toLowerCase() + path.sep);
  for (const name of names) {
    fs[name] = function counted(target, ...rest) {
      if (inside(target)) counts[name]++;
      return originals[name].call(this, target, ...rest);
    };
  }
  const restore = () => { for (const name of names) fs[name] = originals[name]; };
  t.after(restore);
  return { counts, reset: () => { for (const name of names) counts[name] = 0; }, restore };
}

async function project(f, count) {
  for (let index = 0; index < count; index++) {
    const directory = f.file(path.join("src", `area-${index % 12}`, `part-${index % 3}`));
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, `module-${index}.ts`), `export const value${index} = ${index};\n`);
  }
}

function manifestOf(f, id) {
  const db = new DatabaseSync(path.join(f.stateDir, "file-checkpoints.sqlite"));
  try {
    return JSON.parse(db.prepare("SELECT m.entries FROM checkpoints c JOIN checkpoint_manifests m ON m.sha = c.manifest_sha WHERE c.id = ?").get(id).entries);
  } finally {
    db.close();
  }
}

test("an edit checkpoint reads only the files the edit names and those touched since the turn's baseline", async (t) => {
  const f = await fixture(t);
  await project(f, 360);
  const a = "src/area-0/part-0/module-0.ts";
  const b = "src/area-1/part-1/module-1.ts";
  const c = "src/area-2/part-2/module-2.ts";
  const baseline = await f.storage.capture({ ...f.scope, entryId: "turn-1", reason: "prompt", label: "Refactor" });
  assert.equal(baseline.fileCount, 360);

  const calls = countFs(t, f.cwd);
  const beforeA = await f.storage.capture({ ...f.scope, entryId: "step-1", reason: "tool", label: `edit ${a}`, paths: [a] });
  const first = { ...calls.counts };
  assert.equal(first.readdir, 0, "the project is not listed");
  assert.equal(first.open, 0, "an unchanged target is recognised from its stat record without opening it");
  assert.ok(first.lstat <= 6, `only the target and its parents are stat'ed (${first.lstat})`);
  assert.equal(beforeA.fileCount, 360);

  // The edit lands, a shell command rewrites another file, then the next edit is about to run.
  await fs.writeFile(f.file(a), "export const value0 = 'edited';\n");
  await fs.writeFile(f.file(c), "export const value2 = 'formatted by a shell command';\n");
  calls.reset();
  const beforeB = await f.storage.capture({ ...f.scope, entryId: "step-2", reason: "tool", label: `edit ${b}`, paths: [b] });
  assert.equal(calls.counts.readdir, 0);
  assert.equal(calls.counts.open, 1, "only the file changed since its record is read again");
  calls.restore();

  const stored = manifestOf(f, beforeB.id);
  assert.equal(stored.files.length, 2, "the stored record holds the touched files, not the project");
  assert.deepEqual(stored.touched, [a, b]);
  assert.ok(/^[a-f\d]{64}$/.test(stored.base), "and refers to the baseline by digest");
  assert.equal(manifestOf(f, baseline.id).files.length, 360);

  await fs.writeFile(f.file(b), "export const value1 = 'edited';\n");
  // Rewinding to "before step 2" keeps step 1's edit, undoes step 2's, and puts back the baseline image of
  // the file only the shell changed (shell changes are captured at turn boundaries).
  const preview = await f.storage.preview({ ...f.scope, id: beforeB.id });
  assert.deepEqual(preview.changes.map(({ path: changed, action }) => [changed, action]), [[b, "update"], [c, "update"]]);
  await f.storage.restore({ ...f.scope, id: beforeB.id, revision: preview.revision });
  assert.equal(await fs.readFile(f.file(a), "utf8"), "export const value0 = 'edited';\n");
  assert.equal(await fs.readFile(f.file(b), "utf8"), "export const value1 = 1;\n");
  assert.equal(await fs.readFile(f.file(c), "utf8"), "export const value2 = 2;\n");

  // A file an edit creates is removed again when rewinding to before that edit.
  const created = "src/new/created.ts";
  const beforeCreate = await f.storage.capture({ ...f.scope, entryId: "step-3", reason: "tool", label: "write", paths: [created] });
  await fs.mkdir(f.file("src/new"));
  await fs.writeFile(f.file(created), "export {};\n");
  const undoCreate = await f.storage.preview({ ...f.scope, id: beforeCreate.id });
  assert.deepEqual(undoCreate.changes.map(({ path: changed, action }) => [changed, action]), [[created, "delete"]]);
  await f.storage.restore({ ...f.scope, id: beforeCreate.id, revision: undoCreate.revision });
  await assert.rejects(fs.lstat(f.file(created)), { code: "ENOENT" });
});

test("a repeated baseline opens no unchanged file and checks each folder once", async (t) => {
  const f = await fixture(t);
  await project(f, 360);
  await f.storage.capture({ ...f.scope, reason: "prompt", label: "first" });
  await fs.writeFile(f.file("src/area-3/part-0/module-3.ts"), "export const value3 = 'changed';\n");
  const calls = countFs(t, f.cwd);
  const second = await f.storage.capture({ ...f.scope, reason: "turn_end", label: "" });
  calls.restore();
  assert.equal(second.fileCount, 360);
  assert.equal(calls.counts.open, 1, "only the changed file is read");
  // 360 files under 1 + 12 + 36 folders: one lstat per file and per folder, no per-file parent walk.
  assert.ok(calls.counts.lstat <= 360 + 49 + 4, `lstat calls ${calls.counts.lstat}`);
  if (process.platform === "win32") assert.ok(calls.counts.realpath <= 49 + 4, `alias checks ${calls.counts.realpath}`);
});

test("checkpoints older than 30 days are removed with their bytes; newer ones and live baselines stay", async (t) => {
  const f = await fixture(t);
  const other = { ...f.scope, sessionId: "older-session" };
  await fs.writeFile(f.file("old.txt"), "only the expired checkpoints hold these bytes\n");
  const expired = [];
  for (let index = 0; index < 3; index++) expired.push((await f.storage.capture({ ...other, reason: "prompt", label: `old ${index}` })).id);
  await fs.unlink(f.file("old.txt"));
  await fs.writeFile(f.file("notes.txt"), "kept\n");
  const recent = await f.storage.capture({ ...f.scope, reason: "prompt", label: "recent" });
  const file = path.join(f.stateDir, "file-checkpoints.sqlite");
  const age = (ids, days) => {
    const db = new DatabaseSync(file);
    try {
      const update = db.prepare("UPDATE checkpoints SET created_at = ? WHERE id = ?");
      for (const id of ids) update.run(Date.now() - days * 24 * 60 * 60 * 1000, id);
    } finally { db.close(); }
  };
  const counts = () => {
    const db = new DatabaseSync(file);
    try {
      return { checkpoints: db.prepare("SELECT count(*) AS n FROM checkpoints").get().n, blobs: db.prepare("SELECT count(*) AS n FROM checkpoint_blobs").get().n };
    } finally { db.close(); }
  };
  age(expired.slice(0, 2), 31);
  age(expired.slice(2), 29);
  assert.equal(await f.storage.sweep(), 2, "the sweep at startup removes only checkpoints past 30 days");
  assert.deepEqual((await f.storage.list(other)).map(({ id }) => id), [expired[2]]);
  age(expired.slice(2), 45);
  // A new checkpoint also sweeps, in its own transaction.
  await f.storage.capture({ ...f.scope, reason: "prompt", label: "next" });
  assert.deepEqual(await f.storage.list(other), []);
  assert.deepEqual(counts(), { checkpoints: 2, blobs: 1 }, "the expired bytes are gone");
  assert.ok((await f.storage.list(f.scope)).some(({ id }) => id === recent.id));
  // A sweep with nothing stored yet creates nothing.
  const empty = new WorkspaceCheckpoints({ stateDir: path.join(f.root, "unused") });
  assert.equal(await empty.sweep(), 0);
  await assert.rejects(fs.lstat(path.join(f.root, "unused", "file-checkpoints.sqlite")), { code: "ENOENT" });
});

test("150 edit checkpoints over one baseline stay restorable after reopen and after the baseline row is retired", async (t) => {
  const f = await fixture(t, { maxCheckpointsPerSession: 120 });
  await project(f, 60);
  await f.storage.capture({ ...f.scope, entryId: "turn", reason: "prompt", label: "Turn" });
  const ids = [];
  for (let index = 0; index < 150; index++) {
    const target = `src/area-${index % 12}/part-${index % 3}/module-${index % 60}.ts`;
    ids.push((await f.storage.capture({ ...f.scope, entryId: `step-${index}`, reason: "tool", label: `edit ${target}`, paths: [target] })).id);
    await fs.writeFile(f.file(target), `export const step = ${index};\n`);
  }
  const reopened = new WorkspaceCheckpoints({ stateDir: f.stateDir, limits: { maxCheckpointsPerSession: 120 } });
  const listed = await reopened.list(f.scope);
  assert.equal(listed.length, 120, "the per-session limit retired the oldest rows, including the baseline row");
  assert.deepEqual(listed.map(({ id }) => id), ids.slice(-120).reverse());
  assert.ok(!listed.some(({ reason }) => reason === "prompt"));
  // The oldest kept checkpoint still resolves through its baseline and restores exactly.
  const oldest = ids.at(-120);
  const preview = await reopened.preview({ ...f.scope, id: oldest });
  await reopened.restore({ ...f.scope, id: oldest, revision: preview.revision });
  for (let index = 0; index < 60; index++) {
    const target = `src/area-${index % 12}/part-${index % 3}/module-${index}.ts`;
    // Step n rewrote module n % 60; restoring before step 30 leaves modules 0-29 at their step 0-29 images
    // except where a later step (30-59) had not run yet, i.e. modules 30-59 are back to their originals.
    const expected = index < 30 ? `export const step = ${index};\n` : `export const value${index} = ${index};\n`;
    assert.equal(await fs.readFile(f.file(target), "utf8"), expected, target);
  }
  // A new baseline lets the old one go once no kept checkpoint needs it.
  const db = () => new DatabaseSync(path.join(f.stateDir, "file-checkpoints.sqlite"));
  let handle = db();
  const baseSha = manifestOf(f, ids.at(-1)).base;
  try {
    assert.ok(handle.prepare("SELECT 1 FROM checkpoint_manifests WHERE sha = ?").get(baseSha));
  } finally { handle.close(); }
  const small = new WorkspaceCheckpoints({ stateDir: f.stateDir, limits: { maxCheckpointsPerSession: 2 } });
  await small.capture({ ...f.scope, reason: "prompt", label: "next turn" });
  await small.capture({ ...f.scope, reason: "turn_end", label: "" });
  handle = db();
  try {
    assert.equal(handle.prepare("SELECT 1 FROM checkpoint_manifests WHERE sha = ?").get(baseSha), undefined);
    assert.equal(handle.prepare("SELECT count(*) AS n FROM checkpoint_manifests").get().n, 1, "both baselines of the new turn share one manifest");
  } finally { handle.close(); }
});
