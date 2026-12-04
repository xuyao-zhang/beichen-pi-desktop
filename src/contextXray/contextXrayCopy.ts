import type { Locale } from "../types";

const COPY = {
  zh: {
    title: "上下文透视",
    close: "关闭上下文透视",
    loading: "正在分析当前会话上下文…",
    empty: "当前会话暂无可分析的上下文块。",
    unavailable: "上下文透视服务当前不可用。",
    zone0Label: "Zone 0 · 冻结静态前缀",
    zone0Desc: "零动态注入，持久复用 KV 缓存",
    zone1Label: "Zone 1 · 缓存对话历史",
    zone1Desc: "只追加历史区，位于 KV 缓存边界上方",
    zone2Label: "Zone 2 · 尾部动态区",
    zone2Desc: "当前回合与可逆掩码候选区",
    kvBoundary: "KV 缓存边界 · 此线以下改动不打断上方前缀复用",
    prefixStable: "前缀稳定",
    cacheHitLabel: (pct: number) => `KV 缓存命中 ${pct.toFixed(0)}%`,
    savedTokens: (formatted: string) => `已节省 ${formatted} tokens`,
    filterAll: "全部",
    filterTools: (n: number) => `工具输出 ${n}`,
    filterLarge: (n: number) => `大块 ${n}`,
    maskOldOutputs: (saved: string) => `一键掩码旧输出 (-${saved})`,
    maskOldOutputsEmpty: "暂无可掩码旧输出",
    restoreAll: "全部还原",
    locked: "已锁定",
    protectedError: "已保护",
    protectedErrorTitle: "近期原始报错栈受保护，不会被自动掩码折叠",
    pinned: "已置顶",
    masked: "已掩码",
    evicted: "已移出",
    actionPin: "置顶",
    actionMask: "掩码",
    actionEvict: "移出",
    actionRestore: "还原",
    kvWarnMessage: "此块位于 KV 缓存边界上方，改动将重建缓存前缀，下轮首字响应可能变慢。",
    kvWarnProceed: "确认继续",
    kvWarnCancel: "取消",
    maskSuccess: (count: number, saved: string) => `已可逆掩码 ${count} 个旧输出，节省约 ${saved} tokens（原始历史 100% 保留）。`,
    restoreSuccess: "已无损还原全部上下文指令。",
    localFreeCost: "本地免费 · $0",
    nonDestructiveHint: "所有操作均非破坏性，绝不修改原始会话记录。",
    unusedHeadroom: "空闲余量",
    blocksLabel: "上下文分块列表",
  },
  en: {
    title: "Context X-Ray",
    close: "Close Context X-Ray",
    loading: "Inspecting active session context…",
    empty: "No context blocks to inspect in this session yet.",
    unavailable: "Context X-Ray service is currently unavailable.",
    zone0Label: "Zone 0 · Frozen static prefix",
    zone0Desc: "Zero dynamic injection, persistent KV cache reuse",
    zone1Label: "Zone 1 · Cached history",
    zone1Desc: "Append-only history above the KV cache boundary",
    zone2Label: "Zone 2 · Dynamic tail",
    zone2Desc: "Active turn and reversible observation masking zone",
    kvBoundary: "KV cache boundary · Edits below preserve cached prefix reuse",
    prefixStable: "Prefix stable",
    cacheHitLabel: (pct: number) => `KV cache hit ${pct.toFixed(0)}%`,
    savedTokens: (formatted: string) => `Saved ${formatted} tokens`,
    filterAll: "All",
    filterTools: (n: number) => `Tool outputs ${n}`,
    filterLarge: (n: number) => `Large ${n}`,
    maskOldOutputs: (saved: string) => `Mask old outputs (-${saved})`,
    maskOldOutputsEmpty: "No aged outputs to mask",
    restoreAll: "Restore all",
    locked: "Locked",
    protectedError: "Protected",
    protectedErrorTitle: "Recent raw error stack is protected from automatic masking",
    pinned: "Pinned",
    masked: "Masked",
    evicted: "Evicted",
    actionPin: "Pin",
    actionMask: "Mask",
    actionEvict: "Remove",
    actionRestore: "Restore",
    kvWarnMessage: "This block sits above the KV cache boundary. Editing it rebuilds the cached prefix and may slow the next first token.",
    kvWarnProceed: "Proceed",
    kvWarnCancel: "Cancel",
    maskSuccess: (count: number, saved: string) => `Reversibly masked ${count} aged outputs, saving ~${saved} tokens (history preserved 100%).`,
    restoreSuccess: "All context directives restored losslessly.",
    localFreeCost: "Free local · $0",
    nonDestructiveHint: "Non-destructive directives only; original session history is never modified.",
    unusedHeadroom: "Unused headroom",
    blocksLabel: "Context blocks",
  },
} as const;

export type ContextXRayCopy = (typeof COPY)[Locale];

export function contextXrayCopy(locale: Locale): ContextXRayCopy {
  return COPY[locale];
}

export function formatCompactCount(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}
