import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import storeModule from "../electron/workbench/store.cjs";
import worktreeModule from "../electron/workspace/worktree-service.cjs";
import permissions from "../electron/workbench/permissions.cjs";
import searchTools from "../electron/workspace/search-tools.cjs";

const exec = promisify(execFile);
const { WorkbenchStore } = storeModule;
const { createWorktreeService } = worktreeModule;
const { POWERSHELL_TOOL, POLICY_COMMAND, hasNativePermissionPolicy } = permissions;
const rootDirectory = fileURLToPath(new URL("..", import.meta.url));
const bundledResources = process.env.BEICHEN_PERMISSION_PACKED_RESOURCES;
const runtimeRoot = bundledResources ? path.join(bundledResources, "app.asar.unpacked") : rootDirectory;
const piBundle = path.join(runtimeRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle");
const sdk = pathToFileURL(path.join(piBundle, "index.js")).href;
const nativeNode = bundledResources ? path.join(bundledResources, "runtime", "node.exe") : process.execPath;
const extension = path.join(runtimeRoot, "resources", "pi-extensions", "workbench-permissions.ts");
const windows = process.env.SystemRoot || "C:\\Windows";
const winShell = path.join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const windowsOnly = process.platform === "win32" && process.arch === "x64";
const tools = ["read", "write", "edit", POWERSHELL_TOOL, "grep", "find", "ls"];

async function fixture(t) {
  const scratch = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-permissions-fixture-"));
  const source = path.join(scratch, "source repo");
  const agentDir = path.join(scratch, "isolated-agent");
  const stateDir = path.join(scratch, "app-data", "workspace");
  const database = path.join(scratch, "app-data", "state.sqlite");
  const clients = [];
  t.after(async () => {
    for (const client of clients) await client.close();
    assert.equal(path.dirname(await fs.realpath(scratch)), await fs.realpath(os.tmpdir()));
    await fs.rm(scratch, { recursive: true, force: true });
  });
  await Promise.all([fs.mkdir(path.join(source, "module"), { recursive: true }), fs.mkdir(agentDir)]);
  const git = (...args) => exec("git", ["-C", source, ...args], {
    windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL" },
  });
  await git("init", "-b", "main");
  await git("config", "user.name", "Workbench Fixture");
  await git("config", "user.email", "fixture@example.invalid");
  await git("config", "commit.gpgsign", "false");
  await git("config", "core.autocrlf", "false");
  await fs.writeFile(path.join(source, "module", "code.txt"), "original text\n");
  await git("add", "module/code.txt");
  await git("commit", "-m", "baseline fixture");
  const worktrees = createWorktreeService({ stateDir });
  const branch = await worktrees.create({ cwd: source, title: "Permissions fixture" });
  const cwd = path.join(branch.cwd, "module");
  let helperPath = path.join(scratch, "beichen-windows-sandbox.exe");
  if (bundledResources) {
    helperPath = path.join(bundledResources, "native", "beichen-windows-sandbox.exe");
  } else if (windowsOnly) {
    await exec(winShell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      path.join(rootDirectory, "tools", "build-windows-sandbox.ps1"), "-OutputPath", helperPath], { windowsHide: true });
  }
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
    fixture: { api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1", apiKey: "fixture", models: [{ id: "test-model", contextWindow: 16384, maxTokens: 2048 }] },
  } }));
  await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "test-model" }));
  function saveSession(bound) {
    const original = SessionManager.create(bound ? cwd : source, path.join(agentDir, "sessions"));
    original.appendMessage({ role: "user", content: [{ type: "text", text: "Saved test history" }], timestamp: 1 });
    original.appendMessage({
      role: "assistant", api: "openai-completions", provider: "fixture", model: "test-model",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop", content: [{ type: "text", text: "Saved reply" }], timestamp: 2,
    });
    return { cwd: bound ? cwd : source, file: original.getSessionFile(), id: original.getSessionId() };
  }
  const bound = saveSession(true);
  const unbound = saveSession(false);
  const store = new WorkbenchStore(database);
  store.addFork(bound.id, { parentSessionId: unbound.id, forkEntryId: "audit-fixture", workspaceId: branch.workspaceId });
  store.close();
  const testDriver = path.join(scratch, "permissions-driver.mjs");
  await fs.writeFile(testDriver, [
    'const sdk = await import(process.env.BEICHEN_FIXTURE_SDK);',
    'const { cwd, agentDir, sessionFile, extension } = JSON.parse(process.env.BEICHEN_FIXTURE_DATA);',
    `const tools = ${JSON.stringify(tools)};`,
    'const runtime = await sdk.createAgentSessionRuntime(async ({ cwd, sessionManager, sessionStartEvent }) => {',
    '  const settingsManager = sdk.SettingsManager.create(cwd, agentDir);',
    '  const modelRuntime = await sdk.ModelRuntime.create({ agentDir, allowModelNetwork: false });',
    '  const services = await sdk.createAgentSessionServices({',
    '    cwd, agentDir, settingsManager, modelRuntime, resourceLoaderOptions: {',
    '      additionalExtensionPaths: [extension], noExtensions: true, noContextFiles: true, noSkills: true',
    '    }',
    '  });',
    '  return { ...(await sdk.createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, tools })),',
    '    services, diagnostics: services.diagnostics };',
    '}, { cwd, agentDir, sessionManager: sdk.SessionManager.open(sessionFile) });',
    'process.on("message", async ({ id, type, name, input, direct }) => {',
    '  const session = runtime.session;',
    '  try {',
    '    if (type === "tools") return process.send({ id, tools: session.getActiveToolNames() });',
    '    if (!direct) {',
    '      const decision = await session.extensionRunner.emitToolCall({ type: "tool_call", toolName: name, toolCallId: id, input });',
    '      if (decision?.block) return process.send({ id, decision });',
    '    }',
    '    const tool = session.agent.state.tools.find((candidate) => candidate.name === name);',
    '    if (!tool) throw new Error("Requested tool is inactive");',
    '    const result = await tool.execute(id, input);',
    '    process.send({ id, result });',
    '  } catch (failure) { process.send({ id, error: failure.message }); }',
    '});',
    'await sdk.runRpcMode(runtime);',
  ].join("\n"));

  async function start(mode, session = bound, { cli = false, loadPolicy = true } = {}) {
    const args = cli ? [
      path.join(piBundle, "cli.js"), "--mode", "rpc", "--offline", "--no-approve", "--session", session.file,
      "--no-extensions", "--no-skills", "--no-context-files", "--tools", tools.join(","),
      ...(loadPolicy ? ["--extension", extension] : []),
    ] : [testDriver];
    const child = spawn(nativeNode, args, {
      cwd: session.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"],
      env: {
        ...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agentDir,
        BEICHEN_FIXTURE_SDK: sdk, BEICHEN_FIXTURE_DATA: JSON.stringify({ cwd: session.cwd, agentDir, sessionFile: session.file, extension }),
        BEICHEN_WORKBENCH_WORKSPACE_STATE: stateDir, BEICHEN_WORKBENCH_SESSION_DATABASE: database,
        BEICHEN_WORKBENCH_SANDBOX_HELPER: helperPath, BEICHEN_WORKBENCH_PERMISSION_MODE: mode,
      },
    });
    const exited = once(child, "exit");
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.stdin.on("error", () => {});
    const read = createInterface({ input: child.stdout });
    const events = [];
    const ui = [];
    const requests = new Map();
    read.on("line", (line) => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      events.push(event);
      if (event.type === "extension_ui_request") ui.push(event);
    });
    child.on("message", (message) => requests.get(message.id)?.(message));
    const api = {
      ui,
      send(payload) { child.stdin.write(JSON.stringify(payload) + "\n"); },
      call(payload) { return new Promise((resolve) => {
        requests.set(payload.id, (value) => { requests.delete(payload.id); resolve(value); });
        child.send(payload);
      }); },
      async waitFor(condition, label) {
        const ready = Date.now();
        while (!condition()) {
          if (child.exitCode !== null) throw new Error(stderr || "Pi fixture exited");
          assert.ok(Date.now() - ready < 14_000, "Waiting for " + label);
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
      },
      async command(type) {
        const id = `fixture-${type}`;
        api.send({ type, id });
        await api.waitFor(() => events.some((event) => event.id === id), type);
        const response = events.find((event) => event.id === id);
        assert.equal(response.success, true, response.error);
        return response.data;
      },
      async close() {
        if (child.exitCode === null) child.stdin.end();
        await exited;
        read.close();
      },
    };
    clients.push(api);
    api.send({ type: "get_state", id: "initial-state" });
    await api.waitFor(() => events.some((event) => event.id === "initial-state" && event.success), "Pi RPC ready");
    const state = events.find((event) => event.id === "initial-state").data;
    assert.equal(state.isStreaming, false);
    assert.equal(state.sessionId, session.id);
    return api;
  }

  return { scratch, source, cwd, branch, bound, unbound, start };
}

