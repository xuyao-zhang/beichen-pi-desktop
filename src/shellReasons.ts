type Locale = "en" | "zh";

/** The native host reports restrictions in Chinese; show the English wording in the English UI. */
const SHELL_REASONS_EN: Record<string, string> = {
  "当前会话尚未绑定受控 Git 工作树。请创建新的工作树会话或从现有会话创建工作树分叉。":
    "This session is not bound to a managed Git worktree. Start a worktree session or fork this session into a worktree.",
  "当前宿主缺少 Windows x64 原生隔离运行时。": "This host is missing the Windows x64 native isolation runtime.",
  "Windows PowerShell 不可用。": "Windows PowerShell is unavailable.",
  "当前会话身份无法核验": "The current session identity cannot be verified.",
  "当前会话的工作树登记已失效": "This session's worktree registration is no longer valid.",
  "当前会话目录与受控工作树不一致": "The session folder does not match its managed worktree.",
  "PowerShell 命令无效或超过 Windows 启动长度": "The PowerShell command is invalid or exceeds the Windows launch length.",
  "PowerShell 网络策略无效": "The PowerShell network policy is invalid.",
};
export function shellReasonText(reason: string | undefined, locale: Locale) {
  if (!reason || locale !== "en") return reason;
  return SHELL_REASONS_EN[reason.trim()] ?? reason;
}
