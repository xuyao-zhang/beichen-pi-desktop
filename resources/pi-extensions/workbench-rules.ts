import { createRequire } from "node:module";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { getContextBudget } from "./context-budget.ts";

const COMMAND = "beichen-workbench-rules";
const RULES_LIMIT = 32 * 1024;

export function getWorkbenchRuleBytes(policy: string | undefined, target: string | undefined, model?: Parameters<typeof getContextBudget>[2]) {
  const budget = getContextBudget(policy, target, model);
  return budget ? Math.max(1_024, Math.min(RULES_LIMIT, Math.floor(budget.targetTokens * 0.75))) : RULES_LIMIT;
}

type NativeScope = { sessionId: string; cwd: string };
type HookInput = NativeScope & {
  event: "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "Stop";
  signal?: AbortSignal;
  mode?: string;
  prompt?: string;
  tool?: string;
  relativePath?: string;
  resultText?: string;
  isError?: boolean;
  stopped?: boolean;
  outcome?: "completed" | "error";
};
type HookResult = { decision: "allow"; text?: string } | { decision: "block"; reason: string } | { decision: "cancel" };
type RuleSnapshot = {
  root: string;
  context: string;
  bytes: number;
  digest: string;
};
type NativeFiles = { path: string; content: string }[];
type RuleReceipt = { preserved: number; exact: boolean; systemPrompt: string };

function nativeScope(ctx: ExtensionContext): NativeScope {
  return { sessionId: ctx.sessionManager.getSessionId(), cwd: ctx.cwd };
}

function relativeToolPath(cwd: string, input: Record<string, unknown>) {
  if (typeof input.path !== "string" || !input.path || input.path.startsWith("~")) return undefined;
  const relative = path.relative(cwd, path.resolve(cwd, input.path));
  return relative || undefined;
}

function collectText(blocks: ToolResultEvent["content"], limit: number) {
  const lines = [];
  let size = 0;
  for (const part of blocks) {
    if (part.type !== "text") continue;
    size += Buffer.byteLength(part.text, "utf8") + (lines.length ? 1 : 0);
    if (size > limit) return undefined;
    lines.push(part.text);
  }
  return lines.length ? lines.join("\n") : undefined;
}

function replaceText(blocks: ToolResultEvent["content"], text: string) {
  const result: ToolResultEvent["content"] = [];
  let replaced = false;
  for (const part of blocks) {
    if (part.type !== "text") result.push(part);
    else if (!replaced) {
      result.push({ type: "text", text });
      replaced = true;
    }
  }
  return result;
}

