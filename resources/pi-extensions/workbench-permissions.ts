import { createHash } from "node:crypto";
import { constants as fsConstants, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isZone2TailActive, setZone2Segment } from "./kv-prefix-probe.ts";

function isAirGappedRuntime(): boolean {
  const modeFile = process.env.BEICHEN_PRIVACY_MODE_FILE;
  if (modeFile) {
    try {
      const parsed = JSON.parse(readFileSync(modeFile, "utf8")) as { mode?: unknown };
      if (parsed?.mode === "air-gapped") return true;
      if (parsed?.mode === "hybrid" || parsed?.mode === "cloud") return false;
    } catch {
      // Fall back to static launch env var.
    }
  }
  return process.env.BEICHEN_PRIVACY_MODE === "air-gapped";
}

type Policy = {
  POWERSHELL_TOOL: string;
  SUBMIT_PLAN_TOOL: string;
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

type Rules = { deny: string[]; ask: string[]; allow: string[] };
type ApprovedPlan = {
  id: string;
  title: string;
  summary: string;
  steps: string[];
  updatedAt: number;
  sessionId: string | null;
  needsReinjection?: boolean;
  compactedAt?: number;
};
type ModeChannel = {
  effectiveMode(file: string | undefined, sessionId: string, launchMode: string): { mode: string; seq: number; rules: Rules };
  takeComment(file: string | undefined, approvalId: string): string | undefined;
  readChannelPlan(file: string | undefined): ApprovedPlan | undefined;
};
type PlanHelpers = {
  extractPlanSummary(title: string | undefined, markdown: string, options?: { id?: string; sessionId?: string | null; updatedAt?: number }): ApprovedPlan;
  formatPlanReinjection(plan: ApprovedPlan): string;
};
type RuleEngine = {
  applyRules(rules: Rules, decision: "allow" | "confirm" | "deny", input: { tool: string; input: unknown; cwd: string; sensitive: boolean }):
    { decision: "allow" | "confirm" | "deny"; effect?: "deny" | "ask" | "allow"; rule?: string };
};
type PlanArtifacts = {
  openNativeArtifactStore(databasePath: string, stateDirectory: string): {
    publish(scope: unknown, input: unknown): Promise<{ id: string; revision: number }>;
    close(): void;
  };
  resolveArtifactScope(databasePath: string, root: string, sessionId: string, taskId?: string): Promise<unknown>;
};
type PlanDecision = { decision: "accept-edits" | "manual" | "keep-planning"; feedback?: string };

// The desktop's plan card. The title carries the stored artifact, the editor text is the plan.
const PLAN_TITLE = "北辰计划 · Plan";
// A permission card the extension settled itself because the mode changed while it was open.
const APPROVAL_STATUS = "beichen.approval";
const APPROVAL_LINE = "审批 · Approval: ";
const PLAN_LIMIT = 48 * 1024;

function scope(ctx: ExtensionContext) {
  return { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd };
}

// Markdown → the plan artifact shape (overview plus one section per top-level heading).
function planArtifactContent(title: string, plan: string) {
  const lines = plan.replace(/\r\n/g, "\n").split("\n");
  const sections: { id: string; title: string; body: string }[] = [];
  const overview: string[] = [];
  let current: { title: string; body: string[] } | undefined;
  // Sections start at the outermost heading level below the document title (## when the plan has a # title).
  const levels = lines.map((line) => /^(#{1,3})\s+\S/.exec(line)?.[1].length ?? 0);
  const split = levels.some((level) => level === 2) ? 2 : levels.some((level) => level === 3) ? 3 : 1;
  for (const [index, line] of lines.entries()) {
    const heading = levels[index] === split ? /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (levels[index] && levels[index] < split && !current) continue;
    if (heading) {
      if (current) sections.push({ id: `s${sections.length + 1}`, title: current.title, body: current.body.join("\n").trim() || current.title });
      current = { title: heading[1].slice(0, 400), body: [] };
    } else if (current) current.body.push(line);
    else overview.push(line);
  }
  if (current) sections.push({ id: `s${sections.length + 1}`, title: current.title, body: current.body.join("\n").trim() || current.title });
  const clip = (value: string, bytes: number) => {
    const buffer = Buffer.from(value, "utf8");
    return buffer.length <= bytes ? value : buffer.subarray(0, bytes - 8).toString("utf8").replace(/�+$/, "") + "\n…";
  };
  const intro = overview.join("\n").trim();
  return {
    overview: clip(intro || title, 16_000),
    sections: (sections.length ? sections : [{ id: "s1", title, body: plan.trim() }]).slice(0, 80)
      .map((section) => ({ ...section, body: clip(section.body, 24_000) })),
  };
}

export default async function workbenchPermissions(pi: ExtensionAPI) {
  const stateDir = process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE;
  const sessionDatabase = process.env.BEICHEN_WORKBENCH_SESSION_DATABASE;
  const helperPath = process.env.BEICHEN_WORKBENCH_SANDBOX_HELPER;
  if (![stateDir, sessionDatabase, helperPath].every((value) => typeof value === "string" && path.isAbsolute(value))) {
    throw new Error("受控工作台启动配置无效");
  }
  const require = createRequire(import.meta.url);
  const { POWERSHELL_TOOL, SUBMIT_PLAN_TOOL, POLICY_COMMAND, PLAN_BLOCK, MODE_BLOCK, normalizePermissionMode, permissionFor, prepareTool,
    sensitiveEdits, revalidateToolPath, findInWorkspace } = require("../../electron/workbench/permissions.cjs") as Policy;
  const { effectiveMode, takeComment, readChannelPlan } = require("../../electron/workbench/permission-mode-channel.cjs") as ModeChannel;
  const { extractPlanSummary, formatPlanReinjection } = require("../../electron/workbench/permission-modes.cjs") as PlanHelpers;
  const { applyRules } = require("../../electron/workbench/permission-rules.cjs") as RuleEngine;
  const text = require("../../electron/workspace/text-tools.cjs") as TextTools;
  const search = require("../../electron/workspace/search-tools.cjs") as SearchTools;
  const { grepWorkspace } = require("../../electron/workspace/workspace-search.cjs") as WorkspaceSearch;
  const { createPowerShellHost } = require("../../electron/workbench/powershell-host.cjs") as {
    createPowerShellHost(input: { stateDir: string; sessionDatabase: string; helperPath: string }): ShellHost;
  };
  const { previewChange, preimagesUnchanged, replacesNonText } = require("../../electron/workspace/approval-preview.cjs") as PreviewTools;
  // The launch mode applies only without the desktop's mode channel (Mission workers, fixtures). With the channel,
  // the mode is read again on every tool call and turn, so a change in the desktop applies without restarting Pi.
  const launchMode = normalizePermissionMode(process.env.BEICHEN_WORKBENCH_PERMISSION_MODE);
  const channelFile = process.env.BEICHEN_WORKBENCH_PERMISSION_CHANNEL || undefined;
  if (channelFile !== undefined && !path.isAbsolute(channelFile)) throw new Error("受控工作台启动配置无效");
  const modeOf = (ctx: ExtensionContext) => effectiveMode(channelFile, ctx.sessionManager.getSessionId(), launchMode);
  const host = createPowerShellHost({ stateDir: stateDir!, sessionDatabase: sessionDatabase!, helperPath: helperPath! });
  const admitted = new Map<string, { sessionId: string; command: string; network: NetworkPolicy; mode: string }>();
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
      const result = await host.run({ ...current, command, signal, network: permit.network, permissionMode: permit.mode });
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

  // Plan offers only what Plan allows plus beichen_submit_plan; leaving Plan brings the hidden tools back.
  // When KV-cache Zone 2 tail bus is active, keep tools[] canonically sorted in Zone 0 without stripping
  // schemas on Plan toggle — Plan mode is enforced strictly at the tool_call gate + Zone 2 line (VETO-2 / KV-4).
  let requestedPlan = false;
  let toolsMode: string | undefined;
  const planHidden = new Set<string>();
  function applyTools(mode: string, sessionId?: string) {
    const active = pi.getActiveTools();
    if (isZone2TailActive()) {
      const canonical = [...new Set([...active, ...planHidden, ...(requestedPlan ? [SUBMIT_PLAN_TOOL] : [])])].sort();
      planHidden.clear();
      toolsMode = mode;
      if (canonical.length !== active.length || canonical.some((name, index) => name !== active[index])) {
        pi.setActiveTools(canonical);
      }
      setZone2Segment(
        sessionId,
        "plan-mode",
        mode === "plan"
          ? "[Plan mode active: read-only inspection only; edits and mutating commands are blocked at tool_call gate. Call beichen_submit_plan when ready.]"
          : null,
      );
      return;
    }
    let next: string[];
    if (mode === "plan") {
      for (const name of active) if (permissionFor("plan", name, undefined) === "deny") planHidden.add(name);
      next = active.filter((name) => !planHidden.has(name));
      if (requestedPlan && !next.includes(SUBMIT_PLAN_TOOL)) next.push(SUBMIT_PLAN_TOOL);
    } else {
      next = [...active.filter((name) => name !== SUBMIT_PLAN_TOOL), ...[...planHidden].filter((name) => !active.includes(name))];
      planHidden.clear();
    }
    toolsMode = mode;
    if (next.length !== active.length || next.some((name, index) => name !== active[index])) pi.setActiveTools(next);
  }
  const syncTools = (ctx: ExtensionContext) => {
    const { mode } = modeOf(ctx);
    const sessionId = ctx.sessionManager.getSessionId();
    if (mode !== toolsMode) applyTools(mode, sessionId);
    else if (isZone2TailActive()) {
      setZone2Segment(
        sessionId,
        "plan-mode",
        mode === "plan"
          ? "[Plan mode active: read-only inspection only; edits and mutating commands are blocked at tool_call gate. Call beichen_submit_plan when ready.]"
          : null,
      );
    }
  };

  const approvedPlans = new Map<string, ApprovedPlan>();
  const pendingPlanReinjection = new Set<string>();
  const injectedCompactionAt = new Map<string, number>();

  function resolveApprovedPlan(ctx: ExtensionContext): { plan?: ApprovedPlan; channelNeedsReinjection: boolean } {
    const sessionId = ctx.sessionManager.getSessionId();
    let plan = approvedPlans.get(sessionId);
    let channelNeedsReinjection = false;
    const fromChannel = readChannelPlan(channelFile);
    if (fromChannel && (!fromChannel.sessionId || fromChannel.sessionId === sessionId)) {
      if (!plan || fromChannel.updatedAt >= plan.updatedAt) {
        plan = fromChannel;
        approvedPlans.set(sessionId, fromChannel);
      }
      if (fromChannel.needsReinjection && fromChannel.compactedAt && injectedCompactionAt.get(sessionId) !== fromChannel.compactedAt) {
        channelNeedsReinjection = true;
      }
    }
    if (!plan) {
      try {
        const manager = ctx.sessionManager as unknown as { getBranch?: () => Array<{ type?: string; customType?: string; data?: unknown }> };
        const entries = manager?.getBranch?.();
        if (Array.isArray(entries)) {
          for (let i = entries.length - 1; i >= 0; i--) {
            const entry = entries[i];
            if (entry?.type === "custom" && entry.customType === "beichen.approved-plan" && entry.data && typeof entry.data === "object") {
              const candidate = entry.data as Partial<ApprovedPlan>;
              if (candidate.title && candidate.summary) {
                plan = extractPlanSummary(candidate.title, candidate.summary, {
                  id: candidate.id,
                  sessionId,
                  updatedAt: candidate.updatedAt,
                });
                approvedPlans.set(sessionId, plan);
                break;
              }
            }
          }
        }
      } catch { /* session history inspection is best-effort */ }
    }
    return { plan, channelNeedsReinjection };
  }

  pi.on("session_start", async (_event, ctx) => {
    admitted.clear();
    resolveApprovedPlan(ctx);
    const active = pi.getActiveTools();
    requestedShell ||= active.includes(POWERSHELL_TOOL) || planHidden.has(POWERSHELL_TOOL);
    requestedPlan ||= active.includes(SUBMIT_PLAN_TOOL);
    if (requestedShell) {
      const { shell } = await host.inspect(scope(ctx));
      const listed = active.includes(POWERSHELL_TOOL) || planHidden.has(POWERSHELL_TOOL);
      if (!shell.available && listed) {
        planHidden.delete(POWERSHELL_TOOL);
        pi.setActiveTools(active.filter((name) => name !== POWERSHELL_TOOL));
      } else if (shell.available && !listed) {
        pi.setActiveTools([...active, POWERSHELL_TOOL]);
      }
    }
    applyTools(modeOf(ctx).mode, ctx.sessionManager.getSessionId());
  });
  pi.on("session_compact", (_event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    const { plan } = resolveApprovedPlan(ctx);
    if (plan) pendingPlanReinjection.add(sessionId);
  });
  pi.on("before_agent_start", (event, ctx) => {
    syncTools(ctx);
    const sessionId = ctx.sessionManager.getSessionId();
    const { plan, channelNeedsReinjection } = resolveApprovedPlan(ctx);
    if (!plan || (!pendingPlanReinjection.has(sessionId) && !channelNeedsReinjection)) {
      if (isZone2TailActive()) setZone2Segment(sessionId, "plan-reinjection", null);
      return;
    }
    pendingPlanReinjection.delete(sessionId);
    if (plan.compactedAt) injectedCompactionAt.set(sessionId, plan.compactedAt);
    const reinjected = formatPlanReinjection(plan);
    if (!reinjected) return;
    if (isZone2TailActive()) {
      // VETO-2: Never mutate systemPrompt or persist into JSONL; deliver strictly in ephemeral Zone 2 tail.
      setZone2Segment(sessionId, "plan-reinjection", reinjected);
      return;
    }
    return {
      systemPrompt: `${event.systemPrompt}\n\n${reinjected}`,
      message: {
        customType: "beichen.plan-reinjection",
        content: reinjected,
        display: false,
        details: { id: plan.id, title: plan.title, updatedAt: plan.updatedAt },
      },
    };
  });
  pi.on("context", (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    if (!pendingPlanReinjection.has(sessionId)) return;
    const { plan } = resolveApprovedPlan(ctx);
    pendingPlanReinjection.delete(sessionId);
    if (!plan || !Array.isArray(event.messages)) return;
    if (plan.compactedAt) injectedCompactionAt.set(sessionId, plan.compactedAt);
    const reinjected = formatPlanReinjection(plan);
    if (!reinjected) return;
    if (isZone2TailActive()) {
      setZone2Segment(sessionId, "plan-reinjection", reinjected);
      return;
    }
    return {
      messages: [
        ...event.messages,
        { role: "user" as const, content: [{ type: "text" as const, text: reinjected }], timestamp: Date.now() },
      ],
    };
  });
  pi.on("turn_end", (_event, ctx) => { syncTools(ctx); });
  pi.on("agent_end", () => { admitted.clear(); });

  // Plan's exit: the person reads the plan on a card and approves it into Accept Edits or Manual, or asks for
  // more planning with feedback. The desktop switches the mode before it answers, so the same turn continues.
  const artifactDatabase = process.env.BEICHEN_ARTIFACT_DATABASE;
  const artifactsAllowed = process.env.BEICHEN_ARTIFACT_ACCESS === "publish" && Boolean(artifactDatabase && path.isAbsolute(artifactDatabase));
  let planStore: ReturnType<PlanArtifacts["openNativeArtifactStore"]> | undefined;
  const planArtifacts = new Map<string, { id: string; revision: number }>();
  async function storePlan(ctx: ExtensionContext, title: string, plan: string) {
    if (!artifactsAllowed) return undefined;
    const { openNativeArtifactStore, resolveArtifactScope } = require("../../electron/artifacts/native.cjs") as PlanArtifacts;
    const sessionId = ctx.sessionManager.getSessionId();
    const bound = await resolveArtifactScope(artifactDatabase!, ctx.cwd, sessionId, process.env.BEICHEN_ARTIFACT_TASK_ID || undefined);
    planStore ??= openNativeArtifactStore(artifactDatabase!, stateDir!);
    const previous = planArtifacts.get(sessionId);
    const content = planArtifactContent(title, plan);
    const published = await planStore.publish(bound, previous
      ? { id: previous.id, baseRevision: previous.revision, kind: "plan", title, content }
      : { kind: "plan", title, content });
    planArtifacts.set(sessionId, { id: published.id, revision: published.revision });
    return published;
  }
  pi.on("session_shutdown", () => { planStore?.close(); planStore = undefined; });
  const MODE_RESULT: Record<string, string> = {
    "accept-edits": "Accept Edits: workspace edits apply without asking; commands and sensitive files still ask.",
    manual: "Manual: every edit, search and command asks the person first.",
  };

  pi.registerTool({
    name: SUBMIT_PLAN_TOOL,
    label: "Submit plan",
    description: "Present the finished implementation plan to the person for approval while Plan mode is active. Give the whole plan in Markdown: " +
      "the goal, the files to change and how, the order of steps and how each will be verified. The person approves it (the session leaves " +
      "Plan mode and you continue implementing in this same turn) or asks you to keep planning with feedback.",
    promptSnippet: "Present the plan for approval (Plan mode only)",
    promptGuidelines: [
      "Plan mode is active: read, search, and run verified single read-only PowerShell inspection commands (Get-ChildItem, Get-Content, Select-String, Test-Path, Get-Item, Measure-Object, git status/diff/log/show/rev-parse/branch --list, rg, fd). Editing files and mutating/chained/redirected commands are blocked until the plan is approved.",
      "When the plan is complete, call beichen_submit_plan with the whole plan in Markdown and follow its result.",
    ],
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 200 },
        plan: { type: "string", minLength: 1, maxLength: PLAN_LIMIT },
      },
      required: ["plan"],
      additionalProperties: false,
    },
    async execute(_id, params, signal, _onUpdate, ctx) {
      if (ctx.mode !== "rpc" || !ctx.hasUI) throw new Error("计划审批需要北辰桌面。 · Plan approval needs the Beichen desktop.");
      const before = modeOf(ctx);
      if (before.mode !== "plan") {
        throw new Error(`当前不是 Plan 模式。 · Plan mode is not active; the session is in ${before.mode}. Continue under that mode.`);
      }
      const plan = String((params as { plan: string }).plan).trim();
      if (!plan) throw new Error("计划为空。 · The plan is empty.");
      const title = String((params as { title?: string }).title ?? "").trim() || /^#{1,3}\s+(.+)$/m.exec(plan)?.[1]?.trim().slice(0, 200) || "Plan";
      signal?.throwIfAborted();
      const artifact = await storePlan(ctx, title, plan).catch(() => undefined);
      const stopped = new Promise<undefined>((resolve) => {
        if (ctx.signal?.aborted) resolve(undefined);
        ctx.signal?.addEventListener("abort", () => resolve(undefined), { once: true });
      });
      const answer = await Promise.race([ctx.ui.editor(`${PLAN_TITLE}${artifact ? ` · ${artifact.id}#${artifact.revision}` : ""}`, plan), stopped]);
      signal?.throwIfAborted();
      let decision: PlanDecision | undefined;
      try {
        const parsed = typeof answer === "string" ? JSON.parse(answer) as PlanDecision : undefined;
        if (parsed && ["accept-edits", "manual", "keep-planning"].includes(parsed.decision)) decision = parsed;
      } catch { decision = undefined; }
      const details = { decision: decision?.decision ?? "dismissed", artifact: artifact ?? null };
      if (!decision) {
        return { content: [{ type: "text", text: "The person closed the plan without approving it. Plan mode stays on: do not edit files or run " +
          "commands. Stop here and wait for their next message." }], details: { ...details, mode: modeOf(ctx).mode } };
      }
      if (decision.decision === "keep-planning") {
        const feedback = typeof decision.feedback === "string" ? decision.feedback.trim().slice(0, 8_000) : "";
        return { content: [{ type: "text", text: "The person wants you to keep planning. Plan mode stays on." +
          (feedback ? `\n\nTheir feedback:\n${feedback}` : "") + "\n\nRevise the plan, then call beichen_submit_plan again." }],
          details: { ...details, mode: "plan", feedback } };
      }
      // The desktop wrote the chosen mode before answering; an answer without that switch approves nothing.
      const after = modeOf(ctx);
      if (after.mode !== decision.decision) {
        throw new Error("计划批准未能切换权限模式，仍处于 Plan 模式。 · The approval did not switch the permission mode; Plan mode is still on.");
      }
      applyTools(after.mode, ctx.sessionManager.getSessionId());
      const sessionId = ctx.sessionManager.getSessionId();
      const approved = extractPlanSummary(title, plan, {
        id: artifact ? `${artifact.id}#${artifact.revision}` : undefined,
        sessionId,
        updatedAt: Date.now(),
      });
      approvedPlans.set(sessionId, approved);
      pendingPlanReinjection.delete(sessionId);
      try { pi.appendEntry?.("beichen.approved-plan", approved); } catch { /* persistence is best-effort */ }
      return { content: [{ type: "text", text: `The person approved the plan. The permission mode is now ${MODE_RESULT[after.mode]}` +
        " Implement the approved plan now, step by step, and verify each step." }], details: { ...details, mode: after.mode, planId: approved.id } };
    },
  });

  // An open permission card is decided again when the person changes the mode: a mode that allows the call lets
  // it run, a mode that forbids it (Plan) refuses it, and any other answer keeps the card waiting for them. Only a
  // change the desktop wrote can settle the card, and never once Pi applied Stop (ctx.signal).
  async function askOnce(ctx: ExtensionContext, title: string, message: (approvalLine: string) => string,
    decide: (mode: string) => "allow" | "confirm" | "deny", decidedAt: number) {
    const nonce = createHash("sha256").update(`${Date.now()}:${Math.random()}:${title}`).digest("hex").slice(0, 24);
    const controller = new AbortController();
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
    // A change after the call was classified but before the card opened is caught on the first check.
    let seq = decidedAt;
    let settled: { decision: "allow" | "deny"; mode: string } | undefined;
    const timer = setInterval(() => {
      if (settled || ctx.signal?.aborted) return;
      const current = modeOf(ctx);
      if (current.seq === seq) return;
      seq = current.seq;
      const decision = decide(current.mode);
      if (decision === "confirm") return;
      settled = { decision, mode: current.mode };
      controller.abort();
    }, 100);
    try {
      const confirmed = await ctx.ui.confirm(title, message(`${APPROVAL_LINE}${nonce}`), { signal });
      if (settled) {
        ctx.ui.setStatus(APPROVAL_STATUS, `settled ${nonce} ${settled.decision} ${settled.mode}`);
        return { ...settled, nonce };
      }
      return { decision: confirmed ? "allow" as const : "deny" as const, mode: undefined, nonce };
    } finally {
      clearInterval(timer);
    }
  }

  pi.on("tool_call", async (event, ctx) => {
    admitted.delete(event.toolCallId);
    const { mode, seq, rules } = modeOf(ctx);
    // Keep the offered tools current as early as possible; this call itself is decided by `mode` below.
    if (mode !== toolsMode) applyTools(mode, ctx.sessionManager.getSessionId());
    // VETO-4 Air-Gapped Lock #2: Fail-closed block on web_search / web_fetch at the Pi tool boundary.
    if (isAirGappedRuntime() && (event.toolName === "web_search" || event.toolName === "web_fetch")) {
      return {
        block: true,
        reason: "纯本地离线模式（Air-Gapped）已禁用网络搜索与网页抓取。 · Air-Gapped privacy mode blocks web_search and web_fetch.",
      };
    }
    // Classify on the model's original arguments, before prepareTool rewrites
    // paths to their checked absolute form. The person's allow/ask/deny rules apply on top of the mode.
    const asked = structuredClone(event.input);
    const protectedEdit = sensitiveEdits(event.toolName, asked, ctx.cwd).length > 0;
    const ruleFor = (candidate: string) => applyRules(rules, permissionFor(candidate, event.toolName, asked, ctx.cwd),
      { tool: event.toolName, input: asked, cwd: ctx.cwd, sensitive: protectedEdit });
    const ruled = ruleFor(mode);
    let decision = ruled.decision;
    const sensitive = decision === "confirm" ? sensitiveEdits(event.toolName, event.input, ctx.cwd) : [];
    approvedPreimages.delete(event.toolCallId);
    if (ctx.mode !== "rpc" || decision === "deny") {
      if (ctx.mode === "rpc" && ruled.effect === "deny") {
        return { block: true, reason: `你的权限规则拒绝此操作：${ruled.rule} · Your permission rule denies this: Deny ${ruled.rule}.` };
      }
      return { block: true, reason: ctx.mode === "rpc" && mode === "plan" ? PLAN_BLOCK : MODE_BLOCK };
    }
    try {
      const original = structuredClone(event.input);
      const summary = await prepareTool(event.toolName, event.input, ctx.cwd);
      // Manual-mode cards show the exact change. Replacing a file that is not UTF-8 text, or writing text
      // that already contains U+FFFD replacement characters, asks explicitly in every mode but Bypass.
      const writes = ["write", "edit", "multi_edit", "apply_patch"].includes(event.toolName);
      const replacement = event.toolName === "write" && typeof (event.input as { content?: unknown }).content === "string" &&
        ((event.input as { content: string }).content).includes("�");
      const nonTextWrite = event.toolName === "write" && (replacement || await replacesNonText((event.input as { path?: string }).path));
      // The same decision under another mode, for an approval card that is open when the mode changes.
      const decideFor = (candidate: string) => {
        const next = ruleFor(candidate).decision;
        return next === "allow" && nonTextWrite && candidate !== "bypass" ? "confirm" as const : next;
      };
      if (decision === "allow" && nonTextWrite && mode !== "bypass") decision = "confirm";
      const preview = writes && decision === "confirm" ? await previewChange(event.toolName, event.input, ctx.cwd).catch(() => undefined) : undefined;
      let network: NetworkPolicy = "blocked";
      if (event.toolName === POWERSHELL_TOOL) {
        const availability = await host.inspect(scope(ctx));
        if (!availability.shell.available) return { block: true, reason: availability.shell.reason || "原生隔离不可用。 · Native isolation is unavailable." };
        // VETO-4 Air-Gapped Lock #3: Force AppContainer network: blocked unconditionally while Air-Gapped.
        network = isAirGappedRuntime()
          ? "blocked"
          : (await host.networkPolicy(scope(ctx)).catch(() => ({ policy: "blocked" as const }))).policy;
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
        // "审批 · Approval:" names this card, so the desktop can close it if a mode change decides it.
        const answer = ctx.hasUI ? await askOnce(ctx, `工作台权限 · ${event.toolName === POWERSHELL_TOOL ? "PowerShell" : event.toolName}`,
          (approvalLine) => [`允许这一次操作？`, "", summary, ...(notes.length ? ["", ...notes] : []), ...(networkLine.length ? ["", ...networkLine] : []),
            ...(previewNotes.length ? ["", ...previewNotes] : []), ...(ruled.effect === "ask" ? ["", `规则 · Rule: ask ${ruled.rule}`] : []),
            "", approvalLine, ...diffBlock].join("\n"), decideFor, seq)
          : { decision: "deny" as const, mode: undefined, nonce: "" };
        if (answer.mode !== undefined) {
          if (answer.decision === "deny") return { block: true, reason: answer.mode === "plan" ? PLAN_BLOCK : MODE_BLOCK };
        } else if (answer.decision !== "allow") {
          // A note the person attached to the denial goes back to the model, which continues the turn with it.
          const note = "nonce" in answer ? takeComment(channelFile, answer.nonce) : undefined;
          return { block: true, reason: "操作未获得本次授权。 · This operation was not approved." +
            (note ? `\n\nThe person declined it and said:\n${note}\n\nAdjust your approach to that instead of retrying the same operation.` : "") };
        }
        if (answer.mode === undefined && preview?.preimages.length) {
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
      if (event.toolName === POWERSHELL_TOOL) {
        admitted.set(event.toolCallId, { sessionId: scope(ctx).sessionId, command: summary, network, mode: modeOf(ctx).mode });
      }
    } catch (error) {
      return { block: true, reason: error instanceof Error ? error.message : String(error) };
    }
  });

  pi.registerCommand(POLICY_COMMAND, {
    description: "Verify the built-in workbench permission policy is active.",
    handler: async () => {},
  });
}
