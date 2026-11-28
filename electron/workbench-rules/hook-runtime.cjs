"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createSandboxRunner } = require("../sandbox/windows-sandbox.cjs");
const { createWorktreeService } = require("../workspace/worktree-service.cjs");
const { pathKey, relativePath, statIfPresent } = require("../workspace/workspace-paths.cjs");
const { hash, workspaceScope } = require("./rule-files.cjs");
const { createHookStore, HOOK_EVENTS, TOOL } = require("./hook-store.cjs");
const { createRuleSessionStore } = require("./rule-session.cjs");

const SESSION = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
const MAX_EVENT_TEXT = 12 * 1024;
const MAX_RUN_MS = 3_500;
const POLICY_EVENTS = new Set(["UserPromptSubmit", "PreToolUse"]);

async function projectId(scope) {
  const root = await fs.lstat(scope.root, { bigint: true });
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("The hook project directory was replaced");
  const git = await fs.lstat(path.join(scope.root, ".git"), { bigint: true }).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (git?.isSymbolicLink()) throw new Error("The hook project's Git metadata path is unsafe");
  const identity = (stat) => stat ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : "no-git";
  return hash(`${pathKey(scope.root)}\0${identity(root)}\0${identity(git)}`);
}

async function sessionWorktree(sessionDatabase, id) {
  if (typeof id !== "string" || !SESSION.test(id)) throw new Error("Invalid native Pi session ID for hooks");
  const stat = await statIfPresent(sessionDatabase);
  if (!stat) return undefined;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
    pathKey(await fs.realpath(sessionDatabase)) !== pathKey(sessionDatabase)) throw new Error("The workbench session store is unsafe");
  const db = new DatabaseSync(sessionDatabase, { readOnly: true, timeout: 2_000 });
  try { return db.prepare("SELECT workspace_id FROM session_metadata WHERE id = ?").get(id)?.workspace_id || undefined; }
  finally { db.close(); }
}

