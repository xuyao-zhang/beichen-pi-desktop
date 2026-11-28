import { createRequire } from "node:module";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Policy = {
  POWERSHELL_TOOL: string;
  POLICY_COMMAND: string;
  normalizePermissionMode(value: unknown): string;
  permissionFor(mode: string, tool: string, input: unknown): "allow" | "confirm" | "deny";
  prepareTool(tool: string, input: unknown, cwd: string): Promise<string>;
  findInWorkspace(pattern: string, directory: string, options: { limit: number }, signal?: AbortSignal): Promise<string[]>;
};
type NetworkPolicy = "blocked" | "internet-client";
type ShellResult = {
  exitCode: number;
  cancelled: boolean;
  appContainer: boolean;
  jobAssigned: boolean;
  network?: NetworkPolicy;
  capabilityCount?: number;
  networkCapabilitySid?: string | null;
  auditId?: string;
  stdout: string;
  stderr: string;
  stdoutBytes: number;
  stderrBytes: number;
  truncated: boolean;
};
type ShellHost = {
  inspect(input: { sessionId: string; cwd: string }): Promise<{ shell: { available: boolean; reason?: string } }>;
  run(input: { sessionId: string; cwd: string; command: string; signal?: AbortSignal; network: NetworkPolicy; permissionMode: string }): Promise<ShellResult>;
  networkPolicy(input: { sessionId: string; cwd: string }): Promise<{ policy: NetworkPolicy; granted: NetworkPolicy; reason?: string }>;
  withWorkspaceWriteLease<T>(cwd: string, operation: () => Promise<T>): Promise<T>;
};

function scope(ctx: ExtensionContext) {
  return { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd };
}

