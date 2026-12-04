import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { buildPlanPrompt, handlePlanSlashCommand, parsePlanSlashCommand, planCommandCopy } from "../src/workbench/planCommand.ts";
import { collapsePlanPromptForDisplay } from "../src/composerAssistProjection.ts";

const require = createRequire(import.meta.url);
const permissions = require("../electron/workbench/permissions.cjs");
const { applyRules } = require("../electron/workbench/permission-rules.cjs");
const { createPermissionModes, extractPlanSummary, formatPlanReinjection } = require("../electron/workbench/permission-modes.cjs");
const { createModeChannels, readChannelPlan } = require("../electron/workbench/permission-mode-channel.cjs");

const { POWERSHELL_TOOL, SUBMIT_PLAN_TOOL, permissionFor, verifyReadOnlyPowerShell, isVerifiedReadOnlyPowerShell } = permissions;

function scratch(t, prefix = "beichen-plan-deep-") {
  const base = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(base, prefix));
  t.after(() => {
    const real = fs.realpathSync(dir);
    assert.equal(path.dirname(real).toLowerCase(), base.toLowerCase());
    fs.rmSync(real, { recursive: true, force: true });
  });
  return dir;
}

test("/plan and /plan <task> switch directly into live Plan Mode and build structured guidance", async () => {
  assert.deepEqual(parsePlanSlashCommand("/plan"), { matched: true, task: "" });
  assert.deepEqual(parsePlanSlashCommand("  /PLAN   refactor auth  "), { matched: true, task: "refactor auth" });
  assert.deepEqual(parsePlanSlashCommand("/plan\nline 1\nline 2"), { matched: true, task: "line 1\nline 2" });
  assert.deepEqual(parsePlanSlashCommand("/planner do something"), { matched: false, task: "" });
  assert.deepEqual(parsePlanSlashCommand("regular message"), { matched: false, task: "" });

  // Bare /plan enters Plan mode and clears input without dispatching a turn.
  const switched = [];
  const toasts = [];
  const inputs = [];
  const bare = await handlePlanSlashCommand("/plan", {
    locale: "zh",
    currentMode: "manual",
    setPermissionMode: async (mode) => { switched.push(mode); },
    setToast: (msg) => toasts.push(msg),
    setInput: (val) => inputs.push(val),
  });
  assert.deepEqual(bare, { handled: true });
  assert.deepEqual(switched, ["plan"]);
  assert.deepEqual(inputs, [""]);
  assert.equal(toasts.at(-1), planCommandCopy.zh.entered);

  // /plan <task> switches into Plan mode and forwards structured Plan prompt (without /plan prefix).
  const taskResult = await handlePlanSlashCommand("/plan Add per-project permission rules", {
    locale: "en",
    currentMode: "accept-edits",
    setPermissionMode: async (mode) => { switched.push(mode); },
    setToast: (msg) => toasts.push(msg),
    setInput: (val) => inputs.push(val),
  });
  assert.equal(taskResult.handled, true);
  assert.ok(taskResult.forwardMessage);
  assert.ok(!taskResult.forwardMessage.startsWith("/plan"));
  assert.match(taskResult.forwardMessage, /Add per-project permission rules/);
  assert.match(taskResult.forwardMessage, /beichen_submit_plan/);
  assert.deepEqual(switched, ["plan", "plan"]);
  assert.equal(toasts.at(-1), planCommandCopy.en.drafting);

  // Already in Plan mode: does not redundantly invoke setPermissionMode.
  let calledAgain = false;
  const already = await handlePlanSlashCommand("/plan audit security", {
    locale: "zh",
    currentMode: "plan",
    setPermissionMode: async () => { calledAgain = true; },
    setToast: () => {},
    setInput: () => {},
  });
  assert.equal(calledAgain, false);
  assert.equal(already.handled, true);
  assert.match(already.forwardMessage, /beichen_submit_plan/);
  assert.match(buildPlanPrompt("测试任务", "zh"), /只读规划模式/);
  // G2-LIVE-2: rendered user bubble collapses internal Plan scaffolding cleanly without leaking tool names.
  assert.equal(collapsePlanPromptForDisplay(buildPlanPrompt("重构 math.ts 并添加单元测试", "zh"), "zh"), "计划：重构 math.ts 并添加单元测试");
  assert.equal(collapsePlanPromptForDisplay(buildPlanPrompt("Refactor auth refresh", "en"), "en"), "Plan: Refactor auth refresh");
  assert.equal(collapsePlanPromptForDisplay("Normal user message mentioning beichen_submit_plan", "zh"), "Normal user message mentioning beichen_submit_plan");

  // Failure to switch mode must fail closed (handled: true, no forwardMessage).
  const errToasts = [];
  const failed = await handlePlanSlashCommand("/plan risky task", {
    locale: "en",
    currentMode: "manual",
    setPermissionMode: async () => { throw new Error("permission_mode_stopping"); },
    setToast: (msg) => errToasts.push(msg),
    setInput: () => {},
  });
  assert.deepEqual(failed, { handled: true });
  assert.match(errToasts[0], /stopping/i);

  // Missing setPermissionMode fails closed with unavailable toast.
  const unavailToasts = [];
  const unavail = await handlePlanSlashCommand("/plan something", {
    locale: "zh",
    currentMode: "manual",
    setToast: (msg) => unavailToasts.push(msg),
    setInput: () => {},
  });
  assert.deepEqual(unavail, { handled: true });
  assert.equal(unavailToasts[0], planCommandCopy.zh.unavailable);
});

