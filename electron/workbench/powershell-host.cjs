"use strict";

const { getActivePrivacyGate } = require("../local-compute/privacy-gate.cjs");

const fs = require("node:fs/promises");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createSandboxRunner } = require("../sandbox/windows-sandbox.cjs");
const { createNetworkPolicyStore } = require("../sandbox/network-policy.cjs");
const { createExecutionAudit } = require("../sandbox/execution-audit.cjs");
const { decodePowerShellStreams } = require("../sandbox/console-text.cjs");
const { createSandboxEnvironmentStore, effectiveSandboxEnvironment } = require("../sandbox/sandbox-environment.cjs");
const { createToolchainAccess } = require("../sandbox/toolchain-access.cjs");
const { createWorktreeService } = require("../workspace/worktree-service.cjs");
const { isInside, pathKey, realDirectory, statIfPresent } = require("../workspace/workspace-paths.cjs");

const SESSION_ID = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
const MAX_SCRIPT_BYTES = 12_000; // The UTF-16 base64 command must fit CreateProcessW.
const WORKTREE_REQUIRED = "当前会话尚未绑定受控 Git 工作树。请创建新的工作树会话或从现有会话创建工作树分叉。";
const PERMISSION_MODES = new Set(["manual", "accept-edits", "plan", "auto", "bypass"]);

const WORKSPACE_ID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const SCRIPT_PREFIX = Object.freeze([
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  // Ask for UTF-8 output where the language mode allows it. In the sandbox's Constrained Language mode
  // this is refused and the host decodes the console code page instead (electron/sandbox/console-text.cjs).
  "try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }",
  "try { $OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }",
  "New-PSDrive -Name Beichen -PSProvider FileSystem -Root ([Environment]::CurrentDirectory) -Scope Global | Out-Null",
  "Set-Location Beichen:",
]);
// The agent's command runs inline (a script block would reset $?). When its
// last statement is a native program that failed, Windows PowerShell 5.1
// would exit 1; this exits with that program's own code instead. A blank line
// first ends a trailing line continuation in the command.
const SCRIPT_STATUS = "if (-not $?) { if ($LASTEXITCODE -is [int] -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; exit 1 }";

