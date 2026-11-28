import type { Locale } from "../types.ts";

/** Copy for the shortcut cheat sheet and the command center scopes (zh/en kept in parity by tests/workbench-keymap.test.mjs). */
const COPY = {
  zh: {
    title: "键盘快捷键",
    filter: "筛选快捷键",
    noMatches: "没有匹配的快捷键。",
    close: "关闭",
    or: "或",
    then: "然后",
    scopeLabel: "范围",
    scopes: { all: "全部", actions: "操作", sessions: "会话", worktrees: "工作树" },
    scopeShown: (scope: string) => `正在显示：${scope}`,
    commandHint: "↑↓ 移动 · Tab 切换范围 · > 操作 · # 会话 · Enter 执行 · Esc 关闭",
  },
  en: {
    title: "Keyboard shortcuts",
    filter: "Filter shortcuts",
    noMatches: "No matching shortcuts.",
    close: "Close",
    or: "or",
    then: "then",
    scopeLabel: "Scope",
    scopes: { all: "All", actions: "Actions", sessions: "Sessions", worktrees: "Worktrees" },
    scopeShown: (scope: string) => `Showing: ${scope}`,
    commandHint: "↑↓ move · Tab scope · > actions · # sessions · Enter run · Esc close",
  },
} as const;

export type KeyboardText = (typeof COPY)[Locale];

export const keyboardCopy = (locale: Locale): KeyboardText => COPY[locale];
