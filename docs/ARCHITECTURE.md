# 北辰 Pi 架构 / Architecture

本文描述北辰 Pi 1.9.0 工作台的实际代码结构：进程如何划分、授权从哪里来、数据存在哪里、界面怎样组织，以及每一层用什么测试验证。路径都相对仓库根目录。开发环境和启动步骤见 [GETTING_STARTED.md](GETTING_STARTED.md)，上下文策略见 [LOCAL_CONTEXT.md](LOCAL_CONTEXT.md)，验收进度见 [PARITY_MATRIX.md](../PARITY_MATRIX.md)。

*This document maps the Beichen Pi 1.9.0 workbench as it is built: process boundaries, where authority comes from, where data lives, how the UI is organised, and which tests verify each layer. An English summary closes the document.*

## 1. 进程 / Processes

```
┌──────────────────────── Electron main (electron/main.cjs) ────────────────────────┐
│ window records · IPC handlers · settings · SQLite stores · domain services        │
│                                                                                    │
│  per window ──► PiBackend ──spawn──► Pi 0.84.4 CLI  --mode rpc  (JSONL stdin/out)  │
│                   │                    └─ --extension resources/pi-extensions/*.ts │
│                   └─ WorkbenchRuntime (prompt/steer/stop, generation fencing)      │
│                                                                                    │
│  helpers: Windows AppContainer sandbox (output/native/beichen-windows-sandbox.exe) │
│           ConPTY terminals · side-chat in-memory Pi · browser verifier role        │
│           MCP gateway/broker · automation runner · Git worktree services           │
└──────────────▲─────────────────────────────────────────────────────────────────────┘
               │ contextBridge  window.beichen.*   (electron/preload.cjs)
┌──────────────┴──────────── Renderer (React 19, Vite) ──────────────────────────────┐
│ src/main.tsx → src/App.tsx shell → Workbench* components (lazy panels)             │
└────────────────────────────────────────────────────────────────────────────────────┘
```

- **主进程 / main process**：`electron/main.cjs` 为每个窗口建立一条记录（窗口、配置、`PiBackend`、作用域代次），注册 IPC，并把各领域服务接起来。`PiBackend`（`class PiBackend`）以 `--mode rpc --no-approve` 启动 Pi CLI：打开的文件夹不能自我信任，否则受信项目的 `.pi/settings.json` 可以在任何权限检查之前让 Pi 在主机上运行任意包管理器（`tests/project-trust.test.mjs` 守护这一点）；打包后使用 `resources/runtime/node.exe`，开发时使用 Electron 自带 Node。北辰扩展按配置以 `--extension` 加载。
- **Pi 子进程 / Pi child**：每个窗口一个，读写 JSONL。Pi 自己保存会话（`PI_CODING_AGENT_DIR`，默认 `~/.pi/agent`），北辰只读取和分叉这些会话，不改写原文件。
- **辅助进程 / helpers**：原生 PowerShell 通过 Windows AppContainer 与 Job Object 运行（`electron/sandbox/`、`native/windows-sandbox/`）；终端是 ConPTY（`electron/terminal/`）；侧聊使用独立的内存 Pi 会话（`electron/side-chat/`）；浏览器验证角色是单独的 Pi 进程（`electron/browser-verifier/`）；自动化在独立工作树里运行（`electron/automations/`）。
- **渲染进程 / renderer**：只通过 `window.beichen.*`（`electron/preload.cjs` 的 `contextBridge`）访问主进程，类型在 `src/global.d.ts`。

## 2. 授权模型 / Authority model

每一个会写盘、发请求或影响会话的操作都从三件事得到授权，并在每次 `await` 之后重新核对：

1. **实际 Pi 会话 / the actual Pi session**：来自 Pi `get_state` 的会话 ID，不接受渲染进程自报的 ID。
2. **规范化目录 / normalized directory**：`electron/workspace/workspace-paths.cjs` 的 `pathKey` 与 `runtime-utils.cjs` 的 `pathsEqual`，在 Windows 上按 realpath 且不区分大小写比较。
3. **作用域代次 / scope generation**：会话切换、目录切换、后端重启都会递增代次。`electron/workbench-control-authority.cjs` 的 `capture()` 在异步取得作用域前后两次比较窗口、后端、目录和代次；`isCurrent()` 在写入前再次比较。

这样同一进程内 A→B→A 切换、Stop 与最后一次请求写入之间、后端重启之后，旧请求都会以 `*_scope_unavailable` 之类的错误被拒绝。`electron/workbench/runtime.cjs` 在把 prompt 写入 Pi 之前调用 `assertRunWrite`，Stop 之后不会再有写入。

