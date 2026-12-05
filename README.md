<p align="center">
  <img src="output/北辰标志_极简漩涡聚焦版_v10.png" alt="北辰 Pi / Beichen Pi" width="128" />
</p>

<h1 align="center">北辰 Pi 2.0 · Polaris Next</h1>

<p align="center">
  <strong>克制的桌面工艺，遇上本地优先与混合云 AI 工程工作台</strong><br />
  <strong>Calm desktop craft meets a sovereign Local-First &amp; Hybrid Cloud AI engineering workbench.</strong>
</p>

<p align="center">
  <a href="https://github.com/xuyao-zhang/beichen-pi-desktop/actions/workflows/ci.yml"><img src="https://github.com/xuyao-zhang/beichen-pi-desktop/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE">MIT License</a> ·
  <a href="https://github.com/xuyao-zhang/beichen-pi-desktop/releases/latest">Download v2.0.0</a> ·
  <a href="docs/北辰Pi使用说明.md">中文说明</a> ·
  <a href="docs/USER_GUIDE_EN.md">English guide</a>
</p>

> [!IMPORTANT]
> 北辰 Pi 是独立、非官方的第三方开源项目，不是 OpenAI、ChatGPT、Codex、Anthropic、Google、DeepSeek、GitHub 或其他模型服务商的官方客户端或复刻品。相关名称和商标归各自权利人所有。<br />
> 北辰 Pi is an independent, unofficial open-source project. It is not an official client or replica of OpenAI, ChatGPT, Codex, Anthropic, Google, DeepSeek, GitHub, or any other model provider. All names and trademarks belong to their respective owners.

## 它是什么 / What it is

**北辰 Pi 2.0.0（Polaris Next）** 是一款专为 Windows 打造的桌面智能体工作台。它将克制、专注的桌面交互工艺与面向本地部署模型和混合云架构的深度工程控制结合在一起：自动探测本机推理引擎、通过五重防漏纯本地离线盾锁死数据边界、用三区不可变 KV 缓存与上下文透视守护显存与速度，并在 Windows 沙箱与隔离工作树中安全地读写代码、执行命令与审阅改动。界面克制，控制明确，数据可查，边界透明。

*Beichen Pi 2.0.0 ("Polaris Next") is a Windows desktop AI engineering workbench that pairs calm, focused desktop craft with sovereign Local-First and Hybrid Cloud control. It discovers your local inference engines automatically, enforces a 5-way fail-closed Air-Gapped privacy shield, protects VRAM and prefill speed with a 3-Zone immutable KV-cache compiler and Visual Context X-Ray, and runs agent file edits and commands safely inside isolated Git worktrees and a Windows sandbox. Quiet surface, explicit controls, inspectable data, and plain security boundaries.*

## Polaris Next 旗舰支柱 / Flagship Pillars

### 1. 本机推理雷达、零空载算力仪表与五重防漏离线盾 / Local Inference Radar, Zero-Idle GPU HUD & 5-Way Air-Gapped Shield
- **五引擎回环雷达 / 5-Engine Loopback Radar**：一键探测本机回环地址上的 **Ollama** (`:11434`)、**LM Studio** (`:1234`)、**llama.cpp** (`:8080`)、**vLLM** (`:8000`) 与 **SGLang** (`:30000`)，识别真实加载的上下文窗口（`n_ctx`）、推理能力与显存状态，一键接入。
- **零空载 GPU 算力仪表 / Zero-Idle GPU Compute HUD (`Ctrl+Alt+G`)**：平时零轮询、零开销，打开或推理时才读取只读本地 `nvidia-smi` 显存/利用率/温度数据，实时预警上下文悬崖与显存不足。
- **五重防漏纯本地离线盾 / 5-Way Fail-Closed Air-Gapped Shield**：在「纯本地离线 / 智能混合 / 云端」三档间一键切换；开启纯本地离线模式后，强制阻断所有非回环模型请求与云端回退、禁用联网搜索/抓取、锁定命令沙箱禁止联网、阻断远程 HTTP MCP 服务、并隐藏云端中转预设。