test("Plan mode allows strictly verified single read-only PowerShell commands", () => {
  const allowed = [
    "Get-ChildItem",
    "Get-ChildItem -Path src -Recurse -File -Filter *.ts",
    "Get-ChildItem -LiteralPath 'src/my folder' -Name",
    "Get-Content -LiteralPath package.json -TotalCount 40",
    "Get-Content -Path 'README.md' -Raw",
    "Select-String -Path src/*.ts -Pattern 'permissionFor' -SimpleMatch",
    "Test-Path -LiteralPath .beichen/permissions.json -PathType Leaf",
    "Get-Item -LiteralPath package.json",
    "Measure-Object -Line -Word",
    "Get-Location",
    "Resolve-Path -Path src",
    "git status",
    "git status --short --branch",
    "git --no-pager status --porcelain=v1",
    "git diff --stat HEAD~1",
    "git diff --cached --name-only -- src/",
    "git log -n 10 --oneline",
    "git log -5 --stat --no-merges",
    "git show --stat HEAD",
    "git rev-parse --abbrev-ref HEAD",
    "git rev-parse --short HEAD",
    "git branch --list",
    "git branch --list 'w2/*'",
    "git branch --show-current",
    "git branch -a -v",
    "rg -n permissionFor electron/workbench",
    "rg -ni --glob '*.cjs' 'applyRules' electron",
    "fd -e ts -d 3 src",
    "fd -HI --type f permissions",
  ];
  for (const command of allowed) {
    const verdict = verifyReadOnlyPowerShell(command);
    assert.equal(verdict.ok, true, `expected allow for "${command}", got ${verdict.reason}`);
    assert.equal(permissionFor("plan", POWERSHELL_TOOL, { command }), "allow", command);
    assert.equal(permissionFor("auto", POWERSHELL_TOOL, { command }), "allow", `auto: ${command}`);
  }
  // Tool-availability check in Plan mode keeps PowerShell offered for verified read-only calls.
  assert.equal(permissionFor("plan", POWERSHELL_TOOL, undefined), "allow");
  // Edits, web, and MCP remain strictly denied in Plan mode.
  assert.equal(permissionFor("plan", "write", { path: "src/a.ts", content: "x" }), "deny");
  assert.equal(permissionFor("plan", "edit", { path: "src/a.ts", edits: [] }), "deny");
  assert.equal(permissionFor("plan", "web_fetch", { url: "https://example.com" }), "deny");
  assert.equal(permissionFor("plan", "mcp_call", { serverId: "0".repeat(64), name: "tool" }), "deny");
});