Stop 的顺序是固定的：`onStopRequested` 立即设栅栏（拒绝新的审批与回答），然后向 Pi 发送 abort；只有 Pi 确认中止后的 `onStopAborted` 才会结算任何会放行挂起工具调用的东西，否则 Pi 会在 Stop 之后再发起一次模型请求。模型与思考强度只能在回合之间切换（`electron/workbench/thinking-selection.cjs`），窗口里选定的强度在切换模型后保留，由 Pi 按新模型能力截断。工作树租约（`electron/workspace/`）让终端、补丁、回退和回收互斥。权限模式（Manual、Accept Edits、Plan、Auto、Bypass）由 `electron/workbench/permissions.cjs` 与 `resources/pi-extensions/workbench-permissions.ts` 共同执行。

*Every write, request or session change is authorised by the actual Pi session ID, the normalised (realpath, case-insensitive) directory and the scope generation, re-checked after every await. Stale requests from an A→B→A switch, a restart or a Stop fail closed.*

## 3. 主进程模块 / Main-process modules

| 目录 / Directory | 职责 / Responsibility |
| --- | --- |
| `electron/workbench/` | 运行与停止（`runtime.cjs`）、会话目录与分叉（`sessions.cjs`）、正文搜索（`history-search.cjs`）、任务存储（`store.cjs`）、回合间的模型与思考强度（`thinking-selection.cjs`）、权限、原生 PowerShell 宿主、补丁宿主、评审与工作区生命周期 IPC |
| `electron/workspace/` | 文件服务、事务补丁与 MultiEdit、检查点与回退（提问、回合结束和回退后的第一次记录是整个项目的基线，每个目录只检查一次、未变文件凭 stat 指纹复用；编辑前只记录将要改动的路径和本基线以来改过的路径，存为引用基线摘要的覆盖层；30 天清理叠加在每会话与字节预算之上；检查点失败从不阻止编辑）、Git 工作树创建/预览检出/合并/回收、快照与归档 |
| `electron/orchestration/` | Mission 调度与存储、Pi/进程适配 |
| `electron/workflows/` | `/plan`、`/swarm`、`/run-workflow` 的编译、运行、恢复与 Mission 适配 |
| `electron/automations/` | 定时、Git 与文件监听、Webhook 触发，独立工作树运行，待审收件箱 |
| `electron/artifacts/` | 计划、架构、验收等交付物存储、批注与反馈派送 |
| `electron/browser/`, `electron/browser-verifier/`, `electron/browser-discovery/` | 内置浏览器预览与录制回放；独立浏览器验证角色；本地开发服务器发现（项目声明与本会话拥有的监听端口） |
| `electron/documents/` | PDF 与图片证据、页面签名、发送前校验 |
| `electron/indexing/` | TypeScript/JavaScript 增量索引与 `@` 引用 |
| `electron/ecosystem/` | Claude/Codex/Gemini 配置导入、MCP stdio/Streamable HTTP/SSE 网关与代理 |
| `electron/web-tools/` | 网页搜索与读取证据、凭据密封、诊断审批 |
| `electron/workbench-rules/` | 规则文件与生命周期钩子 |
| `electron/side-chat/`, `electron/terminal/`, `electron/sandbox/` | 侧聊、ConPTY 终端、Windows 隔离 |
| `electron/app/renderer-recovery.cjs`, `electron/app/single-instance.cjs`, `electron/session-notifications.cjs` | 界面进程崩溃或卡死 30 秒后重新加载到同一会话（先把只能由旧界面回答的审批按“未批准”结算；2 分钟内超过 3 次先询问）、每个配置目录只运行一个实例（再次启动把参数和文件夹转交给已运行实例）、后台窗口中会话完成/等待/失败的系统通知 |
| `electron/operator-tools/` | `AskUserQuestion` 结构化提问、`TodoWrite` 任务清单与 `/grill-me` 决策访谈 |
| `electron/code-review/` | 本地代码评审：捕获差异、评审工作者与 Mission 适配、发现项存储 |
| `electron/git-publish/` | 提交信息、提交、推送、GitHub 拉取请求与 CI 修复 |
| `electron/skill-library/` | 项目与导入技能目录（需显式启用）、团队技能包导入导出、独立的技能角色会话 |
| `electron/composer-assist/` | 输入舱建议（零额外模型请求）与对话引用回执 |
| `electron/project-env/`, `electron/project-set/`, `electron/environments/`, `electron/escalations/` | 多文件夹项目与引用片段、执行环境（本地、WSL、SSH、容器）、显式网络策略、工作树外文件审批 |
| `electron/prompts.cjs`, `electron/context-report.cjs`, `electron/custom-api.cjs` | 档位提示词、上下文报告、自定义 API 接入 |

