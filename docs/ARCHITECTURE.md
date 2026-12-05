# 北辰 Pi 2.0.0 架构 / Architecture ("Polaris Next")

本文描述 **北辰 Pi 2.0.0（Polaris Next）** 工作台的实际代码结构：进程边界、模块化主进程与渲染进程分层、授权模型、数据存储位置、快捷键表与测试验证体系。路径均相对仓库根目录。插件规范见 [PLUGINS.md](PLUGINS.md)，界面设计系统见 [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)，构建命令见 [README.md](../README.md)，本地上下文与 KV 缓存设计见 [LOCAL_CONTEXT.md](LOCAL_CONTEXT.md)，对标矩阵见 [PARITY_MATRIX.md](../PARITY_MATRIX.md)。

*This document maps the **Beichen Pi 2.0.0 ("Polaris Next")** workbench as built: process boundaries, modular `electron/ipc/*` & `src/app/hooks/*` architecture, authority model, Wave 2–4 domains, data storage, shortcut table, and verification layers. An English summary closes the document.*

## 1. 进程与协议边界 / Processes and protocol boundaries

```
┌──────────────────────── Electron main (electron/main.cjs) ────────────────────────┐
│ modular IPC layer (electron/ipc/*) · Wave 4 registry (electron/wave4-registry.cjs) │
│ settings · SQLite stores · 5-way Air-Gap gate · domain services                    │
│                                                                                    │
│  per window ──► PiBackend ──spawn──► Pi 0.84.4 CLI  --mode rpc  (JSONL stdin/out)  │
│                   │                    └─ --extension resources/pi-extensions/*.ts │
│                   └─ WorkbenchRuntime (prompt/steer/stop, generation fencing)      │
│                                                                                    │
│  helpers: Windows sandbox (output/native/beichen-windows-sandbox.exe)              │
│           ConPTY terminals · side-chat in-memory Pi · browser verifier role        │
│           MCP gateway/broker · automation runner · Git worktree services           │
│           plugin registry + scaffolder · Quick Chat overlay · beichen-canvas://    │
└──────────────▲─────────────────────────────────────────────────────────────────────┘
               │ contextBridge  window.beichen.*   (electron/preload.cjs)
┌──────────────┴──────────── Renderer (React 19, Vite) ──────────────────────────────┐
│ src/main.tsx → src/App.tsx shell + src/app/hooks/* → lazy panels & Wave 4 overlays │
└────────────────────────────────────────────────────────────────────────────────────┘
```

- **主进程 / Main process**：`electron/main.cjs` 协调窗口生命周期并委托给模块化 IPC 层 `electron/ipc/*` 与 `electron/wave4-registry.cjs`。`PiBackend` 始终以 `--mode rpc --no-approve` 启动 Pi 子进程（`tests/project-trust.test.mjs` 守护），确保打开的项目无法自举执行任意命令或包管理器；打包版使用内置固定 `resources/runtime/node.exe`。
- **GenUI 隔离协议 / Isolated canvas scheme (`beichen-canvas://`)**：Agent 发布的交互式 HTML/SVG/MCP 画布通过自定义协议 `beichen-canvas://` 隔离加载，与宿主渲染源完全分离（`tests/sandboxed-canvas-security.test.mjs`）。
- **Pi 子进程与扩展 / Pi child & extensions**：每个窗口一个独立 Pi RPC 进程，会话由 Pi 持久化在 `PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`），北辰只读/分叉，不篡改原始会话记录。
- **辅助进程 / Helpers**：PowerShell 命令在 Windows 沙箱与 Job Object 中运行（`electron/sandbox/`、`native/windows-sandbox/`）；集成终端走 ConPTY（`electron/terminal/`）；侧边问答使用独立内存 Pi 会话；浏览器验证使用隔离验证角色；全局快捷对话使用独立轻量浮窗（`electron/ambient/quick-chat.cjs`）。
- **渲染进程 / Renderer**：仅通过 `electron/preload.cjs` 暴露的 `window.beichen.*` 与主进程通信，类型定义位于 `src/global.d.ts`。

## 2. 授权模型与五重离线盾 / Authority model & 5-way Air-Gap gate

所有写盘、发送请求或变更会话的操作均由三项凭证共同授权，并在每次 `await` 后重新校验：

