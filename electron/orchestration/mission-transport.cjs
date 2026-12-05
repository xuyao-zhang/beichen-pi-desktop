"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathsEqual } = require("../runtime-utils.cjs");
const { normalizeMissionWriteScope } = require("../workspace/mission-write-scope.cjs");
const { workerPolicy } = require("../workflows/worker-policy.cjs");
const { getActivePrivacyGate, resolveModelTargetWithBaseUrl } = require("../local-compute/privacy-gate.cjs");

const ROLES = new Set(["planner", "executor", "reviewer"]);
const TOKEN = /^[a-z\d][a-z\d._-]{0,127}$/i;
const LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const REVIEW_TOOLS = ["read_review_diff", "record_review_finding"];
const REVIEW_ENV = new Set(["BEICHEN_CODE_REVIEW_DB", "BEICHEN_CODE_REVIEW_ID", "BEICHEN_CODE_REVIEW_TASK_ID", "BEICHEN_CODE_REVIEW_TOKEN"]);
const DECISION_TOOL = "request_decision";
const RESULT_TOOL = "finish_task";
const SHELL_TOOL = "beichen_powershell";
const SHELL_PROMPT = " Run commands such as tests with beichen_powershell inside this checkout's sandbox (network blocked); commands outside the reviewed list wait for the owner's approval.";
const FINISH_PROMPT = " When the work is done, call finish_task exactly once as your last action: a short summary, the files you changed, the checks you ran (cite the toolCallId of the call that proves each one) and any open issues.";
const ROLE_PROMPTS = {
  planner: "Read this checkout and the project instructions. Produce a practical implementation plan with risks and verification steps. The checkout is read-only for this role.",
  executor: "Work only in the selected managed checkout. Follow the project instructions and apply validated file changes with apply_patch. Report the changes and the checks that were actually possible.",
  reviewer: "Review the managed checkout against the request. Report concrete findings, file references and any verification that remains. The checkout is read-only for this role.",
};

function validSelection(value) {
  return typeof value?.provider === "string" && TOKEN.test(value.provider)
    && typeof value.modelId === "string" && value.modelId.length > 0 && value.modelId.length <= 240 && !value.modelId.startsWith("-")
    && !/[\x00-\x1f]/.test(value.modelId) && LEVELS.has(value.thinkingLevel);
}

function workerParams({ role, selection, scopeExtension, workspaceExtension, artifactExtension, offline, codeReview = false, decisions = false, results = false, shell = false, agentSystemPrompt = "", agentAllowedTools = undefined }) {
  if (!ROLES.has(role) || !validSelection(selection) || !path.isAbsolute(scopeExtension || "")) throw new Error("Invalid Pi Mission worker settings");
  if (codeReview && (role !== "reviewer" || artifactExtension || decisions || results || shell)) throw new Error("Invalid Code Review role or tools");
  if (shell && role !== "executor") throw new Error("Only Executors get the sandboxed shell");
  const tools = codeReview ? [...REVIEW_TOOLS] : ["read", "grep", "find", "ls"];
  // A host that can route answers back to this worker may let it pause for
  // a structured owner decision. Unattended dispatchers leave it out.
  if (decisions) tools.push(DECISION_TOOL);
  // A host that persists structured results lets the worker report one.
  if (results) tools.push(RESULT_TOOL);
  // An Executor bound to its managed worktree may run sandboxed commands.
  if (shell) tools.push(SHELL_TOOL);
  const customPrefix = !codeReview && typeof agentSystemPrompt === "string" && agentSystemPrompt.trim()
    ? `${agentSystemPrompt.trim()}${Array.isArray(agentAllowedTools) && agentAllowedTools.length ? `\nPreferred tool ceiling: ${agentAllowedTools.join(", ")}.` : ""}\n\n`
    : "";
  const prompt = codeReview ? "Review the approved local Git Diff snapshot. Use its scoped tools to read exact evidence and record grounded findings."
    : customPrefix + ROLE_PROMPTS[role] + (shell ? SHELL_PROMPT : "") + (results ? FINISH_PROMPT : "");
  // Workers never trust project-owned Pi settings, packages or resources (see PiBackend.buildArgs).
  const args = ["--mode", "rpc", "--no-approve", "--no-extensions", "--no-skills", "--no-prompt-templates",
    "--provider", selection.provider, "--model", selection.modelId, "--thinking", selection.thinkingLevel, "--system-prompt", prompt,
    "--extension", scopeExtension];
  if (role === "executor") {
    if (!path.isAbsolute(workspaceExtension || "")) throw new Error("Executor needs the transactional workspace extension");
    tools.push("apply_patch");
    args.push("--extension", workspaceExtension);
  }
  if (artifactExtension) {
    if (!path.isAbsolute(artifactExtension)) throw new Error("Invalid Mission artifact extension");
    tools.push("read_artifact", "publish_artifact");
    args.push("--extension", artifactExtension);
  }
  args.push("--tools", tools.join(","));
  if (offline) args.push("--offline");
  return args;
}