// workspaceBinding: a background Mission worker is bound by the app that
// launched it to one managed worktree; its session is not in the desktop
// catalog, so the binding replaces that lookup. Registry checks still apply.
function createHookRuntime({ stateDir, workspaceStateDir, sessionDatabase, helperPath, workspaceBinding }) {
  if (![stateDir, workspaceStateDir, sessionDatabase, helperPath].every((item) => typeof item === "string" && path.isAbsolute(item))) {
    throw new Error("Lifecycle hooks require app-owned Workbench and native runtime locations");
  }
  if (workspaceBinding !== undefined && (typeof workspaceBinding?.workspaceId !== "string" ||
    !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspaceBinding.workspaceId))) throw new Error("Invalid managed worktree binding for hooks");
  const store = createHookStore(stateDir);
  const sessions = createRuleSessionStore(stateDir);
  const nativeQueues = new Map();
  const workspace = createWorktreeService({ stateDir: workspaceStateDir });
  const runner = createSandboxRunner({
    stateDir: path.join(workspaceStateDir, "native-isolation"), helperPath,
    managedWorktrees: { root: path.join(workspaceStateDir, "git-worktrees"), status: workspace.status },
  });
  const powerShell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

  async function scopeFor({ sessionId, cwd }) {
    const workspaceId = workspaceBinding?.workspaceId ?? await sessionWorktree(sessionDatabase, sessionId);
    if (!workspaceId) {
      const scope = await workspaceScope({ cwd });
      return { sessionId, cwd: scope.cwd, checkoutRoot: scope.root, project: await projectId(scope), projectRoot: scope.root };
    }
    const registered = await workspace.status({ workspaceId });
    if (!registered.exists || !registered.registered || !registered.branchMatches || !registered.repository) {
      throw new Error("The selected hook Worktree is no longer registered");
    }
    const checkout = await workspaceScope({ cwd, projectRoot: registered.cwd });
    const source = await workspaceScope({ cwd: registered.repository, projectRoot: registered.repository });
    return {
      sessionId, cwd: checkout.cwd, checkoutRoot: checkout.root, workspaceId, project: await projectId(source), projectRoot: source.root,
      relativeCwd: path.relative(checkout.root, checkout.cwd),
    };
  }

  async function inspect(input) {
    const scope = await scopeFor(input);
    const capabilities = scope.workspaceId ? await runner.getCapabilities() : undefined;
    return {
      projectRoot: scope.projectRoot, workspaceId: scope.workspaceId,
      available: capabilities?.available === true,
      reason: capabilities?.reason ?? (scope.workspaceId ? undefined : "managed-worktree-required"),
      hooks: store.list(scope.project), audit: store.audit(scope.project),
    };
  }

  async function saveDraft(input, draft) {
    return store.saveDraft((await scopeFor(input)).project, draft);
  }

  async function enable(input, approval) {
    return store.enable((await scopeFor(input)).project, approval);
  }

  async function runHook(scope, script, payload, signal) {
    const source = [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      "New-PSDrive -Name Beichen -PSProvider FileSystem -Root ([Environment]::CurrentDirectory) -Scope Global | Out-Null",
      "Set-Location Beichen:",
      "$BeichenHook = Get-Content -LiteralPath (Join-Path $env:BEICHEN_SANDBOX_TEMP 'hook-event.json') -Raw -Encoding UTF8 | ConvertFrom-Json",
      "$BeichenHookResponse = & {",
      script,
      "}",
      "if ($null -ne $BeichenHookResponse) {",
      "  $BeichenHookResponse | ConvertTo-Json -Compress -Depth 5 | Set-Content -LiteralPath (Join-Path $env:BEICHEN_SANDBOX_TEMP 'hook-result.json') -Encoding UTF8",
      "}",
    ].join("\n");
    return runner.runManaged({
      workspaceId: scope.workspaceId, relativeCwd: scope.relativeCwd, executable: powerShell,
      args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(source, "utf16le").toString("base64")],
      signal, hookEvent: JSON.stringify(payload),
    }).result;
  }

  async function dispatch(input) {
    const { event } = input;
    if (!HOOK_EVENTS.includes(event)) throw new Error("Unknown Workbench lifecycle event");
    if (!store.hasEnabled(event)) return { decision: "allow" };
    const generation = sessions.generation(input);
    const scope = await scopeFor(input);
    const hooks = store.list(scope.project).filter((hook) => hook.enabled && hook.event === event && (!hook.tool || hook.tool === input.tool));
    if (!hooks.length) return { decision: "allow" };
    // Parallel Pi tool results share the one native process lease for this checkout.
    const key = scope.workspaceId ?? scope.project;
    const previous = nativeQueues.get(key);
    const operation = (previous ? previous.catch(() => undefined) : Promise.resolve())
      .then(() => dispatchQueued(input, scope, generation, hooks));
    nativeQueues.set(key, operation);
    try { return await operation; }
    finally { if (nativeQueues.get(key) === operation) nativeQueues.delete(key); }
  }

  async function dispatchQueued(input, scope, generation, hooks) {
    const { event, signal, mode } = input;
    const deadline = AbortSignal.timeout(MAX_RUN_MS);
    const stop = new AbortController();
    const explicitStop = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    const boundedSignal = AbortSignal.any([deadline, explicitStop]);
    function checkStop() {
      try {
        if (sessions.generation(input) !== generation) stop.abort();
      } catch { stop.abort(); }
    }
    checkStop();
    const stopPoll = setInterval(checkStop, 45);
    stopPoll.unref();
    const allowed = { decision: "allow" };
    const failuresBlock = POLICY_EVENTS.has(event);
    try {
      for (const hook of hooks) {
        const current = store.get(scope.project, hook.id);
        if (!current?.enabled || current.revision !== hook.revision) continue;
        const auditId = store.begin(scope.project, hook, scope);
        if (mode === "plan" || (event === "Stop" && input.stopped) || explicitStop.aborted) {
          store.finish(auditId, "skipped", mode === "plan" ? "plan" : "stopped");
          if (explicitStop.aborted) return { decision: "cancel" };
          continue;
        }
        if (!scope.workspaceId || process.platform !== "win32" || process.arch !== "x64") {
          store.finish(auditId, "unavailable", "managed-iso-required");
          if (failuresBlock) return blocked(hook, "requires a managed Windows Worktree");
          continue;
        }
        const payload = eventPayload(input, hook, allowed);
        let native;
        let result;
        try {
          boundedSignal.throwIfAborted();
          native = await runHook(scope, hook.script, payload, boundedSignal);
          result = classifyResult(event, native, payload);
        } catch {
          result = { state: "failed", code: boundedSignal.aborted ? "cancelled" : "native-hook-unavailable" };
        }
        store.finish(auditId, result.state, result.code, native?.exitCode ?? null);
        if (explicitStop.aborted) return { decision: "cancel" };
        if (result.state === "blocked") return blocked(hook, "blocked this action");
        if (result.state === "failed" && failuresBlock) return blocked(hook, "could not safely complete");
        if (result.text !== undefined) allowed.text = result.text;
      }
    } finally {
      clearInterval(stopPoll);
    }
    return allowed;
  }

  return Object.freeze({ inspect, saveDraft, enable, dispatch, scopeFor, cancel: sessions.cancel });
}