1. **实际 Pi 会话 ID**：取自 Pi `get_state`，不信任渲染进程自报值。
2. **规范化目录**：`electron/workspace/workspace-paths.cjs` 按 Windows `realpath` 且大小写不敏感比对。
3. **作用域代次（Scope generation）**：会话切换、目录切换、后端重启均递增代次，`electron/workbench-control-authority.cjs` 拦截过期请求并默认拒绝。

补充安全不变量：

- **Stop 顺序**：`onStopRequested` 先冻结审批与回答栅栏，再向 Pi 发送中止；仅当 Pi 确认中止后 `onStopAborted` 才结算挂起工具调用。
- **实时权限通道与按项目规则**：`electron/workbench/permission-mode-channel.cjs` 支持回合中切换权限模式；`electron/workbench/permission-rules.cjs` 与 `electron/workbench/project-permission-rules.cjs` 共同实施用户级 + 按项目 Allow/Ask/Deny 规则（Deny 永远优先，Bypass 不可覆盖且永不落盘）。Plan 模式审批通过后自动持久化并在上下文压缩后重新注入（`plan-mode-deep.test.mjs`）。
- **工作树 `.git` 指针保护**：沙箱命令执行期间剥离 `.git` 指针继承权限并在结束后还原；宿主 Git 调用走 `electron/workspace/hardened-git.cjs` 显式传入 `--git-dir` 并关闭 hooks/fsmonitor。
- **五重防漏纯本地离线盾（`electron/local-compute/privacy-gate.cjs`）**：在 `air-gapped` 模式下同步锁死非回环模型请求/云端回退、Web 工具、命令沙箱网络、远程 HTTP/SSE MCP 服务器以及云端预设/非回环自定义 API 保存。

## 3. 主进程模块 / Main-process modules

### 模块化 IPC 层与 Wave 4 注册中心

| 路径 / Path | 职责 / Responsibility |
| --- | --- |
| `electron/ipc/` | 从主进程解耦的 IPC 子模块：`auth-and-models.cjs`、`domain-wiring.cjs`、`pi-backend.cjs`、`settings-store.cjs`、`smoke-harnesses.cjs`、`window-ipc.cjs`、`workbench-ipc.cjs` |
| `electron/wave4-registry.cjs` | 集中装配并注册 Wave 4 全部服务与 IPC（本地算力、上下文透视、分支 DAG、竞技场、执行回执、自蒸馏技能） |

### Wave 2–4 新增核心领域模块

| 目录 / Directory | 职责 / Responsibility |
| --- | --- |
| `electron/local-compute/` | 五引擎回环推理雷达（`radar.cjs`）、五重防漏离线隐私盾（`privacy-gate.cjs`）、零空载只读 GPU 遥测（`gpu-telemetry.cjs`）、混合级联策略（`cascade.cjs`）、本地兼容默认项（`local-compat.cjs`）与桌面桥接（`desktop.cjs`） |
| `electron/context-xray/` | 三区不可变 KV 缓存前缀分析（`inspector.cjs`）、一阶段零模型可逆观察掩码与指令（`directives.cjs`）、桌面 IPC（`desktop.cjs`） |
| `electron/branch-dag/` | 对话分支与代码检查点统一时间旅行 DAG 构建与穿梭（`tree.cjs`、`desktop.cjs`） |
| `electron/arena/` | 只读隔离快照双模型并发流式竞技场执行器（`runner.cjs`、`desktop.cjs`） |
| `electron/receipts/` | 篡改可检测的哈希链执行回执存储与规范守护（`store.cjs`、`spec-guard.cjs`、`desktop.cjs`） |
| `electron/skill-distiller/` | 离线确定性会话提炼引擎（`distill.cjs`、`desktop.cjs`），剔除重试、提取避坑并生成校验通过的 `SKILL.md` |
| `electron/memory/` | 跨会话记忆图谱：`node:sqlite` FTS5 存储（`store.cjs`）、提取器（`extractor.cjs`）、离线 Hybrid RRF 检索（`hybrid-rrf.cjs`）、注入器（`injector.cjs`）与桌面桥接（`desktop.cjs`） |
| `electron/agents/` | 智能体工作室：自定义智能体 Schema（`schema.cjs`）、持久化存储（`store.cjs`）与桌面 IPC（`desktop.cjs`） |
| `electron/ambient/` | 桌面环境感知：全局快捷对话（`quick-chat.cjs`）、外部编辑器探测与跳转（`external-editors.cjs`）、`beichen://` 深度链接（`deep-links.cjs`）与桌面桥接（`desktop.cjs`） |

### 基础工作台与安全模块