Pi 扩展在 `resources/pi-extensions/`：`context-modes.ts`、`context-budget.ts`、`reasoning-context-core.ts`、`tool-evidence-context.ts` 实现 CODEX、BENCHMARK、ULTRA MAX、Quantum Collapse、Ghost Payload 与隐藏的 EXTREME EFFICIENCY；`workbench-tools.ts`、`workbench-permissions.ts`、`workbench-rules.ts`、`artifacts.ts`、`document-tools.ts`、`mcp-tools.ts`、`web-tools.ts`、`browser-verification.ts`、`mission-scope.ts`、`side-chat-scope.ts`、`operator-tools.ts`、`code-review-tools.ts`、`outside-files.ts`、`composer-suggestion.ts` 把工作台能力交给模型（`side-chat-host.mjs` 与 `skill-role-host.mjs` 是侧聊与技能角色的进程内宿主），所有工具调用回到主进程按上节规则授权。

## 4. 渲染进程 / Renderer

- `src/main.tsx` 挂载 `App` 并加载样式：`styles.css`（旧版主题）、`workbench.css`（工作台布局与基础色）、`workbenchTheme.css`（视觉系统）以及各面板样式。
- `src/App.tsx` 是外壳：窗口与会话状态、Pi 事件流、发送路径（斜杠命令、`/btw`、`/rewind`、`/fork`、工作流命令、附件与引用）、快捷键和命令中心。各领域界面在独立组件里：`WorkbenchNavigation`、`WorkbenchPanels`（检视器与 Mission Control）、`WorkbenchControls`（页头、分隔条、对话框、命令中心）、`WorkbenchSlashMenu`、`WorkbenchComposerSuggestion`、`WorkbenchMentions`、`WorkbenchToolActivity`、`WorkbenchDiff`、`WorkbenchFileEditor`、`WorkbenchRewind`、`WorkbenchCompactionMarker`、`SideChatPane` 等。长对话由 `src/transcript/` 的虚拟视窗渲染。
- 检视器是一个停靠区（`src/workbench-dock/`）：每个检视器面板（文件、变更、终端、浏览器、技能、发布、项目等）都是可以显示、拆分、移动、最大化、最小化、关闭后用 `Ctrl+Shift+T` 恢复的停靠窗格，布局按工作区持久化。
- 首屏之外的面板按需加载（`React.lazy`）：Markdown 渲染、长对话视窗、终端、自动化、工作流、生态、文档预览、索引、规则、归档、浏览器、浏览器验证、Operator、网页设置、交付物、Mission 计划、语法着色器，以及设置、对话框、命令中心、快捷键速查表、检视器停靠区（随外壳同时开始加载）和会话详情（`src/app/deferredUi.tsx`）。入口块连同它静态导入的块不得超过 500 kB：`tools/bundle-budget.mjs` 在写出产物后检查（Vite 在所有插件的 generateBundle 之后才补齐动态导入的预加载列表），超出时 `npm run build` 失败，`tests/entry-bundle-budget.test.mjs` 对真实产物验证。
- 流式渲染（`src/streaming/`）：正在生成的消息存放在外部存储里，文本、推理和工具参数增量原地追加，每个动画帧发布一次不可变快照（窗口隐藏时 120 ms 兜底）；只有实时消息行订阅快照，外壳只在“开始、出现推理、结束”时重渲染。主进程把 `tool_execution_update` 转给界面时按工具合并为每秒最多 10 次、只发最新输出、运行中的输出截到 64 KB，其他事件先冲刷以保持顺序（`electron/workbench/renderer-event-coalescer.cjs`）；主进程观察者仍看到每个事件。`tests/streaming-render-electron.cjs` 在 60/120 Hz 下验证。
- 输入舱（`src/composer/`）：空输入框按 `↑` 调出本工作区发送过的提示（`localStorage` 的 `beichen-prompt-history-v1:<目录>`，最新 200 条，输入法组合期间不响应）；排队消息可逐条移回输入框或移除（取回 Pi 队列后按原顺序和类别重新排队）；移除排队消息、附件或关闭检视器面板会显示 6 秒的“撤销”提示，焦点不在输入框时 `Ctrl+Z` 等同撤销。
- 会话详情（`src/sessionDetails/`）：状态与身份之外，显示提问、回复、按类别的工具调用与失败、活跃时长、上下文占用、Token 与费用（来自 Pi 的 `get_session_stats`），以及代理的编辑工具改过的文件。
- 渲染失败被限制在出错的检视器窗格或对话行内（`src/WorkbenchErrorBoundary.tsx`），窗口级兜底按已存主题显示；未发送的输入在界面进程重载后由 `src/draftRecovery.ts` 从窗口的 `sessionStorage` 恢复。侧边栏的会话状态（运行中、等待你、失败、已完成未读）与“需要处理”列表由 `src/useSessionAttention.ts` 根据任务列表计算，已读时间存在 `localStorage` 的 `beichen-session-seen-v1`。
- 布局状态在 `src/workbenchState.ts`：每个规范化工作区一份（导航与检视器宽度、停靠侧、密度 Comfortable/Compact、关闭的面板），写入 `localStorage` 的 `beichen-workbench-layout-v1:<目录>`；停靠区的窗格排列写入 `beichen-workbench-dock:<作用域>`（`src/workbench-dock/dockPersistence.ts`）。主题和语言分别存在 `beichen-theme-v1.1`、`beichen-locale-v1.1`。
- 文案都有中英两份：`workbenchCopy.ts`、`reviewCopy.ts`、`missionCopy.ts`、`sideChatCopy.ts`、`sessionControlsCopy.ts`、`slashCommands.ts`、`workbench-dock/dockCopy.ts` 等。主进程的运行控制错误由 `sessionControlsState.ts` 的 `describeRunError` 去掉 IPC 前缀后换成当前语言。主进程返回的中文限制原因由 `src/shellReasons.ts` 在英文界面里换成英文。

