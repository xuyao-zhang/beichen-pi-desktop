# 本地上下文、三区 KV 缓存与研究设计（v2.0.0）

**北辰 Pi 2.0.0（Polaris Next）** 专为显存与预填充带宽有限的本地部署大模型设计。系统在精简固定 Agent 提示词的基础上，引入**三区不可变 KV 缓存前缀编译器**、**可视化上下文透视（Context X-Ray）**、**一阶段零模型可逆观察掩码（Stage-1 Observation Masking）**与按需原文回读机制，使长会话既能复用推理引擎的前缀缓存，又不会因冗长工具输出撑爆显存。模型、思考强度与回复风格仍由各自独立控件管理。

## 三区不可变 KV 缓存前缀编译器（3-Zone Prefix Compiler）

为了在 Ollama、LM Studio、llama.cpp、vLLM、SGLang 以及支持前缀缓存的云端端点上最大化 KV 缓存命中率，北辰 Pi 2.0.0（`electron/context-xray/inspector.cjs`、`resources/pi-extensions/kv-prefix-probe.ts`）将发往模型的请求严格划分为三个连续区域：

| 区域 / Zone | 组成内容 | 缓存稳定性设计 |
| --- | --- | --- |
| **Zone 0（固定前缀）** | 系统指令与规范排序后的工具 Schema 定义（计算 16 位 SHA-256 指纹） | 会话期间保持字节级不可变，避免因工具顺序或时间戳抖动破坏整个前缀缓存 |
| **Zone 1（稳定缓存历史）** | 位于 KV 缓存边界之前的已定型对话与工具轮次 | 仅在前缀边界之外追加，历史轮次不被随意改写，确保推理后端持续命中 KV 缓存 |
| **Zone 2（尾部动态窗口）** | KV 缓存边界之后的活跃回合、最新用户输入、跨会话记忆注入与当前工具输出 | 所有动态指令与本轮变动集中在尾部，将预填充重算成本限制在最小范围 |

按下 **`Ctrl+Shift+X`**（或在 `Ctrl+K` 命令中心输入 **`> xray`**）打开 **上下文透视（Context X-Ray）**，即可直观查看 Zone 0 / Zone 1 / Zone 2 的 Token 分布与精确的 KV 缓存边界位置；配合 **`Ctrl+Alt+G`** 打开零空载 **GPU 算力仪表（Compute HUD）**，可在上下文接近模型真实 `n_ctx` 80% 悬崖或显存低于 1.2 GB 时获得即时预警。

## 一阶段零模型可逆观察掩码与策略控制

- **配置路径**：在 **设置 › 权限与安全 › 上下文** 中配置本地请求预算策略，或在 **上下文透视（`Ctrl+Shift+X`）** 中一键触发**一阶段观察掩码（Stage-1 Observation Masking）**。
  - **自动 · 本地端点**（默认）：对识别出的回环地址与本机推理雷达发现的引擎自动启用。
  - **开启 · 所选端点**：对当前选中的任意自托管域名生效。
  - **关闭**：停用本地请求预算层。
- **零模型开销的可逆折叠**：一阶段观察掩码完全在本地进程内按确定性规则运行（`electron/context-xray/directives.cjs`），**新增模型调用数为零**。它优先把旧回合中冗长的工具输出折叠为紧凑预览与回读引用，同时自动保护错误堆栈、工具调用参数、配对标识、签名、图片与直接读取的项目指令。Pi 的 `.jsonl` 会话文件始终保留原始完整文本。
- **精确原文回读（`beichen_recall_tool_result`）**：当模型需要核对被折叠的某段日志或源码时，可调用 `beichen_recall_tool_result` 按 UTF-16 偏移从当前会话分支精准回读（单次最多 4,096 个 UTF-16 单元）。
- **提示词 Token 目标**：**自动 · 按模型容量**取 `65,536`、声明窗口 75% 与扣除输出预留空间余量中的最小值（预留空间取声明窗口 60% 与“最大输出 + 余量”中的较小值，缺省最大输出按 `4,096` 估算，额外余量为窗口 25% 且上限 `4,096`）。当使用本机推理雷达接入模型时，系统会自动尝试探测实际加载的 `n_ctx`。
- **分档整理阈值**：启用预算后，先整理旧回合工具文本（单块预览上限依次为估算 `1,536` 和 `384` Token）；仍超目标时再整理当前回合（单块上限依次为 `2,048` 和 `768` Token），保留首尾与关键诊断行。

## 怎么读仪表（Context X-Ray 与 Compute HUD）