### 2. 三区不可变 KV 缓存前缀编译与可视化上下文透视 / 3-Zone KV-Cache Prefix Compiler & Visual Context X-Ray
- **三区前缀编译 / 3-Zone Immutable Prefix**：将上下文划分为固定系统与工具定义（Zone 0）、稳定缓存历史（Zone 1）与尾部动态窗口（Zone 2），最大化本地与云端推理引擎的 KV 缓存前缀复用。
- **上下文透视 X-Ray / Context X-Ray (`Ctrl+Shift+X`)**：逐条可视化展示各区域 Token 占用与 KV 缓存命中边界。
- **一阶段零模型可逆掩码 / Stage-1 Observation Masking**：零额外模型调用，一键将冗长的旧工具输出折叠为可逆占位与原文回读引用（`beichen_recall_tool_result`），详见 [本地上下文设计](docs/LOCAL_CONTEXT.md)。

### 3. 时间旅行分支树与只读双模型竞技场 / Time-Travel Branch DAG & Read-Only Dual-Model Arena
- **对话 + 检查点分支 DAG / Unified Branch DAG**：将多分支对话历史与工作区文件检查点统一为可视化时间旅行分支树，支持方向键穿梭与代码/对话精准回退（`Esc Esc` 或 `/rewind`）。
- **双模型竞技场 / Multi-Model Arena (`Ctrl+Shift+A`)**：在只读隔离快照中同时流式运行两个模型（本地与本地、或本地与云端），实时对比首字延迟（TTFT）、生成速率（tok/s）、内容差异与费用，一键采纳胜者回主会话。

### 4. GenUI 沙箱画布工作室 / GenUI Sandbox Studio (`beichen-canvas://`)
- 基于独立安全协议 **`beichen-canvas://`** 的沙箱化交互画布，隔离渲染 Agent 生成的 HTML、SVG、MCP 交互界面、图表、Mermaid 流程图与 MathML 公式。
- 支持内置浏览器本地开发服务器自动发现与独立验证角色（`browser_check`）的验证回放。

### 5. 智能体工作室、实时集群 DAG、跨会话记忆图谱与自蒸馏技能 / Agent Studio, Live Swarm DAG, Memory Graph & Self-Distilling Skills
- **智能体工作室与实时集群 DAG / Agent Studio & Live Swarm SVG DAG**：在 **智能体** 视图中自定义角色、提示词、模型与工具白名单；任务（Missions）、工作流（Workflows）与定时自动化在独立 Git 工作树中并行执行，并通过实时 SVG 有向无环图展示依赖与运行状态。
- **跨会话记忆图谱 / Cross-Session Memory Graph**：基于 `node:sqlite` FTS5 全文索引与离线 **Hybrid RRF** 融合检索，跨会话提取并精准注入项目约定、避坑经验与偏好，数据完全留在本地。
- **自蒸馏技能 / Self-Distilling Skills**：离线确定性提炼当前会话——自动剔除失败重试、萃取避坑规则并参数化路径，生成通过格式校验的 `SKILL.md` 并保存至 **自定义 › 技能**。

### 6. 智能路由、全局环境感知与四大布局预设 / Smart Router, Ambient Desktop & 4 Layout Presets
- **智能模型路由 / Smart Model Router**：按任务复杂度与本地算力策略自动在轻量本地模型与高能力模型间分流。
- **直达规划与按项目权限规则 / Direct `/plan` & Project Permission Rules**：输入 `/plan` 即刻切入只读规划模式，输入 `/plan <目标>` 启动可审阅的多步工作流；支持用户级与按项目 `.beichen` 权限规则（Allow / Ask / Deny，拒绝优先）。
- **多语言 `@` 索引与通用附件 / Polyglot `@` & Universal Attachments**：`@` 引用覆盖多语言代码符号、文件、分支与会话；输入框 `+` 菜单支持图片、PDF、代码、文档、压缩包与文件夹的通用附件导入。
- **桌面环境感知 / Ambient Desktop**：**全局快捷对话**（`Ctrl+Alt+Space`）随叫随到、一键在**外部编辑器**（VS Code / Cursor / Windsurf 等）中打开文件、外部修改时的**文件冲突对比对话框**、以及内置**插件画廊与脚手架生成器**。
- **Raycast 风格六前缀命令中心 / 6-Prefix Command Center (`Ctrl+K`)**：支持 `Tab` 切换范围，并内置六大直达前缀：`> arena`、`> xray`、`> airgap`、`> radar`、`> distill`、`> branch`。
- **四大布局预设与八大主题 / 4 Layout Presets & 8 Built-in Themes**：新增 **知识工作（Knowledge work）** 预设（与专注、标准、专业并列），搭配曜石、纸白与六款插画主题、自定义主题生成器与原生中英文界面。

