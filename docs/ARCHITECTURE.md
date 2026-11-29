# 北辰 Pi 架构 / Architecture

本文描述北辰 Pi 1.9.0 工作台的实际代码结构：进程如何划分、授权从哪里来、数据存在哪里、界面怎样组织，以及每一层用什么测试验证。路径都相对仓库根目录。插件见 [PLUGINS.md](PLUGINS.md)，界面控件见 [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)。构建和测试命令见 [README.md](../README.md)，交接状态见 [INTEGRATION_HANDOFF.md](INTEGRATION_HANDOFF.md)，上下文策略见 [LOCAL_CONTEXT.md](LOCAL_CONTEXT.md)，验收进度见 [PARITY_MATRIX.md](../PARITY_MATRIX.md)。

*This document maps the 北辰 Pi 1.9.0 workbench as it is built: process boundaries, where authority comes from, where data lives, how the UI is organized, and which tests verify each layer. An English summary closes the document.*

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
│           plugin registry (electron/plugins) · app settings + window chrome        │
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

权限模式在运行中的 Pi 里直接切换，不重启进程：主进程为每个工作台 Pi 进程写一个模式通道文件（`electron/workbench/permission-mode-channel.cjs`，由 `permission-modes.cjs` 管理），扩展在每次工具调用、每个回合边界和审批卡片打开期间重新读取；切换时已打开的审批卡片按新模式重新判定（允许则执行、Plan 则拒绝、仍需询问则保持），Plan 绑定到当前会话，读不到通道时按 Manual 处理。Plan 中模型用 `beichen_submit_plan` 提交计划：计划存为交付物并显示计划卡片，“批准并接受编辑/逐步审批”先切换模式再回答 Pi，同一回合继续实施；“继续规划”把反馈送回同一回合。Stop 请求后拒绝模式切换与计划决定。拒绝审批时可附说明，说明随拒绝原因交给模型。界面重载（含 Ctrl+R）与崩溃一样把旧页面的审批与计划卡片按未批准结算。权限选择器旁的“查看生效规则”由 `electron/workbench/effective-rules.cjs` 用实际执行的 `permissionFor` 计算。设置 → 安全 中的允许/询问/拒绝规则（`electron/workbench/permission-rules.cjs`，写法与 Claude Code 相同：`Read(glob)`、`Edit(glob)`、`PowerShell(命令或前缀*)`、`WebFetch(domain:主机)`、`WebSearch`、`MCP(工具)`）随模式通道下发，在所有模式下叠加：拒绝优先（Bypass 也拒绝），其次询问，允许规则只放行模式本会询问、且不涉及受保护路径的操作，Plan 仍只读。

工作树的 `.git` 指针文件决定宿主 Git 信任哪个 Git 目录。沙箱运行期间该文件不再继承工作树根目录的授权（原 DACL 先写入日志，运行后与崩溃恢复时原样还原），AppContainer 无法读写、替换或删除它；宿主对受管工作树的 Git 调用经 `electron/workspace/hardened-git.cjs` 以登记的 Git 目录作为 `--git-dir`、关闭 fsmonitor/hooks/untracked cache；指针与登记不符时工作树被冻结，不再运行宿主 Git 或沙箱命令。沙箱命令默认只继承核心环境变量（名称含 KEY、SECRET、TOKEN、PASSWORD 等的变量在任何设置下都不传入），用户在 设置 → 安全 同意后可以读取并执行已允许的工具链目录（`electron/sandbox/sandbox-environment.cjs`、`toolchain-access.cjs`）；新工作树按 `.worktreeinclude` 复制被忽略的文件（`electron/workspace/worktree-include.cjs`，不跟随链接、不覆盖）。

