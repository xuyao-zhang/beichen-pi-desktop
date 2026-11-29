import type { Locale } from "./types";
import type { WorkbenchPermissionMode } from "./permissionTypes";

export const PERMISSION_MODES: WorkbenchPermissionMode[] = ["manual", "accept-edits", "plan", "auto", "bypass"];

export type SensitiveReason = "secrets" | "instructions" | "automation" | "configuration" | "dependencies";
export type PreviewNote = "encoding" | "inexact" | "large" | "replacement-character";

export const permissionCopy = {
  en: {
    permissions: "Permissions", manual: "Manual", "accept-edits": "Accept edits", plan: "Plan", auto: "Auto", bypass: "Bypass permissions",
    modeHint: {
      manual: "Every file change, search and command asks first.",
      "accept-edits": "Workspace edits apply at once. Commands and sensitive files still ask.",
      plan: "Read-only planning. Edits and commands are blocked until you approve the plan.",
      auto: "Safe in-scope actions run. Risky commands and sensitive files still ask.",
      bypass: "No approval prompts. Your deny and ask rules, the workspace limits and the command sandbox still apply.",
    } as Record<WorkbenchPermissionMode, string>,
    shell: "Native PowerShell", unavailable: "Native PowerShell unavailable", managed: "Managed checkout",
    approve: "Allow once", deny: "Deny", request: "Approval requested", announce: "Approval requested:",
    retry: "The answer did not reach the agent. Try again.", sensitive: "Sensitive files",
    shortcut: "Esc denies",
    reasons: { secrets: "Secrets or credentials", instructions: "Agent instructions", automation: "CI automation", configuration: "Tool configuration",
      dependencies: "Dependency lockfile" } as Record<SensitiveReason, string>,
    diff: "Proposed change", diffTruncated: (lines: number) => `Showing the first part of a ${lines}-line diff.`,
    previewNotes: {
      encoding: "The file is not UTF-8 text. Writing replaces its bytes completely; check the encoding before allowing.",
      inexact: "The exact text was not found once, so no diff is shown. The edit tool will match loosely or refuse.",
      large: "The file is too large to show a diff.",
      "replacement-character": "The new content contains U+FFFD replacement characters, which usually means text was already damaged.",
    } as Record<PreviewNote, string>,
    keys: "Enter allows · Esc denies", keyAllow: "Allow", keyDeny: "Deny",
    modeNeedsConfirmation: (mode: string) => `${mode} mode · needs confirmation`,
    tools: {
      read: "Read file", write: "Write file", edit: "Edit file", apply_patch: "Apply patch", multi_edit: "Exact edits",
      PowerShell: "Run PowerShell", grep: "Search contents", find: "Find files", ls: "List folder",
      web_search: "Web search", web_fetch: "Fetch page", mcp_list: "List MCP tools", mcp_call: "Call MCP tool",
      read_artifact: "Read artifact", publish_artifact: "Publish artifact", read_document: "Read document",
    } as Record<string, string>,
    planNotice: "Plan mode is read-only. Review the plan, then approve it to let the agent edit.",
    approvePlan: "Approve plan and accept edits", approveStepwise: "Approve, ask for each step",
    bypassBanner: "Bypass permissions is on: actions in the worktree run without asking. It ends when Beichen restarts.",
    bypassLeave: "Return to Manual",
    bypassLocked: "Bypass permissions is locked. Unlock it in Settings → Permissions & safety first.",
    settled: {
      allow: (mode: string) => `The pending action now runs under ${mode}.`,
      deny: (mode: string) => `The pending action was refused: ${mode} does not allow it.`,
    },
    errors: {
      permission_mode_stopping: "The run is stopping. Change the mode once it has stopped.",
      permission_mode_switching: "The session is switching. Try again in a moment.",
      permission_mode_scope_changed: "The session changed while switching modes. Pick the mode again.",
      permission_bypass_locked: "Bypass permissions is locked. Unlock it in Settings → Permissions & safety first.",
      permission_mode_invalid: "That permission mode is not available.",
      plan_decision_stopped: "The run is stopping, so this plan can no longer be approved.",
      plan_decision_unknown: "This plan card is no longer open.",
      plan_decision_not_planning: "The session already left Plan mode.",
      plan_decision_unavailable: "The agent is not running, so the plan cannot be approved here.",
      plan_decision_invalid: "That plan decision is not valid.",
      plan_decision_required: "Answer the plan with its own buttons.",
      approval_comment_invalid: "The note could not be read.", approval_comment_unknown: "This approval card is no longer open.",
      approval_comment_stopping: "The run is stopping; the card is answered as not approved.",
    } as Record<string, string>,
    planFailed: "The decision did not reach the agent. Try again.",
    askedByRule: (rule: string) => `Your rule asks for this: ${rule}`,
    denyNote: "Deny with a note", denyNoteLabel: "What should the agent do instead?", denyNoteSend: "Deny and send",
    denyNoteHint: "Enter sends · Esc closes the note", denyNotePlaceholder: "For example: edit the test instead of the snapshot",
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
      plan: "只读规划。批准计划前，编辑和命令都会被拦截。",
      auto: "范围内的安全操作直接执行，风险命令和敏感文件仍需审批。",
      bypass: "不再逐项询问。拒绝和询问规则、工作区限制和命令沙箱仍然有效。",
    } as Record<WorkbenchPermissionMode, string>,
    shell: "原生 PowerShell", unavailable: "原生 PowerShell 不可用", managed: "受管理的工作树",
    approve: "仅允许一次", deny: "拒绝", request: "等待审批", announce: "等待审批：",
    retry: "答复未送达 Agent，请重试。", sensitive: "敏感文件",
    shortcut: "按 Esc 拒绝",
    reasons: { secrets: "密钥或凭据", instructions: "Agent 指令", automation: "CI 自动化", configuration: "工具配置",
      dependencies: "依赖锁定文件" } as Record<SensitiveReason, string>,
    diff: "拟议改动", diffTruncated: (lines: number) => `仅显示 ${lines} 行差异的开头部分。`,
    previewNotes: {
      encoding: "该文件不是 UTF-8 文本，写入会整体替换其字节。请先确认编码再允许。",
      inexact: "没有唯一匹配到原文，因此无法显示差异。编辑工具会尝试宽松匹配或拒绝。",
      large: "文件过大，无法显示差异。",
      "replacement-character": "新内容含有 U+FFFD 替换字符，通常说明文本已经损坏。",
    } as Record<PreviewNote, string>,
    keys: "Enter 允许 · Esc 拒绝", keyAllow: "允许", keyDeny: "拒绝",
    modeNeedsConfirmation: (mode: string) => `${mode.endsWith("模式") ? mode : `${mode}模式`} · 需要确认`,
    tools: {
      read: "读取文件", write: "写入文件", edit: "编辑文件", apply_patch: "应用补丁", multi_edit: "精确编辑",
      PowerShell: "运行 PowerShell", grep: "检索内容", find: "查找文件", ls: "列出目录",
      web_search: "网页搜索", web_fetch: "读取网页", mcp_list: "列出 MCP 工具", mcp_call: "调用 MCP 工具",
      read_artifact: "读取产物", publish_artifact: "发布产物", read_document: "读取文档",
    } as Record<string, string>,
    planNotice: "规划模式只读。审阅计划后批准，Agent 才能开始编辑。",
    approvePlan: "批准计划并接受编辑", approveStepwise: "批准，逐步审批",
    bypassBanner: "已开启跳过逐项审批：工作树内的操作不再询问。北辰重启后自动结束。",
    bypassLeave: "恢复手动审批",
    bypassLocked: "跳过逐项审批已锁定，请先在 设置 → 权限与安全 中解锁。",
    settled: {
      allow: (mode: string) => `待审批的操作已按“${mode}”执行。`,
      deny: (mode: string) => `待审批的操作已被拒绝：“${mode}”不允许它。`,
    },
    errors: {
      permission_mode_stopping: "正在停止当前运行，停止后再切换权限模式。",
      permission_mode_switching: "会话正在切换，请稍后再试。",
      permission_mode_scope_changed: "切换期间会话已变化，请重新选择权限模式。",
      permission_bypass_locked: "跳过逐项审批已锁定，请先在 设置 → 权限与安全 中解锁。",
      permission_mode_invalid: "该权限模式不可用。",
      plan_decision_stopped: "正在停止当前运行，这份计划已无法批准。",
      plan_decision_unknown: "这张计划卡片已关闭。",
      plan_decision_not_planning: "会话已经离开规划模式。",
      plan_decision_unavailable: "Agent 没有运行，无法在这里批准计划。",
      plan_decision_invalid: "计划决定无效。",
      plan_decision_required: "请用计划卡片上的按钮作答。",
      approval_comment_invalid: "无法读取说明。", approval_comment_unknown: "这张审批卡片已关闭。",
      approval_comment_stopping: "正在停止当前运行，卡片将按未批准处理。",
    } as Record<string, string>,
    planFailed: "决定未送达 Agent，请重试。",
    askedByRule: (rule: string) => `你的规则要求询问：${rule}`,
    denyNote: "拒绝并说明", denyNoteLabel: "Agent 应该改做什么？", denyNoteSend: "拒绝并发送",
    denyNoteHint: "Enter 发送 · Esc 收起说明", denyNotePlaceholder: "例如：改测试，不要改快照",
    picker: {
      open: "权限模式", defaultBadge: "默认", defaultHint: "此文件夹的默认模式",
      viewRules: "查看生效规则", bypassLocked: "跳过逐项审批已隐藏，需先在 设置 → 权限与安全 中解锁。",
      current: "当前模式",
    },
  },
};

