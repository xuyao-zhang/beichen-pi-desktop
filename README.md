<p align="center">
  <img src="output/北辰标志_极简漩涡聚焦版_v10.png" alt="北辰 Pi / Beichen Pi" width="128" />
</p>

<h1 align="center">北辰 Pi / Beichen Pi</h1>

<p align="center">
  <strong>为本地部署模型而生的极简 Agent 工作台</strong><br />
  <strong>A minimalist agent workbench built for locally deployed models.</strong>
</p>

<p align="center">
  <a href="https://github.com/xuyao-zhang/beichen-pi-desktop/actions/workflows/ci.yml"><img src="https://github.com/xuyao-zhang/beichen-pi-desktop/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE">MIT License</a> ·
  <a href="https://github.com/xuyao-zhang/beichen-pi-desktop/releases/latest">Download</a> ·
  <a href="docs/北辰Pi使用说明.md">中文说明</a> ·
  <a href="docs/USER_GUIDE_EN.md">English guide</a>
</p>

> [!IMPORTANT]
> 北辰 Pi 是独立、非官方的第三方开源项目，不是 OpenAI、ChatGPT、Codex、Anthropic、Google、DeepSeek、GitHub 或其他模型服务商的官方客户端或复刻品。相关名称和商标归各自权利人所有。<br />
> 北辰 Pi is an independent, unofficial open-source project. It is not an official client or replica of OpenAI, ChatGPT, Codex, Anthropic, Google, DeepSeek, GitHub, or any other model provider. All names and trademarks belong to their respective owners.

## 它是什么 / What it is

北辰 Pi 是一个 Windows 桌面应用，把 Pi 编码智能体放进一个安静、可定制的工作台：你选择模型（包括本机上的 Ollama、LM Studio、vLLM 和任何 OpenAI 兼容端点，也可以用 OpenAI、Anthropic、Google 的协议），智能体在项目里读写文件、在沙箱里运行命令，你审阅改动。界面尽量少，控制必须明确，数据必须能查，边界必须说清。

*北辰 Pi is a Windows desktop app that puts the Pi coding agent in a calm, customizable workbench. You choose the model (local Ollama, LM Studio, vLLM or any OpenAI-compatible endpoint, or the OpenAI, Anthropic and Google protocols); the agent reads and edits files in your project and runs commands in a sandbox; you review the changes. The interface stays small, controls stay explicit, measurable data stays visible, and limits are stated plainly.*

## 主要功能 / Highlights

- **三个视图 / Three views.** 编码（Code）、智能体（Agents：任务、工作流、自动化，每个子任务在自己的工作树里并行运行）、对话（Chat）。<br />
  *Code, Agents (missions, workflows and automations, each task in its own worktree) and Chat.*
- **会话与工作树 / Sessions and worktrees.** 会话分组、置顶、分叉、归档、回退到检查点；可以在隔离的 Git 工作树里开始会话。<br />
  *Grouped, pinned, forked and archived sessions, rewind to checkpoints, and optional isolated Git worktrees.*
- **权限与安全 / Permissions and safety.** 手动审批、接受编辑、规划、自动和跳过逐项审批五种模式；命令在 Windows 沙箱里运行；规则、项目信任、工作区外文件审批。<br />
  *Five permission modes, a Windows command sandbox, rules, project trust and approval for files outside the workspace.*
- **检视器 / Inspector.** 改动（逐行评论）、文件、终端、浏览器与浏览器验证、回退、侧边问答、工作树、Git 发布、会话详情等面板。<br />
  *Changes with line comments, files, terminal, browser and browser verification, rewind, side chat, worktrees, Git publication and session details.*
- **查找与命令中心 / Find and command center.** Ctrl+F 查找整段对话；Ctrl+K 的命令中心按会话、命令、文件和设置分范围搜索；Ctrl+/ 打开快捷键速查表，所有快捷键都可以改。<br />
  *Ctrl+F finds across the whole conversation; Ctrl+K searches sessions, commands, files and settings; Ctrl+/ shows the shortcut sheet, and every shortcut can be changed.*
- **设置中心与主题 / Settings and themes.** 八个页面、可搜索；八个内置主题（曜石、纸白和六个插画主题）、自定义主题、布局预设、中英文界面。<br />
  *Eight searchable pages; eight built-in themes, a custom theme builder, layout presets and a Chinese and English interface.*
- **插件 / Plugins.** 主题、斜杠命令、技能、快捷键和设置；会运行代码的扩展和 MCP 服务器需要先批准，并按整个文件夹的哈希固定，受限模式可一键关闭。<br />
  *Themes, slash commands, skills, shortcuts and settings; plugins that run code need approval, are pinned to a hash of the whole folder, and Restricted mode turns them off.*
- **上下文可见 / Visible context.** 输入框里的上下文圆环点开可见用量、上限、缓存、费用和速度；回复风格（均衡、深入、快速、安静，以及两种回合后精简思考的变体）与模型、思考强度互相独立。<br />
  *A context ring opens token, cache, cost and speed details; response profiles (Balanced, Thorough, Fast, Quiet and two post-turn reasoning-trim variants) are independent of the model and effort.*
- **本地模型预算 / Local-model budgets.** 为本地端点收敛发给模型的工具证据，并按需回读已保存的原文，见 [本地上下文设计](docs/LOCAL_CONTEXT.md)。<br />
  *Request budgets for local endpoints with exact recall of saved tool output; see [Local context design](docs/LOCAL_CONTEXT.md).*

## 下载与开始 / Download and start

