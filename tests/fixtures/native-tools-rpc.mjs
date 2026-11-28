// A real Pi RPC process with the workbench permission and tool extensions,
// bound to an app-managed Git Worktree in an isolated temporary profile.
//
// Tool calls go through Pi's extension runner exactly like model tool calls:
// the tool_call handlers (permission policy, checkpoints) run first, then the
// registered tool executes. Approval prompts arrive as RPC
// extension_ui_request events and are answered with extension_ui_response.
// No model request is ever made: the configured provider points at a closed
// loopback port and the driver never sends a prompt.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import storeModule from "../../electron/workbench/store.cjs";
import worktreeModule from "../../electron/workspace/worktree-service.cjs";
import permissions from "../../electron/workbench/permissions.cjs";
import searchTools from "../../electron/workspace/search-tools.cjs";

export const exec = promisify(execFile);
export const { POWERSHELL_TOOL } = permissions;
export const windowsOnly = process.platform === "win32" && process.arch === "x64";
export const sha = (data) => createHash("sha256").update(data).digest("hex");
const rootDirectory = fileURLToPath(new URL("../..", import.meta.url));
const bundledResources = process.env.BEICHEN_PERMISSION_PACKED_RESOURCES;
const runtimeRoot = bundledResources ? path.join(bundledResources, "app.asar.unpacked") : rootDirectory;
const piBundle = path.join(runtimeRoot, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle");
const sdk = pathToFileURL(path.join(piBundle, "index.js")).href;
const nativeNode = bundledResources ? path.join(bundledResources, "runtime", "node.exe") : process.execPath;
export const extensions = {
  permissions: path.join(runtimeRoot, "resources", "pi-extensions", "workbench-permissions.ts"),
  tools: path.join(runtimeRoot, "resources", "pi-extensions", "workbench-tools.ts"),
};
const systemRoot = process.env.SystemRoot || "C:\\Windows";
const winShell = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
export const TOOLS = ["read", "write", "edit", POWERSHELL_TOOL, "grep", "find", "ls", "apply_patch", "multi_edit"];
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_OPTIONAL_LOCKS: "0" };

export function requirePinnedRipgrep() {
  const found = searchTools.resolveSearchToolSync("rg");
  if (!found) {
    const spec = searchTools.searchToolSpec("rg");
    assert.fail(`Precondition failed: no verified ${spec.name} ${spec.version} (SHA-256 ${spec.sha256}) in resources/search-tools, ` +
      'PI_CODING_AGENT_DIR/bin or PATH. Run "npm run prepare:search-tools", then rerun the tests.');
  }
  return found;
}

// Every regular file below a directory (Git metadata excluded) with its hash.
export async function tree(directory, { skip = [".git"] } = {}) {
  const result = {};
  async function walk(current, prefix) {
    let entries;
    try { entries = await fs.readdir(current, { withFileTypes: true }); } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!prefix && skip.includes(entry.name)) continue;
      const absolute = path.join(current, entry.name);
      const info = await fs.lstat(absolute);
      if (info.isSymbolicLink()) result[relative] = "link";
      else if (info.isDirectory()) { result[`${relative}/`] = "dir"; await walk(absolute, relative); }
      else result[relative] = sha(await fs.readFile(absolute));
    }
  }
  await walk(directory, "");
  return result;
}