test("permission modes consistently gate scoped file actions and isolated shell decisions", () => {
  assert.equal(permissions.permissionFor("manual", "read"), "confirm");
  assert.equal(permissions.permissionFor("accept-edits", "write"), "allow");
  assert.equal(permissions.permissionFor("accept-edits", POWERSHELL_TOOL), "confirm");
  assert.equal(permissions.permissionFor("plan", "apply_patch"), "deny");
  assert.equal(permissions.permissionFor("plan", POWERSHELL_TOOL), "allow");
  assert.equal(permissions.permissionFor("plan", POWERSHELL_TOOL, { command: "Get-ChildItem" }), "allow");
  assert.equal(permissions.permissionFor("plan", POWERSHELL_TOOL, { command: "Remove-Item old.txt" }), "deny");
  assert.equal(permissions.permissionFor("plan", POWERSHELL_TOOL, { command: "Get-ChildItem; Remove-Item old.txt" }), "deny");
  assert.equal(permissions.permissionFor("plan", "publish_artifact"), "allow");
  for (const mode of ["manual", "accept-edits", "plan", "auto", "bypass"]) {
    assert.equal(permissions.permissionFor(mode, "AskUserQuestion"), "allow");
    assert.equal(permissions.permissionFor(mode, "TodoWrite"), "allow");
  }
  assert.equal(permissions.permissionFor("manual", "read_artifact"), "confirm");
  assert.equal(permissions.permissionFor("auto", POWERSHELL_TOOL, { command: "Get-ChildItem" }), "allow");
  assert.equal(permissions.permissionFor("auto", POWERSHELL_TOOL, { command: "Get-ChildItem; Remove-Item old.txt" }), "confirm");
  assert.equal(permissions.permissionFor("bypass", POWERSHELL_TOOL, { command: "Write-Output okay" }), "allow");
  assert.equal(permissions.permissionFor("bypass", "powershell"), "deny");
  assert.equal(permissions.permissionFor("bypass", "bash"), "deny");
  assert.equal(permissions.permissionFor("plan", "web_fetch"), "deny");
  assert.equal(permissions.permissionFor("manual", "web_search"), "confirm");
  assert.equal(permissions.permissionFor("accept-edits", "web_fetch"), "confirm");
  assert.equal(permissions.permissionFor("auto", "web_search"), "allow");
});

