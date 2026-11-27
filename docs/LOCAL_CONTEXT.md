# 本地上下文设计与研究

北辰 Pi 1.9.0 面向显存有限的本地推理。应用精简固定 Agent 提示词，按需提供带引用的工具证据，并支持回读原文。模型、思考强度和五档性能模式由各自的设置控制。

## 策略与证据回读

- 在**设置 → 上下文**调整**结构化整理**。默认**自动 · 本地端点**适用于识别出的回环和私有 IP 字面地址。**开启 · 所选端点**对当前选中的模型生效，可用于自托管域名。**关闭**停用本地请求预算层。
- **提示词 Token 目标**控制完整 Agent 路由请求中的工具证据。**自动 · 按模型容量**按已声明的模型上下文和输出能力计算。手动档位仍受窗口与预留空间约束。请在自定义 API 中填写推理端实际可用的上下文长度与最大输出。
- 预算紧张时，模型收到的工具结果文本可缩成预览与回读引用。Pi 会话继续保存其原有工具调用、参数、结果和消息，供界面、会话恢复和原生压缩使用。
- 模型可调用 `beichen_recall_tool_result`，从当前会话分支按 UTF-16 偏移读取工具文本，每次最多回读 4,096 个 UTF-16 单元。工具原有的捕获和截断规则决定可回读范围。
- 请求预算和回读在本地进程内计算。预算本身新增模型调用数为零。现有 Pi 原生压缩在其触发条件满足时仍可能调用模型。

自动目标取 65,536、声明窗口的 75% 和扣除预留空间后余量中的最小值。手动目标也受该余量限制。预留空间取声明窗口的 60% 与“最大输出加余量”中的较小值。最大输出缺失时按 4,096 估算。额外余量为窗口的 25%，上限 4,096。这个预算只用于请求投影，生成参数仍由 Pi 和已选模型提供。

启用后，应用先整理符合条件的旧回合工具文本，单块预览上限依次为估算 1,536 和 384 Token。仍超出目标时再考虑当前回合，单块上限依次为 2,048 和 768。预览保留首尾和相关诊断行，工具调用参数、配对标识、签名、图片及直接读取的项目指令受保护。

## 怎么读仪表

| 指标或设置 | 表示什么 |
| --- | --- |
| 应用层请求估算 | 使用 UTF-8 字节数估算文本 Token，并计入消息结构、工具定义和固定图像成本，比较证据整理前后的请求。此时现有性能模式已经处理完毕，Ghost 省略的思考块单独计数。服务端模板、分词器、图像处理和协议开销会带来差异。 |
| 提示词 Token 目标 | 可缩减证据的目标。用户输入、大附件、强制保留的内容本身可能超过目标。 |
| Pi 会话上下文 | Pi 的会话使用量估算及其原生压缩依据。最终用量以服务端实际提供的 usage 为准。 |
| 后端上下文与 KV 缓存 | 推理服务决定可用上下文长度、KV 精度、预分配、显存驻留和前缀复用。应用发出的文本减少后，显存峰值取决于推理后端的分配方式。 |

Pi 0.84.4 的原生压缩默认预留 16,384 Token，最近保留量默认 20,000 Token。小窗口模型上的原生压缩时机仍取决于 Pi 的配置。应用的提示词目标控制工具证据，Pi 的压缩设置控制会话摘要。

前缀缓存通过复用相同前缀减少预填充计算。KV 量化通过改变推理状态精度减少存储占用。服务端是否支持这些机制，以及模型的精度表现，需要分别核对。 [vLLM 前缀缓存](https://docs.vllm.ai/en/latest/features/automatic_prefix_caching/)、[vLLM KV 缓存量化](https://docs.vllm.ai/en/latest/features/quantization/quantized_kvcache/)、[Ollama 上下文长度](https://docs.ollama.com/context-length)。

## 研究依据

- NVIDIA 的《You don't need long context》（2026 年 11 月 3 日）用分段压缩与文件按需读取验证短上下文的可行性，§3.1 提出把完整历史留在外部存储，按需查阅。论文中最高 7 倍来自 8 至 16 张 H100 饱和部署、256K 与 16K 窗口下每个解码 Token 的估算成本比较。本地系统测试使用 DGX Spark。附录 D 的开源权重测试显示，SWE-bench Verified 在 16K 窗口和 12K 触发阈值时，Qwen 3.6 27B 从 68.6% 降到 65.0%，Qwen 3 Coder Next 从 53.0% 降到 3.6%。因此北辰 Pi 采用可调目标和原文回读，模型的可用上下文应结合任务验证。 [NVIDIA 项目](https://research.nvidia.com/labs/lpr/lfi/)、[论文全文与附录](https://arxiv.org/html/2611.05306v1)。
- JetBrains Research 的《The Complexity Trap》发现，在其 SWE-agent 实验中，规则化隐藏旧工具观察的成功率与另加模型摘要相近。《SWE-Pruner》通过训练过的辅助模型按任务筛选代码行，在其 Agent 实验中将 Token 用量降低 23% 至 54%。两项工作支持先缩减低价值证据，并保留精确代码可供查阅。 [The Complexity Trap](https://arxiv.org/abs/2508.21433)、[SWE-Pruner](https://arxiv.org/abs/2601.16746)。
- 《Context Has a Price》在两万多次开源模型编码运行中表明，缓存复用与后续工具调用可以改变压缩的总成本。《CompactionBench》通过持续迭代任务研究多次压缩和前缀复用。评估应同时记录任务结果、请求体积、缓存命中、重复工具调用和耗时。 [Context Has a Price](https://arxiv.org/abs/2611.22238)、[CompactionBench](https://www.microsoft.com/en-us/research/publication/benchmarking-long-horizon-agent-context-compaction-with-compactionbench/)。
- Codex 官方文档列出可设的压缩阈值、计数范围、回合后阈值和按需加载技能。Claude Code 文档介绍 `/context`、`/compact`、按需加载工具定义，以及压缩后重新读取项目根目录规则。这些行为提供了上下文可观察性和按需加载的产品参照。 [Codex 配置](https://learn.chatgpt.com/docs/config-file/config-reference)、[Codex 技能](https://learn.chatgpt.com/docs/build-skills)、[Claude Code 上下文](https://code.claude.com/docs/en/how-claude-code-works)、[Claude Code 项目记忆](https://code.claude.com/docs/en/memory)。

## 验证范围

本轮覆盖源码、回归测试与构建，真实任务能力与硬件指标待测。

后续若做实机验收，可用同一模型版本、推理后端、量化、思考强度、最大输出和任务集，成对比较关闭与启用预算。在冷、热缓存分别记录测试通过率、精确证据回读、工具次数、首 Token 延迟、总耗时、峰值显存和服务端 usage。任务覆盖中英文日志、长工具输出、跨回合约束、继续会话和反复触发压缩的情形。GPU 运行时依据后端日志与设备遥测确认实际使用 RTX 5080。

## English summary

Beichen Pi budgets model-bound tool text while retaining Pi's session record. Auto covers recognized local addresses, On opts in another self-hosted endpoint, and Off disables budgeting. An optional request target controls how much tool evidence the model receives. The recovery tool reads exact bounded excerpts from Pi's captured records on the active branch. The dashboard presents estimates. Pi compaction and inference backend KV-cache settings have their own controls. Concrete Agent acceptance and live model measurements are deferred. [English user guide](USER_GUIDE_EN.md).