export default async function workbenchPermissions(pi: ExtensionAPI) {
  const stateDir = process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE;
  const sessionDatabase = process.env.BEICHEN_WORKBENCH_SESSION_DATABASE;
  const helperPath = process.env.BEICHEN_WORKBENCH_SANDBOX_HELPER;
  if (![stateDir, sessionDatabase, helperPath].every((value) => typeof value === "string" && path.isAbsolute(value))) {
    throw new Error("受控工作台启动配置无效");
  }
  const require = createRequire(import.meta.url);
  const { POWERSHELL_TOOL, POLICY_COMMAND, normalizePermissionMode, permissionFor, prepareTool, findInWorkspace } =
    require("../../electron/workbench/permissions.cjs") as Policy;
  const { createPowerShellHost } = require("../../electron/workbench/powershell-host.cjs") as {
    createPowerShellHost(input: { stateDir: string; sessionDatabase: string; helperPath: string }): ShellHost;
  };
  const mode = normalizePermissionMode(process.env.BEICHEN_WORKBENCH_PERMISSION_MODE);
  const host = createPowerShellHost({ stateDir: stateDir!, sessionDatabase: sessionDatabase!, helperPath: helperPath! });
  const admitted = new Map<string, { sessionId: string; command: string; network: NetworkPolicy }>();
  let requestedShell = false;

  // Keep Pi's parameter validation, result formatting and display controls.
  // The external Node runtime cannot resolve package files inside app.asar.
  const bundledSdk = new URL("../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js", import.meta.url);
  const { createEditToolDefinition, createFindToolDefinition, createWriteToolDefinition } =
    await import(bundledSdk.href) as typeof import("@earendil-works/pi-coding-agent");
  pi.registerTool({
    ...createWriteToolDefinition(process.cwd()),
    async execute(id, params, signal, onUpdate, ctx) {
      return host.withWorkspaceWriteLease(ctx.cwd, () => createWriteToolDefinition(ctx.cwd).execute(id, params, signal, onUpdate, ctx));
    },
  });
  pi.registerTool({
    ...createEditToolDefinition(process.cwd()),
    async execute(id, params, signal, onUpdate, ctx) {
      return host.withWorkspaceWriteLease(ctx.cwd, () => createEditToolDefinition(ctx.cwd).execute(id, params, signal, onUpdate, ctx));
    },
  });
  const find = createFindToolDefinition(process.cwd());
  pi.registerTool({
    ...find,
    description: "Find regular files by glob within the current workspace. Directory links, Git metadata and node_modules are excluded.",
    promptSnippet: "Find workspace files by glob",
    async execute(id, params, signal, onUpdate, ctx) {
      const scoped = createFindToolDefinition(ctx.cwd, {
        operations: {
          exists: async (location) => {
            const input = { path: location };
            await prepareTool("find", input, ctx.cwd);
            return true;
          },
          glob: (pattern, location, options) => findInWorkspace(pattern, location, options, signal),
        },
      });
      return scoped.execute(id, params, signal, onUpdate, ctx);
    },
  });

  pi.registerTool({
    name: POWERSHELL_TOOL,
    label: "Isolated PowerShell",
    description: "Run PowerShell inside the current session's app-managed Git Worktree with Windows AppContainer isolation. Shared Git metadata and outside workspace files are unavailable. stdout, stderr and the exit code are returned.",
    promptSnippet: "Run PowerShell in the managed Worktree sandbox",
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: { command: { type: "string", minLength: 1, maxLength: 6_000 } },
      required: ["command"],
      additionalProperties: false,
    },
    async execute(id, { command }, signal, _onUpdate, ctx) {
      const permit = admitted.get(id);
      admitted.delete(id);
      const current = scope(ctx);
      if (!permit || ctx.mode !== "rpc" || permit.sessionId !== current.sessionId || permit.command !== command) {
        throw new Error("PowerShell 操作没有当前会话的一次性授权");
      }
      signal?.throwIfAborted();
      const result = await host.run({ ...current, command, signal, network: permit.network, permissionMode: mode });
      const standard = [result.stdout, result.stderr].filter(Boolean).join("\n");
      const text = result.cancelled ? "受控 PowerShell 已停止" : `受控 PowerShell 退出码 ${result.exitCode}`;
      return {
        content: [{ type: "text", text: [text, standard, result.truncated ? "输出超过保留上限。" : ""].filter(Boolean).join("\n") }],
        details: {
          exitCode: result.exitCode, cancelled: result.cancelled, kernelIsolation: result.appContainer && result.jobAssigned,
          network: result.network ?? "blocked", capabilityCount: result.capabilityCount ?? 0,
          networkCapabilitySid: result.networkCapabilitySid ?? null, auditId: result.auditId,
          stdoutBytes: result.stdoutBytes, stderrBytes: result.stderrBytes, truncated: result.truncated,
        },
      };
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    admitted.clear();
    const active = pi.getActiveTools();
    requestedShell ||= active.includes(POWERSHELL_TOOL);
    if (mode === "plan") {
      pi.setActiveTools(active.filter((name) => permissionFor(mode, name, undefined) !== "deny"));
    } else if (requestedShell) {
      const { shell } = await host.inspect(scope(ctx));
      if (!shell.available && active.includes(POWERSHELL_TOOL)) {
        pi.setActiveTools(active.filter((name) => name !== POWERSHELL_TOOL));
      } else if (shell.available && !active.includes(POWERSHELL_TOOL)) {
        pi.setActiveTools([...active, POWERSHELL_TOOL]);
      }
    }
  });
  pi.on("agent_end", () => { admitted.clear(); });

  pi.on("tool_call", async (event, ctx) => {
    admitted.delete(event.toolCallId);
    const decision = permissionFor(mode, event.toolName, event.input);
    if (ctx.mode !== "rpc" || decision === "deny") return { block: true, reason: "当前权限模式不允许此工具操作。" };
    try {
      const summary = await prepareTool(event.toolName, event.input, ctx.cwd);
      let network: NetworkPolicy = "blocked";
      if (event.toolName === POWERSHELL_TOOL) {
        const availability = await host.inspect(scope(ctx));
        if (!availability.shell.available) return { block: true, reason: availability.shell.reason || "原生隔离不可用。" };
        // The explicit grant for this exact session decides the token this call may use.
        network = (await host.networkPolicy(scope(ctx)).catch(() => ({ policy: "blocked" as const }))).policy;
      }
      if (decision === "confirm") {
        const networkLine = event.toolName !== POWERSHELL_TOOL ? "" : network === "internet-client" ?
          "\n\n网络 · Network: Internet 客户端 / Internet client (S-1-15-3-1)" : "\n\n网络 · Network: 已阻止 / Blocked";
        const confirmed = ctx.hasUI && await ctx.ui.confirm(`工作台权限 · ${event.toolName === POWERSHELL_TOOL ? "PowerShell" : event.toolName}`,
          `允许这一次操作？\n\n${summary}${networkLine}`, { signal: ctx.signal });
        if (!confirmed) return { block: true, reason: "操作未获得本次授权。" };
      }
      ctx.signal?.throwIfAborted();
      if (event.toolName === POWERSHELL_TOOL) admitted.set(event.toolCallId, { sessionId: scope(ctx).sessionId, command: summary, network });
    } catch (error) {
      return { block: true, reason: error instanceof Error ? error.message : String(error) };
    }
  });

  pi.registerCommand(POLICY_COMMAND, {
    description: "Verify the built-in workbench permission policy is active.",
    handler: async () => {},
  });
}