1. 从 [GitHub Releases](https://github.com/xuyao-zhang/beichen-pi-desktop/releases/latest) 下载安装版或便携版（Windows 10/11 x64）。安装包内置 Node 运行时，不需要另装 Node.js。<br />
   *Download the installer or portable build from [GitHub Releases](https://github.com/xuyao-zhang/beichen-pi-desktop/releases/latest) (Windows 10 or 11, x64). The package includes its own Node runtime.*
2. 当前的构建没有代码签名，Windows 可能显示 SmartScreen；请核对发布页的 SHA-256，不要为此关闭杀毒软件。更新需要手动下载。<br />
   *Builds are not code-signed, so Windows may show SmartScreen; verify the SHA-256 on the release page and do not disable antivirus software. Updates are manual.*
3. 首次启动会先确认安全提示，再用三步设置语言和外观、连接模型、选择项目文件夹。<br />
   *The first launch shows the security notice, then three setup steps: language and look, connect a model, choose a project folder.*

## 开发与验证 / Development and verification

需要 Windows、Node.js 24.19.0（`.node-version`）、PowerShell 5.1 或更新版本和 Git。<br />
*Requires Windows, Node.js 24.19.0 (`.node-version`), PowerShell 5.1 or newer and Git.*

```powershell
npm ci
npm run prepare:runtime        # pinned Node runtime into resources/runtime
npm run prepare:search-tools   # ripgrep and fd from a local copy, verified by hash
npm run prepare:sandbox        # builds the two native Windows helpers
npm run dev                    # Vite plus Electron with hot reload
```

| 脚本 / Script | 作用 / What it does |
| --- | --- |
| `npm run typecheck` | 渲染进程和 Pi 扩展两个 TypeScript 项目 / the renderer and Pi-extension TypeScript projects |
| `npm test` | `node --test tests/*.test.mjs`：单元与集成测试，使用回环模型夹具，不连接真实供应商 / unit and integration tests on loopback fixtures; no real provider |
| `npm run build` | Vite 生产构建到 `dist/`，并检查入口包不超过 500,000 字节 / production build to `dist/`, failing if the entry bundle exceeds 500,000 bytes |
| `npm run check` | `typecheck`、`test`、`build` 依次运行；合并前必须通过 / typecheck, test and build in order; must pass before merging |
| `npm run test:desktop` | 在生产构建上顺序运行所有 Electron 桌面验收测试（先 `npm run build`）；也可以只运行指定名称，如 `node tools/run-desktop-tests.cjs plugins` / runs the Electron desktop acceptance tests on the production build; pass names to run some |
| `npm run dist:dir` | 准备运行时、沙箱助手和检索工具，运行 `check`，再生成未打包的 `release/win-unpacked` / prepares the runtime, helpers and search tools, runs `check`, then builds the unpacked app |
| `npm run dist` | 运行 `check` 并生成 NSIS 安装包和便携版 / runs `check` and builds the NSIS installer and the portable build |

桌面测试使用临时配置目录、临时 Pi 目录和临时 Git 仓库，不写入你的真实配置。CI 在 `main` 和 Pull Request 上运行 `npm run check`。<br />
*Desktop tests use temporary profiles, Pi directories and Git repositories; they never touch your real profile. CI runs `npm run check` on `main` and pull requests.*

## 文档 / Documentation

- [使用说明（中文）](docs/北辰Pi使用说明.md) · [User guide (English)](docs/USER_GUIDE_EN.md)
- [插件开发 / Plugins](docs/PLUGINS.md) · [架构 / Architecture](docs/ARCHITECTURE.md) · [设计系统 / Design system](docs/DESIGN_SYSTEM.md)
- [对标矩阵 / Parity matrix](PARITY_MATRIX.md) · [集成交接 / Integration handoff](docs/INTEGRATION_HANDOFF.md) · [更新日志 / Changelog](CHANGELOG.md)
- [安全策略 / Security](SECURITY.md) · [隐私 / Privacy](PRIVACY.md) · [第三方许可 / Third-party notices](THIRD_PARTY_NOTICES.md) · [商标 / Trademarks](TRADEMARKS.md)

## 安全、凭据与开源 / Security, credentials, and open source

> [!WARNING]
> 智能体会在工作区内读取和修改文件、运行命令。文件工具在主机上执行并限定在工作区内；命令在只能写入工作树的 Windows 沙箱中运行；打开的项目自带的 Pi 设置、软件包和扩展从不加载，其技能和提示模板只有在你明确信任该文件夹后才以文本方式加载。这些措施降低风险，但不能替代 Git、备份和你自己的判断。<br />
> The agent reads and changes files and runs commands in the workspace. File tools run on the host and are limited to the workspace; commands run in a Windows sandbox that can write only to the worktree; an opened project's own Pi settings, packages and extensions never load, and its skills and prompt templates load as text only after you trust the folder. These measures reduce risk; they do not replace Git, backups or your own judgment.

模型凭据由 Pi 或 Windows 系统加密存储管理。不要提交 `%USERPROFILE%\.pi\agent\auth.json`，也不要在 Issue、日志或截图中粘贴完整 API 密钥。<br />
*Model credentials are managed by Pi or Windows-backed encrypted storage. Never commit `%USERPROFILE%\.pi\agent\auth.json`, and never paste complete API keys into issues, logs or screenshots.*

源码采用 [MIT License](LICENSE)。提交问题或 PR 前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)；安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告。<br />
*Source code is released under the [MIT License](LICENSE). Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening an issue or pull request, and report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).*

---

**当前版本 / Current version:** `1.9.0` · Electron `44.0.0` · Pi `0.84.4` · Node `24.19.0`
