import type { Locale } from "./types";
import type { WorkbenchPermissionMode } from "./permissionTypes";

const permissionLabels: Record<Locale, Record<WorkbenchPermissionMode, string>> = {
  zh: { manual: "手动审批", "accept-edits": "接受编辑", plan: "规划", auto: "自动", bypass: "跳过逐项审批" },
  en: { manual: "Manual", "accept-edits": "Accept edits", plan: "Plan", auto: "Auto", bypass: "Bypass permissions" },
};
export function permissionModeLabel(locale: Locale, mode: WorkbenchPermissionMode) { return permissionLabels[locale][mode] ?? mode; }

const thinkingLabels: Record<Locale, Record<string, string>> = {
  zh: { off: "关闭", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "超高", max: "极高" },
  en: { off: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" },
};
export function thinkingLevelLabel(locale: Locale, level: string | undefined) {
  return level ? thinkingLabels[locale][level] ?? level.toUpperCase() : "—";
}

// Diagnostic codes from the trusted host mapped to bilingual guidance. The
// raw code stays available as a tooltip for support.
const issues: Record<string, { zh: string; en: string }> = {
  scope_unavailable: { zh: "当前会话或目录不可用。请等待会话就绪后重试。", en: "The current session or folder is unavailable. Wait until the session is ready, then retry." },
  scope_changed: { zh: "会话、目录或权限已切换，请重新操作。", en: "The session, folder or permission changed. Try again in the current scope." },
  authorization_required: { zh: "此操作需要明确授权。", en: "This action needs explicit authorization." },
  route_unavailable: { zh: "此环境只能核验，命令尚不能路由到该目标。", en: "This environment can be verified, but commands cannot be routed to it yet." },
  native_probe_required: { zh: "请先运行原生核验。", en: "Run the native verification first." },
  managed_worktree_required: { zh: "需要受管 Git 工作树。", en: "A managed Git Worktree is required." },
  plan_read_only: { zh: "规划模式只允许读取。", en: "Plan mode is read-only." },
  native_unavailable: { zh: "此宿主无法生成 Internet 客户端令牌。", en: "This host cannot produce an Internet client token." },
  native_shell_unavailable: { zh: "原生隔离 PowerShell 暂不可用。请重新构建 Windows 隔离组件或重启北辰。", en: "Isolated native PowerShell is unavailable. Rebuild the Windows isolation helper or restart Beichen." },
  native_policy_unverified: { zh: "受控权限扩展未通过核验，命令不会运行。", en: "The managed permission extension is not verified, so commands do not run." },
  unreadable: { zh: "网络策略记录无法读取，已按阻止处理。", en: "The network policy record could not be read, so the network stays blocked." },
  folder_protected: { zh: "该目录受保护，不能作为引用目录。", en: "That folder is protected and cannot be a reference folder." },
  folder_changed: { zh: "目录已变化，请重新选择。", en: "The folder changed. Choose it again." },
  folder_unavailable: { zh: "无法读取该目录。", en: "That folder cannot be read." },
  folder_picker_busy: { zh: "目录选择窗口已打开。", en: "A folder picker is already open." },
  folder_not_authorized: { zh: "该目录未获授权。", en: "That folder is not authorized." },
  reference_path_invalid: { zh: "请输入目录内的相对路径。", en: "Enter a relative path inside the folder." },
  reference_path_protected: { zh: "该路径受保护。", en: "That path is protected." },
  reference_unavailable: { zh: "无法读取该文件或行号。", en: "That file or line could not be read." },
  reference_range_unavailable: { zh: "该行号超出文件范围。", en: "That line is outside the file." },
  reference_stale: { zh: "引用内容已变化，请重新预览。", en: "The referenced content changed. Preview it again." },
  reference_limit: { zh: "引用超过大小上限。", en: "The references exceed the size limit." },
  approval_unavailable: { zh: "此审批已处理或已失效。", en: "This approval was already handled or is no longer valid." },
  approval_expired: { zh: "此审批已过期。", en: "This approval has expired." },
  stopped: { zh: "已请求停止，此次点击未授权任何文件操作。", en: "Stop was requested, so this click authorized no file action." },
  grant_revoked: { zh: "授权已撤回。", en: "The grant was revoked." },
  update_unavailable: { zh: "此宿主无法执行经核验的文件更新。", en: "Verified file updates are unavailable on this host." },
  busy: { zh: "另一项核验正在进行。", en: "Another verification is in progress." },
};

export function issueCode(reason: unknown) {
  const raw = reason instanceof Error ? reason.message : String(reason ?? "");
  return /(?:project_environment|network_policy|escalation|environment|project_set)_[a-z_]+/.exec(raw)?.[0] ?? "";
}

export function friendlyIssue(locale: Locale, reason: unknown, fallback: { zh: string; en: string } | string) {
  const code = issueCode(reason);
  const key = code.replace(/^(?:project_environment|network_policy|escalation|environment|project_set)_/, "");
  const entry = issues[key];
  if (entry) return { message: entry[locale], code };
  return { message: typeof fallback === "string" ? fallback : fallback[locale], code };
}
