import type { Locale } from "./types";
import type { WorkbenchPermissionMode } from "./permissionTypes";

const text = {
  zh: {
    runContext: "运行上下文", environment: "环境", project: "项目", worktree: "工作树", permission: "权限", network: "网络",
    model: "模型", role: "角色", thinking: "思考", noWorktree: "无受管工作树", noModel: "未选择模型", local: "本机",
    wsl: "WSL 2", container: "容器", ssh: "SSH", verified: "已核验", unverified: "未核验", references: (count: number) => `+${count} 个引用目录`,
    folders: (count: number) => count === 1 ? "1 个目录" : `${count} 个目录`,
    blocked: "已阻止", internetClient: "Internet 客户端", unavailable: "运行上下文暂不可读", retry: "重试", loading: "正在读取运行上下文…",
    open: "打开项目与环境", panelTitle: "项目与环境", executionTitle: "执行与权限", effective: "实际生效",
    nativePolicy: "受控权限扩展", nativeShell: "原生隔离 PowerShell", available: "可用", notAvailable: "不可用",
    networkTitle: "网络访问", networkScope: "仅作用于此会话与此工作树中的隔离 PowerShell。回环地址与局域网仍被阻止，系统防火墙不会改动。",
    allowNetwork: "允许 Internet 客户端访问…", blockNetwork: "阻止网络", confirmNetworkTitle: "允许此会话访问 Internet？",
    confirmNetwork: "受控 PowerShell 的 AppContainer 令牌将只增加 Internet 客户端能力（S-1-15-3-1）。下一次运行生效，随时可撤回。",
    confirm: "确认允许", cancel: "取消", networkNeedsWorktree: "需要受管 Git 工作树才能设置网络策略。", networkPlan: "规划模式下保持网络阻止。",
    networkGranted: "已授权", networkNative: "原生令牌", auditTitle: "执行审计", auditEmpty: "此会话还没有原生命令记录。",
    networkEvents: "网络策略记录", granted: "已授权 Internet 客户端", revoked: "已撤回网络授权", exit: "退出码", capabilities: "能力 SID",
    running: "运行中", completed: "已完成", failed: "失败", cancelled: "已停止", refused: "已拒绝", interrupted: "已中断",
    requested: "请求", effectivePolicy: "生效", copied: "已复制", outsideTitle: "工作树外文件授权", refresh: "刷新",
    attachedRefs: "引用片段", removeRef: "移除引用", sendRefs: "随消息发送并在发送前重新核验",
    planner: "规划", executor: "执行", performance: "性能模式", root: "目录", workspaceId: "工作树 ID", duration: "耗时",
    loopback: "回环与局域网始终阻止；访问 Internet 还取决于宿主网络与防火墙。", lastRuns: "最近的原生命令",
    tokenShape: (count: number) => count === 0 ? "无能力 SID" : `${count} 个能力 SID`, notRecorded: "未记录",
    refLimit: "最多附加 6 个引用片段。", refAttached: "引用片段已附加到输入框。", folderProject: "多目录项目", grantsTitle: "授权与撤回",
    environmentsTitle: "执行环境", envOnlyLocal: "此版本只将命令路由到本机。WSL 2、容器与 SSH 仅能核验，不能被选为执行目标。",
    networkSupport: "网络策略仅适用于 Windows x64 上的受管工作树。", networkPending: "正在更新网络策略…",
  },
  en: {
    runContext: "Run context", environment: "Environment", project: "Project", worktree: "Worktree", permission: "Permission", network: "Network",
    model: "Model", role: "Role", thinking: "Thinking", noWorktree: "No managed worktree", noModel: "No model selected", local: "Local",
    wsl: "WSL 2", container: "Container", ssh: "SSH", verified: "Verified", unverified: "Not verified", references: (count: number) => `+${count} reference${count === 1 ? "" : "s"}`,
    folders: (count: number) => count === 1 ? "1 folder" : `${count} folders`,
    blocked: "Blocked", internetClient: "Internet client", unavailable: "Run context is unavailable", retry: "Retry", loading: "Reading run context…",
    open: "Open project and environment", panelTitle: "Project and environment", executionTitle: "Execution and permissions", effective: "In effect",
    nativePolicy: "Managed permission extension", nativeShell: "Isolated native PowerShell", available: "Available", notAvailable: "Unavailable",
    networkTitle: "Network access", networkScope: "Applies only to isolated PowerShell in this session and Worktree. Loopback and private networks stay blocked, and the system firewall is unchanged.",
    allowNetwork: "Allow Internet client access…", blockNetwork: "Block network", confirmNetworkTitle: "Allow Internet access for this session?",
    confirmNetwork: "The managed PowerShell AppContainer token gains only the Internet client capability (S-1-15-3-1). It applies from the next run and can be revoked at any time.",
    confirm: "Allow", cancel: "Cancel", networkNeedsWorktree: "A managed Git Worktree is required to set the network policy.", networkPlan: "Plan mode keeps the network blocked.",
    networkGranted: "Granted", networkNative: "Native token", auditTitle: "Execution audit", auditEmpty: "No native commands have run in this session yet.",
    networkEvents: "Network policy history", granted: "Internet client granted", revoked: "Network grant revoked", exit: "Exit code", capabilities: "Capability SIDs",
    running: "Running", completed: "Completed", failed: "Failed", cancelled: "Stopped", refused: "Refused", interrupted: "Interrupted",
    requested: "Requested", effectivePolicy: "Effective", copied: "Copied", outsideTitle: "Outside-Worktree file grants", refresh: "Refresh",
    attachedRefs: "Reference excerpts", removeRef: "Remove reference", sendRefs: "Sent with the message and re-verified before sending",
    planner: "Planner", executor: "Executor", performance: "Performance mode", root: "Folder", workspaceId: "Worktree ID", duration: "Duration",
    loopback: "Loopback and private networks stay blocked. Internet reachability also depends on the host network and firewall.",
    lastRuns: "Recent native commands",
    tokenShape: (count: number) => count === 0 ? "No capability SIDs" : `${count} capability SID${count === 1 ? "" : "s"}`, notRecorded: "Not recorded",
    refLimit: "Up to 6 reference excerpts can be attached.", refAttached: "Reference excerpt attached to the composer.", folderProject: "Multi-folder project",
    grantsTitle: "Grants and revocation", environmentsTitle: "Execution environments",
    envOnlyLocal: "This build routes commands to Local only. WSL 2, containers and SSH can be verified but cannot be selected as targets.",
    networkSupport: "Network policy applies only to managed Worktrees on Windows x64.", networkPending: "Updating network policy…",
  },
} as const;

export type ProjectEnvironmentText = (typeof text)["en"];
export function projectEnvironmentText(locale: Locale): ProjectEnvironmentText { return text[locale] as ProjectEnvironmentText; }

const permissionLabels: Record<Locale, Record<WorkbenchPermissionMode, string>> = {
  zh: { manual: "手动审批", "accept-edits": "接受编辑", plan: "规划", auto: "自动", bypass: "跳过逐项审批" },
  en: { manual: "Manual", "accept-edits": "Accept Edits", plan: "Plan", auto: "Auto", bypass: "Bypass Permissions" },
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
