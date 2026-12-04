import type { Locale } from "../types";

export const skillDistillCopy = {
  zh: {
    bannerPrefix: "可提炼为可复用技能",
    bannerAction: "预览并保存",
    bannerDismiss: "忽略",
    dialogTitle: "提炼可复用技能",
    dialogSubtitle: "已自动剔除失败重试噪声、参数化路径并提取避坑规则，保存前可自由编辑。",
    loading: "正在分析当前会话轨迹并提炼技能…",
    emptyHint: "当前会话尚无足够的多步骤工具轨迹，你仍可以直接编辑下方模板并保存。",
    compressionLabel: (ratio: number) => `${ratio.toFixed(1)}× 压缩`,
    tokensSummary: (raw: number, distilled: number) => `${raw.toLocaleString()} → ${distilled.toLocaleString()} tokens`,
    retriesPruned: (count: number) => `已裁剪 ${count} 次重试`,
    pitfallsCount: (count: number) => `${count} 条避坑规则`,
    validationPass: "格式校验通过 · 0 错误",
    validationChecking: "正在校验格式…",
    validationFail: (codes: string[]) => `格式校验未通过：${codes.join("、")}`,
    slugLabel: "技能标识",
    slugHint: "仅限小写字母、数字与连字符，保存后可通过 /skill:<标识> 调用。",
    titleLabel: "技能名称",
    scopeLabel: "保存位置",
    scopeProject: "当前项目",
    scopeUser: "个人全局",
    pitfallsHeading: "已提取避坑规则",
    markdownLabel: "SKILL.md 预览与编辑",
    exportPack: "导出技能包",
    exportedPack: (name: string) => `已导出 ${name}`,
    saveSkill: "保存至技能库",
    saving: "正在保存…",
    savedBanner: (slug: string, library: boolean) =>
      library
        ? `已保存「${slug}」并同步至 Customize › Skills`
        : `已保存「${slug}」到技能目录`,
    close: "关闭",
    saveFailed: "保存失败，请检查技能标识与前置元数据格式。",
    exportFailed: "导出失败，请先修正格式校验错误。",
  },
  en: {
    bannerPrefix: "Distill into reusable skill",
    bannerAction: "Preview & save",
    bannerDismiss: "Dismiss",
    dialogTitle: "Distill reusable skill",
    dialogSubtitle: "Failed retries were pruned, workspace paths parameterized, and pitfalls extracted. Review before saving.",
    loading: "Analyzing session trajectory and distilling skill…",
    emptyHint: "Not enough multi-step tool history yet. You can still edit the template below and save it.",
    compressionLabel: (ratio: number) => `${ratio.toFixed(1)}× compression`,
    tokensSummary: (raw: number, distilled: number) => `${raw.toLocaleString()} → ${distilled.toLocaleString()} tokens`,
    retriesPruned: (count: number) => `${count} retries pruned`,
    pitfallsCount: (count: number) => `${count} pitfalls extracted`,
    validationPass: "Validated · 0 errors",
    validationChecking: "Validating…",
    validationFail: (codes: string[]) => `Validation failed: ${codes.join(", ")}`,
    slugLabel: "Skill slug",
    slugHint: "Lowercase letters, numbers, and hyphens. Invocable as /skill:<slug>.",
    titleLabel: "Skill title",
    scopeLabel: "Save scope",
    scopeProject: "Project",
    scopeUser: "User",
    pitfallsHeading: "Extracted pitfalls",
    markdownLabel: "SKILL.md preview and editor",
    exportPack: "Export pack",
    exportedPack: (name: string) => `Exported ${name}`,
    saveSkill: "Save to Skills",
    saving: "Saving…",
    savedBanner: (slug: string, library: boolean) =>
      library
        ? `Saved "${slug}" to Customize › Skills`
        : `Saved "${slug}" to skills folder`,
    close: "Close",
    saveFailed: "Could not save skill. Check slug and frontmatter format.",
    exportFailed: "Could not export skill pack. Fix validation errors first.",
  },
} as const;

export function getSkillDistillCopy(locale: Locale) {
  return skillDistillCopy[locale === "zh" ? "zh" : "en"];
}
