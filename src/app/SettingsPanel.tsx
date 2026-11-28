import { useState, type FormEvent } from "react";
import {
  BookOpen, BrainCircuit, Check, ChevronDown, ChevronRight, Command, Cpu, ExternalLink, EyeOff, FlaskConical, Folder, FolderOpen,
  Gauge, Ghost, KeyRound, Layers, LogOut, Orbit, Palette, Pencil, Plus, Puzzle, RefreshCw, Server, Settings, ShieldCheck as SafetyIcon,
  Sparkles, Trash2, X, Zap,
} from "lucide-react";
import type { Translate } from "../App";
import { withDeferredCopy, type DeferredKey, type DeferredTranslate } from "./deferredCopy";
import { holdDialogFocus, trapTabKey } from "../dialogFocus";
import { CUSTOM_API_PRESETS, remainingCustomApiPresets, type CustomApiPreset } from "../uiUtils";
import { WorkbenchNotificationSettings } from "../WorkbenchNotificationSettings";
import { WorkbenchSafetySettings } from "../WorkbenchSafetySettings";
import { formatContextWindow, formatTokenCount, profileSubtitle } from "./appFormat";
import type {
  ContextPolicy, CustomApiInfo, CustomApiInput, Locale, ModelInfo, PerformanceProfile, PiCommandInfo, ProfileId, ProviderInfo,
  VisualTheme, WindowConfig,
} from "../types";

// Settings is not first-paint UI: App.tsx loads this module on demand (P0 entry bundle budget).

const CONTEXT_TARGET_PRESETS = [0, 4096, 8192, 16384, 32768, 65536, 131072, 262144];
const CONTEXT_POLICIES: ContextPolicy[] = ["auto", "on", "off"];

const PROFILE_ICONS: Record<ProfileId, typeof BrainCircuit> = {
  codex: BrainCircuit,
  benchmark: FlaskConical,
  efficiency: Zap,
  ultra: Sparkles,
  quantum: Orbit,
  ghost: Ghost,
};

interface ModeGuideEntry {
  id: string;
  name: string;
  category: string;
  summary: string;
  facts: Array<[string, string]>;
  behavior: string[];
  suitable: string[];
  avoid: string[];
  tradeoffs: string[];
  switchAdvice: string;
}

