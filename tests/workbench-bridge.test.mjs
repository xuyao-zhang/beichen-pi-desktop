import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RpcClient, SessionManager } from "@earendil-works/pi-coding-agent";

import { WorkbenchRuntime } from "../electron/workbench/runtime.cjs";
import { SessionCatalog } from "../electron/workbench/sessions.cjs";
import { WorkbenchStore } from "../electron/workbench/store.cjs";
import { createWorkspaceBridge, parseForkArgs } from "../electron/workbench/workspace-bridge.cjs";

const exec = promisify(execFile);
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

async function git(cwd, ...args) {
  return (await exec("git", ["-C", cwd, ...args], { windowsHide: true, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" } })).stdout.trimEnd();
}

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-workbench-bridge-test-"));
  const repository = path.join(root, "repository");
  const project = path.join(repository, "packages", "widget");
  const sessions = path.join(root, "pi", "sessions");
  const storage = path.join(root, "userData", "workbench", "workspace");
  const store = new WorkbenchStore(path.join(root, "userData", "workbench", "state.sqlite"));
  const clients = [];
  t.after(async () => {
    await Promise.allSettled(clients.map((client) => client.stop()));
    store.close();
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true });
  });
  await Promise.all([fs.mkdir(project, { recursive: true }), fs.mkdir(sessions, { recursive: true })]);
  await git(repository, "init", "-b", "original");
  await git(repository, "config", "core.autocrlf", "false");
  await fs.writeFile(path.join(project, "source.txt"), "original snapshot\n");
  await git(repository, "add", "--", "packages/widget/source.txt");
  await git(repository, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  const source = SessionManager.create(project, sessions);
  source.appendThinkingLevelChange("off");
  source.appendMessage({ role: "user", content: "Fork this completed work", timestamp: 1 });
  const entryId = source.appendMessage({ role: "assistant", provider: "fixture", api: "openai-completions", model: "fixture", stopReason: "stop", content: [{ type: "text", text: "Saved Pi response." }], usage, timestamp: 2 });
  const catalog = new SessionCatalog({ getRoots: () => [sessions], store });
  const workspace = createWorkspaceBridge(storage);
  const windows = [];
  const runtime = new WorkbenchRuntime({ store, catalog, workspace, getWindows: () => windows, invalidateTasks: () => {} });
  async function resume(session) {
    const client = new RpcClient({
      cliPath: path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
      cwd: project,
      args: ["--offline", "--no-tools", "--no-extensions", "--no-context-files", "--no-skills", "--no-prompt-templates", "--session", session.path],
      env: { ...process.env, PI_CODING_AGENT_DIR: path.dirname(sessions), PI_CODING_AGENT_SESSION_DIR: sessions, PI_OFFLINE: "1" },
    });
    clients.push(client);
    await client.start();
    return client;
  }
  return { root, repository, project, source, request: { sessionId: source.getSessionId(), entryId, useWorktree: true }, catalog, workspace, runtime, windows, store, resume };
}

test("worktree-fork binds a real session to the equivalent Git subdirectory and leaves the source checkout intact", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const config = { cwd: f.project, surface: "codex", routeTier: "full" };
  assert.deepEqual(await f.workspace.capabilities(config), { worktreeFork: true, applyPatch: true });
  assert.deepEqual(await f.workspace.capabilities({ ...config, routeTier: "light" }), { worktreeFork: false, applyPatch: false });
  assert.deepEqual(await f.workspace.capabilities({ ...config, surface: "chatgpt" }), { worktreeFork: false, applyPatch: false });
  assert.deepEqual(await f.workspace.capabilities({ ...config, cwd: f.root }), { worktreeFork: false, applyPatch: false });
  assert.deepEqual(await createWorkspaceBridge(path.join(f.repository, "state")).capabilities(config), { worktreeFork: false, applyPatch: true });

  const sourceFile = f.source.getSessionFile();
  const sourceTranscript = await fs.readFile(sourceFile);
  const file = path.join(f.project, "source.txt");
  await fs.writeFile(file, "staged user change\n");
  await git(f.repository, "add", "--", "packages/widget/source.txt");
  await fs.writeFile(file, "unstaged user change\n");
  await fs.writeFile(path.join(f.project, "local-private.txt"), "untracked user change\n");
  const originalStatus = await git(f.repository, "status", "--porcelain=v2");
  const originalHead = await git(f.repository, "rev-parse", "HEAD");

  const args = parseForkArgs(["--fork-session", f.request.sessionId, `--fork-entry=${f.request.entryId}`, "--fork-with-worktree"]);
  const child = await f.runtime.forkById(args);
  assert.ok(child.workspaceId);
  assert.equal(child.parentSessionId, f.request.sessionId);
  assert.equal(child.forkEntryId, f.request.entryId);
  assert.deepEqual(await fs.readFile(sourceFile), sourceTranscript);
  const [worktree] = await f.runtime.listWorktrees();
  assert.equal(worktree.ownerSessionId, child.id);
  assert.equal(child.cwd, path.join(worktree.cwd, "packages", "widget"));
  assert.equal(await fs.readFile(path.join(child.cwd, "source.txt"), "utf8"), "original snapshot\n");
  assert.equal(SessionManager.open(child.path).getCwd(), child.cwd);
  const native = await f.resume(child);
  assert.equal((await native.getState()).sessionId, child.id);
  assert.equal((await native.getEntries()).leafId, f.request.entryId);
  assert.equal(path.normalize((await native.bash('node -p "process.cwd()"')).output.trim()), path.normalize(child.cwd));
  await native.stop();
  assert.equal(worktree.baseCommit, originalHead);

  f.windows.push({ config: { cwd: child.cwd, sessionPath: child.path } });
  await assert.rejects(f.runtime.removeWorktree(child.workspaceId), /正在使用此工作树/);
  f.windows.pop();
  assert.equal((await f.runtime.worktreeStatus(child.workspaceId)).clean, true);
  assert.equal((await f.runtime.removeWorktree(child.workspaceId)).removed, true);
  assert.equal(await fs.readFile(file, "utf8"), "unstaged user change\n");
  assert.equal(await git(f.repository, "status", "--porcelain=v2"), originalStatus);
  assert.equal(await git(f.repository, "rev-parse", "HEAD"), originalHead);
  assert.deepEqual(await fs.readFile(sourceFile), sourceTranscript);
  assert.equal((await f.catalog.find(child.id)).id, child.id);
});

