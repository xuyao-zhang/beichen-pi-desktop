import type { Locale } from "../types.ts";

export interface AgentStudioCopy {
  title: string;
  subtitle: string;
  newAgent: string;
  importJson: string;
  exportJson: string;
  duplicate: string;
  duplicateToCustomize: string;
  save: string;
  saving: string;
  cancel: string;
  delete: string;
  confirmDelete: string;
  copyMention: string;
  copiedMention: string;
  searchPlaceholder: string;
  scopeAll: string;
  scopeBuiltin: string;
  scopeUser: string;
  scopeProject: string;
  badgeBuiltin: string;
  badgeUser: string;
  badgeProject: string;
  readonlyNotice: string;
  projectTrustNote: string;
  emptyTitle: string;
  emptyHelp: string;
  selectHint: string;
  unavailable: string;
  loading: string;
  fieldName: string;
  fieldNameZh: string;
  fieldId: string;
  fieldIdHelp: string;
  fieldScope: string;
  fieldIcon: string;
  fieldDescription: string;
  fieldDescriptionZh: string;
  fieldSystemPrompt: string;
  fieldPromptChars: string;
  fieldModel: string;
  modelInherited: string;
  fieldThinking: string;
  fieldPermissionCeiling: string;
  permissionNote: string;
  fieldMemoryScope: string;
  fieldAllowedTools: string;
  toolsPresetReadOnly: string;
  toolsPresetCode: string;
  toolsPresetAll: string;
  fieldTags: string;
  tagsPlaceholder: string;
  mentionUsageTitle: string;
  mentionUsageHint: string;
  savedNotice: string;
  deletedNotice: string;
  duplicatedNotice: string;
  exportedNotice: string;
  importedNotice: string;
  errorLoad: string;
  errorSave: string;
  errorImport: string;
  errorExport: string;
  errorRequired: string;
  permissions: Record<"plan" | "manual" | "accept-edits" | "auto", string>;
  memoryScopes: Record<"none" | "project" | "global" | "all", string>;
  thinkingLevels: Record<string, string>;
  toolLabels: Record<string, string>;
  iconLabels: Record<string, string>;
}