// `modelBaseUrl` points the fixture provider at a loopback model (tests/fixtures/scripted-openai.cjs) so a
// test can run whole Agent turns with `prompt`; without it no model request can ever leave the process.
export async function nativeToolsFixture(t, { files = {}, prefix = "beichen-native-tools-", modelBaseUrl = "http://127.0.0.1:9/v1" } = {}) {
  const base = await fs.realpath(os.tmpdir());
  const scratch = await fs.mkdtemp(path.join(base, prefix));
  const source = path.join(scratch, "source repo");
  const agentDir = path.join(scratch, "isolated-agent");
  const stateDir = path.join(scratch, "app-data", "workspace");
  const database = path.join(scratch, "app-data", "state.sqlite");
  const outside = path.join(scratch, "outside-canary");
  const clients = [];
  t.after(async () => {
    for (const client of clients) await client.close();
    const real = await fs.realpath(scratch);
    assert.equal(path.dirname(real).toLowerCase(), base.toLowerCase());
    assert.ok(path.basename(real).startsWith(prefix));
    await fs.rm(real, { recursive: true, force: true, maxRetries: 4 });
  });
  await Promise.all([fs.mkdir(source, { recursive: true }), fs.mkdir(agentDir), fs.mkdir(outside)]);
  await fs.writeFile(path.join(outside, "outside-private.txt"), "OUTSIDE_CANARY_TOKEN original\n");
  await fs.writeFile(path.join(outside, "config.json"), "{\"untouched\":true}\n");
  const sourceGit = (...args) => exec("git", ["-C", source, ...args], { windowsHide: true, env: gitEnv, maxBuffer: 16 << 20 });
  await sourceGit("init", "-q", "-b", "main");
  for (const [key, value] of [["user.name", "Native Tools Fixture"], ["user.email", "fixture@example.invalid"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) {
    await sourceGit("config", key, value);
  }
  const baseline = { "README.md": "# Fixture\n", ...files };
  for (const [name, data] of Object.entries(baseline)) {
    await fs.mkdir(path.dirname(path.join(source, name)), { recursive: true });
    await fs.writeFile(path.join(source, name), data);
  }
  await sourceGit("add", "-A");
  await sourceGit("commit", "-q", "-m", "baseline fixture");
  const worktrees = worktreeModule.createWorktreeService({ stateDir });
  const branch = await worktrees.create({ cwd: source, title: "Native tools fixture" });
  const cwd = branch.cwd;
  const git = (...args) => exec("git", ["-C", cwd, ...args], { windowsHide: true, env: gitEnv, maxBuffer: 16 << 20 });
  let helperPath = path.join(scratch, "beichen-windows-sandbox.exe");
  if (bundledResources) helperPath = path.join(bundledResources, "native", "beichen-windows-sandbox.exe");
  else if (windowsOnly) {
    await exec(winShell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      path.join(rootDirectory, "tools", "build-windows-sandbox.ps1"), "-OutputPath", helperPath], { windowsHide: true });
  }
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
    fixture: { api: "openai-completions", baseUrl: modelBaseUrl, apiKey: "fixture-never-sent",
      models: [{ id: "test-model", contextWindow: 16384, maxTokens: 2048 }] },
  } }));
  await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "test-model" }));
  const saved = SessionManager.create(cwd, path.join(agentDir, "sessions"));
  saved.appendMessage({ role: "user", content: [{ type: "text", text: "Native tools fixture" }], timestamp: 1 });
  // Pi writes the session file once it holds an assistant reply.
  saved.appendMessage({
    role: "assistant", api: "openai-completions", provider: "fixture", model: "test-model",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop", content: [{ type: "text", text: "Ready" }], timestamp: 2,
  });
  const session = { cwd, file: saved.getSessionFile(), id: saved.getSessionId() };
  const store = new storeModule.WorkbenchStore(database);
  store.addManagedSession(session.id, { workspaceId: branch.workspaceId, title: "Native tools fixture" });
  store.close();

  const driver = path.join(scratch, "native-tools-driver.mjs");
  await fs.writeFile(driver, [
    "const sdk = await import(process.env.BEICHEN_FIXTURE_SDK);",
    "const { cwd, agentDir, sessionFile, extensionPaths, tools } = JSON.parse(process.env.BEICHEN_FIXTURE_DATA);",
    "const runtime = await sdk.createAgentSessionRuntime(async ({ cwd, sessionManager, sessionStartEvent }) => {",
    "  const settingsManager = sdk.SettingsManager.create(cwd, agentDir);",
    "  const modelRuntime = await sdk.ModelRuntime.create({ agentDir, allowModelNetwork: false });",
    "  const services = await sdk.createAgentSessionServices({ cwd, agentDir, settingsManager, modelRuntime, resourceLoaderOptions: {",
    "    additionalExtensionPaths: extensionPaths, noExtensions: true, noContextFiles: true, noSkills: true } });",
    "  return { ...(await sdk.createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, tools })),",
    "    services, diagnostics: services.diagnostics };",
    "}, { cwd, agentDir, sessionManager: sdk.SessionManager.open(sessionFile) });",
    "process.on('message', async ({ id, type, name, input }) => {",
    "  const session = runtime.session;",
    "  try {",
    "    if (type === 'tools') return process.send({ id, tools: session.getActiveToolNames() });",
    "    const decision = await session.extensionRunner.emitToolCall({ type: 'tool_call', toolName: name, toolCallId: id, input });",
    "    if (decision?.block) return process.send({ id, decision });",
    "    const tool = session.agent.state.tools.find((candidate) => candidate.name === name);",
    "    if (!tool) throw new Error('Requested tool is inactive');",
    "    process.send({ id, result: await tool.execute(id, input) });",
    "  } catch (failure) { process.send({ id, error: failure.message }); }",
    "});",
    "await sdk.runRpcMode(runtime);",
  ].join("\n"));

  let calls = 0;
  // `env` adds launch variables, for example the desktop's permission mode channel.
  async function start(mode, { tools = TOOLS, env: extraEnv = {} } = {}) {
    const env = searchTools.searchToolsEnvironment({
      ...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agentDir,
      BEICHEN_FIXTURE_SDK: sdk, BEICHEN_FIXTURE_DATA: JSON.stringify({ cwd, agentDir, sessionFile: session.file,
        extensionPaths: [extensions.permissions, extensions.tools], tools }),
      BEICHEN_WORKBENCH_WORKSPACE_STATE: stateDir, BEICHEN_WORKBENCH_SESSION_DATABASE: database,
      BEICHEN_WORKBENCH_SANDBOX_HELPER: helperPath, BEICHEN_WORKBENCH_PERMISSION_MODE: mode, ...extraEnv,
    }, { exclude: [cwd] });
    const child = spawn(nativeNode, [driver], { cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"], env });
    const exited = once(child, "exit");
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.stdin.on("error", () => {});
    const read = createInterface({ input: child.stdout });
    const events = [];
    const ui = [];
    const answered = new Set();
    const requests = new Map();
    read.on("line", (line) => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      events.push(event);
      if (event.type === "extension_ui_request") ui.push(event);
    });
    child.on("message", (message) => requests.get(message.id)?.(message));
    const confirms = () => ui.filter(({ method }) => method === "confirm");
    const api = {
      mode, ui, confirms, stderr: () => stderr, pid: child.pid,
      send(payload) { child.stdin.write(JSON.stringify(payload) + "\n"); },
      async waitFor(condition, label, timeout = 14_000) {
        const ready = Date.now();
        while (!condition()) {
          if (child.exitCode !== null) throw new Error(stderr || "Pi fixture exited");
          assert.ok(Date.now() - ready < timeout, "Waiting for " + label);
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      },
      // Runs one tool call. `answer` (true/false) answers the approval prompt
      // the call raises; leaving it undefined asserts that no prompt appears.
      async tool(name, input, { answer, beforeAnswer } = {}) {
        const id = `native-${++calls}`;
        const before = confirms().length;
        const reply = new Promise((resolve) => {
          requests.set(id, (value) => { requests.delete(id); resolve(value); });
          child.send({ id, type: "tool", name, input });
        });
        let prompt;
        if (answer !== undefined) {
          await api.waitFor(() => confirms().length > before, `approval for ${name}`);
          prompt = confirms()[before];
          // Lets a test act while the approval card is open, e.g. change the file it shows.
          await beforeAnswer?.(prompt);
          answered.add(prompt.id);
          api.send({ type: "extension_ui_response", id: prompt.id, confirmed: answer });
        }
        const value = await reply;
        if (answer === undefined) assert.equal(confirms().length, before, `${mode} ${name} must not ask for approval`);
        return { ...value, prompt };
      },
      events,
      // One whole Agent turn through Pi's own loop: model request, tool_call handlers, tool execution, next request.
      async prompt(message, { timeout = 60_000 } = {}) {
        const id = `prompt-${++calls}`;
        const ended = events.filter((event) => event.type === "agent_end").length;
        api.send({ type: "prompt", id, message });
        await api.waitFor(() => events.some((event) => event.id === id && event.type === "response"), "prompt accepted", timeout);
        const accepted = events.find((event) => event.id === id && event.type === "response");
        if (!accepted.success) throw new Error(accepted.error || "prompt refused");
        await api.waitFor(() => events.filter((event) => event.type === "agent_end").length > ended, "agent_end", timeout);
        return events.filter((event) => event.type === "agent_end").at(-1);
      },
      async activeTools() {
        const id = `tools-${++calls}`;
        return new Promise((resolve) => {
          requests.set(id, (value) => { requests.delete(id); resolve(value.tools); });
          child.send({ id, type: "tools" });
        });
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
    assert.equal(state.sessionId, session.id);
    return api;
  }

  // Disk and Git state of the Worktree plus the outside canaries.
  async function snapshot() {
    const [status, head, indexPath] = await Promise.all([
      git("status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored"),
      git("rev-parse", "HEAD"),
      git("rev-parse", "--path-format=absolute", "--git-path", "index"),
    ]);
    const index = await fs.readFile(indexPath.stdout.trim()).then(sha, () => "missing");
    return { files: await tree(cwd), status: status.stdout, head: head.stdout.trim(), index, outside: await tree(outside),
      source: await tree(source) };
  }

  return { scratch, source, cwd, outside, stateDir, agentDir, database, helperPath, session, branch, git, start, snapshot,
    file: (relative) => path.join(cwd, relative) };
}