const MODE_GUIDE: Record<Locale, ModeGuideEntry[]> = {
  zh: [
    {
      id: "chatgpt",
      name: "ChatGPT",
      category: "工作模式",
      summary: "面向问答、写作、解释和方案讨论的通用对话模式。它保留模型推理能力，但主动关闭 Pi 的内置文件修改工具，避免普通对话误触项目。",
      facts: [["思考强度", "自由选择"], ["中间过程", "可见"], ["工具", "关闭内置工具"], ["项目写入", "不会主动修改"]],
      behavior: [
        "启动独立的通用对话提示词，不向模型暴露 read、PowerShell、edit、write、grep、find、ls 等内置项目工具。",
        "仍然保留当前会话、模型、图片输入和 Markdown 渲染；切回 Codex 后可以继续同一段对话。",
        "输入框下方可以随时切换模型和该模型支持的思考强度；切换工作模式不会重置选择。",
        "模型返回 thinking 时会实时完整展示；工作模式只改变工具和上下文行为，不再隐藏用户侧思考视图。",
        "不会因为界面叫 ChatGPT 就自动获得 ChatGPT 网页版的专有工具、记忆或订阅能力，实际能力由当前 Pi 服务商和模型决定。",
      ],
      suitable: ["需求澄清、头脑风暴和技术解释", "文案、总结、翻译和结构化分析", "在改代码前讨论架构、边界和验收标准"],
      avoid: ["需要读取仓库真实文件的审查", "需要执行命令、改代码或运行测试的任务", "需要插件依赖项目文件或 Codex 工具上下文的工作"],
      tradeoffs: ["安全、干净、低副作用，但无法真正完成文件级交付", "复杂开发问题只能给建议，不能验证磁盘上的实际结果"],
      switchAdvice: "当回复开始出现“你可以运行”“建议修改某文件”但没有实际执行时，切换到 Codex。",
    },
    {
      id: "codex",
      name: "CODEX",
      category: "标准性能模式",
      summary: "把精简后的 Pi 核心提示词、工具、技能、扩展和会话能力包装成 Codex 式桌面代理，是日常项目工作的默认档。",
      facts: [["核心提示词", "精简 Pi 契约"], ["中间过程", "稀疏可见"], ["工具", "完整启用"], ["Pi 默认压缩", "保持启用"]],
      behavior: [
        "加载当前工作目录、项目说明、技能、扩展和 read/PowerShell/edit/write/grep/find/ls 工具。",
        "基础系统提示只保留目标、工具策略、安全边界、验证和最终交付要求，减少每次请求的固定上下文。",
        "只显示稀疏且有用的里程碑、工具调用和结果，便于观察并在必要时停止。",
        "thinking 通过独立面板实时完整输出，默认展开且可以收起。",
        "性能档不会修改思考强度。输入框下方只列出当前模型真实支持的档位，并显示最终生效值。",
      ],
      suitable: ["绝大多数功能开发、修 bug 和重构", "需要边做边观察的测试与排错", "中等长度、多轮但不需要极限推理的项目任务"],
      avoid: ["只需要一句答案的低延迟请求", "希望完全静默直到结束的长任务", "以极限质量跑评测、允许显著增加延迟和成本的场景"],
      tradeoffs: ["进度透明，但中间文本会占用界面空间", "速度、推理 token 与费用主要由你选择的模型和思考强度决定"],
      switchAdvice: "不知道选哪档时先用 CODEX；只有出现明确的质量、速度或上下文问题再切换。",
    },
    {
      id: "benchmark",
      name: "BENCHMARK",
      category: "极致跑分模式",
      summary: "专门用于跑分、评测和极限性能验证。提示词围绕真实评分目标、可复现基线、测量瓶颈、边界样例和最终证据组织。",
      facts: [["目标", "跑分最大化"], ["过程反馈", "可见"], ["思考强度", "自由选择/建议 Max"], ["Pi 默认压缩", "保持启用"]],
      behavior: [
        "先识别评分规则和真实测量目标，再建立可复现基线、定位瓶颈并针对性优化。",
        "覆盖代表性样例、边界条件和反例，禁止通过破坏实际体验来刷虚假分数。",
        "跑分过程中完整 thinking 同样实时可见，便于检查模型是否真正完成推导。",
        "若追求质量上限可手动选择 Max；若需要严格控制变量，也可固定任意共同支持的档位做 A/B 对比。",
      ],
      suitable: ["模型/提示词 A-B 评测", "性能优化和基准测试", "需要完整证据链、边界测试和复现步骤的极限验证"],
      avoid: ["普通日常开发", "对首 token 延迟敏感的互动", "预算或调用配额严格受限的工作"],
      tradeoffs: ["基线、测量和严苛验证会增加工具调用与墙钟时间", "最高分策略不保证对所有模型和任务都有效，必须以真实指标判断"],
      switchAdvice: "只有任务目标就是跑分、评测、极限优化或严苛对比时使用；普通开发使用 CODEX。",
    },
    {
      id: "ultra",
      name: "ULTRA MAX",
      category: "精简静默模式",
      summary: "使用与 CODEX 相同的精简 Pi 提示词和完整能力，但执行时埋头工作，不输出进度、状态、工具摘要或推测性半成品。",
      facts: [["当前思考", "完整执行"], ["用户视图", "thinking 实时/进度隐藏"], ["最终输出", "结束后一次显示"], ["Pi 默认压缩", "保持启用"]],
      behavior: [
        "模型仍按手动档位完整思考、调用工具、修改文件和验证；静默绝不等于禁止或削弱思考。",
        "提示词要求模型省略进度叙述，界面隐藏中间进度文字和工具时间线，但完整 thinking 仍实时展示。",
        "任务完成后只显示该回合最终回答；减少的进度输出会降低输出 token 和后续上下文负担。",
        "它不处理历史 thinking；上下文仍由 Pi 原生自动压缩管理。",
      ],
      suitable: ["可以离开电脑等待的复杂实现", "希望避免进度文字干扰的长任务", "难度高且最终结果比互动速度更重要的任务"],
      avoid: ["需要实时观察并随时纠偏的操作", "可能触发需要人工确认的扩展工作流", "短问答或对延迟敏感的任务"],
      tradeoffs: ["界面最安静、叙述 token 更少，但可观察性最低；方向错误时更晚才能发现", "提升主要来自精简提示与取消反馈，不会凭空提高服务商的模型解码速度"],
      switchAdvice: "任务定义、权限边界和验收标准已经明确，并且你只关心最终交付时使用。",
    },
    {
      id: "quantum",
      name: "QUANTUM COLLAPSE",
      category: "回合后思考压缩模式",
      summary: "在 ULTRA MAX 基础上，当前回合先完整思考并产出结果；从下一次请求开始，才把已完成回合的 thinking 压缩成短摘要。",
      facts: [["当前回合思考", "完整保留"], ["用户视图", "完整 thinking + 压缩摘要"], ["额外模型调用", "没有"], ["Pi 默认压缩", "叠加保留"]],
      behavior: [
        "运行中与 ULTRA MAX 完全一致：按所选强度完整思考、正常使用工具、静默到最终结果。",
        "回合完成后，下一次构建模型上下文时才将该回合 thinking 本地提取为最多约 480 字符的 reasoning digest。",
        "用户始终看到原始完整 thinking；完成后右侧大括号标记“已压缩”，并显示模型下一轮实际看到的 digest。",
        "摘要优先保留开端、结论、根因、验证和下一步；最终回答、用户消息和工具证据保持原样。",
        "处理不产生额外模型调用，也不触发整段 compact；Pi 原生自动压缩继续独立运行。",
      ],
      suitable: ["持续数十轮的长期重构和大型功能", "thinking 很长但仍希望保留关键推理线索的会话", "希望减轻后续输入又不想完全删除旧思考的工作"],
      avoid: ["短会话", "必须逐字保留完整历史 thinking 的审计场景", "后续步骤高度依赖旧思考每个细节的研究任务"],
      tradeoffs: ["比 Ultra 上下文更轻、比 Ghost 保留更多推理线索", "本地提取摘要不可避免会丢失探索细节，但不会影响已经完成的当前回合"],
      switchAdvice: "长会话里 reasoning 开始占据大量上下文，但仍希望保留结论线索时使用。",
    },
    {
      id: "ghost",
      name: "GHOST PAYLOAD",
      category: "旧思考卸载模式",
      summary: "在 ULTRA MAX 基础上，当前回合照常完整思考并产出结果；从下一次请求开始，已完成回合的 thinking 直接不再进入模型上下文。",
      facts: [["当前回合思考", "完整保留"], ["用户视图", "完整 thinking + 删除标记"], ["最终/工具证据", "保留"], ["Pi 默认压缩", "叠加保留"]],
      behavior: [
        "运行中与 ULTRA MAX 完全一致，不会阻止、缩短或降低当前回合思考。",
        "只在下一次请求构建上下文时删除已完成回合的 thinking，不修改保存的会话文件。",
        "用户始终看到原始完整 thinking；完成后右侧大括号标记“已删除”，提醒模型下一轮不再携带它。",
        "当前工具循环的思考签名和调用保持原样，避免破坏服务商函数调用连续性。",
        "最终回答、用户消息、工具证据以及 Pi 原生自动压缩全部保留。",
        "它不能让服务商已经生成的 reasoning token 免费，也不能突破上下文、配额或计费规则。",
      ],
      suitable: ["多轮会话中旧思考很长但最终结论足够明确", "希望降低后续上下文输入载荷", "对最终证据和工具结果比探索过程更重视的任务"],
      avoid: ["后续步骤依赖很早的隐含推理线索", "研究型讨论需要保留完整思维演进", "误以为该模式可以免除已生成 token 费用的场景"],
      tradeoffs: ["输入上下文更轻，但可能失去旧回合中未写入最终答案的细微假设", "每个新回合仍会按当前手动档位生成新的推理 token"],
      switchAdvice: "圆环增长主要来自多轮 reasoning，而目标、决策和证据已经稳定时使用；发现模型忘记隐含前提时改用 Quantum 或 CODEX。",
    },
  ],
  en: [],
};