function textFor(input, accumulated) {
  if (accumulated.text !== undefined) return accumulated.text;
  if (input.event === "UserPromptSubmit") return typeof input.prompt === "string" ? input.prompt : undefined;
  if (input.event === "PostToolUse") return typeof input.resultText === "string" ? input.resultText : undefined;
  return undefined;
}

function eventPayload(input, hook, accumulated) {
  const result = { schemaVersion: 1, event: input.event };
  if (input.event === "Stop") return { ...result, outcome: input.outcome === "error" ? "error" : "completed" };
  if (input.event === "PreToolUse" || input.event === "PostToolUse") {
    if (typeof input.tool === "string" && TOOL.test(input.tool)) result.tool = input.tool;
    if (typeof input.relativePath === "string" && input.relativePath.length < 480) {
      try {
        const safe = relativePath(input.relativePath);
        if (!/(?:^|\/)\.(?:codex|claude|gemini|pi|agents)(?:\/|$)/i.test(safe)) result.path = safe;
      } catch { /* Tool arguments can be absolute, secret, or not a path. */ }
    }
  }
  if (input.event === "PostToolUse") result.isError = input.isError === true;
  if (hook.content) {
    const text = textFor(input, accumulated);
    if (text !== undefined && Buffer.byteLength(text, "utf8") <= MAX_EVENT_TEXT && text.isWellFormed() && !text.includes("\0")) result.text = text;
    else result.textOmitted = true;
  }
  return result;
}

function blocked(hook, reason) {
  return { decision: "block", reason: `${hook.label} ${reason}.` };
}

function classifyResult(event, native, payload) {
  if (native.cancelled) return { state: "failed", code: "cancelled" };
  if (!native.appContainer || !native.jobAssigned || native.capabilityCount !== 0) return { state: "failed", code: "native-verification" };
  if (native.exitCode === 2 && POLICY_EVENTS.has(event)) return { state: "blocked", code: "exit-2" };
  if (native.exitCode !== 0) return { state: "failed", code: "command-error" };
  if (native.hookResult === undefined) return { state: "allowed", code: "ok" };
  let parsed;
  try { parsed = JSON.parse(native.hookResult); } catch { return { state: "failed", code: "invalid-response" }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).some((key) => key !== "action" && key !== "text")) {
    return { state: "failed", code: "invalid-response" };
  }
  if (parsed.action === "block" && POLICY_EVENTS.has(event) && parsed.text === undefined) return { state: "blocked", code: "blocked" };
  if (parsed.action === "allow" && parsed.text === undefined) return { state: "allowed", code: "ok" };
  if (parsed.action === "replaceText" && (event === "UserPromptSubmit" || event === "PostToolUse") &&
    typeof payload.text === "string" && typeof parsed.text === "string" && parsed.text.isWellFormed() && !parsed.text.includes("\0") &&
    Buffer.byteLength(parsed.text, "utf8") <= MAX_EVENT_TEXT) return { state: "transformed", code: "replaced-text", text: parsed.text };
  return { state: "failed", code: "invalid-response" };
}

// projectId: the hooks project identity (also used for the Workflow review of a worker's hooks).
module.exports = { createHookRuntime, MAX_EVENT_TEXT, projectId };