### 7. 本地模型可靠性护盾与哈希链执行回执 / Local-LLM Reliability Shield & Hash-Chained Execution Receipts
- 专为开源本地模型打造的五重可靠性加固：内联 `<think>` 推理块规范化器、3-gram 重复死循环熔断器、四阶段零 LLM 工具参数修复器、五阶段 Windows CRLF/模糊补丁引擎、以及可审计的**哈希链执行回执（Hash-Chained Execution Receipts）**。

## 常用快捷键 / Key Shortcuts

| 快捷键 / Shortcut | 功能 / Action |
| --- | --- |
| `Ctrl+K` | 命令中心（6 前缀直达：`> arena` `> xray` `> airgap` `> radar` `> distill` `> branch`） |
| `Ctrl+Alt+G` | 本地算力与 GPU 显存仪表（Compute HUD） |
| `Ctrl+Shift+X` | 上下文透视与 KV 缓存边界（Context X-Ray） |
| `Ctrl+Shift+A` | 双模型同屏竞技场（Multi-Model Arena） |
| `Ctrl+Alt+Space` | 全局快捷对话窗口（Global Quick Chat） |
| `Ctrl+,` / `Ctrl+/` | 设置中心 / 全部快捷键速查表（所有快捷键均可自定义） |

## 下载与开始 / Download and start