export interface ApprovalRequest {
  tool: string;
  label: string;
  summary: string;
  sensitive: { path: string; reason: string; label: string }[];
  /** PowerShell only: the network token the command will receive. */
  network?: string;
  /** Why the card asks or why no exact diff is shown. */
  notes?: { note: string; label: string }[];
  /** The exact unified diff the change produces, computed from the bytes on disk. */
  diff?: { text: string; truncatedLines?: number; additions: number; deletions: number };
  /** The card's own name; a mode change that decides the card announces it. */
  approvalId?: string;
  /** The person's ask rule that made this card ask. */
  rule?: string;
}

const TITLE_PREFIX = "工作台权限 · ";
const QUESTION = "允许这一次操作？";
const SENSITIVE = /^敏感文件 · Sensitive: (.+) \(([a-z]+)\)$/;
const NETWORK = "网络 · Network:";
const PREVIEW = /^预览 · Preview: ([a-z-]+)$/;
const DIFF = "差异 · Diff:";
const TRUNCATED = /^… 差异已截断 · Diff truncated \((\d+)\)$/;
const APPROVAL = /^审批 · Approval: ([a-f0-9]{24})$/;
const RULE_LINE = /^规则 · Rule: ask (.+)$/;
export const PLAN_TITLE = "北辰计划 · Plan";