*Permission modes switch inside the running Pi through a per-process mode channel; open approval cards are re-decided, Plan is session-bound and fails closed to Manual, and `beichen_submit_plan` runs the Plan → approve → implement loop in one turn. The Worktree's `.git` pointer is unreadable to the sandbox for every run, host Git uses the registered Git directory explicitly, and a changed pointer freezes the Worktree.*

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
| `electron/plugins/` | 插件主机：清单校验与对比度检查（`manifest.cjs`）、三个来源的发现、启用与批准状态、树哈希、受限模式与传给 Pi 的参数（`registry.cjs`）、窗口间同步与按回合重启（`desktop.cjs`）、IPC（`ipc.cjs`）；详见 [PLUGINS.md](PLUGINS.md) |
| `electron/config/atomic-json.cjs` | 原子写入的 JSON 状态文件（临时文件加改名，保留 `.bak`），应用设置、插件状态与权限偏好共用 |
| `electron/prompts.cjs`, `electron/context-report.cjs`, `electron/custom-api.cjs` | 档位提示词、上下文报告、自定义 API 接入 |

Pi 扩展在 `resources/pi-extensions/`：`context-modes.ts`、`context-budget.ts`、`reasoning-context-core.ts`、`tool-evidence-context.ts` 实现 CODEX、BENCHMARK、ULTRA MAX、Quantum Collapse、Ghost Payload 与隐藏的 EXTREME EFFICIENCY；`workbench-tools.ts`、`workbench-permissions.ts`、`workbench-rules.ts`、`artifacts.ts`、`document-tools.ts`、`mcp-tools.ts`、`web-tools.ts`、`browser-verification.ts`、`mission-scope.ts`、`side-chat-scope.ts`、`operator-tools.ts`、`code-review-tools.ts`、`outside-files.ts`、`composer-suggestion.ts` 把工作台能力交给模型（`side-chat-host.mjs` 与 `skill-role-host.mjs` 是侧聊与技能角色的进程内宿主），所有工具调用回到主进程按上节规则授权。

## 4. 渲染进程 / Renderer

### 外壳与入口 / Shell and entry

- `src/main.tsx` 挂载 `App`，按顺序加载样式：`styles.css`、`workbench.css`、`workbenchTheme.css`（八个内置主题的调色板，`.theme-<id>` 下的 `--wb-*`）、各面板样式，然后是 `design/tokens.css`（刻度）、`design/shell.css`（标题栏、侧边栏、环境弹窗等外壳）和 `design/controls.css`（控件套件）。
- `src/App.tsx` 是外壳：窗口与会话状态、Pi 事件流、发送路径（斜杠命令、`/btw`、`/rewind`、`/fork`、工作流命令、附件与引用）、快捷键和命令中心。启动时先显示启动屏（正在启动、10 秒后提示变慢并给出重试、后端失败时显示“启动失败”），再显示外壳；后端中途停止时，输入框上方出现连接卡片（保留草稿，可重新启动）。
- 外壳由 `src/shell/`（标题栏、环境弹窗、查找条、菜单、外壳文案）、`WorkbenchNavigation`（侧边栏：视图切换、会话列表、设置与自定义入口）、`WorkbenchPanels`（检视器启动器与面板外壳）、`WorkbenchControls`（页头、分隔条、对话框）、`WorkbenchCommandCenter` 与 `src/keyboard/`（键位表、速查表）等组成。三个视图是编码、智能体（任务、工作流、自动化三个标签）和对话；设置与自定义是主区域页面，不带会话上下文。
- 检视器是一个停靠区（`src/workbench-dock/`）：每个检视器面板都是可以显示、拆分、移动、最大化、关闭后恢复的窗格，布局按工作区持久化。长对话由 `src/transcript/` 的虚拟视窗渲染；Ctrl+F 的 `src/shell/FindBar.tsx` 搜索全部行，不只是已挂载的。
- 流式渲染（`src/streaming/`）：正在生成的消息存放在外部存储里，增量原地追加，每个动画帧发布一次不可变快照；只有实时消息行订阅快照。主进程把 `tool_execution_update` 按工具合并为每秒最多 10 次、运行中输出截到 64 KB（`electron/workbench/renderer-event-coalescer.cjs`）。`tests/streaming-render-electron.cjs` 在 60/120 Hz 下验证。
- 输入舱（`src/composer/`）：提示历史（`localStorage` 的 `beichen-prompt-history-v1:<目录>`，最新 200 条）；排队消息可逐条移回或移除；移除排队消息、附件或关闭检视器面板会显示 6 秒的“撤销”提示。
- 渲染失败被限制在出错的检视器窗格或对话行内（`src/WorkbenchErrorBoundary.tsx`），窗口级兜底按已存主题显示；未发送的输入在界面进程重载后由 `src/draftRecovery.ts` 从 `sessionStorage` 恢复。
- 文案都有中英两份，各自按母语写作，不同时显示两种语言：`src/shell/shellCopy.ts`、`workbenchCopy.ts`、`missionCopy.ts`、`src/settings/catalog.ts`、`safetyCopy.ts` 等。安全声明只在 `src/safetyCopy.ts` 写一次，安全提示、首次启动、设置和权限菜单都读它。

