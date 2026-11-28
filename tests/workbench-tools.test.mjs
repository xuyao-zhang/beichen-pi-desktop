import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createAgentSession, DefaultResourceLoader, ModelRuntime, RpcClient, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { WorkspaceCheckpoints } from "../electron/workspace/checkpoints.cjs";

const rootDirectory = fileURLToPath(new URL("..", import.meta.url));
const extension = path.join(rootDirectory, "resources", "pi-extensions", "workbench-tools.ts");
const service = path.join(rootDirectory, "electron", "workspace", "apply-patch.cjs");
const piEntry = import.meta.resolve("@earendil-works/pi-coding-agent");
const piRequire = createRequire(piEntry);

function document(...rows) {
  return ["*** Begin Patch", ...rows, "*** End Patch", ""].join("\n");
}

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-workbench-tools-test-"));
  const cwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const stateDir = path.join(root, "userData", "workbench", "workspace");
  await Promise.all([fs.mkdir(cwd), fs.mkdir(agentDir)]);
  const clients = [];
  t.after(async () => {
    await Promise.allSettled(clients.map((client) => client.stop()));
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true });
  });

  async function rpc(toolExtension, tools = ["read", "apply_patch"]) {
    const probeResult = path.join(root, `tools-${clients.length}.json`);
    const probe = path.join(root, `tool-probe-${clients.length}.cjs`);
    await fs.writeFile(probe, `module.exports = (pi) => pi.on('session_start', () => require('node:fs').writeFileSync(${JSON.stringify(probeResult)}, JSON.stringify(pi.getActiveTools())));`);
    const client = new RpcClient({
      cwd,
      cliPath: path.join(path.dirname(fileURLToPath(piEntry)), "bundle", "cli.js"),
      args: ["--offline", "--no-session", "--no-skills", "--no-context-files", "--no-extensions", "--no-prompt-templates", "--tools", tools.join(","), "--extension", toolExtension, "--extension", probe],
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", BEICHEN_WORKBENCH_WORKSPACE_STATE: stateDir },
    });
    clients.push(client);
    await client.start();
    const state = await client.getState();
    assert.equal(state.isStreaming, false);
    assert.equal(state.messageCount, 0);
    const toolNames = JSON.parse(await fs.readFile(probeResult, "utf8"));
    return { client, toolNames };
  }

  return { root, cwd, agentDir, stateDir, rpc };
}

test("Pi registers the actual patch tool and its handler binds only the runtime cwd and app state", async (t) => {
  const f = await fixture(t);
  const old = process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE;
  process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE = f.stateDir;
  t.after(() => {
    if (old === undefined) delete process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE;
    else process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE = old;
  });
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({ cwd: f.cwd, agentDir: f.agentDir, settingsManager, additionalExtensionPaths: [extension], noExtensions: true, noSkills: true, noContextFiles: true });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const modelRuntime = await ModelRuntime.create({ agentDir: f.agentDir, allowModelNetwork: false });
  const { session } = await createAgentSession({ cwd: f.cwd, agentDir: f.agentDir, resourceLoader, modelRuntime, settingsManager, sessionManager: SessionManager.inMemory(f.cwd), tools: ["read", "apply_patch"] });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: "rpc" });
  assert.deepEqual(session.getActiveToolNames(), ["read", "apply_patch"]);
  const tool = session.agent.state.tools.find(({ name }) => name === "apply_patch");
  assert.equal(tool.executionMode, "sequential");

  const validationPath = piRequire.resolve.paths("@earendil-works/pi-ai")
    .map((folder) => path.join(folder, "@earendil-works", "pi-ai", "dist", "utils", "validation.js")).find(existsSync);
  assert.ok(validationPath);
  const { validateToolArguments } = await import(pathToFileURL(validationPath));
  await fs.writeFile(path.join(f.cwd, "old.txt"), "old line\r\n");
  const patch = document("*** Update File: old.txt", "@@", "-old line", "+a newer line", "*** Add File: nested/new.txt", "+added");
  const call = { name: "apply_patch", arguments: { patch } };
  assert.deepEqual(validateToolArguments(tool, call), { patch });
  assert.throws(() => validateToolArguments(tool, { ...call, arguments: { patch, cwd: f.root } }), /cwd|additional properties/i);

  // Exercise Pi's installed extension runner events without asking a model to respond.
  const checkpoints = new WorkspaceCheckpoints({ stateDir: f.stateDir });
  const scope = { cwd: f.cwd, sessionId: session.sessionManager.getSessionId() };
  const user = { role: "user", content: "Before the first user turn", timestamp: 1 };
  await session.extensionRunner.emit({ type: "message_start", message: user });
  const point = (await checkpoints.list(scope))[0];
  assert.equal(point.reason, "prompt");
  assert.equal(point.entryId, null);
  const activeUserId = session.sessionManager.appendMessage(user);
  assert.equal(await session.extensionRunner.emitToolCall({ type: "tool_call", toolName: "apply_patch", toolCallId: "apply-approved-fixture", input: { patch } }), undefined);
  const beforePatch = (await checkpoints.list(scope))[0];
  assert.equal(beforePatch.reason, "tool");
  assert.equal(beforePatch.entryId, activeUserId);
  assert.equal(beforePatch.fileCount, 1);
  const blocked = await session.extensionRunner.emitToolCall({ type: "tool_call", toolName: "write", toolCallId: "outside-fixture", input: { path: path.join(f.root, "outside.txt"), content: "outside" } });
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /文件修改的目标路径无效.*The edit target is not a valid workspace path/);
  const patchedOutside = await session.extensionRunner.emitToolCall({ type: "tool_call", toolName: "apply_patch", toolCallId: "outside-patch",
    input: { patch: document("*** Add File: ../outside.txt", "+no") } });
  assert.equal(patchedOutside.block, true, "a patch that leaves the workspace is still refused");
  // A path the checkpoint store does not protect (dist/) gets no restore point, but the edit is not blocked.
  const notices = [];
  const ui = session.extensionRunner.getUIContext();
  session.extensionRunner.setUIContext({ ...ui, notify: (message, level) => notices.push([message, level]) }, "rpc");
  const unprotected = await session.extensionRunner.emitToolCall({ type: "tool_call", toolName: "write", toolCallId: "dist-fixture",
    input: { path: path.join(f.cwd, "dist", "bundle.js"), content: "built" } });
  session.extensionRunner.setUIContext(ui, "rpc");
  assert.equal(unprotected, undefined, "a missing restore point never blocks the write");
  assert.equal((await checkpoints.list(scope))[0].id, beforePatch.id, "no checkpoint was recorded for the unprotected path");
  assert.equal(notices.length, 1);
  assert.equal(notices[0][1], "warning");
  assert.equal(notices[0][0], "未能保存文件检查点，此次修改无法从检查点撤销：此路径不在文件检查点范围内 · Could not save a file checkpoint, so this change cannot be undone from checkpoints: This path is outside what checkpoints cover");

  const applied = await tool.execute("apply-approved-fixture", { patch });
  assert.deepEqual(applied.details.changes, [{ action: "update", path: "old.txt" }, { action: "add", path: "nested/new.txt" }]);
  assert.equal(await fs.readFile(path.join(f.cwd, "old.txt"), "utf8"), "a newer line\r\n");
  assert.equal(await fs.readFile(path.join(f.cwd, "nested", "new.txt"), "utf8"), "added\n");
  await assert.rejects(tool.execute("validate-first", { patch: document("*** Add File: prior.txt", "+must stay absent", "*** Update File: old.txt", "@@", "-wrong old line", "+no") }), /Patch context not found/);
  await assert.rejects(fs.stat(path.join(f.cwd, "prior.txt")), { code: "ENOENT" });
  await assert.rejects(tool.execute("invalid-relative-path", { patch: document("*** Add File: ../outside.txt", "+must stay absent") }), /Unsafe workspace path/);
  await assert.rejects(fs.stat(path.join(f.root, "outside.txt")), { code: "ENOENT" });
  assert.equal(session.sessionManager.getEntries().filter((entry) => entry.type === "message").length, 1);
});

