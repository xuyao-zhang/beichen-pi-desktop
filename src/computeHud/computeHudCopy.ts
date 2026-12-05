import type { Locale } from "../types";

export type PrivacyMode = "air-gapped" | "hybrid" | "cloud";

export const COMPUTE_HUD_COPY = {
  zh: {
    title: "本地算力与隐私",
    close: "关闭算力面板",
    dotLabel: (mode: PrivacyMode, hasAlert: boolean) => {
      if (hasAlert) return "本地算力存在上下文或显存预警，点击查看详情";
      if (mode === "air-gapped") return "纯本地离线模式已启用，点击管理算力与隐私";
      return "智能混合算力模式已启用，点击管理算力与隐私";
    },
    modes: {
      "air-gapped": "纯本地离线",
      hybrid: "智能混合",
      cloud: "云端",
    },
    modeDesc: {
      "air-gapped": "严格离线：阻断非本机模型、网页搜索抓取、远程 MCP 与沙盒联网。",
      hybrid: "本地优先：常规回合走本机推理，必要时可预览后单轮升级云端。",
      cloud: "云端模式：不后台轮询显存，静息态零界面打扰。",
    },
    shortcutHint: "快捷键：Ctrl+Alt+G",
    vramTitle: "显存占用",
    vramPausedCloud: "云端模式下已暂停显存采样",
    vramUnavailable: "未检测到 NVIDIA 显存数据，空闲与云端保持零轮询",
    vramFree: (freeGb: string) => `可用 ${freeGb} GB`,
    kvHitLabel: "KV 缓存复用",
    kvBrokenLabel: (where: string) => (where === "none" ? "前缀稳态" : `前缀重置：${where}`),
    prefillLabel: "预填充",
    decodeLabel: "生成速率",
    cliffTitle: "悬崖预警",
    radarTitle: "本机推理引擎雷达",
    radarScan: "扫描本机",
    radarScanning: "扫描中…",
    radarEmpty: "未在本机回环端口发现运行中的引擎：Ollama、LM Studio、llama.cpp、vLLM 或 SGLang。",
    radarAdopt: "一键接入",
    radarAdopted: "已接入",
    radarLoaded: "已加载",
    radarSpillover: "内存溢出",
    radarTruncRisk: "低上下文风险",
    escalationTitle: "单轮云端升级预览",
    escalationDesc: "在智能混合模式下，复杂推理可先在本地蒸馏摘要，再经确认后单轮发送至云端旗舰模型。",
    escalationLocked: "纯本地离线模式下已永久锁定，禁止任何单轮云端外发。",
    escalationPreviewBtn: "预览外发范围",
    escalationHideBtn: "收起预览",
    escalationSummary: (tokens: number, cost: string) => `预计外发约 ${tokens.toLocaleString()} Token · 估算费用 $${cost}`,
    airgapLocksTitle: "5 路离线硬锁已生效",
    airgapLocks: [
      "阻断非本机模型与云端回退",
      "禁用网页搜索与抓取工具",
      "锁定沙箱禁止联网",
      "阻断远程 HTTP MCP 服务",
      "隐藏云端中转预设",
    ],
  },
  en: {
    title: "Local compute & privacy",
    close: "Close compute panel",
    dotLabel: (mode: PrivacyMode, hasAlert: boolean) => {
      if (hasAlert) return "Local compute context or VRAM warning active. Click to inspect.";
      if (mode === "air-gapped") return "Air-Gapped local mode active. Click to manage compute and privacy.";
      return "Hybrid compute mode active. Click to manage compute and privacy.";
    },
    modes: {
      "air-gapped": "Air-Gapped",
      hybrid: "Hybrid",
      cloud: "Cloud",
    },
    modeDesc: {
      "air-gapped": "Strict offline lock: blocks cloud models, web tools, remote MCP, and sandbox network.",
      hybrid: "Local-first with optional transparent 1-turn cloud escalation preview.",
      cloud: "Cloud profile: zero background GPU polling and zero resting chrome.",
    },
    shortcutHint: "Shortcut: Ctrl+Alt+G",
    vramTitle: "VRAM usage",
    vramPausedCloud: "Paused in Cloud mode",
    vramUnavailable: "No NVIDIA GPU metrics available (0 Hz polling when idle or on cloud)",
    vramFree: (freeGb: string) => `${freeGb} GB free`,
    kvHitLabel: "KV prefix reuse",
    kvBrokenLabel: (where: string) => (where === "none" ? "Prefix locked" : `Reset at ${where}`),
    prefillLabel: "Prefill",
    decodeLabel: "Decode",
    cliffTitle: "Context-cliff alert",
    radarTitle: "Local inference radar",
    radarScan: "Scan loopback",
    radarScanning: "Scanning…",
    radarEmpty: "No local engine responded on loopback (Ollama, LM Studio, llama.cpp, vLLM, SGLang).",
    radarAdopt: "Adopt",
    radarAdopted: "Adopted",
    radarLoaded: "Loaded",
    radarSpillover: "CPU spillover",
    radarTruncRisk: "Low n_ctx risk",
    escalationTitle: "1-turn cloud escalation preview",
    escalationDesc: "Preview exact outbound token count and estimated cost before escalating a complex turn to a cloud model.",
    escalationLocked: "Locked in Air-Gapped mode. All outbound cloud escalation is blocked.",
    escalationPreviewBtn: "Preview outbound",
    escalationHideBtn: "Hide preview",
    escalationSummary: (tokens: number, cost: string) => `Est. outbound ~${tokens.toLocaleString()} tokens · ~$${cost}`,
    airgapLocksTitle: "5-way offline locks active",
    airgapLocks: [
      "Non-loopback models & cloud fallback blocked",
      "web_search and web_fetch disabled",
      "Sandbox network locked to blocked",
      "Remote HTTP MCP servers blocked",
      "Cloud & relay presets hidden",
    ],
  },
} as const;

export function computeHudCopy(locale: Locale) {
  return COMPUTE_HUD_COPY[locale];
}
