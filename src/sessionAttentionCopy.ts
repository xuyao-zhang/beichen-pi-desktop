import type { Locale } from "./types.ts";

const en = {
  title: "Needs attention",
  next: "Next session needing attention",
  markAll: "Mark all as read",
  more: (count: number) => `${count} more`,
  status: { running: "Running", waiting: "Waiting for you", failed: "Failed", unread: "Finished, unread" },
  waited: (time: string) => `waiting ${time}`,
  none: "No session needs your attention.",
  allRead: "All sessions marked as read.",
};

export type AttentionCopy = typeof en;

const zh: AttentionCopy = {
  title: "需要处理",
  next: "下一个需要处理的会话",
  markAll: "全部标为已读",
  more: (count: number) => `还有 ${count} 个`,
  status: { running: "运行中", waiting: "等待你的操作", failed: "失败", unread: "已完成，未读" },
  waited: (time: string) => `已等待 ${time}`,
  none: "没有需要处理的会话。",
  allRead: "所有会话已标为已读。",
};

export function attentionCopy(locale: Locale): AttentionCopy {
  return locale === "zh" ? zh : en;
}