test("failed session persistence compensates the new clean worktree and its branch", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const original = await git(f.repository, "worktree", "list", "--porcelain");
  const originalBranches = await git(f.repository, "branch", "--format=%(refname)");
  const sourceTranscript = await fs.readFile(f.source.getSessionFile());
  f.store.db.exec(`CREATE TRIGGER reject_fork BEFORE INSERT ON session_metadata BEGIN SELECT RAISE(ABORT, 'fixture fork persistence failure'); END`);
  await assert.rejects(f.runtime.forkById(f.request), /fixture fork persistence failure/);
  assert.deepEqual(await f.runtime.listWorktrees(), []);
  assert.equal((await f.catalog.list()).length, 1);
  assert.equal(await git(f.repository, "worktree", "list", "--porcelain"), original);
  assert.equal(await git(f.repository, "branch", "--format=%(refname)"), originalBranches);
  assert.deepEqual(await fs.readFile(f.source.getSessionFile()), sourceTranscript);
});

test("CLI arguments require both real Pi IDs and refuse absolute paths or conflicting duplicate options", () => {
  assert.equal(parseForkArgs(["electron", ".", "--capture-ui=example"]), undefined);
  assert.deepEqual(parseForkArgs(["--fork-session=session-id", "--fork-entry", "entry-id"]), { sessionId: "session-id", entryId: "entry-id", useWorktree: false });
  assert.throws(() => parseForkArgs(["--fork-session", "session-id"]), /用法/);
  assert.throws(() => parseForkArgs(["--fork-session=..\\file.jsonl", "--fork-entry", "entry"]), /用法/);
  assert.throws(() => parseForkArgs(["--fork-session=one", "--fork-session=two", "--fork-entry", "entry"]), /只能提供一次/);
  assert.throws(() => parseForkArgs(["--fork-session=one", "--fork-entry", "entry", "--fork-with-worktree=false"]), /无需参数/);
});