| 目录 / Directory | 职责 / Responsibility |
| --- | --- |
| `electron/workbench/` | 运行控制（`runtime.cjs`）、会话与搜索（`sessions.cjs`、`history-search.cjs`）、权限与按项目规则（`permissions.cjs`、`permission-rules.cjs`、`project-permission-rules.cjs`）、智能模型路由（`model-router*.cjs`）、四阶段零 LLM 工具参数修复（`tool-arg-repair.cjs`）、PowerShell 与补丁宿主 |
| `electron/workspace/` | 文件服务、五阶段 Windows CRLF/模糊补丁与 MultiEdit（含 `hashline.cjs`）、增量基线检查点与回退、Git 工作树与 `hardened-git.cjs` |
| `electron/orchestration/`, `electron/workflows/`, `electron/automations/` | Mission 并行调度与实时 SVG DAG 遥测、`/plan`/`/swarm`/`/run-workflow` 工作流、定时/Git/文件自动化与待审收件箱 |
| `electron/artifacts/`, `electron/browser/`, `electron/browser-verifier/`, `electron/browser-discovery/` | `beichen-canvas://` GenUI 沙箱画布与交付物批注、内置浏览器预览、验证回放与本地开发服务器发现 |
| `electron/documents/`, `electron/indexing/` | 通用附件与 PDF/图片证据；多语言增量符号索引与 `@` 引用 |
| `electron/ecosystem/`, `electron/web-tools/`, `electron/workbench-rules/` | Claude/Codex/Gemini 配置导入、MCP stdio/HTTP/SSE 网关、网页证据工具、规则与生命周期钩子 |
| `electron/plugins/` | 插件主机、全目录 SHA-256 树哈希校验、受限模式，以及内置插件画廊与脚手架（`scaffold.cjs`、`scaffold-ipc.cjs`）；详见 [PLUGINS.md](PLUGINS.md) |
| `electron/side-chat/`, `electron/terminal/`, `electron/sandbox/`, `electron/operator-tools/`, `electron/code-review/`, `electron/git-publish/`, `electron/skill-library/`, `electron/composer-assist/`, `electron/project-env/`, `electron/project-set/`, `electron/environments/`, `electron/escalations/`, `electron/app/`, `electron/config/` | 侧边问答、ConPTY 终端、Windows 沙箱、结构化提问与任务、本地代码审查、Git 发布、技能库、输入建议、多文件夹环境、工作区外文件审批、崩溃自恢复、单实例与原子 JSON 配置 |

### Pi 扩展层（`resources/pi-extensions/`）

包含上下文与 KV 缓存扩展（`context-modes.ts`、`context-budget.ts`、`reasoning-context-core.ts`、`tool-evidence-context.ts`、`kv-prefix-probe.ts`、`context-directives-hook.ts`）、本地模型可靠性护盾（`think-normalizer.ts`、`local-reliability-guard.ts`、`local-tool-arg-normalizer.ts`）、跨会话记忆与任务委派（`memory-tools.ts`、`delegate-tasks.ts`），以及全部工作台受控工具扩展（`workbench-tools.ts`、`workbench-permissions.ts`、`workbench-rules.ts`、`artifacts.ts`、`document-tools.ts`、`mcp-tools.ts`、`web-tools.ts`、`browser-check.ts`、`browser-verification.ts`、`operator-tools.ts`、`code-review-tools.ts`、`outside-files.ts`、`composer-suggestion.ts` 等）。

## 4. 渲染进程 / Renderer

### 模块化外壳与 Hooks（`src/App.tsx` + `src/app/hooks/*`）

- `src/App.tsx` 保持精简壳层（预算 `< 1,200` 行），核心状态与动作拆分为 `src/app/hooks/` 下的独立 Hook 与延迟挂载宿主：
  - 状态与生命周期：`useSessionLifecycle.ts`、`sessionLifecycleActions.ts`、`usePiEventStream.ts`、`useModelAccess.ts`、`modelAccessActions.ts`、`useNavigationState.ts`、`useWorkbenchActions.ts`、`useShellChrome.tsx`、`useSideChatState.ts`
  - 输入与提交：`WorkbenchComposer.tsx`、`useComposerSubmit.ts`、`composerSubmitAction.ts`、`useComposerHelpers.ts`、`steeringHelpers.ts`、`ModelReasoningControl.tsx`、`ModelReasoningPopover.tsx`
  - 延迟宿主：`DeferredCommandCenterHost.tsx`、`DeferredFindBarHost.tsx`、`DeferredInspectorHost.tsx`、`DeferredModalsHost.tsx`、`DeferredSecondaryViews.tsx`、`DeferredTranscriptHost.tsx`、`DeferredWave4Overlays.tsx`