### 视觉系统 / Visual system

- 两套独立调校的调色板共享同一组语义 Token：暖曜石（`data-workbench-tone="charcoal"`）按亮度逐层抬升，羊皮纸（`parchment`）按深度逐层下沉。Token 定义在 `src/workbench.css` 开头与 `src/workbenchTheme.css`，包括表面四层、正文与次要文字、边框、单一低饱和陶土强调色、状态色（good/wait/fail/info）、选区、滚动条、遮罩、阴影、代码表面和七类语法色。
- 主题热切换经 `src/themeSwitch.ts` 的 `switchThemeAtomically`：切换的两帧内暂停颜色过渡，下一帧直接是完整的新调色板。布局属性（例如输入舱内边距）不随调色板变化。
- 字体：界面用 `Inter, "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI"`，代码用 `"JetBrains Mono", "Cascadia Code", Consolas`；计数、耗时、百分比和 Token 使用等宽数字。
- 动效：`cubic-bezier(.16, 1, .3, 1)`，160 ms；`prefers-reduced-motion` 时关闭。

### 键盘 / Keyboard

| 按键 / Keys | 作用 / Action |
| --- | --- |
| `Ctrl+K` | 命令中心：操作、工作树检出、会话导航；`Tab`/`Shift+Tab` 切换范围（全部、操作、会话、工作树），`>` 只看操作、`#` 只看会话；`↑↓`、`PageUp/PageDown`、`Ctrl+Home/End`、`Enter`、`Esc` |
| `Ctrl+/` | 键盘快捷键速查表，由 `src/keyboard/workbenchKeymap.ts` 的键位表生成（窗口快捷键、终端放行的组合键与命令中心提示都读同一张表） |
| `/` | 输入舱斜杠菜单，按会话、协作、规划与编排、工作区、扩展分组；`Enter` 执行，`Tab` 补全，`Esc` 关闭 |
| `@` | 引用文件、目录、符号、分支和会话 |
| `Esc Esc`（空输入框） | 打开回退时间轴 |
| `Esc`（运行中，焦点在输入舱） | 停止当前回合（菜单、建议与对话框先处理 `Esc`） |
| `Ctrl+Alt+A` · `Shift+Esc` | 打开下一个需要处理的会话 · 全部标为已读 |
| `[` · `]`（焦点不在输入框时） | 跳到上一个 · 下一个用户回合 |
| `Ctrl+N` · ``Ctrl+` `` · `Ctrl+;` | 新会话 · 聚焦终端 · 打开侧聊 |
| `Ctrl+Shift+M` | 权限模式选择（与 Claude Desktop 一致） |
| `Ctrl+Alt+M` · `Ctrl+Shift+T` · `Ctrl+Shift+L` | 最大化/还原面板 · 恢复最近关闭的面板 · 编码视图与 Mission Control 切换 |
| `F6` / `Shift+F6` | 在导航、对话和检视器之间移动焦点（终端内同样有效） |

对话框关闭后焦点和光标回到打开前的位置；输入法组合期间，`Enter` 只用于确认候选词。

## 5. 数据位置 / Where data lives

| 位置 / Location | 内容 / Contents |
| --- | --- |
| `%APPDATA%\北辰 Pi\beichen-settings.json`（Electron `userData`） | 窗口默认值、档位、模型、安全提示确认、通知开关 |
| `userData\workbench\*.sqlite` | 工作台状态、交付物、Mission、工作流、自动化、工作区索引、评审批注等 |
| `userData\workbench\workspace`, `rules`, `operator`, `web-evidence`, `mission-sessions` | 工作树登记与租约、规则、Operator、网页证据、Mission 会话 |
| `PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`） | Pi 的 `models.json`、`settings.json`、`auth.json` 与 `sessions/*.jsonl` |
| 渲染进程 `localStorage` | 每个工作区的布局、停靠排列与密度、主题、语言、会话已读时间、提示历史 |
| 渲染进程 `sessionStorage` | 当前窗口未发送的输入（仅用于界面进程重载后恢复） |

## 6. 验证分层 / Verification layers

| 层 / Layer | 命令 / Command | 说明 / Notes |
| --- | --- | --- |
| 类型 / Types | `npm run typecheck` | 渲染进程与 Pi 扩展两个 TypeScript 项目 |
| 单元与集成 / Unit and integration | `npm test`（`node --test tests/*.test.mjs`） | 真实 Pi RPC、Git、SQLite、Windows 隔离和回环夹具；无模型请求 |
| 构建 / Build | `npm run build` | Vite 生产构建到 `dist/`，桌面测试加载它 |
| 桌面 / Desktop | `node_modules/electron/dist/electron.exe tests/<name>-electron.cjs --require-RTX5080` | 生产主进程、隔离配置、临时 Pi 目录与 Git；报告写入 `%TEMP%\beichen-<area>-qa-*\report.json` |
| 包内 / Packaged | `node tests/workbench-<area>-packaged.mjs` | 在 `electron-builder --win dir` 的解包目录里运行固定 Node 与扩展 |

会话与对话控制的桌面测试：`tests/session-controls-electron.cjs`（两阶段，第二阶段加 `--reopen` 在同一目录重启），对着回环 OpenAI 兼容夹具 `tests/fixtures/scripted-openai.cjs` 跑真实 Pi RPC。视觉系统的桌面测试：`tests/workbench-visual-electron.cjs`（两套调色板的对比度、色相普查、语法色、字体和等宽数字、截图）、`tests/workbench-keyboard-electron.cjs`（焦点环、命令中心、斜杠菜单、输入法、密度、主题热切换逐帧、附件发送边界）、`tests/workbench-frame-timing-electron.cjs`（60/120 Hz 帧时长）。

## English summary

Beichen Pi is an Electron 44 shell around Pi 0.84.4 running in RPC mode, one Pi child per window. `electron/main.cjs` owns window records, IPC and the domain services under `electron/*`; the renderer reaches it only through `window.beichen` from `electron/preload.cjs`. Pi children always start with `--no-approve` so an opened folder cannot trust itself. Authority for every side effect comes from the actual Pi session ID, the normalised directory and a scope generation that is re-checked after each await, so stale or post-Stop requests fail closed; Stop fences first, aborts Pi, and only settles pending tool calls once Pi has applied the abort. Pi keeps its own JSONL sessions; Beichen stores settings in `beichen-settings.json` and workbench state in SQLite files under `userData\workbench`. The React renderer lazy-loads secondary panels and hosts every inspector panel as a pane of the persistent inspector dock (`src/workbench-dock/`); the entry chunk and its static imports must stay under 500 kB (`tools/bundle-budget.mjs`). Streaming deltas are applied once per animation frame from an external store (`src/streaming/`) and running tool output reaches the renderer at most ten times a second per tool. Edit checkpoints record only the paths an edit touches over a whole-project baseline taken at each prompt and turn end, with 30-day cleanup. One keymap (`src/keyboard/workbenchKeymap.ts`) drives the window shortcuts, the terminal pass-through, the command center hints and the Ctrl+/ cheat sheet. The visual system is a shared semantic token set tuned separately for Warm Obsidian and Parchment, with one low-saturation clay accent, atomic theme switching and keyboard-complete command surfaces. Tests run as TypeScript checks, `node --test` suites with real processes and loopback fixtures, Electron desktop tests on the production build, and packaged-directory checks.
