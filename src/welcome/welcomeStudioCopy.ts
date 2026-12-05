import type { Locale } from "../types";

export const welcomeStudioCopy = {
  zh: {
    canvasLabel: "工作台快速开始",
    modelReadyCloud: "云端模型已就绪",
    modelReadyLocal: "本地模型已就绪",
    modelReadyAirGap: "纯本地离线已就绪",
    modelUnconfigured: "未连接模型 · 点击配置",
    dirtyChanges: (count: number) => `${count} 处未提交改动`,
    cleanTree: "工作区整洁",
    memoryCount: (count: number) => `${count} 条项目记忆`,
    cardReviewDirtyTitle: (count: number) => `审阅当前 ${count} 处未提交改动`,
    cardReviewDirtyCaption: "检查变更风险、边界条件与回归测试覆盖。",
    cardReviewDirtyPrompt: "请审阅当前工作区所有未提交改动，按严重程度列出潜在风险与改进建议。",
    cardMapRepoTitle: "梳理项目架构与核心入口",
    cardMapRepoCaption: "快速定位关键模块、数据流与测试命令。",
    cardMapRepoPrompt: "请只读梳理当前工作区的核心目录结构、关键入口模块与验证命令。",
    cardPlanTitle: "用 /plan 规划结构化任务",
    cardPlanCaption: "先只读调研并生成可执行方案，获批后再动手。",
    cardPlanPrompt: "/plan ",
    cardArenaTitle: "双模型同屏对比",
    cardArenaCaption: "并排对比本地与云端回复、速度与差异。",
    cardConnectTitle: "接入本地或云端模型",
    cardConnectCaption: "一键发现本机 Ollama / llama.cpp 或配置 API。",
    recentHeading: "继续上次",
    justNow: "刚刚",
    minutesAgo: (m: number) => `${m} 分钟前`,
    hoursAgo: (h: number) => `${h} 小时前`,
    daysAgo: (d: number) => `${d} 天前`,
  },
  en: {
    canvasLabel: "Workspace quick start",
    modelReadyCloud: "Cloud model ready",
    modelReadyLocal: "Local model ready",
    modelReadyAirGap: "Air-gapped local ready",
    modelUnconfigured: "No model connected · Configure",
    dirtyChanges: (count: number) => count === 1 ? "1 uncommitted change" : `${count} uncommitted changes`,
    cleanTree: "Clean working tree",
    memoryCount: (count: number) => count === 1 ? "1 project memory" : `${count} project memories`,
    cardReviewDirtyTitle: (count: number) => count === 1 ? "Review 1 uncommitted change" : `Review ${count} uncommitted changes`,
    cardReviewDirtyCaption: "Check regressions, edge cases, and test coverage.",
    cardReviewDirtyPrompt: "Review all uncommitted changes in this workspace and list concrete risks and fixes.",
    cardMapRepoTitle: "Map repository architecture",
    cardMapRepoCaption: "Locate core modules, entry points, and test scripts.",
    cardMapRepoPrompt: "Explore this repository read-only and summarize its key modules, entry points, and verification commands.",
    cardPlanTitle: "Plan a task with /plan",
    cardPlanCaption: "Explore read-only and approve a structured plan first.",
    cardPlanPrompt: "/plan ",
    cardArenaTitle: "Compare models in Arena",
    cardArenaCaption: "Run two models side-by-side with live diff and metrics.",
    cardConnectTitle: "Connect a local or cloud model",
    cardConnectCaption: "Scan local Ollama / llama.cpp or add an API provider.",
    recentHeading: "Resume recent",
    justNow: "just now",
    minutesAgo: (m: number) => `${m}m ago`,
    hoursAgo: (h: number) => `${h}h ago`,
    daysAgo: (d: number) => `${d}d ago`,
  },
} as const;

export function getWelcomeStudioCopy(locale: Locale) {
  return welcomeStudioCopy[locale === "zh" ? "zh" : "en"];
}

export function formatRelativeTime(timestamp: number | undefined, locale: Locale): string {
  const copy = getWelcomeStudioCopy(locale);
  if (!timestamp || !Number.isFinite(timestamp)) return "";
  const diffMin = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (diffMin < 1) return copy.justNow;
  if (diffMin < 60) return copy.minutesAgo(diffMin);
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return copy.hoursAgo(diffHours);
  return copy.daysAgo(Math.floor(diffHours / 24));
}
