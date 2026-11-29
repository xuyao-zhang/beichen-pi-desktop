import type { Locale } from "./types";
import { paneTitles } from "./shell/paneTitles.ts";

const strings = {
  en: {
    title: paneTitles.en.artifacts, empty: "No artifacts saved for this session.", refresh: "Refresh",
    plan: "Plan", architecture: "Architecture", interactive: "Interactive", verification: "Verification",
    overview: "Overview", revision: "Revision", dependencies: "Depends on", source: "Open source",
    checks: "Verification steps", commands: "Commands the Executor may run (frozen when the plan is adopted)", ask: "Add comment", selected: "Comment on selected lines", section: "Comment on section",
    selectionLimit: "Select up to 40 lines with visible text in a single section.",
    comments: "Comments", open: "Open", resolved: "Resolved", previous: "Earlier revision",
    commentText: "Comment", save: "Save comment", close: "Close", resolve: "Resolve comment", resolution: "Resolution note",
    queue: "Queue selected feedback", send: "Send selected feedback", feedback: "Feedback", deliver: "Send to Pi",
    deliverLater: "Send after this turn", waiting: "Waiting for this turn to end",
    queued: "Queued", dispatching: "Sending", delivered: "Received by Pi", unconfirmed: "Delivery unconfirmed",
    passed: "Passed", failed: "Failed", skipped: "Skipped", inspect: "Inspect recording",
    lines: "Lines", textSelection: "Selected lines", noValue: "—", loading: "Loading artifact…",
    fromLine: "First line", toLine: "Last line", linkedFiles: "Source files", connections: "Connections",
    reset: "Reset controls", emptyData: "No rows match the controls.",
    previousRevision: "Previous revision", nextRevision: "Next revision", currentRevision: "Current revision", zoom: "Diagram zoom",
    revisionChanged: "Open the current revision to add feedback.",
    addressed: "Addressed in revision {n}", requestRevision: "Request revision", revising: "The Planner is revising this plan from your comments…",
    compare: "Compare with revision {n}", compareTitle: "Revision {from} → {to}", compareSame: "The two revisions have the same content.",
    compareName: "Title", compareContent: "Content", compareAdded: "Added line", compareRemoved: "Removed line",
    compareUnchanged: "Unchanged", compareNew: "New section", compareDeleted: "Removed section", compareChanged: "Changed",
  },
  zh: {
    title: paneTitles.zh.artifacts, empty: "此会话没有已保存的交付物。", refresh: "刷新",
    plan: "实施计划", architecture: "架构", interactive: "交互视图", verification: "验收",
    overview: "概览", revision: "版本", dependencies: "依赖", source: "查看源码",
    checks: "验收步骤", commands: "执行者可直接运行的命令（采用计划时固定）", ask: "添加批注", selected: "批注所选行", section: "批注此节",
    selectionLimit: "请在同一节选择不超过 40 行的可见文本。",
    comments: "批注", open: "待处理", resolved: "已解决", previous: "较早的版本",
    commentText: "批注", save: "保存批注", close: "关闭", resolve: "解决批注", resolution: "处理说明",
    queue: "将所选批注加入反馈队列", send: "发送所选批注", feedback: "反馈", deliver: "发送给 Pi",
    deliverLater: "本轮结束后发送", waiting: "等待本轮结束后发送",
    queued: "排队中", dispatching: "正在发送", delivered: "Pi 已接收", unconfirmed: "交付未确认",
    passed: "通过", failed: "失败", skipped: "已跳过", inspect: "检查录制",
    lines: "行", textSelection: "所选行", noValue: "—", loading: "正在读取交付物…",
    fromLine: "起始行", toLine: "结束行", linkedFiles: "相关源文件", connections: "架构连接",
    reset: "重置控件", emptyData: "没有符合当前条件的数据。",
    previousRevision: "上一版本", nextRevision: "下一版本", currentRevision: "当前版本", zoom: "图表缩放",
    revisionChanged: "请打开当前版本以添加反馈。",
    addressed: "已在版本 {n} 中处理", requestRevision: "请求修订", revising: "架构师正在根据你的批注修订此计划…",
    compare: "与版本 {n} 对比", compareTitle: "版本 {from} → {to}", compareSame: "两个版本的内容相同。",
    compareName: "标题", compareContent: "内容", compareAdded: "新增行", compareRemoved: "删除行",
    compareUnchanged: "未改动", compareNew: "新增章节", compareDeleted: "已删除章节", compareChanged: "已修改",
  },
} satisfies Record<Locale, Record<string, string>>;

export const artifactText = (locale: Locale) => strings[locale];
export type ArtifactText = ReturnType<typeof artifactText>;
