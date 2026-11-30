export type DockLocale = "zh" | "en";

export interface DockText {
  panels: string;
  close: (title: string) => string;
  minimize: (title: string) => string;
  maximize: (title: string) => string;
  restore: (title: string) => string;
  reopen: (title: string) => string;
  more: (title: string) => string;
  /** Names the end-of-strip button that lists the tabs which do not fit. */
  moreTabs: string;
  splitRight: string;
  splitDown: string;
  closeTab: string;
  minimizeTab: string;
  resetLayout: string;
  resize: string;
  minimized: string;
  empty: string;
  unavailable: string;
  /** Shown in a pane whose panel code is still loading. */
  loading: string;
  dragHint: string;
  moved: (title: string) => string;
  dropTab: (title: string) => string;
  dropSplit: (title: string, side: "left" | "right" | "top" | "bottom") => string;
}

const sides = {
  en: { left: "left", right: "right", top: "above", bottom: "below" },
  zh: { left: "左侧", right: "右侧", top: "上方", bottom: "下方" },
} as const;

const copy: Record<DockLocale, DockText> = {
  en: {
    panels: "Panels",
    close: (title) => `Close ${title}`,
    minimize: (title) => `Minimize ${title}`,
    maximize: (title) => `Maximize ${title}`,
    restore: (title) => `Restore ${title}`,
    reopen: (title) => `Reopen ${title}`,
    more: (title) => `${title} panel options`,
    moreTabs: "More tabs",
    splitRight: "Split right",
    splitDown: "Split down",
    closeTab: "Close tab",
    minimizeTab: "Minimize to tray",
    resetLayout: "Reset panel layout",
    resize: "Resize panels",
    minimized: "Minimized panels",
    empty: "All panels are closed. Reopen one from the tray, the command center, or Ctrl+Shift+T.",
    unavailable: "This panel is not available in the current session.",
    loading: "Loading panel…",
    dragHint: "Drag to move. Alt+Shift+Arrow moves the tab, Delete closes it.",
    moved: (title) => `${title} moved`,
    dropTab: (title) => `Add ${title} to this group`,
    dropSplit: (title, side) => `Place ${title} ${sides.en[side]}`,
  },
  zh: {
    panels: "面板",
    close: (title) => `关闭${title}`,
    minimize: (title) => `最小化${title}`,
    maximize: (title) => `最大化${title}`,
    restore: (title) => `还原${title}`,
    reopen: (title) => `重新打开${title}`,
    more: (title) => `${title}面板选项`,
    moreTabs: "更多标签页",
    splitRight: "向右拆分",
    splitDown: "向下拆分",
    closeTab: "关闭标签页",
    minimizeTab: "收入托盘",
    resetLayout: "重置面板布局",
    resize: "调整面板比例",
    minimized: "已最小化的面板",
    empty: "所有面板均已关闭。可从托盘、命令中心或按 Ctrl+Shift+T 重新打开。",
    unavailable: "当前会话无法使用此面板。",
    loading: "正在加载面板…",
    dragHint: "拖动可移动。Alt+Shift+方向键移动标签页，Delete 关闭。",
    moved: (title) => `已移动${title}`,
    dropTab: (title) => `将${title}并入此组`,
    dropSplit: (title, side) => `将${title}放在${sides.zh[side]}`,
  },
};

export const dockText = (locale: DockLocale): DockText => copy[locale];