- Wave 2–4 渲染功能目录：`src/computeHud/`、`src/contextXray/`、`src/branchDag/`、`src/arena/`、`src/receipts/`、`src/agents/`、`src/memory/`、`src/ambient/`、`src/skills/`、`src/reliability/`、`src/welcome/`。
- 虚拟滚动与流式零抖动渲染：`src/transcript/` 与 `src/streaming/` 按动画帧发布快照（CLS = 0）；主进程以每工具 10 Hz 合并输出（`renderer-event-coalescer.cjs`）。
- 入口包体积预算：首屏之外的二级页面、面板与 Wave 4 浮窗均通过 `React.lazy` 延迟加载，由 `tools/bundle-budget.mjs` 与 `tests/arch-budgets.test.mjs` 强制守卫。

### 设置、主题与控件套件

- 偏好存在 `localStorage`（`beichen-preferences-v2`）并在多窗口同步；八大设置页由 `src/settings/catalog.ts` 统一驱动渲染与搜索；四大布局预设（专注、标准、专业、**知识工作**）定义于 `src/settings/layoutPresets.ts`。
- 控件套件集中于 `src/design/controls.css` 与 `src/design/fields.css`，`tests/design-kit.test.mjs` 强制零例外守护；八款内置主题与自定义主题共享 `src/design/tokens.css` 与 `src/workbenchTheme.css` 语义变量。

### 快捷键表 / Keyboard (`src/keyboard/keymapTable.ts`)

`WORKBENCH_SHORTCUTS` 是窗口快捷键、终端透传、速查表（`Ctrl+/`）、命令中心提示和“设置 › 键盘”的唯一真相来源。受保护按键（`Esc`、`Enter`、`F6`、基础编辑键、`Alt+F4`）不可被重绑或被插件抢占。

