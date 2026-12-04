import type { Locale } from "../types";

export interface BranchDagNodeView {
  id: string;
  rawEntryId: string;
  parentId: string | null;
  sessionId: string | null;
  externalSession?: boolean;
  role: string;
  snippet: string;
  fullText: string;
  provider: string | null;
  modelId: string | null;
  runtimeKind: "local" | "cloud" | "unknown";
  timestamp: number;
  branchLabel: string | null;
  checkpointId: string | null;
  checkpointReason: string | null;
  changedFileCount: number;
  arenaGroupId: string | null;
  arenaSide: "left" | "right" | null;
  arenaRole: "winner" | "runner-up" | null;
  active: boolean;
  isLeaf: boolean;
  isForkPoint: boolean;
  lane: number;
  depth: number;
  childrenIds: string[];
}

export interface BranchDagEdgeView {
  fromId: string;
  toId: string;
  fromLane: number;
  toLane: number;
  active: boolean;
}

export interface BranchDagSummaryView {
  leafId: string;
  sessionId: string | null;
  externalSession?: boolean;
  label: string;
  modelId: string | null;
  runtimeKind: "local" | "cloud" | "unknown";
  updatedAt: number;
  active: boolean;
  lane: number;
  nodeCount: number;
}

export interface BranchDagTreeView {
  sessionId: string | null;
  sessionFile: string | null;
  activeLeafId: string | null;
  nodes: BranchDagNodeView[];
  edges: BranchDagEdgeView[];
  branches: BranchDagSummaryView[];
  branchCount: number;
  checkpointCount: number;
  maxLane: number;
  linear: boolean;
}

export interface BranchCompareDiffLine {
  kind: "same" | "added" | "removed";
  leftLine?: number;
  rightLine?: number;
  text: string;
}

export interface BranchCompareResult {
  lcaNodeId: string | null;
  left: { id: string; label: string; modelId: string | null; text: string };
  right: { id: string; label: string; modelId: string | null; text: string };
  diffLines: BranchCompareDiffLine[];
  stats: { addedLines: number; removedLines: number; unchangedLines: number };
}

const COPY = {
  zh: {
    title: "对话分支与时间轴",
    pillBranches: (count: number) => `${count} 分支`,
    pillCheckpoints: (count: number) => `${count} 检查点`,
    pillLabel: (branches: number, checkpoints: number) =>
      branches >= 2 ? `查看会话分支树（${branches} 条分支）` : `查看时间轴检查点（${checkpoints} 个）`,
    railLabel: "会话分支导航轨",
    close: "关闭分支时间轴",
    compareToggle: "对比差异",
    compareClose: "收起对比",
    switchBranch: "切换至此分支",
    forkHere: "从此处分叉",
    pruneBranch: "清理分支",
    activeBadge: "当前",
    localBadge: "本地",
    checkpointFiles: (count: number) => `检查点 · ${count} 个文件`,
    emptyTitle: "当前会话尚未产生分支",
    emptyHint: "在任意节点分叉、执行 /rewind 或使用多模型对决后，分支时间轴将自动显示。",
    roleUser: "用户",
    roleAssistant: "助手",
    roleSummary: "摘要",
    diffHeader: "分支文本差异",
    diffNoChanges: "所选分支与当前路径文本一致。",
    diffStats: (added: number, removed: number) => `+${added} −${removed} 行`,
    keyNavigate: "切换节点",
    keySiblings: "切换兄弟分支",
    keySwitch: "跳转分支",
    keyClose: "关闭",
    switching: "正在切换分支…",
    forking: "正在创建分叉…",
    errorPrefix: "操作未完成：",
  },
  en: {
    title: "Conversation branches & timeline",
    pillBranches: (count: number) => `${count} branches`,
    pillCheckpoints: (count: number) => `${count} checkpoints`,
    pillLabel: (branches: number, checkpoints: number) =>
      branches >= 2 ? `Open branch timeline (${branches} branches)` : `Open timeline checkpoints (${checkpoints})`,
    railLabel: "Session branch rail",
    close: "Close branch timeline",
    compareToggle: "Compare diff",
    compareClose: "Hide diff",
    switchBranch: "Switch to branch",
    forkHere: "Fork from here",
    pruneBranch: "Prune branch",
    activeBadge: "Active",
    localBadge: "Local",
    checkpointFiles: (count: number) => `Checkpoint · ${count} ${count === 1 ? "file" : "files"}`,
    emptyTitle: "This session is still linear",
    emptyHint: "Fork any turn, run /rewind, or pick an Arena winner to explore branches here.",
    roleUser: "You",
    roleAssistant: "Assistant",
    roleSummary: "Summary",
    diffHeader: "Branch text diff",
    diffNoChanges: "Selected branch matches the active path.",
    diffStats: (added: number, removed: number) => `+${added} −${removed} lines`,
    keyNavigate: "Select node",
    keySiblings: "Switch sibling",
    keySwitch: "Jump",
    keyClose: "Close",
    switching: "Switching branch…",
    forking: "Creating fork…",
    errorPrefix: "Could not complete action: ",
  },
} as const;

export function branchDagCopy(locale: Locale) {
  return COPY[locale];
}

export function formatShortTime(ts: number, locale: Locale): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  try {
    return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(ts));
  } catch {
    return "";
  }
}