test("Plan mode FAILS CLOSED on every PowerShell bypass attempt (chaining, subexpressions, redirections, destructive flags, non-allowlisted cmdlets)", () => {
  const denied = [
    // Empty / malformed / multiline / control chars
    "",
    "   ",
    "Get-ChildItem\nRemove-Item x",
    "Get-ChildItem\r\nwhoami",
    "Get-ChildItem\0",
    "Get-Content 'unclosed",
    'Get-Content "unclosed',

    // Command chaining: ;, &&, ||, &
    "Get-ChildItem; Remove-Item x",
    "git status && git push",
    "git status || Remove-Item x",
    "git status & calc.exe",
    "& Get-ChildItem",
    ". ./script.ps1",

    // Pipes & redirections: >, >>, 2>, | Out-File, | Set-Content, Tee-Object
    "Get-ChildItem > out.txt",
    "Get-ChildItem >> out.txt",
    "Get-ChildItem 2> err.txt",
    "Get-ChildItem 2>&1",
    "Get-Content package.json | Out-File leak.txt",
    "Get-Content package.json | Set-Content leak.txt",
    "Get-Content package.json | Tee-Object leak.txt",
    "Get-ChildItem | Remove-Item",
    "git status | Out-File status.txt",
    "Tee-Object -FilePath out.txt",
    "Get-Content < in.txt",

    // Subexpressions, script blocks, variables, backticks, comments, splatting
    "Get-Content $(Remove-Item x)",
    "Get-Content (Invoke-Expression x)",
    "Get-Item $env:USERPROFILE",
    'Get-Content "$(whoami)"',
    'Get-Content "$env:SECRET"',
    "Get-Content `n Remove-Item x",
    'Get-Content "foo`nbar"',
    "Get-ChildItem { Remove-Item x }",
    "Get-ChildItem @splat",
    "git status # trailing comment",
    "Get-Content --% package.json",

    // Destructive git flags & config overrides
    "git branch -D main",
    "git branch -d feature",
    "git branch --delete main",
    "git branch -m old new",
    "git branch -M old new",
    "git branch -c a b",
    "git branch -f main HEAD~1",
    "git branch new-branch-creation",
    "git branch -v sneaky-new-branch",
    "git -c core.fsmonitor=evil.exe status",
    "git -c diff.external=evil.exe diff",
    "git status -c core.editor=evil.exe",
    "git --config-env=core.pager=EVIL log",
    "git --exec-path=/tmp status",
    "git --git-dir=/tmp/.git status",
    "git --work-tree=/tmp status",
    "git -C .. status",
    "git diff --output=pwn.txt",
    "git diff --ext-diff",
    "git diff --textconv",
    "git diff --no-index a.txt b.txt",
    "git log --output=pwn.txt",
    "git show --ext-diff HEAD",
    "git commit -m 'bad'",
    "git push origin main",
    "git checkout -- .",
    "git reset --hard",
    "git clean -fd",
    "git add .",
    "git rm package.json",
    "git config user.name evil",

    // Dangerous rg / fd execution flags
    "rg --pre evil.exe pattern",
    "rg --pre-glob '*.txt' pattern",
    "rg -z pattern",
    "rg -nz pattern",
    "rg --search-zip pattern",
    "rg -f /etc/passwd pattern",
    "fd -x rm",
    "fd --exec rm",
    "fd -X rm",
    "fd --exec-batch rm",
    "fd -Hx rm",

    // Non-allowlisted / mutating cmdlets, path-qualified binaries, quoted commands, disallowed params
    "Remove-Item -Recurse src",
    "Set-Content -LiteralPath a.txt -Value hi",
    "Add-Content -LiteralPath a.txt -Value hi",
    "Out-File -FilePath a.txt",
    "New-Item -ItemType File a.txt",
    "Copy-Item a.txt b.txt",
    "Move-Item a.txt b.txt",
    "Invoke-Expression 'ls'",
    "iex 'ls'",
    "Invoke-WebRequest https://example.com",
    "Start-Process notepad",
    "rm -rf src",
    "npm test",
    "node -e 'process.exit(0)'",
    "pwsh -Command 'Get-ChildItem'",
    ".\\rg pattern",
    "C:\\Program Files\\Git\\bin\\git.exe status",
    "'Get-ChildItem'",
    "Get-Content -Path a.txt -Wait",
    "Get-ChildItem -UnknownFlag foo",
    "Get-ChildItem -ErrorAction Suspend",
  ];

  for (const command of denied) {
    assert.equal(isVerifiedReadOnlyPowerShell(command), false, `MUST DENY: ${JSON.stringify(command)}`);
    assert.equal(permissionFor("plan", POWERSHELL_TOOL, { command }), "deny", `Plan MUST DENY: ${JSON.stringify(command)}`);
  }

  // User Deny rule still blocks an otherwise verified read-only PowerShell command in Plan mode.
  const deniedByRule = applyRules(
    { deny: ["PowerShell(git diff*)"], ask: [], allow: ["PowerShell(Remove-Item*)"] },
    permissionFor("plan", POWERSHELL_TOOL, { command: "git diff --stat" }),
    { tool: POWERSHELL_TOOL, input: { command: "git diff --stat" }, cwd: process.cwd(), sensitive: false },
  );
  assert.equal(deniedByRule.decision, "deny");
  assert.equal(deniedByRule.effect, "deny");

  // User Allow rule NEVER unlocks a mutating PowerShell command in Plan mode.
  const blockedInPlan = applyRules(
    { deny: [], ask: [], allow: ["PowerShell(Remove-Item*)"] },
    permissionFor("plan", POWERSHELL_TOOL, { command: "Remove-Item a.txt" }),
    { tool: POWERSHELL_TOOL, input: { command: "Remove-Item a.txt" }, cwd: process.cwd(), sensitive: false },
  );
  assert.equal(blockedInPlan.decision, "deny");
});