1. 从 [GitHub Releases](https://github.com/xuyao-zhang/beichen-pi-desktop/releases/latest) 下载安装版或便携版（Windows 10/11 x64）。安装包内置独立 Node 运行时，无需另装 Node.js。<br />
   *Download the installer or portable build from [GitHub Releases](https://github.com/xuyao-zhang/beichen-pi-desktop/releases/latest) (Windows 10 or 11, x64). The package bundles its own pinned Node runtime.*
2. 当前构建未做商业代码签名，Windows 可能提示 SmartScreen；请核对发布页的 `SHA256SUMS-2.0.0.txt`，切勿为此关闭杀毒软件。更新需手动下载。<br />
   *Builds are not code-signed, so Windows may show SmartScreen; verify `SHA256SUMS-2.0.0.txt` on the release page and do not disable antivirus software. Updates are manual.*
3. 首次启动会先确认安全边界声明，随后通过三步引导完成语言与外观、模型连接（支持本机推理雷达、会员订阅与 API 密钥）以及项目文件夹选择。<br />
   *First launch displays the security notice, followed by a three-step setup: language & look, connect a model (local engine radar, subscription, or API key), and project folder.*

## 开发与验证 / Development and verification

需要 Windows、Node.js 24.19.0（`.node-version`）、PowerShell 5.1 或更新版本和 Git。<br />
*Requires Windows, Node.js 24.19.0 (`.node-version`), PowerShell 5.1 or newer, and Git.*

```powershell
npm ci
npm run prepare:runtime        # pinned Node runtime into resources/runtime
npm run prepare:search-tools   # ripgrep and fd from a local copy, verified by hash
npm run prepare:sandbox        # builds the two native Windows helpers
npm run dev                    # Vite plus Electron with hot reload
```

| 脚本 / Script | 作用 / What it does |
| --- | --- |
| `npm run typecheck` | 渲染进程和 Pi 扩展两个 TypeScript 项目 / Renderer and Pi-extension TypeScript checks |
| `npm test` | `node --test tests/*.test.mjs`：216+ 单元测试套件，基于回环夹具，不连接真实供应商 / 216+ unit & integration test suites on loopback fixtures |
| `npm run build` | Vite 生产构建到 `dist/` 并执行入口包体积预算检查 / Production build to `dist/` with entry bundle budget enforcement |
| `npm run check` | `typecheck`、`test`、`build` 依次运行；合并前必须通过 / Full gate: typecheck, test, and build |
| `npm run test:desktop` | 在生产构建上顺序运行 68+ Electron 桌面验收测试；支持指定名称如 `node tools/run-desktop-tests.cjs plugins` / Runs 68+ Electron desktop acceptance suites on the production build |
| `npm run dist:dir` | 准备运行时、沙箱助手与检索工具，运行 `check`，生成未打包的 `release/win-unpacked` / Prepares runtime, helpers & search tools, runs `check`, builds unpacked app |
| `npm run dist` | 运行 `check` 并生成 NSIS 安装包和便携版 / Runs `check` and builds NSIS installer & portable executable |

桌面测试使用临时配置目录、临时 Pi 目录和临时 Git 仓库，不写入你的真实配置。CI 在 `main` 和 Pull Request 上运行 `npm run check`。<br />
*Desktop tests use isolated temporary profiles, Pi directories, and Git repositories; they never touch your real profile. CI runs `npm run check` on `main` and pull requests.*

## 文档 / Documentation

- [使用说明（中文）](docs/北辰Pi使用说明.md) · [User guide (English)](docs/USER_GUIDE_EN.md)
- [本地上下文与 KV 缓存设计 / Local context & KV cache](docs/LOCAL_CONTEXT.md)
- [插件开发 / Plugins](docs/PLUGINS.md) · [架构 / Architecture](docs/ARCHITECTURE.md) · [设计系统 / Design system](docs/DESIGN_SYSTEM.md)
- [对标矩阵 / Parity matrix](PARITY_MATRIX.md) · [集成交接 / Integration handoff](docs/INTEGRATION_HANDOFF.md) · [更新日志 / Changelog](CHANGELOG.md)
- [安全策略 / Security](SECURITY.md) · [隐私 / Privacy](PRIVACY.md) · [第三方许可 / Third-party notices](THIRD_PARTY_NOTICES.md) · [商标 / Trademarks](TRADEMARKS.md)

## 安全、凭据与开源 / Security, credentials, and open source

> [!WARNING]
> 智能体会在工作区内读取和修改文件、运行命令。文件工具在主机上执行并限定在工作区内；命令在只能写入工作树的 Windows 沙箱中运行；纯本地离线模式会从网络层与工具层五重阻断外发流量；打开的项目自带的 Pi 设置、软件包和扩展从不加载，其技能和提示模板只有在你明确信任该文件夹后才以文本方式加载。这些措施降低风险，但不能替代 Git、备份和你自己的判断。<br />
> The agent reads and edits files and runs commands in the workspace. File tools run on the host scoped to the workspace; commands run in a Windows sandbox limited to the worktree; Air-Gapped mode enforces a 5-way fail-closed block on external traffic; an opened project's own Pi settings, packages, and extensions never load, and its skills/prompt templates load as text only after you trust the folder. These safeguards reduce risk; they do not replace Git, backups, or your own judgment.

模型凭据由 Pi 或 Windows 系统加密存储（`safeStorage`）管理。不要提交 `%USERPROFILE%\.pi\agent\auth.json`，也不要在 Issue、日志或截图中粘贴完整 API 密钥。<br />
*Model credentials are managed by Pi or Windows-backed encrypted storage (`safeStorage`). Never commit `%USERPROFILE%\.pi\agent\auth.json`, and never paste complete API keys into issues, logs, or screenshots.*

源码采用 [MIT License](LICENSE)。提交问题或 PR 前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)；安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告。<br />
*Source code is released under the [MIT License](LICENSE). Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening an issue or pull request, and report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).*

---

**当前版本 / Current version:** `2.0.0` ("Polaris Next") · Electron `44.0.0` · Pi `0.84.4` · Node `24.19.0`  
**作者 / Author:** Xuyao Zhang / 北辰捡垃圾
