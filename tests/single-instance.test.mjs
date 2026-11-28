import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import singleInstance from "../electron/app/single-instance.cjs";

const { folderArgument, checkedFolder, acquireSingleInstance } = singleInstance;

function scratch(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, "beichen-single-instance-"));
  t.after(() => {
    const resolved = fs.realpathSync.native(root);
    assert.equal(path.dirname(resolved), parent);
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return root;
}

test("a second launch's folder argument is resolved against its own directory and must be a real local folder", (t) => {
  const root = scratch(t);
  const project = path.join(root, "my project");
  const nested = path.join(project, "src");
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(project, "README.md"), "x");
  assert.equal(folderArgument([project], root), project);
  assert.equal(folderArgument(["my project"], root), project, "relative to the launch directory");
  assert.equal(folderArgument([".", "--flag", "src"], project), nested, "the last positional folder wins");
  assert.equal(folderArgument(["--fork-session", project, "--fork-entry", "e1"], root), undefined, "option values are not folders");
  assert.equal(folderArgument([path.join(project, "README.md")], root), undefined, "a file is not a folder");
  assert.equal(folderArgument([path.join(root, "missing")], root), undefined);
  assert.equal(folderArgument(["relative"], undefined), undefined, "no launch directory, no relative folder");
  assert.equal(folderArgument([project], root, { exclude: [project] }), undefined, "the app's own folders are excluded");
  assert.equal(folderArgument([project + "\u0007"], root), undefined, "control characters are refused");
  assert.equal(folderArgument([42, null, { path: project }], root), undefined);
  assert.equal(folderArgument("not-an-array", root), undefined);
  if (process.platform === "win32") {
    assert.equal(checkedFolder("\\\\.\\pipe\\beichen", root), undefined);
    assert.equal(checkedFolder("\\\\?\\" + project, root), undefined);
    assert.equal(checkedFolder("//./C:/", root), undefined);
    assert.equal(folderArgument([project.toUpperCase()], root, { exclude: [project] }), undefined, "exclusion is case-insensitive on Windows");
  }
  // A junction resolves to its real target.
  const alias = path.join(root, "alias");
  fs.symlinkSync(project, alias, process.platform === "win32" ? "junction" : "dir");
  assert.equal(folderArgument([alias], root), project);
});

test("the first launch takes the lock and receives later launches; a second launch is told to exit", () => {
  const app = Object.assign(new EventEmitter(), { locked: false, data: undefined,
    requestSingleInstanceLock(data) { if (this.locked) return false; this.locked = true; this.data = data; return true; } });
  const received = [];
  assert.equal(acquireSingleInstance(app, { onSecondInstance: (request) => received.push(request) }), true);
  assert.deepEqual(app.data.cwd, process.cwd());
  assert.equal(acquireSingleInstance(app, {}), false);
  app.emit("second-instance", {}, ["electron.exe", "ignored"], "C:\\ignored", { argv: ["D:\\work", "x".repeat(5000)], cwd: "D:\\" });
  app.emit("second-instance", {}, ["electron.exe", "E:\\from-argv"], "E:\\", null);
  assert.deepEqual(received, [{ argv: ["D:\\work"], cwd: "D:\\" }, { argv: ["E:\\from-argv"], cwd: "E:\\" }]);
  // A throwing handler never escapes into Electron's event loop.
  const throwing = Object.assign(new EventEmitter(), { requestSingleInstanceLock: () => true });
  acquireSingleInstance(throwing, { onSecondInstance() { throw new Error("boom"); } });
  assert.doesNotThrow(() => throwing.emit("second-instance", {}, [], "C:\\", { argv: [], cwd: "C:\\" }));
});
