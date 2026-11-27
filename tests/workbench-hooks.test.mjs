import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createHookRuntime } from "../electron/workbench-rules/hook-runtime.cjs";
import { createRuleSessionStore } from "../electron/workbench-rules/rule-session.cjs";
import { createRulesService } from "../electron/workbench-rules/rules-service.cjs";
import { registerRulesIpc } from "../electron/workbench-rules/rules-ipc.cjs";
import { WorkbenchStore } from "../electron/workbench/store.cjs";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";

const exec = promisify(execFile);
const windows = process.platform === "win32" && process.arch === "x64";
const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const build = fileURLToPath(new URL("../tools/build-windows-sandbox.ps1", import.meta.url));
const extension = fileURLToPath(new URL("../resources/pi-extensions/workbench-rules.ts", import.meta.url));

async function createRepository(cwd) {
  await fs.mkdir(path.join(cwd, "module"), { recursive: true });
  const git = (...args) => exec("git", ["-C", cwd, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: windows ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0" } });
  await git("init", "-b", "main");
  await fs.writeFile(path.join(cwd, "AGENTS.md"), "Shared active scope instructions canary.\n");
  await fs.writeFile(path.join(cwd, "GUARDRAILS.md"), "Scoped guardrails canary.\n");
  await fs.writeFile(path.join(cwd, "module", "file.ts"), "export {}\n");
  await fs.mkdir(path.join(cwd, ".claude", "rules"), { recursive: true });
  await fs.writeFile(path.join(cwd, ".claude", "rules", "typescript.md"), "---\npaths: 'module/*.ts'\n---\nTyped rule canary.\n");
  await fs.writeFile(path.join(cwd, ".claude", "settings.json"), JSON.stringify({ hooks: { Stop: [{ command: "DESKTOP_VENDOR_SCRIPT_CANARY" }] } }));
  await git("add", ".");
  await git("-c", "user.name=Hooks Fixture", "-c", "user.email=hooks@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "disposable");
  return git;
}

async function fixture(t, withHelper) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-native-workbench-hooks-"));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  });
  const original = path.join(root, "repo");
  await createRepository(original);
  const options = { stateDir: path.join(root, "app", "rules"), workspaceStateDir: path.join(root, "app", "workspace"),
    sessionDatabase: path.join(root, "app", "state.sqlite"), helperPath: path.join(root, "beichen-windows-sandbox.exe") };
  const worktree = await createWorktreeService({ stateDir: options.workspaceStateDir }).create({ cwd: original, title: "Hooks fixture" });
  const cwd = path.join(worktree.cwd, "module");
  const piSession = SessionManager.inMemory(cwd);
  const selected = { cwd, sessionId: piSession.getSessionId() };
  const store = new WorkbenchStore(options.sessionDatabase);
  try { store.addManagedSession(selected.sessionId, { workspaceId: worktree.workspaceId, title: "Hooks" }); }
  finally { store.close(); }
  if (withHelper) await exec(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", build, "-OutputPath", options.helperPath],
    { windowsHide: true });
  return { root, original, options, piSession, selected, worktree, hooks: createHookRuntime(options), ruleSessions: createRuleSessionStore(options.stateDir) };
}

async function bootOfflinePi(t, { root, selected, options, piSession }) {
  const profile = path.join(root, "pi-fixture");
  await fs.mkdir(profile);
  await fs.writeFile(path.join(profile, "AGENTS.md"), "Unchanged Pi native profile rules canary.\n");
  const env = {
    BEICHEN_WORKBENCH_RULES_STATE: options.stateDir, BEICHEN_WORKBENCH_WORKSPACE_STATE: options.workspaceStateDir,
    BEICHEN_WORKBENCH_SESSION_DATABASE: options.sessionDatabase, BEICHEN_WORKBENCH_SANDBOX_HELPER: options.helperPath,
    BEICHEN_WORKBENCH_PERMISSION_MODE: "auto", BEICHEN_CONTEXT_POLICY: "on", BEICHEN_CONTEXT_TARGET_TOKENS: "4096",
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const settingsManager = SettingsManager.inMemory();
  const resources = new DefaultResourceLoader({ cwd: selected.cwd, agentDir: profile, settingsManager, noExtensions: true,
    additionalExtensionPaths: [extension], noSkills: true, noPromptTemplates: true });
  await resources.reload();
  const model = {
    id: "workbench-offline-fixture", name: "Offline fixture", api: "openai-responses", provider: "openai",
    baseUrl: "http://127.0.0.1:9", reasoning: false, input: ["text"], contextWindow: 8_192, maxTokens: 1_024,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const { session } = await createAgentSession({ cwd: selected.cwd, agentDir: profile, resourceLoader: resources,
    sessionManager: piSession, settingsManager, model, noTools: "all" });
  const errors = [];
  const notifications = [];
  await session.bindExtensions({ mode: "rpc", onError: (error) => errors.push(error),
    uiContext: { ...session.extensionRunner.getUIContext(), notify: (message) => notifications.push(message) } });
  return { session, runner: session.extensionRunner, nativeContext: resources.getAgentsFiles().agentsFiles, errors, notifications };
}

test("real Pi extension receipts match the exact scoped system prompt and preserve native inherited instructions", async (t) => {
  const f = await fixture(t, false);
  const { selected, options, ruleSessions } = f;
  const { session, runner, nativeContext, errors, notifications } = await bootOfflinePi(t, f);
  assert.ok(runner.getRegisteredCommands().some(({ name }) => name === "beichen-workbench-rules"));
  assert.match(session.systemPrompt, /Shared active scope instructions canary/);
  ruleSessions.setTargets(selected, ["module/file.ts"]);
  const resolved = await runner.emitBeforeAgentStart("Local extension test fixture only", undefined, session.systemPrompt,
    { cwd: selected.cwd, contextFiles: nativeContext });
  assert.ok(resolved, notifications.join("\n"));
  const applied = resolved.systemPrompt;
  const preview = await createRulesService(options).discover({ cwd: selected.cwd, targetPaths: ["module/file.ts"], maxContextBytes: 3_072 });
  const receipt = ruleSessions.current(selected).lastRun;
  assert.equal(receipt.maxContextBytes, 3_072);
  assert.equal(receipt.digest, preview.digest);
  assert.equal(receipt.nativePreservedCount, 1);
  assert.equal(receipt.nativeDeduplicationVerified, true);
  assert.ok(applied.endsWith(preview.context));
  assert.equal(applied.split("Shared active scope instructions canary").length, 2);
  assert.match(applied, /Unchanged Pi native profile rules canary/);
  assert.match(applied, /Scoped guardrails canary/);
  assert.match(applied, /Typed rule canary/);
  assert.doesNotMatch(applied, /DESKTOP_VENDOR_SCRIPT_CANARY/);
  assert.equal((await runner.emitInput("Local input event canary", undefined, "rpc")).action, "continue");
  assert.deepEqual(errors, []);
  assert.deepEqual(notifications, []);
});

test("approved lifecycle hooks really block, format, stop, revoke and audit in a managed Windows checkout", {
  skip: !windows, timeout: 35_000,
}, async (t) => {
  const f = await fixture(t, true);
  const { selected, hooks, original, options } = f;
  const { runner, errors } = await bootOfflinePi(t, f);
  const pre = await hooks.saveDraft(selected, { label: "Protect changed files", event: "PreToolUse", tool: "write",
    script: "if ($BeichenHook.path -eq 'blocked.ts') { exit 2 }" });
  async function enable(draft, enabled = true) {
    return hooks.enable(selected, { id: draft.id, expectedRevision: draft.revision, enabled });
  }
  const block = { ...selected, event: "PreToolUse", mode: "auto", tool: "write", relativePath: "blocked.ts" };
  assert.deepEqual(await hooks.dispatch(block), { decision: "allow" });
  assert.equal((await hooks.inspect(selected)).audit.length, 0);
  await enable(pre);
  assert.equal((await runner.emitToolCall({ type: "tool_call", toolName: "write", toolCallId: "fixture-pre", input: { path: "blocked.ts" } })).block, true);
  assert.deepEqual(await hooks.dispatch({ ...block, mode: "plan" }), { decision: "allow" });
  assert.deepEqual(await hooks.dispatch({ ...block, tool: "read" }), { decision: "allow" });

  const prompt = await hooks.saveDraft(selected, { label: "Format prompt", event: "UserPromptSubmit", content: true,
    script: "@{ action = 'replaceText'; text = ($BeichenHook.text + ' 安全') }" });
  const post = await hooks.saveDraft(selected, { label: "Format local read result", event: "PostToolUse", tool: "read", content: true,
    script: "@{ action = 'replaceText'; text = ('[formatted] ' + $BeichenHook.text) }" });
  const stop = await hooks.saveDraft(selected, { label: "Complete hook", event: "Stop",
    script: "Set-Content -LiteralPath '.\\finished-hook.txt' -Value $BeichenHook.outcome -Encoding UTF8" });
  for (const draft of [prompt, post, stop]) await enable(draft);
  const media = { type: "image", mimeType: "image/png", data: "Zml4dHVyZQ==" };
  const input = await runner.emitInput("Isolated fixture text", [media], "rpc");
  assert.equal(input.action, "transform");
  assert.equal(input.text, "Isolated fixture text 安全");
  assert.deepEqual(input.images, [media]);
  const detail = { path: "file.ts", fixture: true };
  const postResult = await runner.emitToolResult({ type: "tool_result", toolName: "read", toolCallId: "fixture-post",
    content: [media, { type: "text", text: "Genuine format fixture" }], details: detail, isError: false, input: { path: "file.ts" } });
  assert.deepEqual(postResult.content, [media, { type: "text", text: "[formatted] Genuine format fixture" }]);
  assert.deepEqual(postResult.details, detail);
  assert.equal(postResult.isError, false);
  const parallel = await Promise.all(["first", "second"].map((text) => runner.emitToolResult({ type: "tool_result", toolName: "read",
    toolCallId: `fixture-${text}`, content: [{ type: "text", text }], details: detail, isError: false, input: { path: "file.ts" } })));
  assert.deepEqual(parallel.map((item) => item.content[0].text), ["[formatted] first", "[formatted] second"]);
  const complete = path.join(selected.cwd, "finished-hook.txt");
  await runner.emit({ type: "agent_end", messages: [{ role: "assistant", stopReason: "aborted" }] });
  await runner.emit({ type: "agent_settled" });
  await assert.rejects(fs.stat(complete), { code: "ENOENT" });
  await runner.emit({ type: "agent_end", messages: [{ role: "assistant", stopReason: "stop" }] });
  await runner.emit({ type: "agent_settled" });
  assert.match(await fs.readFile(complete, "utf8"), /completed/);
  assert.deepEqual(errors, []);
  await assert.rejects(fs.stat(path.join(original, "module", "finished-hook.txt")), { code: "ENOENT" });

  const edit = await hooks.saveDraft(selected, { ...pre, expectedRevision: pre.revision, script: "exit 2" });
  assert.notEqual(edit.revision, pre.revision);
  assert.equal(edit.enabled, false);
  await assert.rejects(enable(pre), /revision changed/i);
  assert.deepEqual(await hooks.dispatch(block), { decision: "allow" });
  const reopened = createHookRuntime(options);
  const snapshot = await reopened.inspect(selected);
  assert.equal(snapshot.projectRoot, original);
  assert.equal(snapshot.workspaceId, f.worktree.workspaceId);
  assert.ok(snapshot.available);
  assert.ok(snapshot.audit.some((row) => row.state === "blocked" && row.hookId === pre.id));
  assert.ok(snapshot.audit.some((row) => row.state === "transformed" && row.hookId === prompt.id));
  assert.ok(snapshot.audit.some((row) => row.state === "skipped" && row.code === "plan"));
  assert.doesNotMatch(JSON.stringify(snapshot.audit), /Isolated fixture text|Genuine format fixture|finished-hook\.txt/);
  const sibling = path.join(f.root, "other repo");
  await createRepository(sibling);
  const unrelated = await reopened.inspect({ cwd: sibling, sessionId: SessionManager.inMemory(sibling).getSessionId() });
  assert.deepEqual(unrelated.hooks, []);
  assert.deepEqual(unrelated.audit, []);
});

test("explicit Stop cancels a genuinely running preflight hook and preserves its scoped receipt", {
  skip: !windows, timeout: 30_000,
}, async (t) => {
  const { selected, hooks } = await fixture(t, true);
  const draft = await hooks.saveDraft(selected, { event: "UserPromptSubmit", label: "Long-running fixture", script: [
    "Set-Content -LiteralPath '.\\hook-started.txt' -Value 'verified'",
    "Start-Sleep -Seconds 20",
    "Set-Content -LiteralPath '.\\hook-incorrect-finish.txt' -Value 'must not run'",
  ].join("\n") });
  await hooks.enable(selected, { id: draft.id, expectedRevision: draft.revision, enabled: true });
  const work = hooks.dispatch({ ...selected, event: "UserPromptSubmit", prompt: "No provider submission" });
  let started;
  const until = Date.now() + 5_000;
  try {
    do {
      started = await fs.stat(path.join(selected.cwd, "hook-started.txt")).catch(() => undefined);
      if (!started) await delay(25);
    } while (!started && Date.now() < until);
    assert.ok(started?.isFile());
  } finally { hooks.cancel(selected); }
  assert.deepEqual(await work, { decision: "cancel" });
  await assert.rejects(fs.stat(path.join(selected.cwd, "hook-incorrect-finish.txt")), { code: "ENOENT" });
  const state = await hooks.inspect(selected);
  assert.ok(state.audit.some(({ state, code }) => state === "failed" && code === "cancelled"));
});

test("rules IPC binds targets and global import to the trusted session scope", async (t) => {
  const { selected, options, ruleSessions } = await fixture(t, false);
  const routes = new Map();
  const ipcMain = { handle: (name, fn) => routes.set(name, fn), removeHandler: (name) => routes.delete(name) };
  const record = { config: { cwd: selected.cwd, surface: "codex", routeTier: "full" }, closed: false };
  let change = false;
  let mutationCount = 0;
  const binding = registerRulesIpc({ ipcMain, getOptions: () => options,
    recordForEvent: ({ trusted }) => { if (!trusted) throw new Error("not trusted"); return record; },
    scopeForRecord: async () => selected,
    runMutation: async (_record, operation) => {
      mutationCount++;
      if (change) record.config.cwd = path.dirname(selected.cwd);
      return operation();
    },
  });
  const call = (method, input, trusted = true) => routes.get(`workbench:rules-${method}`)({ trusted }, input);
  await assert.rejects(call("inspect", undefined, false), /not trusted/);
  await assert.rejects(call("targets", { targetPaths: [], cwd: path.dirname(selected.cwd) }), /invalid/i);
  await call("targets", { targetPaths: ["module/file.ts"] });
  assert.deepEqual(ruleSessions.current(selected).targets, ["module/file.ts"]);
  const state = await call("inspect");
  assert.match(state.context, /Typed rule canary/);
  assert.equal(state.lastRun, undefined);
  assert.equal(mutationCount, 1);
  const file = path.join(selected.cwd, "file.ts");
  // A persisted selection can become invalid before the user can clear it.
  await fs.unlink(file);
  await fs.symlink(path.dirname(options.stateDir), file, windows ? "junction" : "dir");
  const stale = await call("inspect");
  assert.deepEqual(stale.targets, []);
  assert.deepEqual(stale.savedTargets, ["module/file.ts"]);
  assert.ok(stale.issues.some(({ reason }) => reason === "unsafe-target"));
  assert.doesNotMatch(stale.context, /Typed rule canary/);
  await call("targets", { targetPaths: [] });
  assert.deepEqual(ruleSessions.current(selected).targets, []);
  change = true;
  await assert.rejects(call("global-import", { standard: "agents", label: "stale", content: "Must not import" }), /project changed/i);
  assert.deepEqual(createRulesService(options).listGlobalRules(), []);
  binding.dispose();
  assert.equal(routes.size, 0);
});
