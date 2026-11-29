import type { Locale, ProfileId } from "../types.ts";

/**
 * Response profiles by their effect, in sentence case (the ids stay as they are). `effect` is the one line under
 * the name; `advanced` is what the profile does to the context, shown under "Advanced".
 */
const PROFILES: Record<ProfileId, { zh: { name: string; effect: string; advanced: string; suits: string }; en: { name: string; effect: string; advanced: string; suits: string } }> = {
  codex: {
    zh: { name: "均衡", effect: "边做边简短汇报进度，适合大多数编码任务。", advanced: "完整工具和推理；长会话按需压缩上下文。", suits: "功能开发、修复、重构" },
    en: { name: "Balanced", effect: "Works with brief progress notes. Right for most coding tasks.", advanced: "Full tools and reasoning; the context is compacted when a long session needs it.", suits: "Features, fixes and refactors" },
  },
  benchmark: {
    zh: { name: "深入", effect: "先建立基线、逐项测量和验证，再给结论。更慢，也更严谨。", advanced: "保留完整证据和中间结果，回合后不精简思考。", suits: "性能优化、评测、需要复现的验证" },
    en: { name: "Thorough", effect: "Sets a baseline, measures and verifies before it concludes. Slower and stricter.", advanced: "Keeps full evidence and intermediate results; reasoning is not trimmed after a turn.", suits: "Performance work, evaluations, reproducible checks" },
  },
  efficiency: {
    zh: { name: "快速", effect: "少想多做，优先尽快给出结果。", advanced: "较低的思考强度和更短的回复。", suits: "小改动、简单问题" },
    en: { name: "Fast", effect: "Thinks less and answers sooner.", advanced: "Lower effort and shorter replies.", suits: "Small edits and quick questions" },
  },
  ultra: {
    zh: { name: "安静执行", effect: "不汇报过程，完成后只给最终结果。", advanced: "当前回合的推理和工具完整保留，只是不显示进度。", suits: "规格明确、可以放手运行的任务" },
    en: { name: "Quiet", effect: "Works without progress notes and shows only the final result.", advanced: "Reasoning and tools for the current turn are complete; only the progress narration is left out.", suits: "Well-specified tasks you can leave running" },
  },
  quantum: {
    zh: { name: "安静 + 压缩思考", effect: "同“安静执行”，回合结束后把思考压缩成摘要。", advanced: "已完成回合的思考变成本地摘要后再发给模型，减少后续上下文。", suits: "长会话、思考很长的任务" },
    en: { name: "Quiet + summarised reasoning", effect: "Like Quiet, and finished reasoning is summarised after each turn.", advanced: "Reasoning from finished turns is replaced by a short local summary in later requests, so the context stays smaller.", suits: "Long sessions with long reasoning" },
  },
  ghost: {
    zh: { name: "安静 + 舍弃旧思考", effect: "同“安静执行”，回合结束后不再发送旧的思考。", advanced: "已完成回合的思考不再进入后续请求；最终结论、证据和当前推理保留。", suits: "决策已经稳定的长会话" },
    en: { name: "Quiet + drop old reasoning", effect: "Like Quiet, and old reasoning is no longer sent after each turn.", advanced: "Reasoning from finished turns is left out of later requests; conclusions, evidence and current reasoning are kept.", suits: "Long sessions whose decisions have settled" },
  },
};

export const profileCopy = (id: ProfileId, locale: Locale) => PROFILES[id]?.[locale] ?? { name: id, effect: "", advanced: "", suits: "" };
export const profileName = (id: ProfileId, locale: Locale) => profileCopy(id, locale).name;
export const PROFILE_ORDER: readonly ProfileId[] = ["codex", "benchmark", "efficiency", "ultra", "quantum", "ghost"];
