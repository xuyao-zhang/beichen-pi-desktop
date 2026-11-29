import type { Locale } from "./types";
import { projectEnvironmentLabels as labels } from "./projectEnvironmentLabels.ts";

// The full project-and-environment dictionary, used only by the panels and chips that load on demand
// (WorkbenchProjectEnvironment, WorkbenchRunContextBar). The first paint reads src/projectEnvironmentLabels.ts.
const text = {
  zh: {
    ...labels.zh,
    runContext: "运行上下文", environment: "环境", project: "项目", worktree: "工作树", permission: "权限", network: "网络",
    model: "模型", role: "角色", thinking: "思考", noWorktree: "无受管工作树", noModel: "未选择模型",
    verified: "已核验", unverified: "未核验", references: (count: number) => `+${count} 个引用目录`,
    folders: (count: number) => count === 1 ? "1 个目录" : `${count} 个目录`,
    blocked: "已阻止", internetClient: "Internet 客户端", unavailable: "运行上下文暂不可读", retry: "重试", loading: "正在读取运行上下文…",
    open: "打开项目与环境", executionTitle: "执行与权限", effective: "实际生效",
    nativePolicy: "受控权限扩展", nativeShell: "原生隔离 PowerShell", available: "可用", notAvailable: "不可用",
    networkTitle: "网络访问", networkScope: "仅作用于此会话与此工作树中的隔离 PowerShell。回环地址与局域网仍被阻止，系统防火墙不会改动。",
    allowNetwork: "允许 Internet 客户端访问…", blockNetwork: "阻止网络", confirmNetworkTitle: "允许此会话访问 Internet？",
    confirmNetwork: "受控 PowerShell 的 AppContainer 令牌将只增加 Internet 客户端能力（S-1-15-3-1）。下一次运行生效，随时可撤回。",
    confirm: "确认允许", cancel: "取消", networkNeedsWorktree: "需要受管 Git 工作树才能设置网络策略。", networkPlan: "规划模式下保持网络阻止。",
    networkGranted: "已授权", networkNative: "原生令牌", auditTitle: "执行审计", auditEmpty: "此会话还没有原生命令记录。",
    networkEvents: "网络策略记录", granted: "已授权 Internet 客户端", revoked: "已撤回网络授权", exit: "退出码", capabilities: "能力 SID",
    running: "运行中", completed: "已完成", failed: "失败", cancelled: "已停止", refused: "已拒绝", interrupted: "已中断",
    requested: "请求", effectivePolicy: "生效", copied: "已复制", outsideTitle: "工作树外文件授权", refresh: "刷新",

    planner: "规划", executor: "执行", performance: "性能模式", root: "目录", workspaceId: "工作树 ID", duration: "耗时",
    loopback: "回环与局域网始终阻止；访问 Internet 还取决于宿主网络与防火墙。", lastRuns: "最近的原生命令",
    tokenShape: (count: number) => count === 0 ? "无能力 SID" : `${count} 个能力 SID`, notRecorded: "未记录",
    refLimit: "最多附加 6 个引用片段。", refAttached: "引用片段已附加到输入框。", folderProject: "多目录项目", grantsTitle: "授权与撤回",
    environmentsTitle: "执行环境", envOnlyLocal: "此版本只将命令路由到本机。WSL 2、容器与 SSH 仅能核验，不能被选为执行目标。",
    networkSupport: "网络策略仅适用于 Windows x64 上的受管工作树。", networkPending: "正在更新网络策略…",
  },
  en: {
    ...labels.en,
    runContext: "Run context", environment: "Environment", project: "Project", worktree: "Worktree", permission: "Permission", network: "Network",
    model: "Model", role: "Role", thinking: "Thinking", noWorktree: "No managed worktree", noModel: "No model selected",
    verified: "Verified", unverified: "Not verified", references: (count: number) => `+${count} reference${count === 1 ? "" : "s"}`,
    folders: (count: number) => count === 1 ? "1 folder" : `${count} folders`,
    blocked: "Blocked", internetClient: "Internet client", unavailable: "Run context is unavailable", retry: "Retry", loading: "Reading run context…",
    open: "Open project and environment", executionTitle: "Execution and permissions", effective: "In effect",
    nativePolicy: "Managed permission extension", nativeShell: "Isolated native PowerShell", available: "Available", notAvailable: "Unavailable",
    networkTitle: "Network access", networkScope: "Applies only to isolated PowerShell in this session and worktree. Loopback and private networks stay blocked, and the system firewall is unchanged.",
    allowNetwork: "Allow Internet client access…", blockNetwork: "Block network", confirmNetworkTitle: "Allow Internet access for this session?",
    confirmNetwork: "The managed PowerShell AppContainer token gains only the Internet client capability (S-1-15-3-1). It applies from the next run and can be revoked at any time.",
    confirm: "Allow", cancel: "Cancel", networkNeedsWorktree: "A managed Git worktree is required to set the network policy.", networkPlan: "Plan mode keeps the network blocked.",
    networkGranted: "Granted", networkNative: "Native token", auditTitle: "Execution audit", auditEmpty: "No native commands have run in this session yet.",
    networkEvents: "Network policy history", granted: "Internet client granted", revoked: "Network grant revoked", exit: "Exit code", capabilities: "Capability SIDs",
    running: "Running", completed: "Completed", failed: "Failed", cancelled: "Stopped", refused: "Refused", interrupted: "Interrupted",
    requested: "Requested", effectivePolicy: "Effective", copied: "Copied", outsideTitle: "Outside-worktree file grants", refresh: "Refresh",

    planner: "Planner", executor: "Executor", performance: "Performance mode", root: "Folder", workspaceId: "Worktree ID", duration: "Duration",
    loopback: "Loopback and private networks stay blocked. Internet reachability also depends on the host network and firewall.",
    lastRuns: "Recent native commands",
    tokenShape: (count: number) => count === 0 ? "No capability SIDs" : `${count} capability SID${count === 1 ? "" : "s"}`, notRecorded: "Not recorded",
    refLimit: "Up to 6 reference excerpts can be attached.", refAttached: "Reference excerpt attached to the composer.", folderProject: "Multi-folder project",
    grantsTitle: "Grants and revocation", environmentsTitle: "Execution environments",
    envOnlyLocal: "This build routes commands to Local only. WSL 2, containers and SSH can be verified but cannot be selected as targets.",
    networkSupport: "Network policy applies only to managed worktrees on Windows x64.", networkPending: "Updating network policy…",
  },
} as const;

export type ProjectEnvironmentText = (typeof text)["en"];
export function projectEnvironmentText(locale: Locale): ProjectEnvironmentText { return text[locale] as ProjectEnvironmentText; }
