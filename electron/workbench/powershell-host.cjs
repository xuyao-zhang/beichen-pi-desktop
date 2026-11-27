"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createSandboxRunner } = require("../sandbox/windows-sandbox.cjs");
const { createWorktreeService } = require("../workspace/worktree-service.cjs");
const { isInside, pathKey, realDirectory, statIfPresent } = require("../workspace/workspace-paths.cjs");

const SESSION_ID = /^[a-z\d](?:[a-z\d._-]{0,126}[a-z\d])?$/i;
const MAX_SCRIPT_BYTES = 12_000; // The UTF-16 base64 command must fit CreateProcessW.
const WORKTREE_REQUIRED = "当前会话尚未绑定受控 Git 工作树。请创建新的工作树会话或从现有会话创建工作树分叉。";

function createPowerShellHost({ stateDir, sessionDatabase, helperPath }) {
  const registry = createWorktreeService({ stateDir });
  const managedRoot = path.join(stateDir, "git-worktrees");
  const nativeState = path.join(stateDir, "native-isolation");
  const runner = createSandboxRunner({
    stateDir: nativeState,
    helperPath,
    managedWorktrees: { root: managedRoot, status: registry.status },
  });
  const executable = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

  async function sessionWorkspace(sessionId, cwd) {
    if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new Error("当前会话身份无法核验");
    const info = await statIfPresent(sessionDatabase);
    if (!info?.isFile() || info.isSymbolicLink()) throw new Error(WORKTREE_REQUIRED);
    const database = new DatabaseSync(sessionDatabase, { readOnly: true });
    let workspaceId;
    try {
      workspaceId = database.prepare("SELECT workspace_id FROM session_metadata WHERE id = ?").get(sessionId)?.workspace_id;
    } finally {
      database.close();
    }
    if (!workspaceId) throw new Error(WORKTREE_REQUIRED);
    const worktree = await registry.status({ workspaceId });
    if (!worktree.exists || !worktree.registered || !worktree.branchMatches) throw new Error("当前会话的工作树登记已失效");
    const [root, directory] = await Promise.all([realDirectory(worktree.cwd), realDirectory(cwd)]);
    if (pathKey(root) !== pathKey(directory) && !isInside(root, directory)) throw new Error("当前会话目录与受控工作树不一致");
    return { workspaceId, relativeCwd: path.relative(root, directory) };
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

  async function run({ sessionId, cwd, command, signal }) {
    if (typeof command !== "string" || !command.trim() || command.includes("\0") ||
      Buffer.byteLength(command, "utf16le") > MAX_SCRIPT_BYTES) throw new Error("PowerShell 命令无效或超过 Windows 启动长度");
    signal?.throwIfAborted();
    const scope = await sessionWorkspace(sessionId, cwd);
    const capabilities = await runner.getCapabilities();
    if (!capabilities.available) {
      throw new Error(`无法启动原生隔离。请重新构建 Windows 隔离组件：${capabilities.reason}`);
    }
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      "New-PSDrive -Name Beichen -PSProvider FileSystem -Root ([Environment]::CurrentDirectory) -Scope Global | Out-Null",
      "Set-Location Beichen:",
      command,
    ].join("\n");
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    return runner.runManaged({
      ...scope, executable, args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], signal,
    }).result;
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

  return { inspect, run, withWorkspaceWriteLease, withManagedWorktreeLease: runner.withManagedWorktreeLease };
}

module.exports = { createPowerShellHost };
