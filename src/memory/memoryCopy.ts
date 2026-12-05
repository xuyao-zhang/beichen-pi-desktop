import type { Locale } from "../types.ts";
import type { MemoryKind, MemoryScopeFilter, MemoryTier } from "./memoryTypes.ts";

export interface MemoryCopy {
  heading: string;
  subtitle: string;
  compactTitle: string;
  searchPlaceholder: string;
  searchLabel: string;
  addMemory: string;
  refresh: string;
  previewToggle: string;
  previewTitle: string;
  previewDescription: string;
  previewPromptPlaceholder: string;
  previewBudgetLabel: string;
  previewEmpty: string;
  previewRun: string;
  previewTokensSummary: (used: number, budget: number, count: number) => string;
  previewItemTokens: (tokens: number) => string;
  previewBlockLabel: string;
  statsTotal: (count: number) => string;
  statsProject: (count: number) => string;
  statsGlobal: (count: number) => string;
  statsPinned: (count: number) => string;
  statsLinks: (count: number) => string;
  scopes: Record<MemoryScopeFilter, string>;
  tiers: Record<MemoryTier, string>;
  kinds: Record<MemoryKind | "all", string>;
  relations: Record<string, string>;
  kindFilterLabel: string;
  pin: string;
  unpin: string;
  pinnedBadge: string;
  edit: string;
  link: string;
  remove: string;
  confirmRemove: string;
  cancel: string;
  save: string;
  saving: string;
  createTitle: string;
  editTitle: string;
  fieldTitle: string;
  fieldTitlePlaceholder: string;
  fieldContent: string;
  fieldContentPlaceholder: string;
  fieldScope: string;
  fieldTier: string;
  fieldKind: string;
  fieldTags: string;
  fieldTagsPlaceholder: string;
  fieldConfidence: string;
  fieldPinned: string;
  fieldPinnedHelp: string;
  linkTitle: string;
  linkTargetLabel: string;
  linkTargetPlaceholder: string;
  linkRelationLabel: string;
  linkSubmit: string;
  linkedMemories: string;
  outgoing: string;
  incoming: string;
  noMemoriesTitle: string;
  noMemoriesHelp: string;
  noMatchesTitle: string;
  noMatchesHelp: string;
  unavailableTitle: string;
  unavailableHelp: string;
  loading: string;
  recalledCount: (count: number) => string;
  confidenceLabel: (pct: number) => string;
  projectUnavailableNote: string;
  validationMissingFields: string;
  errorLoad: string;
  errorSave: string;
  errorRemove: string;
  errorLink: string;
  errorPreview: string;
  reasonLabels: Record<string, string>;
}