test("the actual offline Pi CLI proves the bundled policy source and rejects missing or substituted markers", {
  skip: !windowsOnly, timeout: 30_000,
}, async (t) => {
  const f = await fixture(t);
  const cli = await f.start("manual", f.bound, { cli: true });
  const { commands } = await cli.command("get_commands");
  assert.ok(hasNativePermissionPolicy(commands, extension), JSON.stringify(commands));
  assert.equal(hasNativePermissionPolicy(commands, path.join(f.scratch, "other-policy.ts")), false);
  assert.equal(hasNativePermissionPolicy([{ name: POLICY_COMMAND, source: "skill" }], extension), false);
  const missing = await f.start("manual", f.unbound, { cli: true, loadPolicy: false });
  assert.equal(hasNativePermissionPolicy((await missing.command("get_commands")).commands, extension), false);
});

test("real Pi RPC one-time approval runs the packaged-capable native PowerShell tool in the selected Worktree", {
  skip: !windowsOnly, timeout: 40_000,
}, async (t) => {
  const f = await fixture(t);
  const client = await f.start("manual");
  const { tools } = await client.call({ id: "active-tools", type: "tools" });
  assert.ok(tools.includes(POWERSHELL_TOOL));
  assert.ok(!tools.includes("powershell"));
  const command = "Set-Content -LiteralPath 'accepted.txt' -Value 'kernel sandbox'; Get-Location";
  const denied = client.call({ id: "denied", type: "tool", name: POWERSHELL_TOOL, input: { command } });
  await client.waitFor(() => client.ui.some(({ method }) => method === "confirm"), "first RPC approval");
  const first = client.ui.find(({ method }) => method === "confirm");
  assert.match(first.message, /Set-Content/);
  client.send({ type: "extension_ui_response", id: first.id, confirmed: false });
  assert.equal((await denied).decision.block, true);
  await assert.rejects(fs.lstat(path.join(f.cwd, "accepted.txt")), { code: "ENOENT" });
  const accepted = client.call({ id: "accepted", type: "tool", name: POWERSHELL_TOOL, input: { command } });
  await client.waitFor(() => client.ui.filter(({ method }) => method === "confirm").length === 2, "second RPC approval");
  const second = client.ui.filter(({ method }) => method === "confirm").at(-1);
  assert.notEqual(second.id, first.id);
  assert.ok(second.message.includes(command));
  client.send({ type: "extension_ui_response", id: second.id, confirmed: true });
  const result = await accepted;
  assert.equal(result.result?.details.kernelIsolation, true, result.error);
  assert.equal(result.result.details.exitCode, 0, result.result.content[0].text);
  assert.match(await fs.readFile(path.join(f.cwd, "accepted.txt"), "utf8"), /kernel sandbox/);
  await assert.rejects(fs.lstat(path.join(f.source, "module", "accepted.txt")), { code: "ENOENT" });
  const replay = await client.call({ id: "accepted", type: "tool", name: POWERSHELL_TOOL, input: { command }, direct: true });
  assert.match(replay.error, /一次性授权/);
});