export default function workbenchRules(pi: ExtensionAPI) {
  const stateDir = process.env.BEICHEN_WORKBENCH_RULES_STATE;
  const workspaceStateDir = process.env.BEICHEN_WORKBENCH_WORKSPACE_STATE;
  const sessionDatabase = process.env.BEICHEN_WORKBENCH_SESSION_DATABASE;
  const helperPath = process.env.BEICHEN_WORKBENCH_SANDBOX_HELPER;
  if (![stateDir, workspaceStateDir, sessionDatabase, helperPath].every((value) => typeof value === "string" && path.isAbsolute(value))) {
    throw new Error("The Workbench rules extension requires app-owned runtime locations");
  }
  const require = createRequire(import.meta.url);
  const { createRulesService } = require("../../electron/workbench-rules/rules-service.cjs") as {
    createRulesService(input: { stateDir: string }): {
      discover(input: { cwd: string; targetPaths: string[]; maxContextBytes: number; tolerateUnsafeTargets: boolean }): Promise<RuleSnapshot>;
    };
  };
  const { createRuleSessionStore, withResolvedRules } = require("../../electron/workbench-rules/rule-session.cjs") as {
    createRuleSessionStore(input: string): {
      current(scope: NativeScope): { targets: string[] };
      recordRules(scope: NativeScope, rules: RuleSnapshot, receipt: RuleReceipt): void;
    };
    withResolvedRules(systemPrompt: string, nativeFiles: NativeFiles, result: RuleSnapshot): RuleReceipt;
  };
  const { createHookRuntime, MAX_EVENT_TEXT } = require("../../electron/workbench-rules/hook-runtime.cjs") as {
    createHookRuntime(input: { stateDir: string; workspaceStateDir: string; sessionDatabase: string; helperPath: string }): {
      dispatch(input: HookInput): Promise<HookResult>;
    };
    MAX_EVENT_TEXT: number;
  };
  const rules = createRulesService({ stateDir: stateDir! });
  const sessions = createRuleSessionStore(stateDir!);
  const hooks = createHookRuntime({ stateDir: stateDir!, workspaceStateDir: workspaceStateDir!, sessionDatabase: sessionDatabase!, helperPath: helperPath! });
  const mode = process.env.BEICHEN_WORKBENCH_PERMISSION_MODE;
  let ending: { stopped: boolean; outcome: "completed" | "error" } | undefined;

  pi.registerCommand(COMMAND, {
    description: "Verify the built-in project rules and lifecycle hooks extension.",
    handler: async () => {},
  });

  pi.on("session_start", () => { ending = undefined; });

  pi.on("before_agent_start", async (event, ctx) => {
    if (ctx.mode !== "rpc") return;
    const scope = nativeScope(ctx);
    try {
      // Allocate at most a quarter of the same UTF-8-based request estimate to project rules.
      const maxContextBytes = getWorkbenchRuleBytes(process.env.BEICHEN_CONTEXT_POLICY, process.env.BEICHEN_CONTEXT_TARGET_TOKENS, ctx.model);
      const result = await rules.discover({ cwd: scope.cwd, targetPaths: sessions.current(scope).targets, maxContextBytes, tolerateUnsafeTargets: true });
      const receipt = withResolvedRules(event.systemPrompt, event.systemPromptOptions.contextFiles ?? [], result);
      sessions.recordRules(scope, result, receipt);
      return { systemPrompt: receipt.systemPrompt };
    } catch {
      ctx.ui.notify("项目规则无法完全读取。请在规则面板检查当前目录和目标文件。", "warning");
    }
  });

  pi.on("input", async (event, ctx) => {
    if (ctx.mode !== "rpc" || event.source !== "rpc") return;
    try {
      const result = await hooks.dispatch({ ...nativeScope(ctx), mode, signal: ctx.signal, event: "UserPromptSubmit", prompt: event.text });
      if (result.decision === "cancel") return { action: "handled" };
      if (result.decision === "block") {
        ctx.ui.notify(result.reason, "warning");
        return { action: "handled" };
      }
      if (result.text !== undefined) return { action: "transform", text: result.text, images: event.images };
    } catch {
      ctx.ui.notify("无法核验提示词钩子，消息未发送。", "error");
      return { action: "handled" };
    }
  });

  pi.on("tool_call", async (event, ctx) => {
    if (ctx.mode !== "rpc") return;
    try {
      const result = await hooks.dispatch({ ...nativeScope(ctx), mode, signal: ctx.signal, event: "PreToolUse", tool: event.toolName,
        relativePath: relativeToolPath(ctx.cwd, event.input as Record<string, unknown>) });
      if (result.decision === "block") return { block: true, reason: result.reason };
      if (result.decision === "cancel") return { block: true, reason: "已停止当前钩子。" };
    } catch {
      return { block: true, reason: "无法核验执行前钩子，工具操作已阻止。" };
    }
  });

  pi.on("tool_result", async (event, ctx) => {
    if (ctx.mode !== "rpc") return;
    try {
      const result = await hooks.dispatch({ ...nativeScope(ctx), mode, signal: ctx.signal, event: "PostToolUse", tool: event.toolName,
        relativePath: relativeToolPath(ctx.cwd, event.input), resultText: collectText(event.content, MAX_EVENT_TEXT), isError: event.isError });
      if (result.decision === "allow" && result.text !== undefined) return { content: replaceText(event.content, result.text) };
    } catch {
      ctx.ui.notify("执行后钩子无法完成。", "warning");
    }
  });

  pi.on("agent_end", (event) => {
    const last = event.messages.findLast((message) => message.role === "assistant");
    ending = { stopped: last?.stopReason === "aborted", outcome: last?.stopReason === "error" ? "error" : "completed" };
  });

  pi.on("agent_settled", async (_event, ctx) => {
    const end = ending;
    ending = undefined;
    if (ctx.mode !== "rpc" || !end) return;
    try { await hooks.dispatch({ ...nativeScope(ctx), ...end, mode, signal: ctx.signal, event: "Stop" }); }
    catch { ctx.ui.notify("停止钩子无法完成。", "warning"); }
  });
}
