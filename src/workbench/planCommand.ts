import type { Locale } from "../types.ts";
import type { WorkbenchPermissionMode } from "../permissionTypes.ts";

export interface PlanSlashCommandContext {
  locale: Locale;
  cwd?: string;
  currentMode?: WorkbenchPermissionMode;
  setPermissionMode?: (mode: WorkbenchPermissionMode) => Promise<void>;
  setToast: (message: string | null) => void;
  setInput: (value: string) => void;
}

export interface PlanSlashCommandResult {
  handled: boolean;
  forwardMessage?: string;
}

export interface ParsedPlanCommand {
  matched: boolean;
  task: string;
}

export const planCommandCopy = {
  zh: {
    entered: "已进入规划模式。输入任务后，Agent 会先只读调研并提交计划供你批准。",
    alreadyActive: "当前已处于规划模式。直接输入任务，Agent 会先只读调研并提交计划。",
    drafting: "已进入规划模式，正在调研并起草执行计划…",
    unavailable: "当前会话不支持实时规划模式，请在支持工作台工具的代码会话中使用 /plan。",
    failed: "无法切换到规划模式，请稍后重试。",
  },
  en: {
    entered: "Switched to Plan mode. Send a task and the agent will explore read-only and submit a plan for your approval.",
    alreadyActive: "Already in Plan mode. Send a task and the agent will explore read-only and submit a plan.",
    drafting: "Plan mode active. Exploring read-only and drafting an execution plan…",
    unavailable: "Live Plan mode is unavailable in this session. Use /plan in a Code session with workbench tools.",
    failed: "Could not switch to Plan mode. Try again in a moment.",
  },
} as const;

/** Parses `/plan` or `/plan <task>` (case-insensitive). Returns `{ matched: false }` for other commands like `/planner`. */
export function parsePlanSlashCommand(message: string): ParsedPlanCommand {
  const trimmed = typeof message === "string" ? message.trim() : "";
  const match = /^\/plan(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return { matched: false, task: "" };
  return { matched: true, task: (match[1] ?? "").trim() };
}

/** Builds the structured Plan Mode prompt forwarded to the active session so the agent explores read-only and calls `beichen_submit_plan`. */
export function buildPlanPrompt(task: string, locale: Locale): string {
  const goal = task.trim();
  if (locale === "zh") {
    return [
      "当前会话已进入只读规划模式（Plan Mode）。请先完成以下任务的只读调研，不要修改任何文件或运行写入命令：",
      "",
      `任务目标：\n${goal}`,
      "",
      "执行要求：",
      "1. 使用只读工具（read、grep、find、ls，以及允许的只读 PowerShell 巡检命令）核实相关代码与约束。",
      "2. 整理完整且可执行的 Markdown 方案，包含目标、涉及文件与改动方式、按顺序排列的实施步骤、风险与验证方式。",
      "3. 完成后调用 `beichen_submit_plan` 提交计划并等待用户批准；获批前不要修改文件。",
    ].join("\n");
  }
  return [
    "This session is now in live read-only Plan Mode. Explore the codebase read-only for the task below without editing files or running mutating commands:",
    "",
    `Task:\n${goal}`,
    "",
    "Requirements:",
    "1. Use read-only tools (read, grep, find, ls, and verified read-only PowerShell inspection commands) to inspect the relevant code and constraints.",
    "2. Draft a concrete Markdown execution plan covering the goal, files to change and how, ordered implementation steps, risks, and verification steps.",
    "3. Call `beichen_submit_plan` with the complete plan and wait for approval before making any edits.",
  ].join("\n");
}

export async function handlePlanSlashCommand(
  message: string,
  ctx: PlanSlashCommandContext,
): Promise<PlanSlashCommandResult> {
  const parsed = parsePlanSlashCommand(message);
  if (!parsed.matched) return { handled: false };
  const copy = planCommandCopy[ctx.locale] ?? planCommandCopy.en;
  const alreadyPlan = ctx.currentMode === "plan";

  if (!alreadyPlan) {
    if (!ctx.setPermissionMode) {
      ctx.setToast(copy.unavailable);
      return { handled: true };
    }
    try {
      await ctx.setPermissionMode("plan");
    } catch (error) {
      let detail: string = copy.failed;
      try {
        const { describePermissionError } = await import("../permissionCopy.ts");
        const described = describePermissionError(error, ctx.locale);
        if (described) detail = described;
      } catch { /* Fall back to generic localized message. */ }
      ctx.setToast(detail);
      return { handled: true };
    }
  }

  if (!parsed.task) {
    ctx.setInput("");
    ctx.setToast(alreadyPlan ? copy.alreadyActive : copy.entered);
    return { handled: true };
  }

  ctx.setToast(copy.drafting);
  return {
    handled: true,
    forwardMessage: buildPlanPrompt(parsed.task, ctx.locale),
  };
}