test("approved plan persists per session, survives compaction_end, and auto-reinjects cleanly in workbench-permissions.ts", async (t) => {
  const dir = scratch(t);
  const cwd = path.join(dir, "project");
  fs.mkdirSync(cwd, { recursive: true });
  const modesDir = path.join(dir, "modes");
  const life = { stop: null, transition: null, generation: 1 };
  let settings = {};
  const config = { surface: "codex", routeTier: "full", cwd, permissionMode: "manual" };
  const backend = { config, child: {}, async command() { return { sessionId: "session-plan-1" }; } };
  const record = { config, backend };
  const rawResponses = [];

  const modes = createPermissionModes({
    directory: modesDir,
    runtime: () => ({ life: () => life }),
    readAppSettings: () => settings,
    writeAppSettings: (fn) => { settings = fn(settings); },
    workspaceToolsEnabled: () => true,
    raw: async (_rec, payload) => { rawResponses.push(payload); },
  });
  const binding = modes.bindBackend(record, backend);
  const channelFile = binding.environment.BEICHEN_WORKBENCH_PERMISSION_CHANNEL;
  t.after(() => binding.close());

  await modes.switchMode(record, "plan");
  assert.deepEqual(modes.getPlanState(record), { active: true });

  const planMarkdown = [
    "# Auth Refresh Plan",
    "",
    "Refactor token refresh and add regression tests.",
    "",
    "## Step 1: Extract refresh client",
    "- Move refresh logic to auth-refresh.ts",
    "## Step 2: Verify retry handling",
    "- Add unit tests for 401 retry",
  ].join("\n");

  modes.trackDialog(record, backend, {
    type: "extension_ui_request",
    id: "plan-card-1",
    method: "editor",
    title: "北辰计划 · Plan · plan-42#1",
    prefill: planMarkdown,
  });

  await modes.decide(record, { id: "plan-card-1", decision: "accept-edits" });

  // Plan state now reflects approved plan and persisted sidecar + disk store.
  const state = modes.getPlanState(record);
  assert.equal(state.active, false);
  assert.ok(state.approvedPlan);
  assert.equal(state.approvedPlan.id, "plan-42#1");
  assert.equal(state.approvedPlan.title, "Auth Refresh Plan");
  assert.match(state.approvedPlan.summary, /Extract refresh client/);

  const sidecar = readChannelPlan(channelFile);
  assert.equal(sidecar.id, "plan-42#1");
  assert.equal(sidecar.sessionId, "session-plan-1");
  assert.ok(sidecar.steps.some((step) => step.includes("Extract refresh client")));

  // compaction_end event marks the sidecar plan for post-compaction re-injection.
  modes.trackDialog(record, backend, { type: "compaction_end", aborted: false, reason: "threshold" });
  const marked = readChannelPlan(channelFile);
  assert.equal(marked.needsReinjection, true);
  assert.ok(Number.isFinite(marked.compactedAt));

  // Verify formatPlanReinjection content.
  const formatted = formatPlanReinjection(marked);
  assert.match(formatted, /Approved Execution Plan/);
  assert.match(formatted, /Auth Refresh Plan/);
  assert.match(formatted, /plan-42#1/);
  assert.match(formatted, /Extract refresh client/);

  // Verify a fresh createPermissionModes instance reloads persisted approved-plans.json.
  const reloaded = createPermissionModes({
    directory: modesDir,
    runtime: () => ({ life: () => life }),
    readAppSettings: () => settings,
    writeAppSettings: () => {},
    workspaceToolsEnabled: () => true,
    raw: async () => {},
  });
  assert.equal(reloaded.getApprovedPlanForSession("session-plan-1")?.title, "Auth Refresh Plan");

  // Exercise the actual Pi extension (`resources/pi-extensions/workbench-permissions.ts`) compaction & before_agent_start hooks!
  const prevEnv = {
    state: process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE,
    db: process.env.BEICHEN_WORKBENCH_SESSION_DATABASE,
    helper: process.env.BEICHEN_WORKBENCH_SANDBOX_HELPER,
    mode: process.env.BEICHEN_WORKBENCH_PERMISSION_MODE,
    channel: process.env.BEICHEN_WORKBENCH_PERMISSION_CHANNEL,
  };
  t.after(() => {
    for (const [k, envKey] of [
      ["state", "BEICHEN_WORKBENCH_WORKSPACE_STATE"],
      ["db", "BEICHEN_WORKBENCH_SESSION_DATABASE"],
      ["helper", "BEICHEN_WORKBENCH_SANDBOX_HELPER"],
      ["mode", "BEICHEN_WORKBENCH_PERMISSION_MODE"],
      ["channel", "BEICHEN_WORKBENCH_PERMISSION_CHANNEL"],
    ]) {
      if (prevEnv[k] === undefined) delete process.env[envKey];
      else process.env[envKey] = prevEnv[k];
    }
  });

  const extChannels = createModeChannels(path.join(dir, "ext-modes"));
  const extChannel = extChannels.open("plan");
  t.after(() => extChannel.close());
  extChannel.write({ mode: "plan", sessionId: "ext-session-1" });

  process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE = path.join(dir, "ws-state");
  process.env.BEICHEN_WORKBENCH_SESSION_DATABASE = path.join(dir, "sessions.sqlite");
  process.env.BEICHEN_WORKBENCH_SANDBOX_HELPER = path.join(dir, "helper.exe");
  process.env.BEICHEN_WORKBENCH_PERMISSION_MODE = "plan";
  process.env.BEICHEN_WORKBENCH_PERMISSION_CHANNEL = extChannel.file;

  const handlers = new Map();
  const registeredTools = new Map();
  const appendedEntries = [];
  let activeTools = ["read", "write", "edit", POWERSHELL_TOOL, SUBMIT_PLAN_TOOL];
  const mockPi = {
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
    },
    registerTool(tool) { registeredTools.set(tool.name, tool); },
    registerCommand() {},
    getActiveTools() { return [...activeTools]; },
    setActiveTools(next) { activeTools = [...next]; },
    appendEntry(customType, data) { appendedEntries.push({ customType, data }); },
  };

  const extUrl = pathToFileURL(path.resolve("resources/pi-extensions/workbench-permissions.ts")).href;
  const { default: loadExtension } = await import(extUrl);
  await loadExtension(mockPi);

  const mockCtx = {
    mode: "rpc",
    hasUI: true,
    cwd,
    sessionManager: { getSessionId: () => "ext-session-1", getBranch: () => [] },
    ui: {
      editor: async () => {
        extChannel.write({ mode: "accept-edits" });
        return JSON.stringify({ decision: "accept-edits" });
      },
      confirm: async () => false,
      setStatus: () => {},
    },
  };

  // Submit and approve a plan via beichen_submit_plan.
  const submitTool = registeredTools.get(SUBMIT_PLAN_TOOL);
  const submitRes = await submitTool.execute("call-plan", { title: "Migration Plan", plan: planMarkdown }, undefined, () => {}, mockCtx);
  assert.match(submitRes.content[0].text, /approved the plan/);
  assert.equal(appendedEntries.length, 1);
  assert.equal(appendedEntries[0].customType, "beichen.approved-plan");
  assert.equal(appendedEntries[0].data.title, "Migration Plan");

  // Before compaction, before_agent_start does not redundantly re-inject.
  const [beforeAgentStart] = handlers.get("before_agent_start");
  const [sessionCompact] = handlers.get("session_compact");
  const [contextHook] = handlers.get("context");

  assert.equal(await beforeAgentStart({ type: "before_agent_start", prompt: "continue", systemPrompt: "BASE" }, mockCtx), undefined);

  // Trigger compaction -> next before_agent_start automatically re-injects the approved plan!
  await sessionCompact({ type: "session_compact", reason: "threshold", willRetry: false }, mockCtx);
  const injected = await beforeAgentStart({ type: "before_agent_start", prompt: "keep going", systemPrompt: "BASE_SYS" }, mockCtx);
  assert.ok(injected, "before_agent_start must re-inject approved plan after compaction");
  assert.match(injected.systemPrompt, /BASE_SYS/);
  assert.match(injected.systemPrompt, /Approved Execution Plan/);
  assert.match(injected.systemPrompt, /Migration Plan/);
  assert.match(injected.systemPrompt, /Extract refresh client/);
  assert.equal(injected.message.customType, "beichen.plan-reinjection");
  assert.equal(injected.message.display, false);

  // Subsequent turn without a new compaction does not duplicate re-injection.
  assert.equal(await beforeAgentStart({ type: "before_agent_start", prompt: "next step", systemPrompt: "BASE_SYS" }, mockCtx), undefined);

  // Mid-turn overflow compaction (context fires directly after session_compact without before_agent_start).
  await sessionCompact({ type: "session_compact", reason: "overflow", willRetry: true }, mockCtx);
  const ctxRes = await contextHook({ type: "context", messages: [{ role: "user", content: "compacted" }] }, mockCtx);
  assert.ok(ctxRes);
  assert.equal(ctxRes.messages.length, 2);
  assert.match(ctxRes.messages[1].content[0].text, /Migration Plan/);

  // Channel-driven compaction marker also triggers before_agent_start re-injection.
  extChannel.setPlan({
    ...extractPlanSummary("Channel Plan", "## Step A\nDo A\n## Step B\nDo B", { id: "plan-ch-1", sessionId: "ext-session-1", updatedAt: Date.now() + 1000 }),
    needsReinjection: true,
    compactedAt: Date.now() + 1000,
  });
  const fromChannelInject = await beforeAgentStart({ type: "before_agent_start", prompt: "resume", systemPrompt: "SYS2" }, mockCtx);
  assert.ok(fromChannelInject);
  assert.match(fromChannelInject.systemPrompt, /Channel Plan/);
  assert.match(fromChannelInject.systemPrompt, /Step A/);
});
