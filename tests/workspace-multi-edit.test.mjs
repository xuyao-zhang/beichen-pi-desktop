import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyMultiEdit, parseMultiEdit } from "../electron/workspace/multi-edit.cjs";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";
import { createPowerShellHost } from "../electron/workbench/powershell-host.cjs";
import { WorkspaceCheckpoints } from "../electron/workspace/checkpoints.cjs";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

const revision = (data) => createHash("sha256").update(data).digest("hex");

async function fixture(t) {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, "beichen-multi-edit-"));
  const cwd = path.join(root, "project");
  const stateDir = path.join(root, "state");
  await Promise.all([fs.mkdir(cwd), fs.mkdir(stateDir)]);
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  return { cwd, stateDir };
}

function editFile(file, oldText, newText, matches) {
  return { path: file, edits: [{ oldText, newText, ...(matches === undefined ? {} : { matches }) }] };
}

test("exact ordered MultiEdit preserves UTF-8 BOM, original line endings and file modes in one transaction", async (t) => {
  const current = await fixture(t);
  const a = path.join(current.cwd, "甲.txt");
  const b = path.join(current.cwd, "other.txt");
  const original = Buffer.from("\ufeff标题\r\ncolour\r\n尾\r\n");
  await fs.writeFile(a, original);
  await fs.writeFile(b, "red|red\n");
  if (process.platform !== "win32") await fs.chmod(a, 0o751);
  const mode = (await fs.stat(a)).mode;
  let checkpoint;
  const result = await applyMultiEdit({ ...current, input: { files: [
    { path: "甲.txt", revision: revision(original), edits: [
      { oldText: "标题\r\ncolour", newText: "标题\r\n颜色" },
      { oldText: "颜色\r\n尾", newText: "新行 🧪\r\n尾" },
    ] },
    editFile("other.txt", "red", "$&", 2),
  ] }, beforeCommit: (entry) => { checkpoint = entry; } });
  assert.deepEqual(checkpoint, { cwd: current.cwd, paths: ["甲.txt", "other.txt"] });
  const bytes = await fs.readFile(a);
  assert.deepEqual(bytes, Buffer.from("\ufeff标题\r\n新行 🧪\r\n尾\r\n"));
  assert.equal((await fs.stat(a)).mode, mode);
  assert.equal(await fs.readFile(b, "utf8"), "$&|$&\n");
  assert.deepEqual(result.changes, [
    { path: "甲.txt", replacements: 2, revision: revision(bytes) },
    { path: "other.txt", replacements: 2, revision: revision("$&|$&\n") },
  ]);
});

test("missing, ambiguous and overlapping exact contexts abort before any file changes", async (t) => {
  const current = await fixture(t);
  const first = path.join(current.cwd, "first.txt");
  const second = path.join(current.cwd, "second.txt");
  await fs.writeFile(first, "pass\n");
  await fs.writeFile(second, "aaa\nred\nred\n");
  for (const later of [editFile("second.txt", "missing", "new"), editFile("second.txt", "red", "blue"), editFile("second.txt", "aa", "b", 2)]) {
    await assert.rejects(applyMultiEdit({ ...current, input: { files: [editFile("first.txt", "pass", "done"), later] },
      beforeCommit: () => assert.fail("Preflight failure reached checkpoint") }), { code: "multi_edit_context" });
    assert.equal(await fs.readFile(first, "utf8"), "pass\n");
    assert.equal(await fs.readFile(second, "utf8"), "aaa\nred\nred\n");
  }
  const duplicate = [editFile("first.txt", "pass", "ok"), editFile("./first.txt", "pass", "done")];
  assert.throws(() => parseMultiEdit({ files: duplicate }), { code: "multi_edit_duplicate" });
  await assert.rejects(applyMultiEdit({ ...current, input: { files: [{ ...duplicate[0], revision: "0".repeat(64) }] } }), { code: "multi_edit_stale" });
  assert.equal(await fs.readFile(first, "utf8"), "pass\n");
});