const EN_MODE_GUIDE_DETAILS: Record<string, Pick<ModeGuideEntry, "facts" | "behavior" | "suitable" | "avoid" | "tradeoffs" | "switchAdvice">> = {
  chatgpt: {
    facts: [["Thinking", "User selected"], ["Progress", "Visible"], ["Tools", "Built-in tools off"], ["Project writes", "No direct mutation"]],
    behavior: ["Uses a general conversation prompt without exposing Pi's read, shell, edit, write, grep, find, or ls tools.", "Keeps the selected model, session, image input, and Markdown rendering; the same conversation can continue after switching to Codex.", "Model and supported thinking level can be changed below the composer without changing work mode.", "Provider-returned thinking streams in full to the user in every mode.", "The label does not grant proprietary ChatGPT web features—the effective capabilities still come from the configured Pi provider and model."],
    suitable: ["Clarifying requirements and brainstorming", "Writing, summarization, translation, and explanation", "Discussing architecture and acceptance criteria before implementation"],
    avoid: ["Repository-grounded review", "Tasks that must run commands, change files, or verify builds", "Project plugins that depend on Codex tools"],
    tradeoffs: ["Clean and low-risk, but cannot finish file-level delivery", "Can recommend changes without being able to validate the real workspace"],
    switchAdvice: "Switch to Codex when the answer starts describing commands or file changes instead of performing them.",
  },
  codex: {
    facts: [["Core prompt", "Compact Pi contract"], ["Progress", "Sparse and visible"], ["Tools", "Full toolset"], ["Pi compaction", "Still enabled"]],
    behavior: ["Wraps Pi's workspace, project instructions, skills, extensions, and full file/shell toolset as a Codex-style desktop agent.", "Keeps the fixed system contract small: outcome, tools, safety boundaries, verification, and handoff.", "Shows only useful milestones and tool evidence while streaming complete thinking in a separate panel.", "The profile never changes thinking; the composer reports the current model's real supported levels."],
    suitable: ["Most feature work, bug fixes, and refactors", "Testing and debugging that benefits from visible progress", "Medium-length multi-turn project tasks"],
    avoid: ["One-line latency-sensitive answers", "Long jobs where only the final outcome matters", "Evaluation work that explicitly needs maximum exploration"],
    tradeoffs: ["Transparent but visually busier", "Latency, reasoning-token use, and cost primarily follow the selected model and thinking level"],
    switchAdvice: "Start here when uncertain; change modes only after identifying a concrete quality, speed, or context problem.",
  },
  benchmark: {
    facts: [["Goal", "Maximum real score"], ["Progress", "Visible"], ["Thinking", "User selected / Max advised"], ["Pi compaction", "Still enabled"]],
    behavior: ["Identifies the scoring target, establishes a reproducible baseline, measures the bottleneck, and optimizes it directly.", "Tests representative and adversarial cases without gaming a synthetic metric at the expense of real usability.", "Streams complete thinking so benchmark work can be audited.", "Choose Max manually for ceiling tests, or hold a commonly supported level constant for controlled A/B comparisons."],
    suitable: ["Model and prompt A/B evaluations", "Performance optimization and benchmarks", "Extreme validation requiring reproducible evidence"],
    avoid: ["Ordinary daily development", "Fast conversational iteration", "Work under strict token or quota limits"],
    tradeoffs: ["Baseline, measurement, and adversarial validation increase tool calls and wall time", "A highest-score strategy must still be judged by the actual metric"],
    switchAdvice: "Use only when the objective is benchmarking, scoring, extreme optimization, or controlled comparison; use Codex for normal work.",
  },
  ultra: {
    facts: [["Current reasoning", "Fully executed"], ["User view", "Live thinking / progress hidden"], ["Final output", "Shown once settled"], ["Pi compaction", "Still enabled"]],
    behavior: ["Uses the same compact Pi contract and full capabilities as Codex.", "The model reasons at the selected level, uses tools, edits, and validates normally; silence never disables or weakens thinking.", "The UI hides intermediate progress prose and tools but streams complete thinking, then shows only the turn's final answer.", "It does not alter stored reasoning; Pi-native auto-compaction remains responsible for ordinary history management."],
    suitable: ["Complex jobs that can run unattended", "Long tasks where progress narration is distracting", "Quality-first tasks with a clear specification"],
    avoid: ["Work requiring frequent intervention", "Approval-heavy extension flows", "Short or latency-sensitive questions"],
    tradeoffs: ["Less narration output and future context, but the least observability", "The gain comes from a compact prompt and no feedback; it cannot change the provider's raw decode speed"],
    switchAdvice: "Use only after the objective, authority boundaries, and acceptance criteria are explicit.",
  },
  quantum: {
    facts: [["Current-turn reasoning", "Fully preserved"], ["User view", "Full thinking + digest"], ["Extra model call", "None"], ["Pi compaction", "Still enabled"]],
    behavior: ["Runs like Ultra Max while streaming complete thinking to the user.", "Only when the next request is built does the harness replace completed thinking with a local extractive digest of roughly 480 characters or less.", "A right brace keeps the original full thinking visible beside the exact digest the model sees next.", "The digest favors beginnings, conclusions, root causes, validation, and next actions while retaining final answers and tool evidence unchanged.", "It never invokes whole-history compact; Pi-native auto-compaction continues independently on top."],
    suitable: ["Long-running refactors and large features", "Sessions with long reasoning where key clues should survive", "Reducing future input without deleting all prior reasoning"],
    avoid: ["Short sessions", "Audits requiring verbatim historical thinking", "Research that depends on every exploratory detail"],
    tradeoffs: ["Lighter than Ultra while retaining more reasoning clues than Ghost", "Extractive compression loses some detail but never changes the already completed turn"],
    switchAdvice: "Use when completed reasoning is consuming context but its conclusions should remain available.",
  },
  ghost: {
    facts: [["Current-turn reasoning", "Fully preserved"], ["User view", "Full thinking + deletion marker"], ["Final/tool evidence", "Preserved"], ["Pi compaction", "Still enabled"]],
    behavior: ["Runs like Ultra Max while streaming complete thinking to the user and never weakens current reasoning.", "Only when the next request is built does it remove thinking from completed turns; stored session history is unchanged.", "A right brace marks the original full thinking as deleted from future model context.", "Preserves current tool-loop signatures, user messages, final answers, tool evidence, and Pi-native auto-compaction.", "Does not make generated reasoning free or bypass context and billing limits."],
    suitable: ["Long multi-turn sessions where old reasoning dominates input", "Reducing future context payload after decisions stabilize", "Tasks that value final evidence over exploratory thought"],
    avoid: ["Research depending on early implicit assumptions", "Work that must preserve the complete evolution of reasoning", "Any expectation of eliminating already generated token charges"],
    tradeoffs: ["Lighter future input with a risk of losing assumptions never written into final answers", "Every new turn can still generate fresh reasoning tokens at the manually selected level"],
    switchAdvice: "Use when objectives and decisions are stable; return to Quantum or Codex if the model forgets implicit premises.",
  },
};