const COPY: Record<Locale, AgentStudioCopy> = {
  zh: {
    title: "智能体工作室",
    subtitle: "创建、定制并管理可复用的专属智能体角色，在对话中使用 @agent:<id> 或在任务编排中直接调用。",
    newAgent: "新建智能体",
    importJson: "导入 JSON",
    exportJson: "导出 JSON",
    duplicate: "复制",
    duplicateToCustomize: "复制并定制",
    save: "保存角色",
    saving: "正在保存…",
    cancel: "取消",
    delete: "删除",
    confirmDelete: "确认删除",
    copyMention: "复制调用指令",
    copiedMention: "已复制 {mention}",
    searchPlaceholder: "搜索名称、ID 或标签",
    scopeAll: "全部",
    scopeBuiltin: "内置模板",
    scopeUser: "用户角色",
    scopeProject: "项目角色",
    badgeBuiltin: "内置",
    badgeUser: "用户",
    badgeProject: "项目",
    readonlyNotice: "内置 starter 角色为只读模板。点击「复制并定制」即可生成属于你的可编辑副本。",
    projectTrustNote: "项目级角色保存在工作区 .beichen/agents/ 下，仅在当前工作区已受信任时才会加载与保存。",
    emptyTitle: "没有符合条件的智能体",
    emptyHelp: "调整搜索关键词，或创建一个新的自定义智能体。",
    selectHint: "从左侧选择一个智能体查看详情，或点击「新建智能体」。",
    unavailable: "智能体工作室在当前窗口中不可用。",
    loading: "正在读取智能体列表…",
    fieldName: "英文名称",
    fieldNameZh: "中文名称（可选）",
    fieldId: "角色 ID",
    fieldIdHelp: "用于 @agent:<id> 调用，仅支持小写字母、数字、连字符和下划线。",
    fieldScope: "作用域",
    fieldIcon: "图标",
    fieldDescription: "英文简介",
    fieldDescriptionZh: "中文简介（可选）",
    fieldSystemPrompt: "系统提示词",
    fieldPromptChars: "{n} 字符",
    fieldModel: "模型覆盖",
    modelInherited: "沿用当前会话模型",
    fieldThinking: "思考强度",
    fieldPermissionCeiling: "权限上限",
    permissionNote: "角色权限上限仅用于收窄能力，永远不会突破当前会话的安全策略。",
    fieldMemoryScope: "记忆作用域",
    fieldAllowedTools: "允许工具清单",
    toolsPresetReadOnly: "仅只读分析",
    toolsPresetCode: "代码编辑",
    toolsPresetAll: "完整工具",
    fieldTags: "标签（逗号分隔）",
    tagsPlaceholder: "例如：架构, 审查, 安全",
    mentionUsageTitle: "快捷调用方式",
    mentionUsageHint: "在聊天输入框中输入 @agent:{id} 你的任务，或在任务控制台中将该角色指派给子任务。",
    savedNotice: "已保存智能体角色。",
    deletedNotice: "已删除智能体角色。",
    duplicatedNotice: "已复制为可编辑的用户角色。",
    exportedNotice: "已导出为 JSON 文件。",
    importedNotice: "已导入智能体角色：{name}",
    errorLoad: "无法加载智能体列表。",
    errorSave: "保存智能体失败。",
    errorImport: "导入智能体失败。",
    errorExport: "导出智能体失败。",
    errorRequired: "请填写智能体名称与系统提示词。",
    permissions: {
      plan: "只读规划（Plan）",
      manual: "手动审批（Manual）",
      "accept-edits": "自动接受编辑（Accept Edits）",
      auto: "自动模式（受限于会话上限）",
    },
    memoryScopes: {
      none: "不注入记忆",
      project: "仅当前项目记忆",
      global: "仅全局记忆",
      all: "项目 + 全局记忆",
    },
    thinkingLevels: {
      off: "关闭",
      minimal: "极低",
      low: "低",
      medium: "中",
      high: "高",
      xhigh: "超高",
      max: "最高",
    },
    toolLabels: {
      read: "读取文件 (read)",
      grep: "内容搜索 (grep)",
      find: "文件查找 (find)",
      ls: "目录列表 (ls)",
      apply_patch: "代码补丁 (apply_patch)",
      beichen_powershell: "沙箱命令 (beichen_powershell)",
      web_search: "网页搜索 (web_search)",
      fetch: "网页抓取 (fetch)",
      publish_artifact: "发布产物 (publish_artifact)",
      read_artifact: "读取产物 (read_artifact)",
      request_decision: "请求审批 (request_decision)",
      finish_task: "提交结果 (finish_task)",
    },
    iconLabels: {
      compass: "架构罗盘",
      shield: "安全护盾",
      search: "研究放大镜",
      "check-circle": "质量校验",
      bot: "智能体",
      code: "工程代码",
      sparkles: "创意增强",
      terminal: "终端执行",
      cpu: "算力核心",
      layers: "分层系统",
    },
  },
  en: {
    title: "Agent Studio",
    subtitle: "Create, customize, and manage reusable agent personas for @agent:<id> prompts and multi-agent Missions.",
    newAgent: "New agent",
    importJson: "Import JSON",
    exportJson: "Export JSON",
    duplicate: "Duplicate",
    duplicateToCustomize: "Duplicate & customize",
    save: "Save agent",
    saving: "Saving…",
    cancel: "Cancel",
    delete: "Delete",
    confirmDelete: "Confirm delete",
    copyMention: "Copy invocation",
    copiedMention: "Copied {mention}",
    searchPlaceholder: "Search by name, id, or tag",
    scopeAll: "All",
    scopeBuiltin: "Built-in",
    scopeUser: "User",
    scopeProject: "Project",
    badgeBuiltin: "Built-in",
    badgeUser: "User",
    badgeProject: "Project",
    readonlyNotice: "Built-in starter personas are read-only templates. Duplicate one to customize it for your workflow.",
    projectTrustNote: "Project agents live in .beichen/agents/ and are only loaded or saved when this workspace is trusted.",
    emptyTitle: "No matching agents",
    emptyHelp: "Try another search query or create a custom agent persona.",
    selectHint: "Select an agent on the left to inspect it, or click New agent.",
    unavailable: "Agent Studio is unavailable in this window.",
    loading: "Loading agent profiles…",
    fieldName: "Name",
    fieldNameZh: "Chinese name (optional)",
    fieldId: "Agent ID",
    fieldIdHelp: "Used with @agent:<id>. Lowercase letters, digits, hyphens, and underscores only.",
    fieldScope: "Scope",
    fieldIcon: "Icon",
    fieldDescription: "Description",
    fieldDescriptionZh: "Chinese description (optional)",
    fieldSystemPrompt: "System prompt",
    fieldPromptChars: "{n} chars",
    fieldModel: "Model override",
    modelInherited: "Inherit active session model",
    fieldThinking: "Thinking level",
    fieldPermissionCeiling: "Permission ceiling",
    permissionNote: "A persona ceiling can only restrict capabilities; it never elevates above the active session policy.",
    fieldMemoryScope: "Memory scope",
    fieldAllowedTools: "Allowed tools",
    toolsPresetReadOnly: "Read-only",
    toolsPresetCode: "Code editor",
    toolsPresetAll: "Full sandbox",
    fieldTags: "Tags (comma-separated)",
    tagsPlaceholder: "e.g. architecture, review, security",
    mentionUsageTitle: "Quick invocation",
    mentionUsageHint: "Type @agent:{id} followed by your prompt in chat, or assign this persona to a Mission step.",
    savedNotice: "Agent profile saved.",
    deletedNotice: "Agent profile deleted.",
    duplicatedNotice: "Duplicated into an editable user agent.",
    exportedNotice: "Agent profile exported to JSON.",
    importedNotice: "Imported agent profile: {name}",
    errorLoad: "Could not load agent profiles.",
    errorSave: "Could not save agent profile.",
    errorImport: "Could not import agent profile.",
    errorExport: "Could not export agent profile.",
    errorRequired: "Provide both an agent name and a system prompt.",
    permissions: {
      plan: "Read-only plan",
      manual: "Manual approval",
      "accept-edits": "Accept edits",
      auto: "Auto (clamped by session)",
    },
    memoryScopes: {
      none: "None",
      project: "Project only",
      global: "Global only",
      all: "Project + Global",
    },
    thinkingLevels: {
      off: "Off",
      minimal: "Minimal",
      low: "Low",
      medium: "Medium",
      high: "High",
      xhigh: "Extra high",
      max: "Max",
    },
    toolLabels: {
      read: "Read files (read)",
      grep: "Search text (grep)",
      find: "Find files (find)",
      ls: "List directory (ls)",
      apply_patch: "Apply patch (apply_patch)",
      beichen_powershell: "Sandboxed shell (beichen_powershell)",
      web_search: "Web search (web_search)",
      fetch: "Fetch URL (fetch)",
      publish_artifact: "Publish artifact (publish_artifact)",
      read_artifact: "Read artifact (read_artifact)",
      request_decision: "Request decision (request_decision)",
      finish_task: "Finish task (finish_task)",
    },
    iconLabels: {
      compass: "Compass",
      shield: "Shield",
      search: "Search",
      "check-circle": "Check",
      bot: "Bot",
      code: "Code",
      sparkles: "Sparkles",
      terminal: "Terminal",
      cpu: "CPU",
      layers: "Layers",
    },
  },
};

export function agentStudioCopyOf(locale: Locale): AgentStudioCopy {
  return COPY[locale];
}
