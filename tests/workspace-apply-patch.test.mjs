import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { watch } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import engine from "../electron/workspace/apply-patch.cjs";

const { applyPatch, recoverPatchTransactions } = engine;
const enginePath = fileURLToPath(new URL("../electron/workspace/apply-patch.cjs", import.meta.url));
const document = (...rows) => ["*** Begin Patch", ...rows, "*** End Patch", ""].join("\n");

async function fixture(t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-patch-test-"));
  const cwd = path.join(scratch, "project");
  const stateDir = path.join(scratch, "workbench-data");
  await fs.mkdir(cwd);
  t.after(() => fs.rm(scratch, { recursive: true, force: true }));
  const filename = (relative) => path.join(cwd, relative);
  return {
    cwd, stateDir, scratch, filename,
    apply: (patch) => applyPatch({ cwd, patch, stateDir }),
    read: (name) => fs.readFile(filename(name)),
    write: (name, data) => fs.writeFile(filename(name), data),
  };
}

test("the Codex patch grammar applies add, anchored update, move, and delete to files", async (t) => {
  const p = await fixture(t);
  await p.write("changes.txt", Buffer.from("\ufeffheading\r\nkeep\nold\r\nend 🧭", "utf8"));
  await p.write("binary.dat", Buffer.from([0, 1, 2, 255, 0]));
  await p.write("remove.txt", "done\n");
  const patch = document(
    "*** Add File: new folder/notes.txt", "+hello", "+",
    "*** Update File: changes.txt", "@@ heading", "-old", "+new",
    "*** Update File: binary.dat", "*** Move to: new folder/moved.dat",
    "*** Delete File: remove.txt",
  ).replaceAll("\n", "\r\n");

  const result = await p.apply(patch);
  assert.deepEqual(result.changes, [
    { action: "add", path: "new folder/notes.txt" },
    { action: "update", path: "changes.txt" },
    { action: "move", from: "binary.dat", path: "new folder/moved.dat" },
    { action: "delete", path: "remove.txt" },
  ]);
  assert.deepEqual(result.files, [
    { action: "add", path: "new folder/notes.txt", additions: 2, deletions: 0 },
    { action: "update", path: "changes.txt", additions: 1, deletions: 1 },
    { action: "move", from: "binary.dat", path: "new folder/moved.dat", additions: 0, deletions: 0 },
    { action: "delete", path: "remove.txt", additions: 0, deletions: 1 },
  ]);
  assert.ok(result.diff.includes([
    "diff --git a/changes.txt b/changes.txt", "--- a/changes.txt", "+++ b/changes.txt", "@@ -1,4 +1,4 @@",
    " ﻿heading\r", " keep", "-old\r", "+new\r", " end 🧭", "\\ No newline at end of file", "",
  ].join("\n")), result.diff);
  assert.ok(result.diff.includes("similarity index 100%\nrename from binary.dat\nrename to new folder/moved.dat\n"), result.diff);
  assert.deepEqual(await p.read("changes.txt"), Buffer.from("\ufeffheading\r\nkeep\nnew\r\nend 🧭", "utf8"));
  assert.equal(String(await p.read("new folder/notes.txt")), "hello\n\n");
  assert.deepEqual(await p.read("new folder/moved.dat"), Buffer.from([0, 1, 2, 255, 0]));
  await assert.rejects(p.read("binary.dat"), { code: "ENOENT" });
  await assert.rejects(p.read("remove.txt"), { code: "ENOENT" });
  assert.deepEqual(await recoverPatchTransactions(p), { recovered: false });
});

test("patch updates preserve final newline policy and validate EOF and exact context", async (t) => {
  const p = await fixture(t);
  await p.write("data.txt", "repeated\r\ninterior\nrepeated");
  const exact = document("*** Update File: data.txt", "@@", "-repeated", "+FINAL", "*** End of File");
  await p.apply(exact);
  assert.equal(String(await p.read("data.txt")), "repeated\r\ninterior\nFINAL");

  const append = document("*** Update File: data.txt", "@@", "+last");
  await p.apply(append);
  assert.equal(String(await p.read("data.txt")), "repeated\r\ninterior\nFINAL\r\nlast");
  await assert.rejects(p.apply(document("*** Update File: data.txt", "@@", "-final", "+fail")), /context not found/);
});