test("recoverable MultiEdit preserves independently changed bytes and aborts before commit", async (t) => {
  const current = await fixture(t);
  const first = path.join(current.cwd, "first.txt");
  const second = path.join(current.cwd, "second.txt");
  await fs.writeFile(first, "pass\n");
  await fs.writeFile(second, "second\n");
  const input = { files: [editFile("first.txt", "pass", "done"), editFile("second.txt", "second", "changed")] };
  await assert.rejects(applyMultiEdit({ ...current, input, beforeCommit: () => fs.writeFile(second, "external\n") }), /changed after preview/);
  assert.equal(await fs.readFile(first, "utf8"), "pass\n");
  assert.equal(await fs.readFile(second, "utf8"), "external\n");
  const signal = new AbortController();
  await assert.rejects(applyMultiEdit({ ...current, signal: signal.signal, input: { files: [input.files[0]] },
    beforeCommit: () => signal.abort() }), { name: "AbortError" });
  assert.equal(await fs.readFile(first, "utf8"), "pass\n");
  assert.throws(() => parseMultiEdit({ files: [editFile(".codex/sessions/private.txt", "x", "y")] }), { code: "multi_edit_path" });
  const target = path.join(current.stateDir, "private.txt");
  await fs.writeFile(target, "pass\n");
  await fs.link(target, path.join(current.cwd, "link.txt"));
  await assert.rejects(applyMultiEdit({ ...current, input: { files: [editFile("link.txt", "pass", "oops")] } }), { code: "multi_edit_file" });
  assert.equal(await fs.readFile(target, "utf8"), "pass\n");
});

test("MultiEdit cancellation after both filesystem writes restores both original byte images", async (t) => {
  const current = await fixture(t);
  const first = path.join(current.cwd, "first.txt");
  const second = path.join(current.cwd, "second.txt");
  const before = [Buffer.from("\uFEFFalpha\r\n"), Buffer.from("beta\n")];
  await Promise.all([fs.writeFile(first, before[0]), fs.writeFile(second, before[1])]);
  const controller = new AbortController();
  const check = controller.signal.throwIfAborted.bind(controller.signal);
  let intermediate;
  controller.signal.throwIfAborted = () => {
    const images = [readFileSync(first), readFileSync(second)];
    if (images[0].includes("changed-first") && images[1].includes("changed-second")) {
      intermediate = images;
      controller.abort();
    }
    check();
  };

  await assert.rejects(applyMultiEdit({ ...current, signal: controller.signal,
    input: { files: [editFile("first.txt", "alpha", "changed-first"), editFile("second.txt", "beta", "changed-second")] } }),
  { name: "AbortError" });
  assert.deepEqual(intermediate, [Buffer.from("\uFEFFchanged-first\r\n"), Buffer.from("changed-second\n")]);
  assert.deepEqual(await Promise.all([fs.readFile(first), fs.readFile(second)]), before);
});

test("MultiEdit shares the real Windows managed Worktree lease with native shell", {
  skip: process.platform !== "win32" || process.arch !== "x64",
}, async (t) => {
  const current = await fixture(t);
  const git = (...args) => execFileSync("git", args, { cwd: current.cwd, windowsHide: true, stdio: "pipe", env: {
    ...process.env, GIT_CONFIG_GLOBAL: "NUL", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
  } });
  git("init", "--initial-branch=main");
  await fs.writeFile(path.join(current.cwd, "code.txt"), "original code\n");
  git("add", "code.txt");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "commit", "-m", "Fixture");
  const worktree = await createWorktreeService({ stateDir: current.stateDir }).create({ cwd: current.cwd, title: "MultiEdit fixture" });
  const helperPath = path.join(current.stateDir, "native", "beichen-windows-sandbox.exe");
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const build = fileURLToPath(new URL("../tools/build-windows-sandbox.ps1", import.meta.url));
  execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", build, "-OutputPath", helperPath],
    { windowsHide: true, stdio: "pipe", timeout: 15_000 });
  const host = createPowerShellHost({ stateDir: current.stateDir, sessionDatabase: path.join(current.stateDir, "unused.sqlite"),
    helperPath });
  const staged = path.join(worktree.cwd, "code.txt");
  const original = await fs.readFile(staged);
  const input = { files: [editFile("code.txt", "original", "updated")] };
  const command = () => applyMultiEdit({ ...current, cwd: worktree.cwd, input, withNativeLease: host.withWorkspaceWriteLease });
  await host.withManagedWorktreeLease(worktree.workspaceId, async () => {
    await assert.rejects(command(), /already has a running sandbox command/);
    assert.deepEqual(await fs.readFile(staged), original);
  });
  assert.equal((await command()).changes[0].path, "code.txt");
  assert.equal((await fs.readFile(staged, "utf8")).trim(), "updated code");
  assert.equal((await fs.readFile(path.join(current.cwd, "code.txt"), "utf8")).trim(), "original code");
});