async function validatedReviewExtras(task, extras, scopeExtension) {
  if (extras === undefined) return undefined;
  const extension = path.join(path.dirname(scopeExtension), "code-review-tools.ts");
  const supplied = extras?.environment;
  if (task.payload.role !== "reviewer" || typeof extras !== "object" || !extras ||
      Object.keys(extras).some((key) => !["extension", "environment", "launch"].includes(key)) ||
      !pathsEqual(extras.extension, extension) || typeof extras.launch !== "function" ||
      !supplied || typeof supplied !== "object" || Array.isArray(supplied) || Object.keys(supplied).length !== REVIEW_ENV.size ||
      Object.keys(supplied).some((key) => !REVIEW_ENV.has(key) || typeof supplied[key] !== "string" || supplied[key].includes("\0")) ||
      !path.isAbsolute(supplied.BEICHEN_CODE_REVIEW_DB ?? "") || supplied.BEICHEN_CODE_REVIEW_DB.length > 4096 ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(supplied.BEICHEN_CODE_REVIEW_ID ?? "") ||
      supplied.BEICHEN_CODE_REVIEW_TASK_ID !== task.id || !/^[A-Za-z0-9_-]{43}$/.test(supplied.BEICHEN_CODE_REVIEW_TOKEN ?? "")) {
    throw new Error("Invalid trusted Code Review extension binding");
  }
  const source = await fs.lstat(extension);
  if (!source.isFile() || source.isSymbolicLink() || !pathsEqual(extension, await fs.realpath(extension))) {
    throw new Error("Code Review extension does not match its package path");
  }
  return { extension, environment: Object.fromEntries([...REVIEW_ENV].map((key) => [key, supplied[key]])), launch: extras.launch };
}

