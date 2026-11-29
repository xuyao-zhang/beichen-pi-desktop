import type { Locale } from "./types";

const copy = {
  zh: {
    title: "本机生态", imported: "已导入", servers: "MCP 服务", empty: "当前项目没有已导入的 MCP 服务。",
    noImported: "还没有已导入的技能、规则或项目。", scan: "扫描本机配置", refresh: "刷新", preview: "导入预览",
    importSelection: "导入勾选项", noneFound: "在受支持的位置没有找到可导入项。", selected: "已选",
    close: "关闭", enable: "启用", disable: "停用", enabled: "已授权", disabled: "已停用",
    authorize: "授权使用 MCP 服务", trustHelp: "按需连接时将使用下方配置。单个工具需要另外授权。",
    executable: "可执行程序", destination: "服务来源", declared: "声明的授权范围",
    environment: "可传入的环境变量", authentication: "含认证配置", inactiveInSource: "来源配置已停用",
    unverifiedOrigin: "服务地址使用变量，无法确认其来源。", toolApproval: "工具权限",
    diagnose: "诊断连接", disconnect: "断开", disconnected: "未连接", connecting: "连接中", connected: "已连接", failed: "连接失败",
    tool: "工具", approve: "允许", revoke: "撤销", granted: "已允许", staleGrant: "定义已变化，需重新授权",
    noTools: "尚未发现可用工具。", protocol: "协议版本", schemaBytes: "定义字节", ms: "毫秒",
    mcp: "MCP 服务", skill: "技能", guidance: "规则", project: "项目", files: "个文件", openProject: "打开项目",
    loading: "正在读取配置…", failedAction: "未完成此操作。",
    issues: {
      stale_preview: "预览已过期，请重新扫描。", stale_source: "来源配置已变化，请重新扫描。",
      stale_server: "服务授权已更新，请查看当前状态。", tool_definition_changed: "工具定义已更新。请重新诊断并审阅。", malformed_configuration: "配置文件格式不正确。",
      linked_source: "来源包含链接，无法确认其实际位置。", unsupported_source: "此来源类型不可导入。",
      hooks_require_configuration: "生命周期钩子需要单独配置。", source_too_large: "来源超出导入容量。",
      invalid_server_config: "MCP 服务缺少有效配置。", source_unreadable: "无法读取来源配置。",
      insecure_endpoint: "远程服务应使用 HTTPS。", unresolved_endpoint_origin: "无法判断远程服务的来源。",
      unsupported_protocol: "服务使用了此客户端不支持的协议版本。", authentication_required: "服务需要有效的认证。",
      missing_environment: "所需的环境变量未授权或没有值。", redirect_disallowed: "服务返回了重定向。",
      request_timed_out: "请求超时。", executable_not_found: "找不到配置的可执行程序。",
      secure_storage_unavailable: "系统的加密存储不可用。",
    } as Record<string, string>,
  },
  en: {
    title: "Local ecosystem", imported: "Imported", servers: "MCP servers", empty: "This project has no imported MCP servers.",
    noImported: "No skills, guidance, or projects have been imported.", scan: "Scan local settings", refresh: "Refresh", preview: "Preview imports",
    importSelection: "Import selected", noneFound: "No imports were found in the supported locations.", selected: "selected",
    close: "Close", enable: "Enable", disable: "Disable", enabled: "Authorized", disabled: "Disabled",
    authorize: "Authorize MCP server", trustHelp: "Connections will use the configuration below. Individual tools require separate authorization.",
    executable: "Executable", destination: "Server origin", declared: "Declared scopes",
    environment: "Environment variables to forward", authentication: "Authentication configured", inactiveInSource: "Disabled at source",
    unverifiedOrigin: "The server origin cannot be verified from its variable-based address.", toolApproval: "Tool permissions",
    diagnose: "Diagnose connection", disconnect: "Disconnect", disconnected: "Disconnected", connecting: "Connecting", connected: "Connected", failed: "Connection failed",
    tool: "Tool", approve: "Allow", revoke: "Revoke", granted: "Allowed", staleGrant: "Definition changed. Review it again.",
    noTools: "No tools have been discovered.", protocol: "Protocol version", schemaBytes: "Definition bytes", ms: "ms",
    mcp: "MCP server", skill: "Skill", guidance: "Guidance", project: "Project", files: "files", openProject: "Open project",
    loading: "Reading settings…", failedAction: "The action did not complete.",
    issues: {
      stale_preview: "The preview expired. Scan again.", stale_source: "The source configuration changed. Scan again.",
      stale_server: "The server authorization changed. Review its current status.", tool_definition_changed: "The tool definition changed. Diagnose and review it again.", malformed_configuration: "The configuration file has invalid syntax.",
      linked_source: "The source contains an unresolved link.", unsupported_source: "This source type cannot be imported.",
      hooks_require_configuration: "Lifecycle hooks require separate configuration.", source_too_large: "The source exceeds the import limit.",
      invalid_server_config: "The MCP server configuration is invalid.", source_unreadable: "The source configuration could not be read.",
      insecure_endpoint: "Remote servers require HTTPS.", unresolved_endpoint_origin: "The remote origin could not be verified.",
      unsupported_protocol: "The server uses an unsupported protocol version.", authentication_required: "The server requires valid authentication.",
      missing_environment: "A required environment variable is unapproved or empty.", redirect_disallowed: "The server responded with a redirect.",
      request_timed_out: "The request timed out.", executable_not_found: "The configured executable could not be found.",
      secure_storage_unavailable: "System encryption is unavailable.",
    } as Record<string, string>,
  },
};

export const ECO_VENDOR_LABELS = { claude: "Claude", codex: "Codex", gemini: "Gemini / Antigravity", plugin: "Plugin" } as const;
export function ecosystemCopy(locale: Locale) { return copy[locale]; }
export type EcosystemCopy = ReturnType<typeof ecosystemCopy>;