const COPY: Record<Locale, MemoryCopy> = {
  zh: {
    heading: "记忆图谱",
    subtitle: "跨会话持久保存项目决策、偏好、架构约定与关联关系，并按预算自动注入下一轮对话。",
    compactTitle: "记忆图谱",
    searchPlaceholder: "搜索记忆标题、内容或标签",
    searchLabel: "搜索记忆",
    addMemory: "新建记忆",
    refresh: "刷新",
    previewToggle: "本轮注入预览",
    previewTitle: "下一轮对话注入预览",
    previewDescription: "透明查看即将注入系统提示词的精确记忆节点与估算 Token 数。",
    previewPromptPlaceholder: "输入模拟提示词以预览相关性排序（留空则按置顶与高置信度排序）",
    previewBudgetLabel: "Token 预算",
    previewEmpty: "当前条件下没有可注入的记忆节点。",
    previewRun: "更新预览",
    previewTokensSummary: (used, budget, count) => `已选 ${count} 条 · 约 ${used} / ${budget} Token`,
    previewItemTokens: (tokens) => `约 ${tokens} Token`,
    previewBlockLabel: "注入内容片段",
    statsTotal: (count) => `共 ${count} 条`,
    statsProject: (count) => `项目 ${count}`,
    statsGlobal: (count) => `全局 ${count}`,
    statsPinned: (count) => `置顶 ${count}`,
    statsLinks: (count) => `关联 ${count}`,
    scopes: {
      all: "全部",
      project: "当前项目",
      global: "全局",
    },
    tiers: {
      semantic: "语义层",
      episodic: "情景层",
      working: "工作层",
    },
    kinds: {
      all: "全部类型",
      fact: "事实",
      preference: "偏好",
      decision: "决策",
      architecture: "架构",
      pitfall: "避坑",
      entity: "实体",
    },
    relations: {
      depends_on: "依赖于",
      relates_to: "关联于",
      supersedes: "替代",
      part_of: "属于",
      contradicts: "冲突于",
    },
    kindFilterLabel: "按类型筛选",
    pin: "置顶",
    unpin: "取消置顶",
    pinnedBadge: "已置顶",
    edit: "编辑",
    link: "关联",
    remove: "删除",
    confirmRemove: "确认删除",
    cancel: "取消",
    save: "保存记忆",
    saving: "正在保存…",
    createTitle: "新建记忆节点",
    editTitle: "编辑记忆节点",
    fieldTitle: "标题",
    fieldTitlePlaceholder: "简短明确的记忆标题",
    fieldContent: "内容",
    fieldContentPlaceholder: "写下需要跨会话保留的决策、偏好或规范细节",
    fieldScope: "作用域",
    fieldTier: "记忆层级",
    fieldKind: "记忆类型",
    fieldTags: "标签",
    fieldTagsPlaceholder: "用逗号分隔，例如：架构, 规范, 测试",
    fieldConfidence: "置信度",
    fieldPinned: "置顶优先注入",
    fieldPinnedHelp: "置顶的记忆会优先计入每轮对话的 Token 预算。",
    linkTitle: "建立关联边",
    linkTargetLabel: "目标记忆",
    linkTargetPlaceholder: "选择要关联的记忆节点",
    linkRelationLabel: "关系类型",
    linkSubmit: "添加关联",
    linkedMemories: "关联记忆",
    outgoing: "指向",
    incoming: "来自",
    noMemoriesTitle: "还没有保存的记忆",
    noMemoriesHelp: "你可以手动新建，或在对话中让助手通过记忆工具自动记录。",
    noMatchesTitle: "没有匹配的记忆",
    noMatchesHelp: "尝试更换搜索关键词或放宽作用域筛选。",
    unavailableTitle: "记忆图谱暂不可用",
    unavailableHelp: "当前窗口未连接到本地记忆存储服务。",
    loading: "正在加载记忆图谱…",
    recalledCount: (count) => `已召回 ${count} 次`,
    confidenceLabel: (pct) => `置信度 ${pct}%`,
    projectUnavailableNote: "当前未打开项目文件夹，新记忆将默认保存至全局作用域。",
    validationMissingFields: "请填写标题和内容。",
    errorLoad: "无法读取记忆列表，请重试。",
    errorSave: "保存记忆失败，请检查输入后重试。",
    errorRemove: "删除记忆失败，请重试。",
    errorLink: "添加关联失败，请确认目标节点有效。",
    errorPreview: "无法生成注入预览。",
    reasonLabels: {
      pinned: "置顶",
      fts: "全文匹配",
      graph: "图谱关联",
      baseline: "常规优选",
    },
  },
  en: {
    heading: "Memory Graph",
    subtitle: "Persist cross-session project decisions, preferences, conventions, and links with budgeted turn injection.",
    compactTitle: "Memory Graph",
    searchPlaceholder: "Search titles, content, or tags",
    searchLabel: "Search memories",
    addMemory: "New memory",
    refresh: "Refresh",
    previewToggle: "Turn injection preview",
    previewTitle: "Active turn injection preview",
    previewDescription: "Inspect the exact memories and estimated tokens injected into the next turn.",
    previewPromptPlaceholder: "Enter a sample prompt to preview relevance ranking (optional)",
    previewBudgetLabel: "Token budget",
    previewEmpty: "No memories match the current injection settings.",
    previewRun: "Update preview",
    previewTokensSummary: (used, budget, count) => `${count} selected · ~${used} / ${budget} tokens`,
    previewItemTokens: (tokens) => `~${tokens} tok`,
    previewBlockLabel: "Injected context block",
    statsTotal: (count) => `${count} total`,
    statsProject: (count) => `${count} project`,
    statsGlobal: (count) => `${count} global`,
    statsPinned: (count) => `${count} pinned`,
    statsLinks: (count) => `${count} links`,
    scopes: {
      all: "All",
      project: "Project",
      global: "Global",
    },
    tiers: {
      semantic: "Semantic",
      episodic: "Episodic",
      working: "Working",
    },
    kinds: {
      all: "All kinds",
      fact: "Fact",
      preference: "Preference",
      decision: "Decision",
      architecture: "Architecture",
      pitfall: "Pitfall",
      entity: "Entity",
    },
    relations: {
      depends_on: "Depends on",
      relates_to: "Relates to",
      supersedes: "Supersedes",
      part_of: "Part of",
      contradicts: "Contradicts",
    },
    kindFilterLabel: "Filter by kind",
    pin: "Pin",
    unpin: "Unpin",
    pinnedBadge: "Pinned",
    edit: "Edit",
    link: "Link",
    remove: "Delete",
    confirmRemove: "Confirm delete",
    cancel: "Cancel",
    save: "Save memory",
    saving: "Saving…",
    createTitle: "New memory node",
    editTitle: "Edit memory node",
    fieldTitle: "Title",
    fieldTitlePlaceholder: "Concise memory title",
    fieldContent: "Content",
    fieldContentPlaceholder: "Write the decision, preference, convention, or pitfall to keep across sessions",
    fieldScope: "Scope",
    fieldTier: "Tier",
    fieldKind: "Kind",
    fieldTags: "Tags",
    fieldTagsPlaceholder: "Comma-separated, e.g. architecture, sqlite, style",
    fieldConfidence: "Confidence",
    fieldPinned: "Pin for priority injection",
    fieldPinnedHelp: "Pinned memories are prioritized inside every turn token budget.",
    linkTitle: "Link related memory",
    linkTargetLabel: "Target memory",
    linkTargetPlaceholder: "Select a memory node to link",
    linkRelationLabel: "Relation",
    linkSubmit: "Add link",
    linkedMemories: "Connected memories",
    outgoing: "To",
    incoming: "From",
    noMemoriesTitle: "No saved memories yet",
    noMemoriesHelp: "Create one here or let the agent store durable facts during sessions.",
    noMatchesTitle: "No matching memories",
    noMatchesHelp: "Try a different keyword or broaden the scope filter.",
    unavailableTitle: "Memory graph unavailable",
    unavailableHelp: "This window is not connected to the local memory store.",
    loading: "Loading memory graph…",
    recalledCount: (count) => `Recalled ${count}x`,
    confidenceLabel: (pct) => `${pct}% confidence`,
    projectUnavailableNote: "No workspace folder is open; new memories default to global scope.",
    validationMissingFields: "Please enter both a title and content.",
    errorLoad: "Failed to load memories. Please try again.",
    errorSave: "Failed to save memory. Please check your input.",
    errorRemove: "Failed to delete memory.",
    errorLink: "Failed to link memories. Verify both nodes exist.",
    errorPreview: "Failed to build injection preview.",
    reasonLabels: {
      pinned: "Pinned",
      fts: "Full-text",
      graph: "Graph link",
      baseline: "Top ranked",
    },
  },
};

export function memoryCopyOf(locale: Locale): MemoryCopy {
  return COPY[locale] ?? COPY.en;
}