test("all validation finishes before any add or update is applied", async (t) => {
  const p = await fixture(t);
  await p.write("same.txt", "double\ndouble\n");
  await p.write("first.txt", "original\r\n");
  const patch = document(
    "*** Update File: first.txt", "@@", "-original", "+changed",
    "*** Add File: nested/new.txt", "+created",
    "*** Update File: same.txt", "@@", "-double", "+changed",
  );
  await assert.rejects(p.apply(patch), /Ambiguous patch context/);
  assert.equal(String(await p.read("first.txt")), "original\r\n");
  await assert.rejects(fs.stat(p.filename("nested")), { code: "ENOENT" });
});

test("workspace paths reject escapes, reparse objects, and file/parent collisions", async (t) => {
  const p = await fixture(t);
  const outside = path.join(p.scratch, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "secret.txt"), "old fixture");
  await fs.symlink(outside, p.filename("link"), process.platform === "win32" ? "junction" : "dir");
  for (const unsafe of ["../escape", "C:\\escape", "\\\\?\\C:\\escape", "file.txt:stream", ".git/config", "NUL", "name."]) {
    await assert.rejects(p.apply(document(`*** Add File: ${unsafe}`, "+no")), /workspace|Unsafe/);
  }
  await assert.rejects(p.apply(document("*** Update File: link/secret.txt", "@@", "-old fixture", "+changed")), /Unsafe parent/);
  await assert.rejects(p.apply(document("*** Add File: parent", "+file", "*** Add File: parent/child", "+nested")), /is also a parent/);
  assert.equal(await fs.readFile(path.join(outside, "secret.txt"), "utf8"), "old fixture");
});

async function lockFileOnWindows(file) {
  const holdingCode = [
    '$handle = [System.IO.File]::Open($env:BEICHEN_TEST_LOCK_FILE, "Open", "Read", "Read")',
    '[Console]::WriteLine("ready")',
    'try { [Console]::ReadLine() | Out-Null } finally { $handle.Dispose() }',
  ].join("\n");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", holdingCode], {
    windowsHide: true,
    env: { ...process.env, BEICHEN_TEST_LOCK_FILE: file },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const output = createInterface({ input: child.stdout });
  try {
    const line = await Promise.race([
      once(output, "line").then(([value]) => value),
      once(child, "exit").then(() => { throw new Error(stderr || "File-share lock exited"); }),
    ]);
    assert.equal(line, "ready");
  } catch (error) {
    child.kill();
    throw error;
  } finally {
    output.close();
  }
  return async () => {
    if (child.exitCode !== null) return;
    const exited = once(child, "exit");
    child.stdin.end("\n");
    await exited;
  };
}

test("a Windows file-sharing violation rolls back real earlier writes and created directories", {
  skip: process.platform !== "win32",
}, async (t) => {
  const p = await fixture(t);
  await p.write("first.txt", "first\r\n");
  await p.write("locked.txt", "locked\n");
  const release = await lockFileOnWindows(p.filename("locked.txt"));
  try {
    await assert.rejects(p.apply(document(
      "*** Update File: first.txt", "@@", "-first", "+changed",
      "*** Add File: nested/new.txt", "+created",
      "*** Update File: locked.txt", "@@", "-locked", "+changed",
    )), (error) => ["EPERM", "EBUSY", "EACCES"].includes(error.code));
    assert.equal(String(await p.read("first.txt")), "first\r\n");
    assert.equal(String(await p.read("locked.txt")), "locked\n");
    await assert.rejects(fs.stat(p.filename("nested")), { code: "ENOENT" });
    assert.deepEqual(await recoverPatchTransactions(p), { recovered: false });
  } finally {
    await release();
  }
});