function piRpcTransport(child) {
  const awaiting = new Map();
  const listeners = new Set();
  let buffer = "";
  let sequence = 0;
  let terminated = false;
  let stopPromise;
  let settle;
  const exit = new Promise((resolve) => { settle = resolve; });
  function finish(error) {
    if (terminated) return;
    terminated = true;
    for (const { reject, timer } of awaiting.values()) {
      clearTimeout(timer);
      reject(error);
    }
    awaiting.clear();
    for (const listener of listeners) listener({ type: "worker_exit" });
    settle();
  }
  child.stdout.setEncoding("utf8");
  child.stderr.resume();
  child.stdin.on("error", () => {});
  child.once("error", finish);
  child.once("close", () => finish(new Error("Pi Mission worker exited")));
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let lf;
    while ((lf = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, lf);
      buffer = buffer.slice(lf + 1);
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === "response") {
        const pending = awaiting.get(event.id);
        if (!pending) continue;
        clearTimeout(pending.timer);
        awaiting.delete(event.id);
        if (event.success) pending.resolve(event.data);
        else pending.reject(new Error(event.error || "Pi worker command failed"));
      } else {
        for (const listener of listeners) listener(event);
      }
    }
    if (buffer.length > 16 * 1024 * 1024) child.kill();
  });

  function send(payload, callback) {
    try { child.stdin.write(`${JSON.stringify(payload)}\n`, callback); } catch (error) { callback(error); }
  }

  return {
    pid: child.pid,
    command(payload, timeout = 15_000) {
      if (terminated) return Promise.reject(new Error("Pi worker is closed"));
      const id = `mission-${++sequence}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          awaiting.delete(id);
          reject(new Error("Pi worker RPC timeout"));
        }, timeout);
        awaiting.set(id, { resolve, reject, timer });
        send({ ...payload, id }, (error) => {
          if (!error || !awaiting.delete(id)) return;
          clearTimeout(timer);
          reject(error);
        });
      });
    },
    reply(response) {
      return new Promise((resolve, reject) => send({ type: "extension_ui_response", ...response }, (error) => error ? reject(error) : resolve()));
    },
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    stop() {
      return stopPromise ??= (async () => {
        if (terminated) return;
        child.stdin.end();
        const kill = setTimeout(() => { if (!terminated) child.kill(); }, 1_500);
        try { await exit; } finally { clearTimeout(kill); }
      })();
    },
  };
}

function createMissionTransportFactory({ resolveNodeRuntime, resolvePiCli, resolveScopeExtension, resolveWorkspaceExtension,
  resolveArtifactExtension, resolveArtifactDatabase, workspaceStateDirectory, sessionDirectory,
  childEnvironment = () => process.env, validateCheckout, offline = false, workerExtras, decisions = false, results = false, shell = false,
  resolveRulesExtension, rulesStateDirectory }) {
  return async (task, { signal }) => {
    const { role, selection, workflowWriteScope, agentSystemPrompt, agentAllowedTools, agentPermissionCeiling } = task.payload;
    if (!ROLES.has(role) || !validSelection(selection)) throw new Error("Invalid Pi Mission worker settings");
    const privacyGate = getActivePrivacyGate();
    if (privacyGate?.isAirGapped?.()) {
      const target = resolveModelTargetWithBaseUrl({ provider: selection.provider, modelId: selection.modelId });
      const check = privacyGate.assertModelAllowed(target);
      if (!check.allowed) {
        const err = new Error(check.reason || "Air-Gapped mode blocks non-loopback mission models.");
        err.code = check.code || "airgap_cloud_model_blocked";
        throw err;
      }
    }
    if (workflowWriteScope !== undefined && role !== "executor") throw new Error("Only Workflow Executors have a write scope");
    const writeScope = workflowWriteScope === undefined ? "" : JSON.stringify(normalizeMissionWriteScope(workflowWriteScope));
    const normalScope = resolveScopeExtension();
    if (!path.isAbsolute(normalScope || "")) throw new Error("Invalid Mission scope extension");
    const workspaceExtension = resolveWorkspaceExtension();
    if (!task.resource.worktreeId) throw new Error("Mission workers require a managed checkout");
    const checkout = await validateCheckout(task.resource.worktreeId, task.cwd);
    signal.throwIfAborted();
    const review = workerExtras && await validatedReviewExtras(task, await workerExtras(task), normalScope);
    const scopeExtension = review?.extension ?? normalScope;
    const artifactExtension = review ? undefined : resolveArtifactExtension?.();
    const databasePath = artifactExtension ? resolveArtifactDatabase?.() : "";
    if (artifactExtension && !path.isAbsolute(databasePath ?? "")) throw new Error("Invalid Mission artifact storage");
    const base = Object.fromEntries(Object.entries(childEnvironment()).filter(([key]) => !/^BEICHEN_CODE_REVIEW_/i.test(key)));
    // The sandboxed shell needs the native Windows isolation helper.
    const shellAllowedByAgent = !Array.isArray(agentAllowedTools) || agentAllowedTools.length === 0 || agentAllowedTools.includes(SHELL_TOOL);
    const sandboxed = shell && !review && role === "executor" && shellAllowedByAgent && process.platform === "win32" && path.isAbsolute(base.BEICHEN_WORKBENCH_SANDBOX_HELPER ?? "");
    const args = workerParams({ role, selection, scopeExtension, workspaceExtension, artifactExtension, offline, codeReview: Boolean(review),
      decisions: decisions && !review, results: results && !review, shell: sandboxed, agentSystemPrompt, agentAllowedTools });
    // Project rules and lifecycle hooks apply to workers as to the main
    // session: hooks run in the worker's own worktree sandbox; read-only roles
    // use the plan mode, in which write hooks do not apply.
    const rulesExtension = !review && resolveRulesExtension?.();
    const rulesState = rulesExtension ? rulesStateDirectory?.() : undefined;
    const withRules = Boolean(rulesExtension && path.isAbsolute(rulesExtension) && path.isAbsolute(rulesState ?? "") &&
      path.isAbsolute(base.BEICHEN_WORKBENCH_SESSION_DATABASE ?? "") && path.isAbsolute(base.BEICHEN_WORKBENCH_SANDBOX_HELPER ?? ""));
    let policy;
    if (withRules) {
      await fs.access(rulesExtension);
      args.push("--extension", rulesExtension);
      // r3-missions: the rules and hooks this worker carries, measured for its own checkout at launch.
      const measured = await workerPolicy({ stateDir: rulesState, cwd: task.cwd, repository: checkout?.repository }).catch(() => undefined);
      policy = measured && { rules: measured.rules.digest, hooks: measured.hooks.digest };
    }
    await fs.access(scopeExtension);
    if (role === "executor") await fs.access(workspaceExtension);
    if (artifactExtension) await fs.access(artifactExtension);
    signal.throwIfAborted();
    const runtime = resolveNodeRuntime();
    const directory = sessionDirectory?.(task);
    if (directory && !path.isAbsolute(directory)) throw new Error("Mission session storage must be absolute");
    if (directory) args.push("--session-dir", directory);
    // A revision continues the task's own saved Pi session (same session ID, same history).
    if (task.payload.sessionId !== undefined) {
      if (!directory || typeof task.payload.sessionId !== "string" || !TOKEN.test(task.payload.sessionId)) throw new Error("Invalid Mission session to continue");
      args.push("--session", task.payload.sessionId);
    }
    const privacyMode = privacyGate?.getMode?.();
    const privacyModeFile = privacyGate?.getStatus?.()?.modeFilePath;
    const env = {
      ...base, ...review?.environment, BEICHEN_MISSION_ROLE: role, BEICHEN_WORKBENCH_WORKSPACE_STATE: workspaceStateDirectory(), FORCE_COLOR: "0",
      ...(privacyMode ? { BEICHEN_PRIVACY_MODE: privacyMode } : {}),
      ...(privacyModeFile ? { BEICHEN_PRIVACY_MODE_FILE: privacyModeFile } : {}),
      BEICHEN_MISSION_WORKFLOW_WRITE_SCOPE: writeScope,
      BEICHEN_ARTIFACT_DATABASE: databasePath, BEICHEN_ARTIFACT_ACCESS: artifactExtension ? "publish" : "",
      BEICHEN_ARTIFACT_TASK_ID: artifactExtension ? task.id : "",
      BEICHEN_MISSION_DECISIONS: decisions ? "1" : "",
      BEICHEN_MISSION_RESULT: results && !review ? "1" : "",
      BEICHEN_MISSION_SHELL: sandboxed ? "1" : "",
      BEICHEN_MISSION_WORKSPACE_ID: sandboxed || withRules ? task.resource.worktreeId : "",
      BEICHEN_WORKBENCH_RULES_STATE: withRules ? rulesState : "",
      BEICHEN_WORKBENCH_PERMISSION_MODE: withRules ? (role === "executor" ? (agentPermissionCeiling === "accept-edits" ? "accept-edits" : agentPermissionCeiling === "manual" ? "manual" : "auto") : "plan") : "",
      BEICHEN_MISSION_COMMAND_ALLOWLIST: sandboxed ? JSON.stringify(task.payload.commandAllowlist ?? []) : "",
    };
    if (process.versions.electron && runtime.toLowerCase() === process.execPath.toLowerCase()) env.ELECTRON_RUN_AS_NODE = "1";
    const child = spawn(runtime, [resolvePiCli(), ...args], { cwd: task.cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const transport = piRpcTransport(child);
    const abort = () => { void transport.stop(); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const state = await transport.command({ type: "get_state" });
      if (state?.model?.provider !== selection.provider || state?.model?.id !== selection.modelId || state.thinkingLevel !== selection.thinkingLevel) {
        throw new Error("Pi did not load the configured Mission model and thinking level");
      }
      const registered = await transport.command({ type: "get_commands" });
      const marker = review ? "beichen-code-review-scope" : "beichen-mission-scope";
      if (!registered?.commands?.some(({ name, sourceInfo }) => name === marker && (!review || pathsEqual(sourceInfo?.path, scopeExtension)))) {
        throw new Error("Pi Mission scope extension did not load");
      }
      // Fail closed: a worker that should carry project rules and hooks never runs without them.
      if (withRules && !registered.commands.some(({ name }) => name === "beichen-workbench-rules")) {
        throw new Error("Pi Mission rules extension did not load");
      }
      signal.throwIfAborted();
      if (review) {
        const command = transport.command;
        transport.command = async (payload, timeout) => payload?.type === "prompt"
          ? review.launch(state.sessionId, () => command(payload, timeout))
          : command(payload, timeout);
      }
      if (policy) transport.policy = policy;
      return transport;
    } catch (error) {
      await transport.stop();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  };
}

module.exports = { createMissionTransportFactory, validSelection, workerParams, DECISION_TOOL, RESULT_TOOL, SHELL_TOOL };