test("Plan allows verified read-only PowerShell while blocking writes and mutating shell, and unavailable Windows authority hides native shell", {
  skip: !windowsOnly, timeout: 25_000,
}, async (t) => {
  const f = await fixture(t);
  const plan = await f.start("plan");
  const { tools } = await plan.call({ id: "plan-tools", type: "tools" });
  assert.ok(tools.includes("read") && tools.includes(POWERSHELL_TOOL));
  assert.ok(!tools.includes("write") && !tools.includes("edit"));
  const result = await plan.call({ id: "blocked-write", type: "tool", name: "write", input: { path: "bad.txt", content: "bad" } });
  assert.equal(result.decision.block, true);
  assert.equal(result.decision.reason, permissions.PLAN_BLOCK);
  const blockedShell = await plan.call({ id: "blocked-shell", type: "tool", name: POWERSHELL_TOOL, input: { command: "Remove-Item -LiteralPath bad.txt" } });
  assert.equal(blockedShell.decision.block, true);
  assert.equal(blockedShell.decision.reason, permissions.PLAN_BLOCK);
  await assert.rejects(fs.lstat(path.join(f.cwd, "bad.txt")), { code: "ENOENT" });
  const unattached = await f.start("auto", f.unbound);
  const active = await unattached.call({ id: "unbound-tools", type: "tools" });
  assert.ok(!active.tools.includes(POWERSHELL_TOOL));
  const shell = await unattached.call({ id: "unbound-shell", type: "tool", name: POWERSHELL_TOOL, input: { command: "Get-Location" } });
  assert.match(shell.decision.reason, /绑定受控 Git 工作树/);
});

test("actual recursive grep and find do not traverse a physical outside-target junction", {
  skip: !windowsOnly, timeout: 30_000,
}, async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.scratch, "outside-canary");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "outside-private.txt"), "INDEPENDENT_OUTSIDE_TOKEN");
  await fs.writeFile(path.join(f.cwd, "inside.txt"), "INSIDE_TOKEN");
  await fs.symlink(outside, path.join(f.cwd, "outside"), "junction");
  // The workbench grep runs only the pinned ripgrep build. Without it the tool
  // reports an error, so state the missing precondition instead of failing on
  // an empty search result.
  const rg = searchTools.resolveSearchToolSync("rg");
  if (!rg) {
    const spec = searchTools.searchToolSpec("rg");
    assert.fail(`Precondition failed: no verified ${spec.name} ${spec.version} (SHA-256 ${spec.sha256}) in resources/search-tools, ` +
      'PI_CODING_AGENT_DIR/bin or PATH. Run "npm run prepare:search-tools", then rerun this test.');
  }
  const client = await f.start("plan");
  const inside = await client.call({ id: "grep-inside", type: "tool", name: "grep", input: { pattern: "INSIDE_TOKEN", path: "." } });
  assert.ok(inside.result, `The workbench grep tool failed: ${inside.error ?? JSON.stringify(inside.decision)}`);
  assert.match(inside.result.content[0].text, /inside\.txt/);
  assert.equal(inside.result.details.engine, "ripgrep");
  const grep = await client.call({ id: "grep-outside", type: "tool", name: "grep", input: { pattern: "INDEPENDENT_OUTSIDE_TOKEN", path: "." } });
  assert.ok(grep.result, grep.error);
  assert.doesNotMatch(grep.result.content[0].text, /outside-private|INDEPENDENT_OUTSIDE_TOKEN/);
  const find = await client.call({ id: "find-outside", type: "tool", name: "find", input: { pattern: "outside-private.txt", path: "." } });
  assert.ok(find.result, find.error);
  assert.doesNotMatch(find.result.content[0].text, /outside-private/);
  const read = await client.call({ id: "read-outside", type: "tool", name: "read", input: { path: "outside/outside-private.txt" } });
  assert.equal(read.decision.block, true);
});

test("the actual permission gate lets AskUserQuestion and TodoWrite through in every mode", {
  skip: !windowsOnly, timeout: 60_000,
}, async (t) => {
  const f = await fixture(t);
  for (const mode of ["manual", "accept-edits", "plan", "auto", "bypass"]) {
    const client = await f.start(mode);
    for (const name of ["AskUserQuestion", "TodoWrite"]) {
      const outcome = await client.call({ id: `${mode}-${name}`, type: "tool", name, input: {} });
      // The gate allowed the call; this fixture registers no operator tools, so execution then finds none.
      assert.equal(outcome.decision?.block, undefined, `${mode} blocked ${name}: ${outcome.decision?.reason}`);
      assert.equal(outcome.error, "Requested tool is inactive");
    }
  }
});