| 指标或视图 | 表示什么 |
| --- | --- |
| **上下文透视（`Ctrl+Shift+X`）** | 展示 Zone 0 / Zone 1 / Zone 2 占用、KV 缓存边界索引、可掩码条目清单与一键掩码前后的 Token 节省估算。 |
| **GPU 算力仪表（`Ctrl+Alt+G`）** | 零空载只读本地 `nvidia-smi` 显存/利用率/温度读数，结合真实 `n_ctx` 与解码速率监测四类上下文悬崖与静默截断信号。 |
| **应用层请求估算** | 基于 UTF-8 字节与消息/工具/图像固定开销估算整理前后的请求体积；最终用量以服务端返回的 `usage` 为准。 |
| **Pi 会话上下文与原生压缩** | Pi 0.84.4 原生压缩默认预留 `16,384` Token、保留最近 `20,000` Token。应用预算控制工具证据，Pi 压缩控制会话摘要；v2.0.0 已支持在压缩后自动重新注入已批准的 Plan 计划。 |
| **推理后端 KV 缓存与量化** | 推理服务决定可用上下文长度、KV 精度与前缀复用实现，详见 [vLLM 前缀缓存](https://docs.vllm.ai/en/latest/features/automatic_prefix_caching/)、[vLLM KV 缓存量化](https://docs.vllm.ai/en/latest/features/quantization/quantized_kvcache/)、[Ollama 上下文长度](https://docs.ollama.com/context-length)。 |

## 研究依据

- NVIDIA《You don't need long context》（2026 年 11 月 3 日）通过分段压缩与按需读取验证短上下文工程可行性（§3.1 提出完整历史外部化存储、按需查阅），同时附录 D 显示不同模型在短窗口下的敏感度存在明显差异，因此北辰 Pi 采用可调目标、KV 前缀保护与精确回读的组合设计。[NVIDIA 项目](https://research.nvidia.com/labs/lpr/lfi/)、[论文全文与附录](https://arxiv.org/html/2611.05306v1)。
- JetBrains Research《The Complexity Trap》表明规则化隐藏旧工具观察（Observation Masking）在编码代理任务上的成功率可比肩额外调用模型做摘要；《SWE-Pruner》进一步验证按任务裁剪低价值代码行可显著降低 Token 消耗。[The Complexity Trap](https://arxiv.org/abs/2508.21433)、[SWE-Pruner](https://arxiv.org/abs/2601.16746)。
- 《Context Has a Price》与《CompactionBench》揭示了多轮压缩中前缀缓存复用与重复工具调用对总成本和延迟的决定性影响——这正是北辰 Pi 2.0.0 引入三区不可变前缀编译器与可视化 KV 边界监控的直接依据。[Context Has a Price](https://arxiv.org/abs/2611.22238)、[CompactionBench](https://www.microsoft.com/en-us/research/publication/benchmarking-long-horizon-agent-context-compaction-with-compactionbench/)。
- Codex 与 Claude Code 官方文档关于 `/context`、`/compact`、按需加载与压缩后重载项目规则的实践提供了清晰的可观察性参照。[Codex 配置](https://learn.chatgpt.com/docs/config-file/config-reference)、[Claude Code 上下文](https://code.claude.com/docs/en/how-claude-code-works)。

## 验证范围

v2.0.0 已在离线回归测试中完整验证三区前缀稳定性（`tests/kv-prefix-stability.test.mjs`）、上下文透视与一阶段掩码（`tests/context-xray.test.mjs`）、上下文预算策略（`tests/context-policy.test.mjs`）及压缩后计划重注入（`tests/plan-mode-deep.test.mjs`）。针对特定开源权重与硬件组合的实机质量/延迟/显存基准留待实机验收。

## English summary

Beichen Pi 2.0.0 ("Polaris Next") combines a **3-Zone Immutable KV-Cache Prefix Compiler** (Zone 0 fixed system/tool schema, Zone 1 stable cached history, Zone 2 trailing dynamic turn), **Visual Context X-Ray** (`Ctrl+Shift+X`), **Stage-1 Observation Masking** (zero-LLM deterministic reversible folding with exact `beichen_recall_tool_result` recall), and the zero-idle **GPU Compute HUD** (`Ctrl+Alt+G`). Configure local budgeting under **Settings › Permissions & safety › Context** (`Auto` for loopback/local engines, `On` for opted-in self-hosted endpoints, or `Off`). Pi retains its complete session record on disk, and approved plans are automatically re-injected after compaction. See [USER_GUIDE_EN.md](USER_GUIDE_EN.md).
