import type { WorkbenchPermissionMode } from "./permissionTypes";
import type { Locale } from "./types";
import { BYPASS_SHORT } from "./safetyShort.ts";
import { PLAN_TITLE, parsePlanCard, parseSettledApproval } from "./permissionParse.ts";

export const PERMISSION_MODES: WorkbenchPermissionMode[] = ["manual", "accept-edits", "plan", "auto", "bypass"];

/**
 * The permission copy the first paint needs: mode names and hints, the picker, the Plan and Bypass notices. The
 * approval-card copy (tool names, reasons, previews, errors, deny notes) is in permissionCopy.ts and loads with the
 * cards, so none of it is in the entry bundle.
 */
export const permissionModeCopy = {
  en: {
    permissions: "Permissions", manual: "Manual", "accept-edits": "Accept edits", plan: "Plan", auto: "Auto", bypass: "Bypass permissions",
    modeHint: {
      manual: "Every file change, search and command asks first.",
      "accept-edits": "Workspace edits apply at once. Commands and sensitive files still ask.",
      plan: "Read-only planning. Verified read-only inspection runs; edits and mutating commands stay blocked until you approve the plan.",
      auto: "Safe in-scope actions run. Risky commands and sensitive files still ask.",
      bypass: BYPASS_SHORT.en,
    } as Record<WorkbenchPermissionMode, string>,
    shell: "Native PowerShell", unavailable: "Native PowerShell unavailable", managed: "Worktree",
    planNotice: "Plan mode is read-only. Review the plan, then approve it to let the agent edit.",
    approvePlan: "Approve plan and accept edits", approveStepwise: "Approve, ask for each step",
    bypassBanner: "Bypass permissions is on: actions in the worktree run without asking. It ends when 北辰 Pi restarts.",
    bypassLeave: "Return to Manual",
    bypassLocked: "Bypass permissions is locked. Unlock it in Settings → Permissions & safety first.",
    settled: {
      allow: (mode: string) => `The pending action now runs under ${mode}.`,
      deny: (mode: string) => `The pending action was refused: ${mode} does not allow it.`,
    },
    picker: {
      open: "Permission mode", defaultBadge: "Default", defaultHint: "This folder's default mode",
      viewRules: "View effective rules", bypassLocked: "Bypass permissions is hidden until you unlock it in Settings → Permissions & safety.",
      current: "Current mode",
    },
  },
  zh: {
    permissions: "权限", manual: "手动审批", "accept-edits": "接受编辑", plan: "规划", auto: "自动", bypass: "跳过逐项审批",
    modeHint: {
      manual: "每次修改文件、检索和运行命令前都会询问。",
      "accept-edits": "工作区编辑直接生效，命令和敏感文件仍需审批。",
      plan: "只读规划。允许只读巡检；批准计划前，编辑和写入命令都会被拦截。",
      auto: "范围内的安全操作直接执行，风险命令和敏感文件仍需审批。",
      bypass: BYPASS_SHORT.zh,
    } as Record<WorkbenchPermissionMode, string>,
    shell: "原生 PowerShell", unavailable: "原生 PowerShell 不可用", managed: "工作树",
    planNotice: "规划模式只读。审阅计划后批准，Agent 才能开始编辑。",
    approvePlan: "批准计划并接受编辑", approveStepwise: "批准，逐步审批",
    bypassBanner: "已开启跳过逐项审批：工作树内的操作不再询问。北辰 Pi 重启后自动结束。",
    bypassLeave: "恢复手动审批",
    bypassLocked: "跳过逐项审批已锁定，请先在 设置 → 权限与安全 中解锁。",
    settled: {
      allow: (mode: string) => `待审批的操作已按“${mode}”执行。`,
      deny: (mode: string) => `待审批的操作已被拒绝：“${mode}”不允许它。`,
    },
    picker: {
      open: "权限模式", defaultBadge: "默认", defaultHint: "此文件夹的默认模式",
      viewRules: "查看生效规则", bypassLocked: "跳过逐项审批已隐藏，需先在 设置 → 权限与安全 中解锁。",
      current: "当前模式",
    },
  },
};

export { PLAN_TITLE, parsePlanCard, parseSettledApproval };

/** A permission-mode or plan-decision failure in the window's language; the text loads on demand (errors are rare). */
export async function describePermissionErrorLater(error: unknown, locale: Locale): Promise<string> {
  return (await import("./permissionCopy.ts")).describePermissionError(error, locale);
}
