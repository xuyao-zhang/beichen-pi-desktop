import type { Locale } from "./types";
import type { WorkbenchPermissionMode } from "./permissionTypes";
import { PERMISSION_MODES, PLAN_TITLE, parsePlanCard, parseSettledApproval, permissionModeCopy } from "./permissionModeCopy.ts";

export { PERMISSION_MODES, PLAN_TITLE, parsePlanCard, parseSettledApproval };

export type SensitiveReason = "secrets" | "instructions" | "automation" | "configuration" | "dependencies";
export type PreviewNote = "encoding" | "inexact" | "large" | "replacement-character";

export const permissionCardCopy = {
  en: {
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
    networkLabel: "Network",
    planFailed: "The decision did not reach the agent. Try again.",
    askedByRule: (rule: string) => `Your rule asks for this: ${rule}`,
    denyNote: "Deny with a note", denyNoteLabel: "What should the agent do instead?", denyNoteSend: "Deny and send", denyNoteCancel: "Cancel",
    denyNoteHint: "Enter sends · Esc closes the note", denyNotePlaceholder: "For example: edit the test instead of the snapshot",
  },
  zh: {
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
    networkLabel: "网络",
    planFailed: "决定未送达 Agent，请重试。",
    askedByRule: (rule: string) => `你的规则要求询问：${rule}`,
    denyNote: "拒绝并说明", denyNoteLabel: "Agent 应该改做什么？", denyNoteSend: "拒绝并发送", denyNoteCancel: "取消",
    denyNoteHint: "Enter 发送 · Esc 收起说明", denyNotePlaceholder: "例如：改测试，不要改快照",
  },
};

/** Everything the permission UI says: the mode copy (first paint) and the approval-card copy (loaded with the cards). */
export const permissionCopy = {
  en: { ...permissionModeCopy.en, ...permissionCardCopy.en },
  zh: { ...permissionModeCopy.zh, ...permissionCardCopy.zh },
};

export const permissionRulesCopy = {
  en: {
    title: "Permission rules",
    intro: "Rules apply in every mode. Deny refuses a matching action, even in Bypass; Ask always asks; " +
      "Allow lets a matching action run without asking where the mode would ask, except for protected files and Plan.",
    syntax: "Read(glob) · Edit(glob) · PowerShell(command or prefix*) · WebFetch(domain:host) · WebSearch · MCP(tool)",
    effects: { deny: "Deny", ask: "Ask", allow: "Allow" } as Record<"deny" | "ask" | "allow", string>,
    empty: "No rules", effectLabel: "Effect", ruleLabel: "Rule", placeholder: "Edit(src/**)", add: "Add rule",
    remove: (rule: string) => `Remove ${rule}`, saved: "Rules saved. Running agents use them from their next action.",
    invalid: "That rule is not valid. Use one of the forms above, with a workspace-relative path.",
    failed: "The rules could not be saved.", duplicate: "That rule is already listed.",
    scopes: { user: "User rules", project: "Project rules" } as Record<"user" | "project", string>,
    scopeLabel: "Permission rule scope",
    projectPathLabel: "Project file",
    projectUnavailable: "Open a workspace folder to edit per-project permission rules.",
    projectTrusted: "Trusted workspace · merged with user rules using deny-wins precedence.",
    projectUntrusted: "Untrusted workspace · project rules are ignored until you trust this folder.",
    mergedSummary: (deny: number, ask: number, allow: number) =>
      `Effective merged rules: ${deny} deny, ${ask} ask, ${allow} allow.`,
    importTitle: "Import from Claude Code or Codex",
    importHint: "Read-only inspection of .claude and .codex settings. Source files are never modified.",
    importScan: "Scan configs",
    importScanning: "Scanning…",
    importNone: "No importable permission rules were found in this workspace or user directory.",
    importFailed: "Could not inspect external permission configs.",
    importApplyFailed: "Could not import the selected rules.",
    importSourceLabel: { claude: "Claude Code", codex: "Codex" } as Record<"claude" | "codex", string>,
    importToUser: "Import to user",
    importToProject: "Import to project",
    importAdded: (count: number) => count === 1 ? "Imported 1 new rule." : `Imported ${count} new rules.`,
    importNoNew: "All rules from that source are already present.",
    ruleCount: (count: number) => count === 1 ? "1 rule" : `${count} rules`,
  },
  zh: {
    title: "权限规则",
    intro: "规则在所有模式下生效。拒绝：匹配的操作一律拒绝，跳过逐项审批时也是；询问：始终询问；" +
      "允许：模式本会询问时直接执行匹配的操作，但受保护文件和规划模式除外。",
    syntax: "Read(路径通配) · Edit(路径通配) · PowerShell(命令或前缀*) · WebFetch(domain:主机) · WebSearch · MCP(工具)",
    effects: { deny: "拒绝", ask: "询问", allow: "允许" } as Record<"deny" | "ask" | "allow", string>,
    empty: "没有规则", effectLabel: "效果", ruleLabel: "规则", placeholder: "Edit(src/**)", add: "添加规则",
    remove: (rule: string) => `删除 ${rule}`, saved: "规则已保存。运行中的智能体从下一次操作起使用新规则。",
    invalid: "规则无效。请使用上面的写法，路径相对于工作区。",
    failed: "无法保存规则。", duplicate: "这条规则已经存在。",
    scopes: { user: "全局规则", project: "项目规则" } as Record<"user" | "project", string>,
    scopeLabel: "权限规则范围",
    projectPathLabel: "项目规则文件",
    projectUnavailable: "打开工作区文件夹后可编辑项目级权限规则。",
    projectTrusted: "工作区已信任 · 已按拒绝优先原则与全局规则合并生效。",
    projectUntrusted: "工作区未信任 · 信任此文件夹前，项目规则不会生效。",
    mergedSummary: (deny: number, ask: number, allow: number) =>
      `当前合并生效规则：拒绝 ${deny} 条、询问 ${ask} 条、允许 ${allow} 条。`,
    importTitle: "一键导入外部规则",
    importHint: "仅以只读方式检测 Claude Code 与 Codex 配置文件，绝不修改原文件。",
    importScan: "检测配置",
    importScanning: "正在检测…",
    importNone: "未在当前工作区或用户目录检测到可导入的权限规则。",
    importFailed: "无法检测外部权限配置。",
    importApplyFailed: "无法导入选中的规则。",
    importSourceLabel: { claude: "Claude Code", codex: "Codex" } as Record<"claude" | "codex", string>,
    importToUser: "导入到全局",
    importToProject: "导入到项目",
    importAdded: (count: number) => `已导入 ${count} 条新规则。`,
    importNoNew: "该配置中的规则均已存在，未新增重复项。",
    ruleCount: (count: number) => `共 ${count} 条`,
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
      // The extension writes "<zh> / <en> (SID)": keep the part in the person's language, never the raw SID.
      const parts = line.slice(NETWORK.length).replace(/\s*\(?S-\d(?:-\d+)+\)?/g, "").split(" / ").map((part) => part.trim()).filter(Boolean);
      const token = (locale === "zh" ? parts[0] : parts[1] ?? parts[0]) ?? "";
      if (token) network = `${text.networkLabel}: ${token}`;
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