| 按键 / Keys | 作用 / Action |
| --- | --- |
| `Ctrl+K` | 六前缀命令中心（`Tab` 切范围，`>` 命令、`#` 会话，以及 `> arena` `> xray` `> airgap` `> radar` `> distill` `> branch`） |
| `Ctrl+Alt+G` | 本地算力与 GPU 显存仪表（Compute HUD，已避开插件快捷键冲突区） |
| `Ctrl+Shift+X` | 可视化上下文透视（Context X-Ray）与 KV 缓存边界 |
| `Ctrl+Shift+A` | 只读双模型竞技场（Multi-Model Arena） |
| `Ctrl+Alt+Space` | 全局桌面快捷对话窗口（Global Quick Chat，可在设置中调整） |
| `Ctrl+F` | 对话全量查找（`Enter` / `Shift+Enter` 跳转，`Esc` 关闭） |
| `Ctrl+/` · `Ctrl+,` | 快捷键速查表 · 设置中心 |
| `/` · `@` | 输入舱斜杠命令（含 `/plan`、`/plan <goal>`、`/arena`） · 多语言代码/文件/分支/会话引用 |
| `Esc Esc`（空输入框）· `Esc`（运行中） | 打开回退与分支时间轴 · 停止当前回合 |
| `Ctrl+N` · `Ctrl+Tab` · `Ctrl+1…9` · `F2` | 新会话 · 切换会话 · 第 n 个会话 · 重命名 |
| `Ctrl+Alt+A` · `Shift+Esc` | 下一个待处理会话 · 全部标为已读 |
| `[` · `]`（焦点不在输入框） | 上一个 · 下一个用户回合 |
| `Ctrl+Shift+M` · `Ctrl+Shift+I` | 权限模式菜单 · 模型与思考强度菜单 |
| `Ctrl+B` · `Ctrl+Alt+B` | 显示/隐藏侧边栏 · 检视器 |
| ``Ctrl+` `` · `Ctrl+;` · `Ctrl+Shift+D` · `Ctrl+Shift+B` | 终端 · 侧边问答 · 改动 · 浏览器 |
| `Ctrl+Alt+M` · `Ctrl+Shift+T` · `Ctrl+Shift+L` | 最大化/还原面板 · 恢复最近关闭面板 · 编码与智能体视图切换 |
| `F6` / `Shift+F6` | 在侧边栏、对话与检视器间循环焦点 |

## 5. 数据位置 / Where data lives

`userData` 默认为 `%APPDATA%\beichen-pi-desktop`；所有桌面测试均隔离在临时目录中。

| 位置 / Location | 内容 / Contents |
| --- | --- |
| `userData\beichen-settings.json` | 安全确认、首次向导、窗口位置/配色（`windowChrome`）、隐私模式与默认权限（原子写入 + `.bak` 恢复） |
| `userData\workbench\*.sqlite` | 工作台状态、跨会话记忆图谱（FTS5 + Hybrid RRF）、交付物、哈希链执行回执、任务/工作流/自动化、多语言索引与评审批注 |
| `userData\workbench\workspace`, `rules`, `agents`, `operator`, `web-evidence`, `mission-sessions`, `permission-modes` | 工作树登记与租约、规则、Agent Studio 自定义智能体、问答任务、网页证据、权限模式通道 |
| `userData\plugins\` & `plugin-backups\` | 用户插件、`state.json`（启用/树哈希批准/设置/受限模式）与卸载备份 |
| `userData\logs\` | 应用日志（“设置 › 关于 › 打开日志”） |
| `PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`） | Pi 的 `models.json`、`settings.json`、`auth.json` 与 `sessions/*.jsonl` |
| 渲染进程 `localStorage` / `sessionStorage` | 跨窗口偏好（`beichen-preferences-v2`）、布局/停靠态、提示历史与重载草稿恢复 |

## 6. 验证分层 / Verification layers

| 层 / Layer | 命令 / Command | 规模与说明 / Scale & Notes |
| --- | --- | --- |
| 类型检查 / Types | `npm run typecheck` | 渲染进程与 Pi 扩展两套 TypeScript 项目 |
| 单元与集成 / Unit & integration | `npm test`（`node --test tests/*.test.mjs`） | **216+ 个测试套件**，覆盖真实 Pi RPC、Git、SQLite、Windows 沙箱、Wave 2–4 全领域、控件套件（`design-kit`）、体积预算（`arch-budgets`）、键位零冲突（`workbench-keymap`）与插件文档校验（`plugins-docs`） |
| 生产构建 / Build | `npm run build` | Vite 生产构建到 `dist/` 并执行入口包预算检查 |
| 桌面验收 / Desktop E2E | `npm run build` 后 `node tools/run-desktop-tests.cjs` | **68+ 个 Electron 桌面测试套件（`tests/*-electron.cjs`）**，运行于生产主进程 + 隔离配置 + 回环夹具，覆盖流式 CLS=0、60/120 Hz 帧率、视觉对比度与全链路交互 |
| 打包检查 / Packaged | `node tests/packaged-launch-smoke.mjs` 及 `*-packaged.mjs` | 验证解包目录中的固定 Node 运行时、沙箱助手与 `asarUnpack` 扩展完整性 |

## English summary

Beichen Pi 2.0.0 ("Polaris Next") is an Electron 44 desktop workbench wrapping Pi 0.84.4 in RPC mode (`--mode rpc --no-approve`), one child per window. The main process (`electron/main.cjs`) delegates IPC wiring to `electron/ipc/*` and registers Wave 4 services through `electron/wave4-registry.cjs`, spanning local compute (`electron/local-compute/` — 5-engine loopback radar, zero-idle `nvidia-smi` HUD, 5-way fail-closed Air-Gapped privacy gate), 3-Zone KV-Cache Prefix Compiler & Context X-Ray (`electron/context-xray/`), unified Branch DAG (`electron/branch-dag/`), read-only Multi-Model Arena (`electron/arena/`), Hash-Chained Execution Receipts (`electron/receipts/`), offline Self-Distilling Skills (`electron/skill-distiller/`), local SQLite FTS5 + Hybrid RRF Memory Graph (`electron/memory/`), Agent Studio (`electron/agents/`), and Ambient Desktop (`electron/ambient/` — Quick Chat, external editors, deep links). GenUI interactive artifacts run under the isolated `beichen-canvas://` scheme. On the renderer side, `src/App.tsx` stays thin via modular hooks (`src/app/hooks/*`), lazy-loaded secondary views and Wave 4 overlays, a unified control kit (`src/design/controls.css`), and a single shortcut source (`src/keyboard/keymapTable.ts`, including `Ctrl+Alt+G`, `Ctrl+Shift+X`, `Ctrl+Shift+A`, and `Ctrl+Alt+Space`). Verification spans TypeScript checks, 216+ `node --test` unit/integration suites, production bundle budget gates, 68+ Electron desktop E2E suites, and packaged-app smoke checks.