### 懒加载块与入口预算 / Lazy chunks and the entry budget

首屏之外的界面按需加载（`React.lazy`，集中在 `src/app/deferredUi.tsx`，文案在 `src/app/deferredCopy.ts`）：设置、首次启动、自定义与插件、对话框、命令中心、快捷键速查表、会话详情、任务与工作流与自动化、各检视器面板、终端、Markdown 与语法着色器等；检视器停靠区随外壳同时开始加载。入口块连同它静态导入的块不得超过 **500,000 字节**：`tools/bundle-budget.mjs` 在 Vite 写出产物后检查，超出时 `npm run build` 失败，`tests/entry-bundle-budget.test.mjs` 对真实产物验证。新增首屏代码必须按 `deferredUi.tsx` 的方式延迟加载；第一屏需要的文案放在 `src/shell/shellCopy.ts` 之类的小模块里，大块文案随面板加载。

### 设置与偏好 / Settings and preferences

- **偏好存储**（`src/settings/preferences.ts`、`usePreferences.ts`）：一份带类型、带版本的记录，存在 `localStorage` 的 `beichen-preferences-v2`，同一配置目录的所有窗口通过 `storage` 事件互相同步。读取时逐项校验范围、枚举、颜色和按键，失败的值回落到默认。外壳通过 `appearanceAttributes()` 把字体、字号、行距、阅读宽度、强调色写成 `.app-shell` 上的 CSS 变量和 `data-density`、`data-motion`、`data-tool-detail`、`data-timestamps`。主题与语言另存一份旧键（`beichen-theme-v1.1`、`beichen-locale-v1.1`），供首帧使用。
- **设置中心**（`src/settings/`、`src/app/SettingsPanel.tsx`）：八个页面（通用、外观、布局、模型、权限与安全、键盘、插件与扩展、关于）在 `src/settings/pages/`。`catalog.ts` 是每个设置项文案的唯一来源，设置页的行、搜索框和命令中心的“设置”范围都从它读取，所以一个设置不会出现在页面上却搜不到。旧的标签名（`performance`、`context`、`safety`、`web`、`guide`、`shortcuts`）经 `SETTINGS_ALIASES` 落到新页面。
- **主进程应用设置**（`electron/main.cjs` 的 `readAppSettings`/`writeAppSettings`，文件 `beichen-settings.json`）：安全提示确认、首次设置完成、窗口位置与大小、窗口颜色等不属于“偏好”的内容；用 `atomic-json.cjs` 原子写入，读取失败时从备份恢复并在设置页告知。
- **窗口颜色持久化 / Window-colour persistence**：渲染进程在每次主题变化后经 `window:set-title-bar-overlay` 报告当前主题的画布色和标题栏符号色（`#rrggbb`，高度 32–64）。主进程立即设置窗口背景色，并把值存进应用设置的 `windowChrome`；下一个窗口用它作为 `backgroundColor` 和 `titleBarOverlay`，所以浅色主题不会先闪一下深色。没有保存值时回落到曜石（`#1c1c1b`）。窗口位置和大小由 `electron/app/window-state.cjs` 记录，显示器变化后回落到主显示器居中。

### 插件宿主 / Plugin host

主进程的 `electron/plugins/` 发现内置、用户、项目三处的插件，校验清单，管理启用与批准状态，并计算传给每个窗口 Pi 的 `--skill`、`--prompt-template`、`--extension` 参数；声明式变化即时广播给所有窗口，会改变 Pi 参数的变化在回合之间重启 Pi。渲染进程在 `src/plugins/`：`usePlugins` 读取快照，`pluginRuntime`（按需加载）把主题、命令和快捷键接进外壳，`PluginManager` 是“自定义 › 插件”页。可执行内容只有在批准记录的清单哈希与整个文件夹的树哈希都与磁盘一致时才运行，受限模式关闭全部可执行内容。规则与清单格式见 [PLUGINS.md](PLUGINS.md)。

