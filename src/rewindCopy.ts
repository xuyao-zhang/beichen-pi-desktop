import type { Locale } from "./types";
import { paneTitles } from "./shell/paneTitles.ts";

const messages = {
  en: {
    title: paneTitles.en.rewind, noCheckpoints: "No checkpoints for this session.", pick: "Select a checkpoint to review it.",
    loading: "Reading checkpoints…", refresh: "Refresh", start: "Start of conversation",
    prompt: "Prompt", tool: "Tool edit", editor: "File editor", discard: "Discarded change", before_restore: "Recovery snapshot",
    code: "Restore code only", conversation: "Restore conversation only", both: "Restore code and conversation",
    create: "Recreate", update: "Update", remove: "Remove", binary: "Binary", tooLarge: "Line counts unavailable",
    bytes: "bytes", current: "Current → checkpoint", files: "files", unmeasured: "files without line counts",
    confirm: "Restore files", cancel: "Cancel", stale: "The workspace changed. Review the refreshed preview before restoring.",
    confirmCopy: "Apply the listed file changes to this workspace? A recovery checkpoint captures the current files.",
    completed: "Checkpoint restored", undo: "A recovery checkpoint is available.",
    newBranch: "Conversation restore creates a new branch from this checkpoint.",
    summarize: "Summarize from here", summaryLabel: paneTitles.en.branchSummary,
    summaryHelp: "Uses the selected model to summarize later messages in a separate branch.",
    summarizing: "Generating the branch summary…", cancelSummary: "Cancel summary", cancelling: "Cancelling summary…",
    cancellationUnavailable: "The summary can no longer be cancelled.",
    summaryCancelled: "Summary cancelled.", summarySaved: "Summary saved in a new branch.",
    summaryIncomplete: "Pi did not return a saved summary branch.",
  },
  zh: {
    title: paneTitles.zh.rewind, noCheckpoints: "此会话没有检查点。", pick: "选择一个检查点以查看恢复范围。",
    loading: "正在读取检查点…", refresh: "刷新", start: "对话起点",
    prompt: "提问", tool: "工具编辑", editor: "文件编辑器", discard: "已丢弃的改动", before_restore: "恢复快照",
    code: "只恢复代码", conversation: "只恢复对话", both: "恢复代码与对话",
    create: "重建", update: "更新", remove: "移除", binary: "二进制", tooLarge: "无法统计行数",
    bytes: "字节", current: "当前 → 检查点", files: "个文件", unmeasured: "个文件无法统计行数",
    confirm: "恢复文件", cancel: "取消", stale: "工作区已变化，请先查看刷新后的恢复预览。",
    confirmCopy: "将列出的文件改动应用到此工作区？恢复前会保存当前文件的恢复检查点。",
    completed: "已恢复检查点", undo: "可以使用恢复检查点。",
    newBranch: "恢复对话会从检查点创建新分支。",
    summarize: "从此处生成摘要", summaryLabel: paneTitles.zh.branchSummary,
    summaryHelp: "使用当前选定的模型，在独立分支中生成后续消息摘要。",
    summarizing: "正在生成分支摘要…", cancelSummary: "取消摘要", cancelling: "正在取消摘要…",
    cancellationUnavailable: "摘要已无法取消。",
    summaryCancelled: "摘要已取消。", summarySaved: "摘要已保存到新分支。",
    summaryIncomplete: "Pi 未返回已保存的摘要分支。",
  },
} satisfies Record<Locale, Record<string, string>>;

export const rewindText = (locale: Locale) => messages[locale];