MODE_GUIDE.en = MODE_GUIDE.zh.map((entry) => ({
  ...entry,
  category: entry.id === "chatgpt" ? "Work mode" : "Performance mode",
  summary: ({
    chatgpt: "General conversation mode for questions, writing, explanation, and planning. Pi's built-in file mutation tools are disabled to avoid project side effects.",
    codex: "A Codex-style desktop agent built from Pi's full runtime and a compact core prompt, with sparse visible progress and Pi-native compaction.",
    benchmark: "A dedicated maximum-score mode organized around the real metric, reproducible baselines, measured bottlenecks, adversarial cases, and exact evidence.",
    ultra: "The compact Pi contract with full current reasoning and tools, but no progress feedback; only the settled final answer is shown.",
    quantum: "Ultra Max plus post-turn reasoning compression: completed thinking becomes a small local digest before future requests, while Pi compaction remains enabled.",
    ghost: "Ultra Max plus post-turn reasoning removal: completed thinking is omitted from future requests while current reasoning, final evidence, and Pi compaction remain intact.",
  } as Record<string, string>)[entry.id],
  ...EN_MODE_GUIDE_DETAILS[entry.id],
}));

const DEFAULT_CUSTOM_API: CustomApiInput = {
  name: "",
  baseUrl: "https://api.example.com/v1",
  api: "openai-completions",
  apiKey: "",
  modelId: "",
  modelName: "",
  contextWindow: 128000,
  maxTokens: 16384,
  reasoning: false,
  imageInput: false,
  extendedThinking: false,
  thinkingFormat: "auto",
  supportsDeveloperRole: false,
  authHeader: false,
  useApiKey: true,
};