/** A plan card's title → the stored plan artifact it shows ("北辰计划 · Plan · <id>#<revision>"). */
export function parsePlanCard(title: string | undefined) {
  if (!title?.startsWith(PLAN_TITLE)) return undefined;
  const match = /^ · ([A-Za-z\d][A-Za-z\d._-]{0,127})#(\d{1,9})$/.exec(title.slice(PLAN_TITLE.length));
  return { artifact: match ? { id: match[1], revision: Number(match[2]) } : null };
}

/** "settled <name> <allow|deny> <mode>" from the permission extension, or undefined. */
export function parseSettledApproval(text: unknown) {
  const match = typeof text === "string" ? /^settled ([a-f0-9]{24}) (allow|deny) ([a-z-]+)$/.exec(text) : null;
  return match ? { approvalId: match[1], decision: match[2] as "allow" | "deny", mode: match[3] as WorkbenchPermissionMode } : undefined;
}

const ERROR_PREFIX = /^Error invoking remote method '[^']+': (?:[A-Za-z]*Error: )?/;
/** A permission-mode or plan-decision failure from the main process in the window's language. */
export function describePermissionError(error: unknown, locale: Locale) {
  const raw = (error instanceof Error ? error.message : typeof error === "string" ? error : "").replace(ERROR_PREFIX, "").trim();
  return permissionCopy[locale].errors[raw] ?? (raw || permissionCopy[locale].planFailed);
}

// The workbench permission extension sends a fixed layout: the title names the
// tool, the message holds the question, the operation summary and optional
// "敏感文件 · Sensitive: <path> (<reason>)" lines. Anything else is shown as-is.
export function parseApprovalRequest(title: string | undefined, message: string | undefined, locale: Locale): ApprovalRequest {
  const text = permissionCopy[locale];
  const tool = title?.startsWith(TITLE_PREFIX) ? title.slice(TITLE_PREFIX.length).trim() : "";
  const lines = (message ?? "").replace(/\r\n/g, "\n").split("\n");
  if (lines[0] === QUESTION) lines.shift();
  const sensitive: ApprovalRequest["sensitive"] = [];
  const summary: string[] = [];
  const notes: NonNullable<ApprovalRequest["notes"]> = [];
  let network: string | undefined;
  let approvalId: string | undefined;
  let rule: string | undefined;
  // Everything after the diff marker is the diff, verbatim.
  const diffAt = tool ? lines.indexOf(DIFF) : -1;
  const diffLines = diffAt >= 0 ? lines.splice(diffAt).slice(1) : [];
  let truncatedLines: number | undefined;
  const truncated = TRUNCATED.exec(diffLines.at(-1) ?? "");
  if (truncated) { diffLines.pop(); truncatedLines = Number(truncated[1]); }
  for (const line of lines) {
    const match = SENSITIVE.exec(line);
    const preview = tool ? PREVIEW.exec(line) : null;
    const named = tool ? APPROVAL.exec(line) : null;
    const ruled = tool ? RULE_LINE.exec(line) : null;
    if (named) {
      approvalId = named[1];
    } else if (ruled) {
      rule = ruled[1];
    } else if (tool && line.startsWith(NETWORK)) {
      network = line.slice(NETWORK.length).trim();
    } else if (preview) {
      notes.push({ note: preview[1], label: (text.previewNotes as Record<string, string>)[preview[1]] ?? preview[1] });
    } else if (match) {
      const reason = match[2];
      sensitive.push({ path: match[1], reason, label: (text.reasons as Record<string, string>)[reason] ?? reason });
    } else {
      summary.push(line);
    }
  }
  while (summary.length && !summary[0].trim()) summary.shift();
  while (summary.length && !summary.at(-1)!.trim()) summary.pop();
  const label = tool ? text.tools[tool] ?? tool : title || text.request;
  const diff = diffLines.length ? { text: diffLines.join("\n"), ...(truncatedLines ? { truncatedLines } : {}),
    additions: diffLines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length,
    deletions: diffLines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length } : undefined;
  return { tool, label, summary: summary.join("\n"), sensitive, ...(network ? { network } : {}), ...(notes.length ? { notes } : {}),
    ...(diff ? { diff } : {}), ...(approvalId ? { approvalId } : {}), ...(rule ? { rule } : {}) };
}
