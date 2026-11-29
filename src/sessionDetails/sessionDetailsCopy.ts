import type { Locale } from "../types.ts";

/** Session Details copy (zh/en parity: tests/session-details.test.mjs). */
const COPY = {
  zh: {
    mode: "模式",
    worktree: "工作树",
    changes: "改动",
    duration: "时长",
    noWorktree: "无",
    noChanges: "无改动",
    changesSummary: (files: number, added: number, removed: number) => `${files} 个文件 +${added} −${removed}`,
    moreDetails: "更多详情",
    copyId: "复制会话 ID",
    copied: "已复制",
    activity: "活动",
    prompts: "提问",
    replies: "回复",
    toolCalls: "工具调用",
    toolFailures: (count: number) => `${count} 次失败`,
    stoppedTurns: "已停止的回合",
    failedReplies: "失败的回复",
    active: "活跃时长",
    lastActivity: "最近活动",
    usage: "用量",
    context: "上下文",
    input: "输入",
    output: "输出",
    cacheRead: "缓存读取",
    cacheWrite: "缓存写入",
    total: "合计",
    cost: "费用",
    files: "本会话修改的文件",
    noFiles: "代理还没有修改文件。",
    moreFiles: (count: number) => `另有 ${count} 个文件`,
    noTelemetry: "会话开始后这里会显示真实用量。",
    lessThanMinute: "不到 1 分钟",
    minutes: (count: number) => `${count} 分钟`,
    hours: (hours: number, minutes: number) => `${hours} 小时 ${minutes} 分钟`,
  },
  en: {
    mode: "Mode",
    worktree: "Worktree",
    changes: "Changes",
    duration: "Duration",
    noWorktree: "None",
    noChanges: "No changes",
    changesSummary: (files: number, added: number, removed: number) => `${files} ${files === 1 ? "file" : "files"} +${added} −${removed}`,
    moreDetails: "More details",
    copyId: "Copy session ID",
    copied: "Copied",
    activity: "Activity",
    prompts: "Prompts",
    replies: "Replies",
    toolCalls: "Tool calls",
    toolFailures: (count: number) => `${count} failed`,
    stoppedTurns: "Stopped turns",
    failedReplies: "Failed replies",
    active: "Active for",
    lastActivity: "Last activity",
    usage: "Usage",
    context: "Context",
    input: "Input",
    output: "Output",
    cacheRead: "Cache read",
    cacheWrite: "Cache write",
    total: "Total",
    cost: "Cost",
    files: "Files changed in this session",
    noFiles: "The agent has not changed any files yet.",
    moreFiles: (count: number) => `${count} more`,
    noTelemetry: "Real usage appears here once the session starts.",
    lessThanMinute: "less than a minute",
    minutes: (count: number) => `${count} min`,
    hours: (hours: number, minutes: number) => `${hours} h ${minutes} min`,
  },
} as const;

export type SessionDetailsText = (typeof COPY)[Locale];

export const sessionDetailsCopy = (locale: Locale): SessionDetailsText => COPY[locale];

export function formatActiveTime(text: SessionDetailsText, milliseconds: number) {
  const minutes = Math.floor(milliseconds / 60_000);
  if (minutes < 1) return text.lessThanMinute;
  if (minutes < 60) return text.minutes(minutes);
  return text.hours(Math.floor(minutes / 60), minutes % 60);
}