### 控件套件 / Control kit

按钮、开关、快捷键键帽、标签页、分段控件、徽标、菜单行、设置行和选中标记只在 `src/design/controls.css` 里定义一次（`.wb-btn`、`.wb-icon-btn`、`.wb-switch`、`.wb-keycap`、`.wb-tabs`/`.wb-tab`、`.wb-segmented`、`.wb-badge`、`.wb-menu`、`.wb-row`、`.wb-selectable`）；表单件在 `src/design/fields.css`。组件是 `Switch`（`src/settings/controls/Switch.tsx`）、`Keycaps`、`KeyHints`、`MenuSelect`（`src/design/`）。其他样式表只能摆放控件，不能重画它；`tests/design-kit.test.mjs` 会在开关轨道或键帽规则出现在套件之外、或出现 400/600 之外的字重、背景模糊、非零字间距、小于 12 px 的字号时失败。每个类的用法见 [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)。

### 键盘 / Keyboard

`src/keyboard/keymapTable.ts` 的 `WORKBENCH_SHORTCUTS` 是唯一的键位表：窗口快捷键、终端放行的组合键、速查表（Ctrl+/）、命令中心提示和“设置 › 键盘”都读它；用户的改键存在偏好的 `keyboard.overrides`，`effectiveShortcuts()` 合成生效键位。Esc、Enter、F6、编辑键和 Alt+F4 受保护，不能被改键，也不能被插件占用。