// workspaceBinding: a background worker (a Mission Executor) is bound by the
// app that launched it to exactly one managed worktree. Its Pi session is not
// in the desktop session catalog, so the binding replaces that lookup; the
// registry, the worktree root and the sandbox checks below still apply.
function createPowerShellHost({ stateDir, sessionDatabase, helperPath, workspaceBinding }) {
  if (workspaceBinding !== undefined && (typeof workspaceBinding?.workspaceId !== "string" || !WORKSPACE_ID.test(workspaceBinding.workspaceId))) {
    throw new Error("Invalid managed worktree binding");
  }
  const registry = createWorktreeService({ stateDir });
  const managedRoot = path.join(stateDir, "git-worktrees");
  const nativeState = path.join(stateDir, "native-isolation");
  const runner = createSandboxRunner({
    stateDir: nativeState,
    helperPath,
    managedWorktrees: { root: managedRoot, status: registry.status, checkPointer: registry.checkPointer },
  });
  // Both stores live in app-owned workspace state. The desktop host writes the
  // explicit network grant; this host re-reads it immediately before launch.
  const networkPolicies = createNetworkPolicyStore(path.join(stateDir, "execution-policy"));
  const audit = createExecutionAudit(path.join(stateDir, "execution-policy"));
  // Inherited variables and allowed toolchain folders (Settings → Safety), read again before every launch.
  const sandboxEnvironmentStore = createSandboxEnvironmentStore(path.join(stateDir, "execution-policy"));
  let toolchainAccess;
  const executable = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

  async function sessionWorkspace(sessionId, cwd) {
    if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new Error("当前会话身份无法核验");
    let workspaceId = workspaceBinding?.workspaceId;
    if (!workspaceId) {
      const info = await statIfPresent(sessionDatabase);
      if (!info?.isFile() || info.isSymbolicLink()) throw new Error(WORKTREE_REQUIRED);
      const database = new DatabaseSync(sessionDatabase, { readOnly: true });
      try {
        workspaceId = database.prepare("SELECT workspace_id FROM session_metadata WHERE id = ?").get(sessionId)?.workspace_id;
      } finally {
        database.close();
      }
    }
    if (!workspaceId) throw new Error(WORKTREE_REQUIRED);
    const worktree = await registry.status({ workspaceId });
    if (!worktree.exists || !worktree.registered || !worktree.branchMatches) throw new Error("当前会话的工作树登记已失效");
    const [root, directory] = await Promise.all([realDirectory(worktree.cwd), realDirectory(cwd)]);
    if (pathKey(root) !== pathKey(directory) && !isInside(root, directory)) throw new Error("当前会话目录与受控工作树不一致");
    return { workspaceId, root, relativeCwd: path.relative(root, directory) };
  }

  // The user's explicit grant for this exact session and Worktree, together
  // with the native token shape this host can actually produce for it.
  async function networkPolicy({ sessionId, cwd }) {
    const scope = await sessionWorkspace(sessionId, cwd);
    const grant = networkPolicies.effective({ sessionId, workspaceId: scope.workspaceId, root: scope.root });
    if (grant.policy !== "internet-client") return { policy: "blocked", granted: "blocked", workspaceId: scope.workspaceId };
    const privacyGate = getActivePrivacyGate();
    if (privacyGate && privacyGate.resolveSandboxNetwork(grant.policy) !== "internet-client") {
      return {
        policy: "blocked",
        granted: "internet-client",
        grantId: grant.grantId,
        workspaceId: scope.workspaceId,
        reason: "airgap_sandbox_network_locked",
      };
    }
    const native = await runner.getNetworkCapabilities().catch((error) => ({ internetClient: false, reason: error.message }));
    return native.internetClient ?
      { policy: "internet-client", granted: "internet-client", grantId: grant.grantId, workspaceId: scope.workspaceId,
        capabilitySid: native.capabilitySid } :
      { policy: "blocked", granted: "internet-client", grantId: grant.grantId, workspaceId: scope.workspaceId,
        reason: native.reason || "native_internet_client_unavailable" };
  }

  async function inspect({ sessionId, cwd }) {
    if (process.platform !== "win32" || process.arch !== "x64") {
      return { managedWorktree: false, shell: { available: false, reason: "当前宿主缺少 Windows x64 原生隔离运行时。" } };
    }
    let scope;
    try {
      scope = await sessionWorkspace(sessionId, cwd);
      const capabilities = await runner.getCapabilities();
      const installed = await fs.stat(executable);
      if (!installed.isFile() || !capabilities.available) {
        return { managedWorktree: true, shell: { available: false, reason: capabilities.reason || "Windows PowerShell 不可用。" } };
      }
      return { managedWorktree: true, shell: { available: true } };
    } catch (error) {
      return { managedWorktree: Boolean(scope), shell: { available: false, reason: error.message } };
    }
  }

  async function run({ sessionId, cwd, command, signal, network = "blocked", permissionMode = "auto" }) {
    if (typeof command !== "string" || !command.trim() || command.includes("\0") ||
      Buffer.byteLength(command, "utf16le") > MAX_SCRIPT_BYTES) throw new Error("PowerShell 命令无效或超过 Windows 启动长度");
    if (network !== "blocked" && network !== "internet-client") throw new Error("PowerShell 网络策略无效");
    signal?.throwIfAborted();
    const scope = await sessionWorkspace(sessionId, cwd);
    const capabilities = await runner.getCapabilities();
    if (!capabilities.available) {
      throw new Error(`无法启动原生隔离。请重新构建 Windows 隔离组件：${capabilities.reason}`);
    }
    // Internet client access needs both the approval admitted for this call
    // and the current grant. Revocation therefore applies to the next launch.
    const privacyGate = getActivePrivacyGate();
    const gatedRequest = privacyGate ? privacyGate.resolveSandboxNetwork(network) : network;
    const current = gatedRequest === "internet-client" ? await networkPolicy({ sessionId, cwd }) : { policy: "blocked", granted: "blocked" };
    const effective = gatedRequest === "internet-client" && current.policy === "internet-client"
      ? (privacyGate ? privacyGate.resolveSandboxNetwork("internet-client") : "internet-client")
      : "blocked";
    const sandbox = await effectiveSandboxEnvironment(sandboxEnvironmentStore);
    signal?.throwIfAborted();
    const auditId = audit.begin({ sessionId, workspaceId: scope.workspaceId, command,
      permissionMode: PERMISSION_MODES.has(permissionMode) ? permissionMode : "auto",
      network: { requested: network, granted: current.granted, effective, grantId: current.grantId }, sandbox: sandbox.summary });
    const script = [...SCRIPT_PREFIX, command, "", SCRIPT_STATUS].join("\n");
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    let result;
    try {
      result = await runner.runManaged({
        workspaceId: scope.workspaceId, relativeCwd: scope.relativeCwd, executable,
        args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], signal, network: effective,
        environment: sandbox.environment,
      }).result;
      // PowerShell's own errors arrive as CLIXML on stderr; show them as a console would.
      result = { ...result, stderr: decodePowerShellStreams(result.stderr, {
        lineOffset: SCRIPT_PREFIX.length, hidden: [...SCRIPT_PREFIX, "", SCRIPT_STATUS],
      }) };
    } catch (error) {
      try { audit.finish(auditId, { outcome: signal?.aborted ? "cancelled" : "failed", reason: error?.message }); }
      catch { /* The launch failure is reported to the caller either way. */ }
      throw error;
    }
    try {
      audit.finish(auditId, { outcome: result.cancelled ? "cancelled" : "completed", exitCode: result.exitCode,
        token: { appContainer: result.appContainer, jobAssigned: result.jobAssigned, network: result.network,
          capabilityCount: result.capabilityCount, networkCapabilitySid: result.networkCapabilitySid },
        stdoutBytes: result.stdoutBytes, stderrBytes: result.stderrBytes, truncated: result.truncated });
    } catch { /* The verified native result is authoritative even if its audit completion is delayed. */ }
    return { ...result, auditId, networkGranted: current.granted, sandbox: sandbox.summary };
  }

  // The current environment policy (no probes), for the effective-rules view.
  async function sandboxEnvironmentSummary() {
    return (await effectiveSandboxEnvironment(sandboxEnvironmentStore)).summary;
  }

  // Settings → Safety → Sandbox tools (discovery, consent, grants) runs in the desktop process.
  function sandboxToolchains() {
    toolchainAccess ??= createToolchainAccess({ runner, store: sandboxEnvironmentStore });
    return toolchainAccess;
  }

  function executionAudit({ sessionId, workspaceId }, limit) {
    return audit.list({ sessionId, workspaceId }, limit);
  }

  function setNetworkPolicy(scope, policy) {
    return networkPolicies.set(scope, policy);
  }

  function networkEvents(scope, limit) {
    return networkPolicies.events(scope, limit);
  }

  async function withWorkspaceWriteLease(cwd, operation) {
    if (process.platform !== "win32" || process.arch !== "x64") return operation();
    const root = await realDirectory(cwd);
    const overlaps = (directory) => pathKey(root) === pathKey(directory) || isInside(directory, root) || isInside(root, directory);
    if (!overlaps(managedRoot) || (!await statIfPresent(helperPath) && !await statIfPresent(nativeState))) return operation();
    const worktrees = await registry.list();
    const ids = worktrees.filter((item) => item.phase === "active" && overlaps(item.cwd)).map((item) => item.workspaceId).sort();
    return ids.reduceRight((next, id) => () => runner.withManagedWorktreeLease(id, next), operation)();
  }

  return { inspect, run, networkPolicy, setNetworkPolicy, networkEvents, executionAudit, sessionWorkspace, sandboxEnvironmentSummary, sandboxToolchains,
    getNetworkCapabilities: runner.getNetworkCapabilities, withWorkspaceWriteLease, withManagedWorktreeLease: runner.withManagedWorktreeLease };
}

module.exports = { createPowerShellHost };