test("bundled-path real Pi CLI recovers a killed workspace patch during session startup", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  const files = Array.from({ length: 130 }, (_, index) => `entry-${index}.txt`);
  await Promise.all(files.map((name) => fs.writeFile(path.join(f.cwd, name), "original\n")));
  const patch = document(...files.flatMap((name) => [`*** Update File: ${name}`, "@@", "-original", "+interrupted"]));
  const workerCode = "let text = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => text += chunk); process.stdin.on('end', () => require(process.argv[1]).applyPatch(JSON.parse(text)).catch(error => { console.error(error); process.exitCode = 1; }));";
  const worker = spawn(process.execPath, ["-e", workerCode, service], { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
  const exited = once(worker, "exit");
  let diagnostic = "";
  worker.stderr.on("data", (chunk) => { diagnostic += chunk; });
  worker.stdin.end(JSON.stringify({ cwd: f.cwd, stateDir: f.stateDir, patch }));
  try {
    const start = Date.now();
    while (await fs.readFile(path.join(f.cwd, files[0]), "utf8") !== "interrupted\n") {
      if (worker.exitCode !== null) throw new Error(diagnostic || "Patch fixture ended before mutation");
      assert.ok(Date.now() - start < 20_000);
      await delay(5);
    }
    assert.equal(worker.kill("SIGKILL"), true);
  } finally {
    if (!worker.killed && worker.exitCode === null) worker.kill("SIGKILL");
    await exited;
  }
  assert.equal(await fs.readFile(path.join(f.cwd, files[0]), "utf8"), "interrupted\n");
  assert.equal(await fs.readFile(path.join(f.cwd, files.at(-1)), "utf8"), "original\n");

  const unpacked = path.join(f.root, "app.asar.unpacked");
  const packedExtension = path.join(unpacked, "resources", "pi-extensions", "workbench-tools.ts");
  const packedHost = path.join(unpacked, "electron", "workbench", "patch-host.cjs");
  await Promise.all([fs.mkdir(path.dirname(packedExtension), { recursive: true }), fs.mkdir(path.dirname(packedHost), { recursive: true })]);
  await Promise.all([
    fs.copyFile(extension, packedExtension),
    fs.copyFile(path.join(rootDirectory, "electron", "workbench", "patch-host.cjs"), packedHost),
    fs.cp(path.join(rootDirectory, "electron", "workspace"), path.join(unpacked, "electron", "workspace"), { recursive: true }),
  ]);
  const hidden = await f.rpc(packedExtension, ["read"]);
  assert.deepEqual(hidden.toolNames, ["read"]);
  assert.equal(await fs.readFile(path.join(f.cwd, files[0]), "utf8"), "interrupted\n");
  await hidden.client.stop();

  const allowed = await f.rpc(packedExtension);
  assert.deepEqual(allowed.toolNames, ["read", "apply_patch"]);
  for (const name of files) assert.equal(await fs.readFile(path.join(f.cwd, name), "utf8"), "original\n");
});