| 按键 / Keys | 作用 / Action |
| --- | --- |
| `Ctrl+K` | 命令中心；`Tab`/`Shift+Tab` 切换范围（全部、会话、命令、文件、设置），`>` 只看命令、`#` 只看会话 |
| `Ctrl+F` | 在对话中查找（`Enter`/`Shift+Enter` 移动，`Esc` 关闭） |
| `Ctrl+/` · `Ctrl+,` | 快捷键速查表 · 设置 |
| `/` · `@` | 输入舱斜杠菜单 · 引用文件、符号、分支和会话 |
| `Esc Esc`（空输入框） | 打开回退时间轴 |
| `Esc`（运行中，焦点在输入舱） | 停止当前回合（菜单、建议与对话框先处理 `Esc`） |
| `Ctrl+N` · `Ctrl+Tab` · `Ctrl+1…9` · `F2` | 新会话 · 下一个会话 · 第 n 个会话 · 重命名会话 |
| `Ctrl+Alt+A` · `Shift+Esc` | 打开下一个需要处理的会话 · 全部标为已读 |
| `[` · `]`（焦点不在输入框时） | 上一个 · 下一个用户回合 |
| `Ctrl+Shift+M` · `Ctrl+Shift+I` | 权限模式菜单 · 模型和思考强度菜单 |
| `Ctrl+B` · `Ctrl+Alt+B` | 显示或隐藏侧边栏 · 检视器 |
| ``Ctrl+` `` · `Ctrl+;` · `Ctrl+Shift+D` · `Ctrl+Shift+B` | 终端 · 侧边问答 · 改动 · 浏览器 |
| `Ctrl+Alt+M` · `Ctrl+Shift+T` · `Ctrl+Shift+L` | 最大化/还原面板 · 恢复最近关闭的面板 · 编码与智能体切换 |
| `F6` / `Shift+F6` | 在侧边栏、对话和检视器之间移动焦点 |

对话框关闭后焦点回到打开前的位置；输入法组合期间，`Enter` 只用于确认候选词。

### 视觉系统 / Visual system

刻度（字体栈、字号、间距、控件高度、圆角、层级阴影、动效、焦点）在 `src/design/tokens.css`，调色板在 `src/workbenchTheme.css`（`.workbench-shell[data-workbench-tone="charcoal"|"parchment"]` 给出曜石与纸白，各插画主题在 `.theme-<id>` 下覆盖），两者合起来的规则见 [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)。八个内置主题共用同一组语义 token，主题热切换经 `src/themeSwitch.ts` 的 `switchThemeAtomically`（切换的两帧内暂停颜色过渡）。插件主题和自定义主题用同一组 token，并在加载时检查对比度。

## 5. 数据位置 / Where data lives

`userData` 是 Electron 的用户数据目录（`%APPDATA%\beichen-pi-desktop`）；桌面测试一律改用临时目录。

| 位置 / Location | 内容 / Contents |
| --- | --- |
| `userData\beichen-settings.json` | 安全提示确认、首次设置完成、窗口位置与大小、窗口颜色（`windowChrome`）、通知与默认权限等应用设置；原子写入，读取失败时从备份恢复 |
| `userData\workbench\*.sqlite` | 工作台状态、交付物、任务、工作流、自动化、工作区索引、评审批注等 |
| `userData\workbench\workspace`, `rules`, `operator`, `web-evidence`, `mission-sessions`, `permission-modes` | 工作树登记与租约、规则、问答与任务、网页证据、任务会话、权限模式通道 |
| `userData\plugins\` | 用户安装的插件和 `state.json`（启用、批准、设置、受限模式）；`userData\plugin-backups\` 是更新和卸载前的备份 |
| `userData\logs\` | 日志；“设置 › 关于 › 打开日志”打开它 |
| `PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`） | Pi 的 `models.json`、`settings.json`、`auth.json` 与 `sessions/*.jsonl` |
| 渲染进程 `localStorage` | 偏好（`beichen-preferences-v2`）、主题与语言的首帧副本、每个工作区的布局（`beichen-workbench-layout-v1:<目录>`）与停靠排列（`beichen-workbench-dock:<作用域>`）、会话已读时间、提示历史 |
| 渲染进程 `sessionStorage` | 当前窗口未发送的输入（仅用于界面进程重载后恢复） |

## 6. 验证分层 / Verification layers

| 层 / Layer | 命令 / Command | 说明 / Notes |
| --- | --- | --- |
| 类型 / Types | `npm run typecheck` | 渲染进程与 Pi 扩展两个 TypeScript 项目 |
| 单元与集成 / Unit and integration | `npm test`（`node --test tests/*.test.mjs`，约 165 个文件） | 真实 Pi RPC、Git、SQLite、Windows 隔离和回环夹具；无模型请求。包括 `design-kit`（控件套件检查）、`entry-bundle-budget`、`settings-copy`（中英文案对等）、`plugins-docs`（PLUGINS.md 的示例） |
| 构建 / Build | `npm run build` | Vite 生产构建到 `dist/`，桌面测试加载它 |
| 桌面 / Desktop | `npm run build` 后 `node tools/run-desktop-tests.cjs [--out 结果.json] [名称…]`（55 个 `tests/<名称>-electron.cjs`，顺序运行） | 生产主进程、隔离配置、临时 Pi 目录与 Git；报告写入 `%TEMP%\beichen-<area>-qa-*\report.json` |
| 包内 / Packaged | `node tests/workbench-<area>-packaged.mjs` | 在 `electron-builder --win dir` 的解包目录里运行固定 Node 与扩展 |

会话与对话控制的桌面测试：`tests/session-controls-electron.cjs`（两阶段，第二阶段加 `--reopen` 在同一目录重启），对着回环 OpenAI 兼容夹具 `tests/fixtures/scripted-openai.cjs` 跑真实 Pi RPC。视觉系统的桌面测试：`tests/workbench-visual-electron.cjs`（两套调色板的对比度、色相普查、语法色、字体和等宽数字、截图）、`tests/workbench-keyboard-electron.cjs`（焦点环、命令中心、斜杠菜单、输入法、密度、主题热切换逐帧、附件发送边界）、`tests/workbench-frame-timing-electron.cjs`（60/120 Hz 帧时长）。

### Mission、工作流与自动化 / Missions, Workflows and Automations

- **并行步骤 / Fan-out**：同一依赖分量里可以并行的步骤各用一个受管工作树（`electron/orchestration/step-checkout.cjs`）。步骤启动前，主机把前置步骤记录的结果作为未提交文件放进它的工作树（多个前置用真实历史三方合并，冲突时不启动并列出路径与来源步骤）；完成时把整个检出记为以种子为父的提交。Integrate 把这样的分量按其末端步骤合并后作为一个改动应用。链式步骤与显式共享检出不变。
- **规则与钩子 / Rules and hooks**：工作流草稿记录工作进程会携带的规则来源与已启用钩子（`electron/workflows/worker-policy.cjs`），在审阅中列出并计入 contentHash；每个工作进程的 `started` 事件记录其启动时的规则与钩子摘要，工作流面板据此标出“与审阅一致/不同”。计划小节的 `commands` 在采用计划时冻结为执行者的命令白名单。
- **浏览器 / Browser**：验证运行记录控制台错误与批准来源上的失败请求（不含 favicon 探测与被拦截的外部请求），任何一项都判定失败；主会话的 `browser_check` 工具（`electron/browser-verifier/check.cjs`）在隔离浏览器中检查本机页面并返回有界证据，Stop 会取消浏览器运行。
- **自动化 / Automations**：执行者在自己的工作树里使用 AppContainer PowerShell（网络阻止），只直接运行任务上审阅过的命令前缀，无人值守时其他命令一律拒绝；收件箱中已批准的报告可“合并到项目”，经与 Integrate 相同的 Git 集成在回退检查点之后整体应用，不触碰索引。
- **任务页**：运行中的任务行显示工作进程的实时输出尾部，并可给它发消息（Pi 在下一步投递）。`/generative_ui` 让 Agent 发布可交互的调试交付物，控件只接受声明的值，视图由主机计算，不执行任何生成的代码。

*Fan-out steps run in their own worktrees seeded from their prerequisites' joined results; reviewed rules/hooks and plan commands are part of what is approved; browser verification fails on page errors and the main Agent has a bounded `browser_check`; Automation Executors use the sandboxed shell and approved Inbox reports merge through Git; The Agents page shows live worker output and takes owner messages; `/generative_ui` publishes declarative interactive artifacts.*

## English summary

Beichen Pi is an Electron 44 shell around Pi 0.84.4 running in RPC mode, one Pi child per window. `electron/main.cjs` owns window records, IPC and the domain services under `electron/*`; the renderer reaches it only through `window.beichen` from `electron/preload.cjs`. Pi children always start with `--no-approve` so an opened folder cannot trust itself. Authority for every side effect comes from the actual Pi session ID, the normalised directory and a scope generation that is re-checked after each await, so stale or post-Stop requests fail closed; Stop fences first, aborts Pi, and only settles pending tool calls once Pi has applied the abort. Pi keeps its own JSONL sessions; Beichen stores settings in `beichen-settings.json` and workbench state in SQLite files under `userData\workbench`. The React renderer lazy-loads secondary panels and hosts every inspector panel as a pane of the persistent inspector dock (`src/workbench-dock/`); the entry chunk and its static imports must stay under 500 kB (`tools/bundle-budget.mjs`). Streaming deltas are applied once per animation frame from an external store (`src/streaming/`) and running tool output reaches the renderer at most ten times a second per tool. Edit checkpoints record only the paths an edit touches over a whole-project baseline taken at each prompt and turn end, with 30-day cleanup. One keymap (`src/keyboard/workbenchKeymap.ts`) drives the window shortcuts, the terminal pass-through, the command center hints and the Ctrl+/ cheat sheet. The visual system is one semantic token set (`src/design/tokens.css` for the scale, `src/workbenchTheme.css` for the eight built-in palettes) with one accent, atomic theme switching and a single control kit (`src/design/controls.css`) that `tests/design-kit.test.mjs` guards. Preferences are one validated record in `localStorage` (`beichen-preferences-v2`) shared by every window; the Settings center reads all its copy and search from `src/settings/catalog.ts`; app-level settings and the last window colors live in `beichen-settings.json`, so a new window opens in the right theme. The plugin host in `electron/plugins/` validates manifests, keeps enable and approval state, re-hashes executable plugins on every load and starts Pi with only approved contributions; Restricted mode turns all executable content off. Tests run as TypeScript checks, about 165 `node --test` files with real processes and loopback fixtures, 55 Electron desktop tests on the production build (including the visual QA screenshots), and packaged-directory checks.