async function interruptAfterRename(p, patch, observedName) {
  const watcher = watch(p.cwd);
  const renamed = new Promise((resolve, reject) => {
    watcher.on("error", reject);
    watcher.on("change", (kind, name) => {
      if (kind === "rename" && name === observedName) resolve();
    });
  });
  const runner = [
    "let input = ''; process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (chunk) => { input += chunk });",
    "process.stdin.on('end', () => require(process.argv[1]).applyPatch(JSON.parse(input)).catch((e) => { console.error(e); process.exitCode = 1 }));",
  ].join("\n");
  const worker = spawn(process.execPath, ["-e", runner, enginePath], { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
  const exited = once(worker, "exit");
  let stderr = "";
  worker.stderr.on("data", (chunk) => { stderr += chunk; });
  worker.stdin.end(JSON.stringify({ cwd: p.cwd, stateDir: p.stateDir, patch }));
  try {
    await Promise.race([
      renamed,
      exited.then(() => { throw new Error(stderr || "Patch process exited before the expected rename"); }),
      delay(20_000, null, { ref: false }).then(() => { throw new Error("Timed out waiting for the workspace rename"); }),
    ]);
    assert.equal(worker.kill("SIGKILL"), true);
  } finally {
    watcher.close();
    if (worker.exitCode === null && !worker.killed) worker.kill("SIGKILL");
    await exited;
  }
}

test("an interrupted process is recovered without overwriting independent user edits", async (t) => {
  const p = await fixture(t);
  const count = 120;
  const names = Array.from({ length: count }, (_, index) => `item-${index}.txt`);
  await Promise.all(names.map((name) => p.write(name, "original\n")));
  const patch = document(...names.flatMap((name) => [`*** Update File: ${name}`, "@@", "-original", "+updated"]));
  await interruptAfterRename(p, patch, names[0]);
  assert.equal(String(await p.read(names[0])), "updated\n");
  assert.equal(String(await p.read(names.at(-1))), "original\n");

  await p.write(names[0], "independent edit\n");
  await assert.rejects(recoverPatchTransactions(p), /External changes preserved/);
  assert.equal(String(await p.read(names[0])), "independent edit\n");
  await p.write(names[0], "updated\n");
  assert.deepEqual(await recoverPatchTransactions(p), { recovered: true });
  for (const name of names) assert.equal(String(await p.read(name)), "original\n");
  assert.deepEqual(await recoverPatchTransactions(p), { recovered: false });
});

test("an interrupted Windows directory install removes only owned empty destinations", {
  skip: process.platform !== "win32",
}, async (t) => {
  const p = await fixture(t);
  const directories = ["rollback", "external-replacement", "new-user-data",
    ...Array.from({ length: 100 }, (_, index) => `nested-${index}`)];
  const patch = document(...directories.flatMap((name) => [`*** Add File: ${name}/new.txt`, "+created"]));
  await interruptAfterRename(p, patch, "new-user-data");
  assert.ok((await fs.lstat(p.filename("new-user-data"))).isDirectory());
  await assert.rejects(p.read("new-user-data/new.txt"), { code: "ENOENT" });

  // The owner is recorded before the visible directory appears.
  const transactions = path.join(p.stateDir, "patch-transactions");
  const [slot] = await fs.readdir(transactions);
  const marker = path.join(transactions, slot, "pending", "directory-2.json");
  const owned = await fs.lstat(p.filename("new-user-data"), { bigint: true });
  assert.equal(JSON.parse(await fs.readFile(marker, "utf8")), `${owned.dev}:${owned.ino}`);
  await fs.rename(p.filename("external-replacement"), path.join(p.scratch, "kept-original-directory"));
  await fs.mkdir(p.filename("external-replacement"));
  const replacement = await fs.lstat(p.filename("external-replacement"), { bigint: true });
  await p.write("new-user-data/independent.txt", "user data");

  assert.deepEqual(await recoverPatchTransactions(p), { recovered: true });
  await assert.rejects(fs.lstat(p.filename("rollback")), { code: "ENOENT" });
  assert.equal((await fs.lstat(p.filename("external-replacement"), { bigint: true })).ino, replacement.ino);
  assert.equal(String(await p.read("new-user-data/independent.txt")), "user data");
  assert.equal((await fs.readdir(p.cwd)).some((name) => name.startsWith(".beichen-directory-")), false);
});
