import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Policy = {
  POWERSHELL_TOOL: string;
  POLICY_COMMAND: string;
  PLAN_BLOCK: string;
  MODE_BLOCK: string;
  normalizePermissionMode(value: unknown): string;
  permissionFor(mode: string, tool: string, input: unknown, cwd?: string): "allow" | "confirm" | "deny";
  prepareTool(tool: string, input: unknown, cwd: string): Promise<string>;
  sensitiveEdits(tool: string, input: unknown, cwd?: string): { path: string; reason: string }[];
  revalidateToolPath(cwd: string, absolute: string, options?: { kind?: "file" | "directory" | "any"; allowMissing?: boolean }):
    Promise<{ root: string; relative: string; absolute: string }>;
  findInWorkspace(pattern: string, directory: string, options: { limit: number }, signal?: AbortSignal, rg?: string): Promise<string[]>;
};
type TextTools = {
  readRange(input: { data: Buffer; path: string; offset?: number; limit?: number; truncation?: { truncated?: boolean; outputLines: number; firstLineExceedsLimit?: boolean } }): {
    startLine: number; totalLines: number; nextOffset: number | null; sha256: string; complete: boolean;
  };
  longLinePage(input: { data: Buffer; startLine: number; totalLines: number }): string;
  assertEditableText(data: Buffer, label: string): void;
  writeFailure(error: unknown, label: string): unknown;
};
type SearchTools = {
  resolveSearchTool(name: "rg", options: { exclude: string[] }): Promise<{ path: string } | undefined>;
  searchToolUnavailableMessage(name: "rg"): string;
};
type WorkspaceSearch = {
  grepWorkspace(input: { cwd: string; target: unknown; rg: string; input: unknown; signal?: AbortSignal }):
    Promise<{ content: { type: "text"; text: string }[]; details: Record<string, unknown> }>;
};
type Preimage = { path: string; sha: string | null };
type Preview = {
  diff: string; truncated: boolean; totalLines: number; preimages: Preimage[];
  files: { path: string; action: string; additions: number; deletions: number; binary?: boolean }[];
  note?: "encoding" | "inexact" | "large";
};
type PreviewTools = {
  previewChange(tool: string, input: unknown, cwd: string): Promise<Preview | undefined>;
  preimagesUnchanged(preimages: Preimage[]): Promise<{ changed?: string }>;
  replacesNonText(file: unknown): Promise<boolean>;
};
// Digests of the files an approved change was previewed against, by tool call.
// workbench-tools.ts reads the same registry for apply_patch.
const APPROVED_PREIMAGES = Symbol.for("beichen.approved-preimages");
const READ_LEDGER = Symbol.for("beichen.read-ledger");
type Seen = { sha: string; complete: boolean };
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
  const { POWERSHELL_TOOL, POLICY_COMMAND, PLAN_BLOCK, MODE_BLOCK, normalizePermissionMode, permissionFor, prepareTool,
    sensitiveEdits, revalidateToolPath, findInWorkspace } = require("../../electron/workbench/permissions.cjs") as Policy;
  const text = require("../../electron/workspace/text-tools.cjs") as TextTools;
  const search = require("../../electron/workspace/search-tools.cjs") as SearchTools;
  const { grepWorkspace } = require("../../electron/workspace/workspace-search.cjs") as WorkspaceSearch;
  const { createPowerShellHost } = require("../../electron/workbench/powershell-host.cjs") as {
    createPowerShellHost(input: { stateDir: string; sessionDatabase: string; helperPath: string }): ShellHost;
  };
  const { previewChange, preimagesUnchanged, replacesNonText } = require("../../electron/workspace/approval-preview.cjs") as PreviewTools;
  const mode = normalizePermissionMode(process.env.BEICHEN_WORKBENCH_PERMISSION_MODE);
  const host = createPowerShellHost({ stateDir: stateDir!, sessionDatabase: sessionDatabase!, helperPath: helperPath! });
  const admitted = new Map<string, { sessionId: string; command: string; network: NetworkPolicy }>();
  const shared = globalThis as typeof globalThis & { [APPROVED_PREIMAGES]?: Map<string, Preimage[]>; [READ_LEDGER]?: Map<string, Seen> };
  const approvedPreimages = shared[APPROVED_PREIMAGES] ??= new Map<string, Preimage[]>();
  // What this Pi process has read of each file: the SHA-256 of the bytes and whether every page was read.
  // workbench-tools.ts updates it after apply_patch and multi_edit.
  const ledger = shared[READ_LEDGER] ??= new Map<string, Seen>();
  const ledgerKey = (file: string) => process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file);
  const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  function remember(file: string, sha: string, complete: boolean) {
    const key = ledgerKey(file);
    ledger.delete(key);
    ledger.set(key, { sha, complete });
    if (ledger.size > 4096) ledger.delete(ledger.keys().next().value!);
  }
  // An approved write or edit runs only against the bytes the card showed.
  async function assertApprovedBytes(id: string) {
    const preimages = approvedPreimages.get(id);
    approvedPreimages.delete(id);
    if (!preimages) return;
    const { changed } = await preimagesUnchanged(preimages);
    if (changed) {
      throw new Error(`文件在批准后被修改，未写入：${changed} · ` +
        `The file changed after it was approved, so nothing was written: ${changed}. Read it again and propose the change anew.`);
    }
  }
  let requestedShell = false;

  // Keep Pi's parameter validation, result formatting and display controls.
  // The external Node runtime cannot resolve package files inside app.asar.
  const bundledSdk = new URL("../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js", import.meta.url);
  const { createEditToolDefinition, createFindToolDefinition, createGrepToolDefinition, createReadToolDefinition,
    createWriteToolDefinition, detectSupportedImageMimeTypeFromFile } =
    await import(bundledSdk.href) as typeof import("@earendil-works/pi-coding-agent");
  const label = (cwd: string, file: string) => path.relative(cwd, file).replaceAll("\\", "/") || path.basename(file);

  // Read keeps Pi's paging contract. The file bytes Pi decoded are captured so
  // details.range describes exactly that window, and every access re-checks the
  // workspace boundary right before the file is opened.
  pi.registerTool({
    ...createReadToolDefinition(process.cwd()),
    async execute(id, params, signal, onUpdate, ctx) {
      let captured: Buffer | undefined;
      const scoped = createReadToolDefinition(ctx.cwd, {
        operations: {
          access: async (file) => {
            await revalidateToolPath(ctx.cwd, file);
            await fs.access(file, fsConstants.R_OK);
          },
          readFile: async (file) => {
            await revalidateToolPath(ctx.cwd, file);
            captured = await fs.readFile(file);
            return captured;
          },
          detectImageMimeType: detectSupportedImageMimeTypeFromFile,
        },
      });
      const result = await scoped.execute(id, params, signal, onUpdate, ctx);
      const first = result.content[0];
      if (!captured || result.content.length !== 1 || first?.type !== "text") return result;
      const details = (result.details ?? {}) as { truncation?: { truncated?: boolean; outputLines: number; firstLineExceedsLimit?: boolean } };
      const offset = typeof params.offset === "number" ? params.offset : undefined;
      const limit = typeof params.limit === "number" ? params.limit : undefined;
      const range = text.readRange({ data: captured, path: label(ctx.cwd, String(params.path)), offset, limit, truncation: details.truncation });
      remember(path.resolve(ctx.cwd, String(params.path)), range.sha256, range.complete);
      const content = details.truncation?.firstLineExceedsLimit
        ? [{ type: "text" as const, text: text.longLinePage({ data: captured, startLine: range.startLine, totalLines: range.totalLines }) }]
        : result.content;
      return { ...result, content, details: { ...details, range } as typeof result.details };
    },
  });
  pi.registerTool({
    ...createWriteToolDefinition(process.cwd()),
    async execute(id, params, signal, onUpdate, ctx) {
      const scoped = createWriteToolDefinition(ctx.cwd, {
        operations: {
          mkdir: async (directory) => {
            await revalidateToolPath(ctx.cwd, directory, { kind: "directory", allowMissing: true });
            await fs.mkdir(directory, { recursive: true });
          },
          writeFile: async (file, content) => {
            await revalidateToolPath(ctx.cwd, file, { allowMissing: true });
            try { await fs.writeFile(file, content, "utf-8"); }
            catch (error) { throw text.writeFailure(error, label(ctx.cwd, file)); }
          },
        },
      });
      return host.withWorkspaceWriteLease(ctx.cwd, async () => {
        await assertApprovedBytes(id);
        // Replacing an existing file needs a complete read of exactly its current bytes.
        const target = path.resolve(ctx.cwd, String(params.path));
        const existing = await fs.readFile(target).catch((error) => error?.code === "ENOENT" ? undefined : Promise.reject(error));
        if (existing) {
          const seen = ledger.get(ledgerKey(target));
          const name = label(ctx.cwd, target);
          if (!seen?.complete) {
            throw new Error(`覆盖已有文件前请先完整读取：${name} · Read the whole file before overwriting it: ${name}. ` +
              "Use read (all pages), then write, or change it with edit.");
          }
          if (seen.sha !== sha256(existing)) {
            throw new Error(`文件在读取后被修改，未覆盖：${name} · The file changed since you read it, so it was not overwritten: ${name}. Read it again first.`);
          }
        }
        const result = await scoped.execute(id, params, signal, onUpdate, ctx);
        remember(target, sha256(Buffer.from(String(params.content ?? ""), "utf8")), true);
        return result;
      });
    },
  });
  pi.registerTool({
    ...createEditToolDefinition(process.cwd()),
    async execute(id, params, signal, onUpdate, ctx) {
      const scoped = createEditToolDefinition(ctx.cwd, {
        operations: {
          access: async (file) => {
            await revalidateToolPath(ctx.cwd, file);
            await fs.access(file, fsConstants.R_OK | fsConstants.W_OK);
          },
          readFile: async (file) => {
            await revalidateToolPath(ctx.cwd, file);
            const data = await fs.readFile(file);
            text.assertEditableText(data, label(ctx.cwd, file));
            return data;
          },
          writeFile: async (file, content) => {
            await revalidateToolPath(ctx.cwd, file);
            try { await fs.writeFile(file, content, "utf-8"); }
            catch (error) { throw text.writeFailure(error, label(ctx.cwd, file)); }
          },
        },
      });
      return host.withWorkspaceWriteLease(ctx.cwd, async () => {
        await assertApprovedBytes(id);
        // A file that changed since the agent read it (the user's editor, a command) is edited as it is now,
        // and the result says so, so the agent does not reason from stale content.
        const target = path.resolve(ctx.cwd, String(params.path));
        const seen = ledger.get(ledgerKey(target));
        const before = seen ? await fs.readFile(target).catch(() => undefined) : undefined;
        const stale = Boolean(seen && before && seen.sha !== sha256(before));
        const result = await scoped.execute(id, params, signal, onUpdate, ctx);
        const after = await fs.readFile(target).catch(() => undefined);
        if (after) remember(target, sha256(after), Boolean(seen?.complete && !stale));
        if (!stale) return result;
        const name = label(ctx.cwd, target);
        const note = `注意：${name} 在你上次读取后已被修改；本次编辑基于其当前内容。 · Note: ${name} changed since you last read it; ` +
          "this edit applied to its current content. Read it again before further changes.";
        const [first, ...rest] = result.content;
        return { ...result, content: first?.type === "text" ? [{ ...first, text: `${first.text}\n\n${note}` }, ...rest] :
          [...result.content, { type: "text" as const, text: note }] };
      });
    },
  });
  // Grep runs the pinned ripgrep build, re-checks every reported file against
  // the workspace boundary and returns exact match ranges in details.matches.
  pi.registerTool({
    ...createGrepToolDefinition(process.cwd()),
    description: "Search file contents for a regex or literal pattern within the current workspace. Returns matching lines as path:line: text (context lines as path-line- text), respects .gitignore, and excludes Git metadata, linked directories and shared hard links. Output is limited to 100 matches by default or 50KB.",
    promptSnippet: "Search workspace file contents for patterns (respects .gitignore)",
    async execute(_id, params, signal, _onUpdate, ctx) {
      const rg = await search.resolveSearchTool("rg", { exclude: [ctx.cwd] });
      if (!rg) throw new Error(search.searchToolUnavailableMessage("rg"));
      signal?.throwIfAborted();
      return grepWorkspace({ cwd: ctx.cwd, target: params.path, rg: rg.path, input: params, signal });
    },
  });
  const find = createFindToolDefinition(process.cwd());
  pi.registerTool({
    ...find,
    description: "Find regular files by glob within the current workspace, including hidden files. Respects .gitignore; directory links, Git metadata, node_modules and shared hard links are excluded. Paths are returned relative to the search directory in sorted order.",
    promptSnippet: "Find workspace files by glob (respects .gitignore)",
    async execute(id, params, signal, onUpdate, ctx) {
      const rg = await search.resolveSearchTool("rg", { exclude: [ctx.cwd] });
      const scoped = createFindToolDefinition(ctx.cwd, {
        operations: {
          exists: async (location) => {
            const input = { path: location };
            await prepareTool("find", input, ctx.cwd);
            return true;
          },
          glob: (pattern, location, options) => findInWorkspace(pattern, location, options, signal, rg?.path),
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
    // Classify on the model's original arguments, before prepareTool rewrites
    // paths to their checked absolute form.
    let decision = permissionFor(mode, event.toolName, event.input, ctx.cwd);
    const sensitive = decision === "confirm" ? sensitiveEdits(event.toolName, event.input, ctx.cwd) : [];
    approvedPreimages.delete(event.toolCallId);
    if (ctx.mode !== "rpc" || decision === "deny") {
      return { block: true, reason: ctx.mode === "rpc" && mode === "plan" ? PLAN_BLOCK : MODE_BLOCK };
    }
    try {
      const summary = await prepareTool(event.toolName, event.input, ctx.cwd);
      // Manual-mode cards show the exact change. Replacing a file that is not UTF-8 text, or writing text
      // that already contains U+FFFD replacement characters, asks explicitly in every mode but Bypass.
      const writes = ["write", "edit", "multi_edit", "apply_patch"].includes(event.toolName);
      const replacement = event.toolName === "write" && typeof (event.input as { content?: unknown }).content === "string" &&
        ((event.input as { content: string }).content).includes("�");
      if (event.toolName === "write" && decision === "allow" && mode !== "bypass" &&
        (replacement || await replacesNonText((event.input as { path?: string }).path))) decision = "confirm";
      const preview = writes && decision === "confirm" ? await previewChange(event.toolName, event.input, ctx.cwd).catch(() => undefined) : undefined;
      let network: NetworkPolicy = "blocked";
      if (event.toolName === POWERSHELL_TOOL) {
        const availability = await host.inspect(scope(ctx));
        if (!availability.shell.available) return { block: true, reason: availability.shell.reason || "原生隔离不可用。 · Native isolation is unavailable." };
        // The explicit grant for this exact session decides the token this call may use.
        network = (await host.networkPolicy(scope(ctx)).catch(() => ({ policy: "blocked" as const }))).policy;
      }
      if (decision === "confirm") {
        // The desktop approval card parses this layout: a question line, the operation summary,
        // optional "敏感文件 · Sensitive:" lines and, for PowerShell, the network token line.
        const notes = sensitive.map((item) => `敏感文件 · Sensitive: ${item.path} (${item.reason})`);
        const networkLine = event.toolName !== POWERSHELL_TOOL ? [] : [network === "internet-client" ?
          "网络 · Network: Internet 客户端 / Internet client (S-1-15-3-1)" : "网络 · Network: 已阻止 / Blocked"];
        // "预览 · Preview:" names why no exact diff is shown or why the card asks; the diff block comes last.
        const previewNotes = [...(preview?.note ? [`预览 · Preview: ${preview.note}`] : []), ...(replacement ? ["预览 · Preview: replacement-character"] : [])];
        const diffBlock = preview?.diff ? ["", "差异 · Diff:", preview.diff,
          ...(preview.truncated ? [`… 差异已截断 · Diff truncated (${preview.totalLines})`] : [])] : [];
        const confirmed = ctx.hasUI && await ctx.ui.confirm(`工作台权限 · ${event.toolName === POWERSHELL_TOOL ? "PowerShell" : event.toolName}`,
          [`允许这一次操作？`, "", summary, ...(notes.length ? ["", ...notes] : []), ...(networkLine.length ? ["", ...networkLine] : []),
            ...(previewNotes.length ? ["", ...previewNotes] : []), ...diffBlock].join("\n"), { signal: ctx.signal });
        if (!confirmed) return { block: true, reason: "操作未获得本次授权。 · This operation was not approved." };
        if (preview?.preimages.length) {
          approvedPreimages.set(event.toolCallId, preview.preimages);
          // multi_edit verifies the approved revision itself, atomically with the write.
          if (event.toolName === "multi_edit") {
            const key = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
            const files = (event.input as { files?: { path?: string; revision?: string }[] }).files ?? [];
            for (const file of files) {
              const sha = typeof file.path === "string" ? preview.preimages.find((item) => key(item.path) === key(path.resolve(ctx.cwd, file.path!)))?.sha : undefined;
              if (sha && !file.revision) file.revision = sha;
            }
          }
        }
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