test("native MultiEdit schemas and permission hooks guard one undoable batch without model requests", { timeout: 15_000 }, async (t) => {
  const current = await fixture(t);
  const registry = new WorkspaceCheckpoints({ stateDir: current.stateDir });
  const agentDir = path.join(current.stateDir, "pi-fixture");
  await fs.mkdir(agentDir);
  const a = path.join(current.cwd, "first.txt");
  const b = path.join(current.cwd, "second.txt");
  await fs.writeFile(a, "original A\n");
  await fs.writeFile(b, "original B\n");
  const opts = { BEICHEN_WORKBENCH_WORKSPACE_STATE: current.stateDir,
    BEICHEN_WORKBENCH_SESSION_DATABASE: path.join(current.stateDir, "sessions.sqlite"),
    BEICHEN_WORKBENCH_SANDBOX_HELPER: path.join(current.stateDir, "beichen-windows-sandbox.exe"),
    BEICHEN_WORKBENCH_PERMISSION_MODE: "auto", BEICHEN_MISSION_ROLE: "", BEICHEN_MISSION_WORKFLOW_WRITE_SCOPE: "" };
  const previous = Object.fromEntries(Object.keys(opts).map((key) => [key, process.env[key]]));
  Object.assign(process.env, opts);
  const sessions = [];
  try {
    const modelRuntime = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"),
      modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
    const extension = (name) => fileURLToPath(new URL("../resources/pi-extensions/" + name, import.meta.url));
    async function bind(mode) {
      process.env.BEICHEN_WORKBENCH_PERMISSION_MODE = mode;
      const settingsManager = SettingsManager.inMemory();
      const resourceLoader = new DefaultResourceLoader({ cwd: current.cwd, agentDir, settingsManager, noExtensions: true,
        noContextFiles: true, noSkills: true, additionalExtensionPaths: [extension("workbench-permissions.ts"), extension("workbench-tools.ts")] });
      await resourceLoader.reload();
      assert.deepEqual(resourceLoader.getExtensions().errors, []);
      const { session } = await createAgentSession({ cwd: current.cwd, agentDir, settingsManager, resourceLoader, modelRuntime,
        sessionManager: SessionManager.inMemory(current.cwd), tools: ["read", "multi_edit"] });
      sessions.push(session);
      await session.bindExtensions({ mode: "rpc" });
      return session;
    }
    const workbench = await bind("auto");
    assert.deepEqual(workbench.getActiveToolNames(), ["read", "multi_edit"]);
    const validation = new URL("../node_modules/@earendil-works/pi-ai/dist/index.js", import.meta.resolve("@earendil-works/pi-coding-agent"));
    const { validateToolArguments } = await import(validation.href);
    const input = { files: [editFile("first.txt", "original", "edited"), editFile("second.txt", "original", "changed")] };
    const tool = workbench.agent.state.tools.find(({ name }) => name === "multi_edit");
    const validated = validateToolArguments(tool, { type: "toolCall", id: "fixture", name: "multi_edit", arguments: input });
    assert.deepEqual(validated, input);
    assert.throws(() => validateToolArguments(tool, { type: "toolCall", id: "invalid", name: "multi_edit",
      arguments: { files: [editFile("first.txt", "original", "edited", 0)] } }));
    const hook = (toolCallId, input) => workbench.extensionRunner.emitToolCall({ type: "tool_call", toolCallId, toolName: "multi_edit", input });
    assert.equal((await hook("escape", { files: [editFile("../outside.txt", "x", "y")] })).block, true);
    const admitted = await hook("fixture", validated);
    assert.notEqual(admitted?.block, true, admitted?.reason);
    const result = await tool.execute("fixture", validated);
    assert.deepEqual(result.details.changes.map(({ path }) => path), ["first.txt", "second.txt"]);
    assert.equal(await fs.readFile(a, "utf8"), "edited A\n");
    assert.equal(await fs.readFile(b, "utf8"), "changed B\n");
    const scope = { cwd: current.cwd, sessionId: workbench.sessionManager.getSessionId() };
    const [checkpoint] = await registry.list(scope);
    assert.equal(checkpoint.reason, "tool");
    assert.equal(checkpoint.label, "multi_edit first.txt");
    const undo = await registry.preview({ ...scope, id: checkpoint.id });
    assert.equal(undo.totals.updates, 2);
    assert.deepEqual(workbench.messages, []);

    const planner = await bind("plan");
    assert.deepEqual(planner.getActiveToolNames(), ["read"]);
    assert.equal((await planner.extensionRunner.emitToolCall({ type: "tool_call", toolCallId: "plan", toolName: "multi_edit", input })).block, true);
    assert.deepEqual(planner.messages, []);
  } finally {
    await Promise.allSettled(sessions.map((session) => session.dispose()));
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
