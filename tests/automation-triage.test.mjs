import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { captureWorkspaceDiff } from "../electron/automations/triage.cjs";
import { createWorkspaceBridge } from "../electron/workbench/workspace-bridge.cjs";

const run = promisify(execFile);

test("automation review uses checkout line endings without reporting untouched CRLF files as changes", async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-automation-line-endings-"));
  const project = path.join(root, "project");
  const state = path.join(root, "state");
  const localConfig = path.join(root, "fixture-gitconfig");
  const savedConfig = process.env.GIT_CONFIG_GLOBAL;
  t.after(async () => {
    if (savedConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = savedConfig;
    assert.equal(path.dirname(await fs.realpath(root)), temporary);
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(project);
  await fs.writeFile(localConfig, "[core]\n\tautocrlf = true\n\teol = crlf\n");
  process.env.GIT_CONFIG_GLOBAL = localConfig;
  async function git(...args) {
    return (await run("git", ["-C", project, ...args], { windowsHide: true,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" }, encoding: "utf8" })).stdout.trim();
  }
  await git("init", "-b", "main");
  await fs.writeFile(path.join(project, "tracked.txt"), "original line\n");
  await git("add", "--", "tracked.txt");
  await git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "Baseline");
  const working = await createWorkspaceBridge(state).create({ cwd: project, title: "Review fixture" });
  assert.equal(await fs.readFile(path.join(working.cwd, "tracked.txt"), "utf8"), "original line\r\n");
  assert.equal((await captureWorkspaceDiff(working)).changes, 0);
  await fs.writeFile(path.join(working.cwd, "verified.txt"), "process output\r\n");
  const review = await captureWorkspaceDiff(working);
  assert.equal(review.changes, 1);
  assert.match(review.preview, /\+process output/);
  assert(!review.preview.includes("tracked.txt"));
  assert.equal(await fs.readFile(path.join(project, "tracked.txt"), "utf8"), "original line\n");
});