function CustomApiManager({
  entries,
  busy,
  locale,
  t,
  onSave,
  onDelete,
  initiallyOpen = false,
}: {
  entries: CustomApiInfo[];
  busy: boolean;
  locale: Locale;
  t: DeferredTranslate;
  onSave: (input: CustomApiInput) => Promise<boolean>;
  onDelete: (providerId: string) => Promise<boolean>;
  initiallyOpen?: boolean;
}) {
  const [formOpen, setFormOpen] = useState(initiallyOpen);
  const [form, setForm] = useState<CustomApiInput>(DEFAULT_CUSTOM_API);
  const [saving, setSaving] = useState(false);
  const [activePreset, setActivePreset] = useState<CustomApiPreset | null>(null);
  const pendingPresets = remainingCustomApiPresets(CUSTOM_API_PRESETS, entries);

  const beginNew = () => {
    setForm({ ...DEFAULT_CUSTOM_API });
    setActivePreset(null);
    setFormOpen(true);
  };

  const beginPreset = (preset: CustomApiPreset) => {
    setForm({
      ...DEFAULT_CUSTOM_API,
      name: preset.name,
      api: preset.api,
      baseUrl: preset.baseUrl,
      modelId: preset.modelId,
      modelName: preset.modelName,
    });
    setActivePreset(preset);
    setFormOpen(true);
  };

  const beginEdit = (entry: CustomApiInfo) => {
    setForm({
      providerId: entry.providerId,
      name: entry.name,
      baseUrl: entry.baseUrl,
      api: entry.api,
      apiKey: "",
      modelId: entry.modelId,
      modelName: entry.modelName,
      contextWindow: entry.contextWindow,
      maxTokens: entry.maxTokens,
      reasoning: entry.reasoning,
      imageInput: entry.imageInput,
      extendedThinking: entry.extendedThinking,
      thinkingFormat: entry.thinkingFormat,
      supportsDeveloperRole: entry.supportsDeveloperRole,
      authHeader: entry.authHeader,
      useApiKey: entry.useApiKey,
    });
    setActivePreset(null);
    setFormOpen(true);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || busy) return;
    setSaving(true);
    try {
      if (await onSave(form)) {
        setFormOpen(false);
        setForm({ ...DEFAULT_CUSTOM_API });
        setActivePreset(null);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="custom-api-manager">
      <div className="custom-api-heading">
        <div>
          <span className="field-label">CUSTOM ENDPOINTS</span>
          <strong>{t("customApiTitle")}</strong>
          <small>{t("customApiDesc")}</small>
        </div>
        <button type="button" className="outline-button" onClick={beginNew}><Plus size={14} />{t("addCustomApi")}</button>
      </div>

      {pendingPresets.length ? (
        <div className="custom-api-presets">
          <span className="field-label">{t("customApiPreset")}</span>
          {pendingPresets.map((preset) => (
            <button key={preset.presetId} type="button" className="outline-button custom-api-preset" title={preset.baseUrl} onClick={() => beginPreset(preset)}>
              <Zap size={13} />{preset.name} · {preset.modelName}
            </button>
          ))}
        </div>
      ) : null}

      {entries.length ? (
        <div className="custom-api-list">
          {entries.map((entry) => (
            <article key={entry.providerId} className="custom-api-card">
              <span className="custom-api-icon"><Server size={16} /></span>
              <div>
                <strong>{entry.name}</strong>
                <small>{entry.modelName || entry.modelId} · {entry.api}</small>
                <em>{entry.baseUrl}</em>
              </div>
              <span className="custom-api-key-state"><KeyRound size={11} />{entry.useApiKey ? t("encryptedKey") : t("keylessApi")}</span>
              <div className="custom-api-actions">
                <button type="button" title={t("editCustomApi")} onClick={() => beginEdit(entry)}><Pencil size={13} /></button>
                <button
                  type="button"
                  className="danger"
                  title={locale === "zh" ? "删除" : "Delete"}
                  onClick={() => {
                    const confirmed = window.confirm(locale === "zh" ? `删除自定义 API“${entry.name}”？` : `Delete custom API “${entry.name}”?`);
                    if (confirmed) void onDelete(entry.providerId);
                  }}
                ><Trash2 size={13} /></button>
              </div>
            </article>
          ))}
        </div>
      ) : <div className="empty-setting custom-api-empty">{t("customApiEmpty")}</div>}

      {formOpen ? (
        <form className="custom-api-form" onSubmit={submit}>
          <div className="custom-form-title">
            <span><Server size={15} /></span>
            <strong>{form.providerId ? t("editCustomApi") : t("addCustomApi")}</strong>
            <button type="button" onClick={() => setFormOpen(false)}><X size={14} /></button>
          </div>
          {activePreset ? <p className="custom-form-preset-hint">{t("customApiPresetHint")}</p> : null}
          <div className="custom-form-grid">
            <label><span>{t("customApiName")}</span><input required maxLength={80} value={form.name} onChange={(event) => setForm((value) => ({ ...value, name: event.target.value }))} placeholder="My API" /></label>
            <label><span>{t("apiProtocol")}</span><select value={form.api} onChange={(event) => setForm((value) => ({ ...value, api: event.target.value as CustomApiInput["api"] }))}>
              <option value="openai-completions">OpenAI Chat Completions</option>
              <option value="openai-responses">OpenAI Responses</option>
              <option value="anthropic-messages">Anthropic Messages</option>
              <option value="google-generative-ai">Google Generative AI</option>
            </select></label>
            <label className="wide"><span>{t("apiBaseUrl")}</span><input required value={form.baseUrl} onChange={(event) => setForm((value) => ({ ...value, baseUrl: event.target.value }))} placeholder="https://api.example.com/v1" /></label>
            <label><span>{t("modelId")}</span><input required value={form.modelId} onChange={(event) => setForm((value) => ({ ...value, modelId: event.target.value }))} placeholder="model-id" /></label>
            <label><span>{t("modelName")}</span><input value={form.modelName} onChange={(event) => setForm((value) => ({ ...value, modelName: event.target.value }))} placeholder={form.modelId || "Model"} /></label>
            <label className="wide"><span>{t("apiKey")}</span><input type="password" autoComplete="new-password" disabled={!form.useApiKey} value={form.apiKey || ""} onChange={(event) => setForm((value) => ({ ...value, apiKey: event.target.value }))} placeholder={form.providerId ? (locale === "zh" ? "留空则保留已加密密钥" : "Leave blank to keep encrypted key") : "sk-…"} /></label>
          </div>
          <label className="custom-check"><input type="checkbox" checked={!form.useApiKey} onChange={(event) => setForm((value) => ({ ...value, useApiKey: !event.target.checked, apiKey: "" }))} /><span>{t("noApiKey")}</span></label>

          <details className="custom-api-advanced">
            <summary>{t("advancedCompatibility")}<ChevronDown size={13} /></summary>
            <div className="custom-form-grid advanced-grid">
              <label><span>{t("contextLimit")}</span><input type="number" min={1024} max={10000000} value={form.contextWindow} onChange={(event) => setForm((value) => ({ ...value, contextWindow: Number(event.target.value) }))} /></label>
              <label><span>{t("maxOutputTokens")}</span><input type="number" min={256} max={2000000} value={form.maxTokens} onChange={(event) => setForm((value) => ({ ...value, maxTokens: Number(event.target.value) }))} /></label>
              {form.reasoning ? <label><span>{t("thinkingProtocol")}</span><select value={form.thinkingFormat} onChange={(event) => setForm((value) => ({ ...value, thinkingFormat: event.target.value as CustomApiInput["thinkingFormat"] }))}>
                <option value="auto">Auto / standard</option><option value="openai">OpenAI reasoning_effort</option><option value="openrouter">OpenRouter</option><option value="deepseek">DeepSeek</option><option value="qwen">Qwen</option>
              </select></label> : null}
            </div>
            <div className="custom-check-grid">
              <label className="custom-check"><input type="checkbox" checked={form.reasoning} onChange={(event) => setForm((value) => ({ ...value, reasoning: event.target.checked, extendedThinking: event.target.checked ? value.extendedThinking : false }))} /><span>{t("reasoningModel")}</span></label>
              <label className="custom-check"><input type="checkbox" checked={form.imageInput} onChange={(event) => setForm((value) => ({ ...value, imageInput: event.target.checked }))} /><span>{t("imageSupport")}</span></label>
              <label className="custom-check"><input type="checkbox" disabled={!form.reasoning} checked={form.extendedThinking} onChange={(event) => setForm((value) => ({ ...value, extendedThinking: event.target.checked }))} /><span>{t("extendedThinking")}</span></label>
              <label className="custom-check"><input type="checkbox" checked={form.supportsDeveloperRole} onChange={(event) => setForm((value) => ({ ...value, supportsDeveloperRole: event.target.checked }))} /><span>{t("developerRole")}</span></label>
              <label className="custom-check"><input type="checkbox" checked={form.authHeader} onChange={(event) => setForm((value) => ({ ...value, authHeader: event.target.checked }))} /><span>{t("authHeader")}</span></label>
            </div>
          </details>
          <div className="custom-form-actions">
            <button type="button" className="outline-button" onClick={() => setFormOpen(false)}>{t("cancel")}</button>
            <button type="submit" className="primary-button" disabled={busy || saving}>{saving ? <RefreshCw className="spin" size={14} /> : <Check size={14} />}{t("saveAndApply")}</button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

const CONTEXT_POLICY_COPY: Record<ContextPolicy, { label: DeferredKey; help: DeferredKey }> = {
  auto: { label: "contextPolicyAuto", help: "contextPolicyAutoHelp" },
  on: { label: "contextPolicyOn", help: "contextPolicyOnHelp" },
  off: { label: "contextPolicyOff", help: "contextPolicyOffHelp" },
};

function ContextSettings({ config, busy, onContextPolicy, onContextTarget, t }: Pick<
  SettingsPanelProps,
  "config" | "busy" | "onContextPolicy" | "onContextTarget"
> & { t: DeferredTranslate }) {
  const { contextPolicy, contextTargetTokens } = config;
  const targets = CONTEXT_TARGET_PRESETS.includes(contextTargetTokens)
    ? CONTEXT_TARGET_PRESETS
    : [...CONTEXT_TARGET_PRESETS, contextTargetTokens].sort((left, right) => left - right);

  return (
    <div className="settings-section context-settings">
      <h3>{t("contextOptimization")}</h3>
      <p>{t("contextSettingsDesc")}</p>
      <div className="setting-card context-setting">
        <label htmlFor="context-policy">{t("contextPolicy")}</label>
        <select
          id="context-policy"
          aria-describedby="context-policy-help"
          value={contextPolicy}
          disabled={busy}
          onChange={(event) => onContextPolicy(event.target.value as ContextPolicy)}
        >
          {CONTEXT_POLICIES.map((policy) => <option key={policy} value={policy}>{t(CONTEXT_POLICY_COPY[policy].label)}</option>)}
        </select>
        <small id="context-policy-help">{t(CONTEXT_POLICY_COPY[contextPolicy].help)}</small>
      </div>
      <div className="setting-card context-setting">
        <label htmlFor="context-target">{t("contextTarget")}</label>
        <select
          id="context-target"
          aria-describedby="context-target-help"
          value={contextTargetTokens}
          disabled={busy}
          onChange={(event) => onContextTarget(Number(event.target.value))}
        >
          {targets.map((target) => <option key={target} value={target}>{target ? formatTokenCount(target) : t("contextTargetAuto")}</option>)}
        </select>
        <small id="context-target-help">{t("contextTargetHelp")}</small>
      </div>
    </div>
  );
}

export interface SettingsPanelProps {
  open: boolean;
  onClose: () => void;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  config: WindowConfig;
  profiles: PerformanceProfile[];
  providers: ProviderInfo[];
  selectedProvider: string;
  setSelectedProvider: (provider: string) => void;
  authMode: "api" | "subscription";
  setAuthMode: (mode: "api" | "subscription") => void;
  models: ModelInfo[];
  selectedModel: string;
  setSelectedModel: (model: string) => void;
  customApis: CustomApiInfo[];
  customApiFormOpen?: boolean;
  commands: PiCommandInfo[];
  busy: boolean;
  onPickDirectory: () => void;
  onNewWindow: () => void;
  onConnect: () => void;
  onLogout: () => void;
  onApplyModel: () => void;
  onSaveCustomApi: (input: CustomApiInput) => Promise<boolean>;
  onDeleteCustomApi: (providerId: string) => Promise<boolean>;
  onProfile: (profile: ProfileId) => void;
  onContextPolicy: (policy: ContextPolicy) => void;
  onContextTarget: (tokens: number) => void;
  onInsertCommand: (command: PiCommandInfo) => void;
  onOpenPluginRoot: () => void;
  locale: Locale;
  theme: VisualTheme;
  t: Translate;
  onTheme: (theme: VisualTheme) => void;
}

export default function SettingsPanel(props: SettingsPanelProps) {
  if (!props.open) return null;
  const t = withDeferredCopy(props.locale, props.t);
  const filteredProviders = props.providers.filter((provider) =>
    props.authMode === "subscription" ? provider.oauth?.isSubscription : Boolean(provider.apiKey),
  );
  const activeProvider = props.providers.find((provider) => provider.id === props.selectedProvider);
  const tabs = [
    { id: "general", label: t("general"), icon: Settings },
    { id: "appearance", label: t("appearanceTab"), icon: Palette },
    { id: "models", label: t("models"), icon: Cpu },
    { id: "plugins", label: t("plugins"), icon: Puzzle },
    { id: "performance", label: t("performance"), icon: Gauge },
    { id: "context", label: t("context"), icon: Layers },
    ...(window.beichen.safety ? [{ id: "safety", label: props.locale === "zh" ? "安全" : "Safety", icon: SafetyIcon }] : []),
    { id: "guide", label: t("guide"), icon: BookOpen },
  ];
  const themeOptions: Array<{ id: VisualTheme; label: DeferredKey; description: DeferredKey }> = [
    { id: "codex", label: "themeCodex", description: "descCodex" },
    { id: "ink", label: "themeInk", description: "descInk" },
    { id: "wuxia", label: "themeWuxia", description: "descWuxia" },
    { id: "nekomimi", label: "themeNekomimi", description: "descNekomimi" },
    { id: "cream", label: "themeCream", description: "descCream" },
    { id: "midnight", label: "themeMidnight", description: "descMidnight" },
    { id: "cyber", label: "themeCyber", description: "descCyber" },
  ];
  const guideEntries = MODE_GUIDE[props.locale];

  return (
    <div className="settings-layer" onMouseDown={props.onClose}
      onKeyDown={(event) => {
        if (trapTabKey(event, event.currentTarget.querySelector<HTMLElement>(".settings-panel"))) return;
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }}>
      <section className="settings-panel" role="dialog" aria-modal="true" aria-labelledby="settings-panel-title" tabIndex={-1}
        ref={holdDialogFocus} onMouseDown={(event) => event.stopPropagation()}>
        <header>
          <div>
            <span>北辰 Pi</span>
            <h2 id="settings-panel-title">{t("settings")}</h2>
          </div>
          <button type="button" className="icon-button" aria-label={props.locale === "zh" ? "关闭设置" : "Close settings"} onClick={props.onClose}><X size={18} aria-hidden="true" /></button>
        </header>
        <div className="settings-body">
          <nav className="settings-nav">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={props.activeTab === tab.id ? "active" : ""}
                  aria-current={props.activeTab === tab.id ? "page" : undefined}
                  onClick={() => props.setActiveTab(tab.id)}
                >
                  <Icon size={16} aria-hidden="true" />
                  {tab.label}
                </button>
              );
            })}
          </nav>
          <div className="settings-content">
            {props.activeTab === "general" ? (
              <div className="settings-section">
                <div className="section-kicker">WORKSPACE</div>
                <h3>{t("workspaceWindows")}</h3>
                <p>{t("workspaceWindowsDesc")}</p>
                <div className="setting-card workspace-card">
                  <div className="setting-card-icon"><Folder size={18} /></div>
                  <div><span>{t("currentWorkspace")}</span><strong>{props.config.cwd}</strong></div>
                  <button onClick={props.onPickDirectory}>{t("change")}</button>
                </div>
                <div className="setting-row">
                  <div><strong>{t("independentWindow")}</strong><span>{t("independentWindowDesc")}</span></div>
                  <button className="outline-button" onClick={props.onNewWindow}><Plus size={15} />{t("newWindow")}</button>
                </div>
                <div className="setting-row">
                  <div><strong>{t("uiEngine")}</strong><span>Electron + Pi RPC · Local</span></div>
                  <span className="status-pill ready"><Check size={13} />{t("connected")}</span>
                </div>
                <WorkbenchNotificationSettings locale={props.locale} />
              </div>
            ) : null}

            {props.activeTab === "appearance" ? (
              <div className="settings-section appearance-section">
                <div className="section-kicker">APPEARANCE</div>
                <h3>{t("appearanceTitle")}</h3>
                <p>{t("appearanceHelp")}</p>
                <div className="theme-gallery">
                  {themeOptions.map((option) => (
                    <button
                      key={option.id}
                      className={`theme-gallery-card theme-card-${option.id} ${props.theme === option.id ? "active" : ""}`}
                      onClick={() => props.onTheme(option.id)}
                    >
                      <span className="theme-card-art"><i /><i /><i /></span>
                      <span className="theme-card-copy">
                        <strong>{t(option.label)}</strong>
                        <small>{t(option.description)}</small>
                      </span>
                      <span className="theme-card-check">{props.theme === option.id ? <Check size={14} /> : null}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {props.activeTab === "models" ? (
              <div className="settings-section">
                <div className="section-kicker">MODEL ACCESS</div>
                <h3>{t("modelAccess")}</h3>
                <p>{t("modelAccessDesc")}</p>
                <div className="segmented-control access-segment">
                  <button className={props.authMode === "subscription" ? "active" : ""} onClick={() => props.setAuthMode("subscription")}>
                    {t("subscription")}
                  </button>
                  <button className={props.authMode === "api" ? "active" : ""} onClick={() => props.setAuthMode("api")}>
                    API
                  </button>
                </div>
                <label className="field-label">{t("provider")}</label>
                <div className="provider-grid">
                  {filteredProviders.map((provider) => (
                    <button
                      key={provider.id}
                      className={provider.id === props.selectedProvider ? "active" : ""}
                      onClick={() => props.setSelectedProvider(provider.id)}
                    >
                      <span className="provider-mark">{provider.name.slice(0, 1).toUpperCase()}</span>
                      <span><strong>{provider.name}</strong><small>{provider.modelCount} {t("modelCount")}</small></span>
                      {provider.ready ? <Check className="provider-ready" size={14} /> : null}
                    </button>
                  ))}
                </div>
                {filteredProviders.length === 0 ? <div className="empty-setting">{t("noProvider")}</div> : null}
                {activeProvider ? (
                  <div className="auth-status-card">
                    <div>
                      <span>{props.authMode === "subscription" ? activeProvider.oauth?.name : activeProvider.apiKey?.name}</span>
                      <strong>{activeProvider.ready ? t("connected") : t("notConnected")}</strong>
                      <small>{activeProvider.authSource || t("localCredential")}</small>
                    </div>
                    {activeProvider.ready ? (
                      <button className="outline-button danger" onClick={props.onLogout}><LogOut size={14} />{t("disconnect")}</button>
                    ) : (
                      <button className="primary-button" disabled={props.busy} onClick={props.onConnect}>
                        {props.authMode === "subscription" ? t("connectSubscription") : t("configureApi")}
                        <ExternalLink size={14} />
                      </button>
                    )}
                  </div>
                ) : null}
                <label className="field-label">{t("windowModel")}</label>
                <select value={props.selectedModel} onChange={(event) => props.setSelectedModel(event.target.value)}>
                  <option value="">{t("chooseModel")}</option>
                  {props.models.map((model) => (
                    <option key={`${model.provider}/${model.id}`} value={model.id}>
                      {model.name} · {formatContextWindow(model.contextWindow)} context
                    </option>
                  ))}
                </select>
                <button className="apply-model-button" disabled={!props.selectedModel || props.busy} onClick={props.onApplyModel}>
                  {props.busy ? <RefreshCw className="spin" size={16} /> : <Cpu size={16} />}
                  {t("applyWindow")}
                </button>
                <CustomApiManager
                  entries={props.customApis}
                  busy={props.busy}
                  locale={props.locale}
                  t={t}
                  onSave={props.onSaveCustomApi}
                  onDelete={props.onDeleteCustomApi}
                  initiallyOpen={props.customApiFormOpen}
                />
              </div>
            ) : null}

            {props.activeTab === "plugins" ? (
              <div className="settings-section">
                <div className="section-kicker">EXTENSIONS</div>
                <h3>{t("pluginTitle")}</h3>
                <p>{t("pluginDesc")}</p>
                <button className="outline-button plugin-folder-button" onClick={props.onOpenPluginRoot}>
                  <FolderOpen size={15} />{t("openPiRoot")}
                </button>
                <div className="plugin-list">
                  {props.commands.map((command) => (
                    <button key={`${command.source}:${command.name}`} onClick={() => props.onInsertCommand(command)}>
                      <span className={`plugin-source source-${command.source}`}>
                        {command.source === "skill" ? <Sparkles size={15} /> : command.source === "extension" ? <Puzzle size={15} /> : <Command size={15} />}
                      </span>
                      <span><strong>/{command.name}</strong><small>{command.description || command.path || command.source}</small></span>
                      <ChevronRight size={15} />
                    </button>
                  ))}
                  {props.commands.length === 0 ? (
                    <div className="empty-setting"><span>{t("noPlugins")}</span></div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {props.activeTab === "performance" ? (
              <div className="settings-section">
                <div className="section-kicker">PERFORMANCE MATRIX</div>
                <h3>{t("perfTitle")}</h3>
                <p>{t("perfDesc")}</p>
                <div className="profile-settings-grid">
                  {props.profiles.map((profile) => {
                    const Icon = PROFILE_ICONS[profile.id] || BrainCircuit;
                    const active = props.config.profile === profile.id;
                    return (
                      <button
                        key={profile.id}
                        className={`profile-setting-card mode-${profile.id} ${active ? "active" : ""}`}
                        onClick={() => props.onProfile(profile.id)}
                      >
                        <Icon size={19} />
                        <span><strong>{profile.label}</strong><small>{profileSubtitle(profile.id, props.locale)}</small></span>
                        <em>{props.locale === "zh" ? "自由" : "FREE"}</em>
                      </button>
                    );
                  })}
                </div>
                <div className="truth-note">
                  <EyeOff size={17} />
                  <div>
                    <strong>{t("ghostBoundary")}</strong>
                    <span>{t("ghostBoundaryDesc")}</span>
                  </div>
                </div>
              </div>
            ) : null}

            {props.activeTab === "context" ? <ContextSettings {...props} t={t} /> : null}
            {props.activeTab === "safety" && window.beichen.safety ? <WorkbenchSafetySettings api={window.beichen.safety} locale={props.locale} /> : null}

            {props.activeTab === "guide" ? (
              <div className="settings-section guide-section">
                <h3>{t("guideTitle")}</h3>
                <p>{t("guideIntro")}</p>

                <h4 className="guide-subheading">{t("modeComparison")}</h4>
                <div className="mode-comparison-table">
                  <div className="mode-comparison-head">
                    <span>Mode</span><span>{props.locale === "zh" ? "核心策略" : "Core"}</span><span>{props.locale === "zh" ? "反馈 / 回合后" : "Feedback / post-turn"}</span><span>{props.locale === "zh" ? "定位" : "Purpose"}</span>
                  </div>
                  {guideEntries.map((entry) => (
                    <div className="mode-comparison-row" key={`comparison-${entry.id}`}>
                      <strong>{entry.name}</strong>
                      <span>{entry.facts[0]?.[1] || "—"}</span>
                      <span>{entry.facts[1]?.[1] || "—"}</span>
                      <span>{entry.summary}</span>
                    </div>
                  ))}
                </div>

                <h4 className="guide-subheading detailed-heading">{t("detailedModes")}</h4>
                <div className="mode-guide-list">
                  {guideEntries.map((entry, index) => (
                    <details className="mode-guide-details" key={entry.id} open={index === 1}>
                      <summary>
                        <span className="mode-guide-index">{String(index + 1).padStart(2, "0")}</span>
                        <span className="mode-guide-title"><strong>{entry.name}</strong><small>{entry.category}</small></span>
                        <p>{entry.summary}</p>
                        <ChevronDown size={15} />
                      </summary>
                      <div className="mode-guide-body">
                        <div className="mode-fact-grid">
                          {entry.facts.map(([label, value]) => <div key={`${entry.id}-${label}`}><span>{label}</span><strong>{value}</strong></div>)}
                        </div>
                        <div className="mode-guide-columns">
                          <section><h5>{t("actualBehavior")}</h5><ul>{entry.behavior.map((item) => <li key={item}>{item}</li>)}</ul></section>
                          <section><h5>{t("suitableFor")}</h5><ul>{entry.suitable.map((item) => <li key={item}>{item}</li>)}</ul></section>
                          <section><h5>{t("notSuitableFor")}</h5><ul>{entry.avoid.map((item) => <li key={item}>{item}</li>)}</ul></section>
                          <section><h5>{t("tradeoffs")}</h5><ul>{entry.tradeoffs.map((item) => <li key={item}>{item}</li>)}</ul></section>
                        </div>
                        <div className="mode-switch-advice"><span>{t("switchAdvice")}</span><p>{entry.switchAdvice}</p></div>
                      </div>
                    </details>
                  ))}
                </div>
                <h4 className="guide-subheading detailed-heading">{t("customApiTitle")}</h4>
                <div className="custom-api-guide">
                  <span><Server size={18} /></span>
                  <div>
                    <strong>{props.locale === "zh" ? "Pi 原生自定义模型接入" : "Pi-native custom model access"}</strong>
                    <p>{props.locale === "zh"
                      ? "在“模型与接入”底部填写 API 地址、协议、密钥和模型 ID。支持 OpenAI Chat Completions / Responses、Anthropic Messages、Google Generative AI 与无密钥本地服务。保存后模型立即应用到当前窗口。"
                      : "Enter the endpoint, protocol, key, and model ID at the bottom of Models & access. Supports OpenAI Chat Completions / Responses, Anthropic Messages, Google Generative AI, and keyless local servers, then applies the model to this window."}</p>
                    <p>{props.locale === "zh"
                      ? "API Key 由 Windows 系统加密；Pi models.json 只保存环境变量引用。自定义模型继续使用 Pi 工具、会话、Token 仪表、思考强度和所有性能模式。"
                      : "Windows encrypts the API key; Pi models.json stores only an environment-variable reference. Custom models retain Pi tools, sessions, token telemetry, thinking controls, and every performance mode."}</p>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </section>
    </div>
  );
}
