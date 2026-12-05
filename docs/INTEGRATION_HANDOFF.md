# 北辰 Pi 集成交接（历史快照 · 已被 v2.0.0 取代）

> [!NOTE]
> **历史归档说明（Superseded by v2.0.0 "Polaris Next"）**：本文件保留的是 **Round 9（v1.9.0 开发阶段）** 的内部交接快照，用于追溯早期集成分支的历史决策与已知项记录。文中列举的“未完成项”（如知识工作模式、按项目权限规则、压缩后计划重注入、插件画廊与脚手架、快捷对话、外部编辑器、文件冲突对比、自定义智能体与跨会话记忆等）以及术语漂移均已在 **北辰 Pi 2.0.0（Polaris Next）** 中落地与收口。
>
> 如需查看 **v2.0.0** 的最新架构、模块目录、快捷键、对标矩阵与验证规模（**216+ 单元测试套件 / 68+ 桌面验收套件**），请直接阅读：
> - [README.md](../README.md) · [CHANGELOG.md](../CHANGELOG.md)
> - [PARITY_MATRIX.md](../PARITY_MATRIX.md) · [ARCHITECTURE.md](ARCHITECTURE.md)
> - [北辰Pi使用说明.md](北辰Pi使用说明.md) · [USER_GUIDE_EN.md](USER_GUIDE_EN.md)

---

本文件记录早期集成分支 `claude/beichen-integration` 在第 9 轮时的历史状态：有哪些分支、怎样验证、已知的不稳定项和未完成项，以及哪些事需要所有者亲自授权。

## 1. 分支及其角色

所有分支都只存在于本机，**没有任何推送**，也没有创建过远端、账户或令牌。

| 分支 | 角色 |
| --- | --- |
| `claude/beichen-integration` | 交付分支。第 1 到第 6 轮的所有工作都已合并到它；从基线 `44a2900` 起的提交用 `git log 44a2900..claude/beichen-integration` 查看。工作树 `C:\Users\35439\AppData\Local\Temp\beichen-claude-integration`。 |
| `claude/wt-code-review`、`wt-dock-discovery`、`wt-git-publish`、`wt-missions`、`wt-polish`、`wt-project-env`、`wt-sessions`、`wt-skills-composer`、`wt-tools-perms` | 第 1 轮八个领域加一个打磨分支。它们的提交已经在基线 `44a2900` 里，相对基线没有新增提交。 |
| `claude/r2-missions`、`r2-safety`、`r2-ux`；`claude/r3-missions`、`r3-safety`、`r3-ux` | 第 2、3 轮的任务与审阅、安全、交互与性能分支。已合并，不再有新增提交。 |
| `claude/r4-shell`、`claude/r4-settings`、`claude/r4-plugins` | 第 4 到第 6 轮的三个界面分支：外壳与控件套件；设置中心与智能体页；插件、自定义与检视器面板。已合并（合并提交 `323aa5c`、`34e1880`、`6d836ed`，之后的修复在 `8ded195`）。各自的工作树在 `%TEMP%\beichen-claude-r4-*`。 |
| `codex/beichen-workbench`（`f85fe30`）及其他 `codex/*` | 原始工作台线与历史主题分支，保持原样，不要改。 |
| `main`、`origin/*` | 远端主线，没有被触碰。 |

原工作区 `C:\Users\35439\Documents\ChatGPT\pi优化` 的状态与开始时的快照逐字节一致，不要在那里编辑或切换分支。所有提交以 `Co-Authored-By` 行结尾，历史没有被改写。

## 2. 怎样验证

Windows、Node 24.19.0。在 Git Bash 里先执行 `export PATH="$HOME/.pi/agent/bin:$PATH"`，以使用固定版本的 rg 和 fd。所有验证都用临时配置、临时 Pi 目录、临时 Git 仓库和回环模型夹具，**不连接真实供应商**，也不写入真实配置 `%APPDATA%\beichen-pi-desktop`。

```powershell
npm ci
npm run check                 # 类型检查 + 全部单元测试 + vite build；合并前必须通过
node tools/bundle-budget.mjs  # 入口包预算：不超过 500,000 字节；超出时 npm run build 也会失败
npm run build
node tools/run-desktop-tests.cjs --out <结果.json>      # 全部 58 个桌面测试，顺序运行
node tools/run-desktop-tests.cjs plugins shell-panes     # 只运行指定名称
```

- `npm run check` 包含 `tests/design-kit.test.mjs`（控件套件检查）、`tests/entry-bundle-budget.test.mjs`、`tests/settings-copy.test.mjs`（中英文案和安全声明一致）、`tests/plugins-docs.test.mjs`（PLUGINS.md 的示例通过真实校验器）。
- 桌面测试把截图和 `report.json` 写到 `%TEMP%\beichen-<名称>-qa-*`，运行结束后文件夹保留。完整一轮约 14 分钟。运行时不要同时跑其他 Electron，计时和 GPU 测量会受影响。
- 打包：`npm run dist:dir` 依次运行 `prepare:runtime`、`prepare:sandbox`、`prepare:search-tools`、`npm run check` 和 `electron-builder --win dir`，输出到 `release\win-unpacked`。**用户可能正在运行 `release\win-unpacked` 里的程序，不要覆盖它**：另写一个输出目录，例如 `npx electron-builder --win dir --config.directories.output=release-r6`（先手动运行前面的 `prepare:*` 和 `npm run check`）。
- 包内检查：`node tests/packaged-launch-smoke.mjs`（独立 profile、Pi 目录和项目，回环模型完整回复，窗口关闭后无遗留进程），以及 `resources\runtime\node.exe tests/workbench-operator-packaged.mjs release/win-unpacked/resources` 等 `*-packaged.mjs`。
- 两个原生助手由 `npm run prepare:sandbox` 从 `native/` 与 `electron/escalations/` 的 C# 源码编译，每次编译的字节不同（编译器写入时间戳），所以校验值只与同一次构建的产物对照。更新这些源码后必须重新运行 `prepare:sandbox`：旧助手会被应用识别并拒绝。

最近一次记录的数字（第 9 轮 b 合并之后）：入口包 452,252 字节（预算 500,000 字节；新增首屏代码必须按 `src/app/deferredUi.tsx` 的方式延迟加载）；`npm run check` 通过，888 个单元测试中 885 通过、3 个按设计跳过、0 失败。完整桌面套件（58 项）在合并之后跑了两次：第一次 56 通过、2 项失败（`screens-coverage`，原因是测试，已修；`workbench-frame-timing`，已知的环境不稳定），第二次 57 通过、1 项失败（`environment-renderer`，见下）。`screens-coverage` 修复后单独连续通过 3 次，完整套件里再通过 1 次。

## 3. 已知的不稳定项

- **`no-model`（退出时崩溃，第 8 轮已加固，但没有消除）**：约百分之一到三的运行里，断言全部通过，但 Electron 在关闭时以 0x80000003 退出并打印 `PostQueuedCompletionStatus: (6) The handle is invalid.`（libuv 在事件循环已拆除后收到完成包）。第 8 轮做了两件对的事：Pi 引擎的停止现在要等到“close”（进程已退出且管道都已关闭，`electron/app/child-stop.cjs`，此前只等“exit”，结束 stdin 时 Windows 上可能还有排在线程池里的管道刷新），退出顺序也成了一条有单元测试的流程（`electron/app/shutdown.cjs`：先挡住新请求，再并行停止并有时限，再关闭存储，再让事件循环走一轮，最后只退出一次）。但崩溃没有因此消失：改动前 190 次运行里 2 次，改动后约 136 次里 2 次。抓到的一次现场（带退出诊断）显示：崩溃发生在 JS 的 `exit` 事件之后，此时应用已没有子进程、计时器、TCP 或文件请求，只剩 stdout 和 stderr 两个管道，也没有退出后才到达的 IPC 或新进程。所以剩下的竞态在 Electron 44 / libuv 的原生拆除阶段，应用层已无可再收的东西；需要 Electron 升级或所有者决定的变通（例如运行器对“`ok:true` 之后的 0x80000003”重跑一次）。单独重跑一次再判断。
- **`screens-coverage`（标签条，约八次运行里 1 次；第 9 轮另有一处测试问题已修）**：中文界面下某个宽度（1024、1280 或 1440 px）上，“工作树”标签在条的起点被切掉一半，断言失败；单独重跑 4 次、完整运行再一次都通过，没有抓到现场。怀疑原因：`tidyRail`（`src/workbench-dock/DockSurface.tsx`）只在当前标签、条宽或标签文字变化时才重新排布。第 9 轮 b 新增的“窗口加宽再变窄后菜单不再自己打开”步骤曾让“更多标签页”菜单的选择测试几乎每次失败：窗口刚变窄时检视器仍在缓动，菜单里的列表在点击前后还会变，而测试拿的是更早读到的列表。现在测试在同一步里读取并点击最后一项，再断言那一项被完整显示；应用本身没有改动。
- **`workbench-frame-timing`**：Electron 的离屏窗口在切换到 120 Hz 后偶尔不再产生合成帧（滚轮无反应而页面回调仍在运行），单独运行约八次里有一次；第 9 轮完整套件的第一次也出现过一次（“120 Hz wheel input scrolled the transcript 0 px”）。测试会检测并重新设置刷新率，但仍无法完全避免；这是测试环境问题，不是应用的帧开销。单独重跑一次再判断。
- **关闭窗口的第一条 WM_CLOSE 偶尔被忽略（第 9 轮，打包版冒烟测试）**：用 CDP 注入输入做“双击标题栏星标，再按 Ctrl+F 和 Esc”，几秒内用 `CloseMainWindow` 关闭时，约五次里有一次窗口保持打开且仍能响应，进程都在；再发一次关闭就立即退出，没有遗留进程。只有星标、只有查找，或都不做时都没有出现（各 12 到 20 次）。这不是关闭流程卡住（关闭流程每步最多 8 秒并会写日志，这里没有日志）。原因未查明，也没有用真实鼠标点窗口右上角的关闭按钮确认过。
- **`environment-renderer`（第 9 轮新见，约二十次运行里 2 次）**：等待“已验证的本地”一行时 12 秒内没有出现（`verified Local row missing`），一次发生在完整套件里，一次发生在紧接着的单独重跑里；之后安静环境下连续 14 次、加上诊断输出的 6 次都通过，没有抓到现场。本轮没有改动 `electron/` 下的任何文件，也没有改动这个测试或环境面板；原因未查明。另外，测试断言的文字是“Managed Git Worktree and scratch only”，而 `WorkbenchEnvironmentPanel.tsx` 里显示的是“Worktree and scratch folders only”，需要弄清这段文字实际来自哪里。
- **`artifact-feedback-rpc` 与 `windows-terminal`**（单元测试，第 8 轮已处理）：两者原来都用固定时钟（20 秒的轮询、9 秒的等待、750 毫秒的睡眠）去等子进程或 PowerShell；负载下就失败。现在等待以事件为准（终端输出事件、空闲队列自己的状态），唯一的期限是测试自己的超时；终端里一整段长命令改为写入脚本文件再用一行短命令运行（PSReadLine 逐字符重绘，长行在负载下要几分钟）。极端负载（二十个以上满载进程，或同时跑两套检查）下 `windows-terminal` 的第一个真实 ConPTY 用例仍曾出现整整 300 秒无进展的停滞（共两次，未能抓到停滞位置）；单独运行约 10 秒。
- **桌面测试之间的负载**：几个智能体同时跑桌面测试时，计时类测试可能失败；单独重跑一次再下结论。
- `code-review-app` 过去在负载下很不稳定（17 次运行只有 7 次通过），原因是测试而非应用（失败处理里基于 rAF 的截图在隐藏的离屏窗口里永不返回，等到运行器 12 分钟超时）。现在每一步都有超时，已稳定；日志里的 `code_review_source_changed` 是有意的“开始前源文件已变化”检查，不是错误。
- 桌面测试在支持时带 `--require-RTX5080` 运行；换到别的 GPU 的机器上，帧时长和 GPU 相关的断言需要重新确认设备。

## 4. 未完成和已知限制

需要真实供应商或外部账户授权（保持开放，矩阵里附有离线证据）：S01–S04、S23、T12、G13、G15–G17、O03、O14、W19。

需要其他平台或环境：E02（Linux）、E03（macOS）、E13（WSL 与容器）、E14（SSH）、T11（WSL2 持久终端）。

其余开放项：

- 沙箱每条命令都新建 AppContainer：空工作树约 0.9 秒，另加每个文件约 0.2 毫秒（目标 P95 < 300 ms 需要稳定的每工作树能力 SID、增量链接检查和常驻 Shell，属于重新设计）；工作树内的链接仍一律拒绝。
- 加固的 Git 入口尚未覆盖 automations、git-publish、checkout-delta、workflows/integration、indexing、branch-review 与 checkpoints 中的调用；被冻结的工作树还没有界面标记与修复操作。
- 权限规则只有用户级，尚无按项目的规则，也不能从 Claude 或 Codex 设置导入；`/plan` 尚未改为“以任务进入规划”，压缩后不会重新注入计划，规划模式下仍拒绝所有 PowerShell。
- 任务在应用重启后不会自动续跑；收件箱里还不能重新规划或升级决定；收件箱的“合并到项目”只有单元与集成测试，缺桌面测试。
- 没有“知识工作”布局模式（隐藏代码工具的界面）。
- 设置 › 关于里“作者”一行只显示“北辰”，没有链接：仓库里没有可用的网址，需要所有者提供。索引面板的“安装 ripgrep”提示也没有链接：预加载脚本没有外部打开接口，也没有所有者认可的网址。
- 标题栏的星标彩蛋（双击出流星和推广语）是所有者的内容，已按第 7 轮之前的样子放回；推广语现在跟随界面语言（中文：关注 B 站的北辰捡垃圾；英文：Follow 北辰捡垃圾 on Bilibili）。是否保留由所有者决定。
- 第 9 轮 b 之后仍未完全做完的项：标签条在右端仍可能露出半个标签（作为可滚动的提示）；标题栏星标的推广语现在挂在标题栏下方，不再盖住会话标题，但约 5 秒内仍会盖住侧边栏“新会话”行的上沿（它忽略指针）；设置里“触发来源”的对齐、任务对话框底部的渐隐、字体示例的换行只改了样式，没有人工看过截图；已记录过的快捷键如果是在 AZERTY、Dvorak 等布局上录制的，需要重新录制；强制颜色模式下设置搜索框的新截图和超宽窗口（2200 px 以上）下检视器变宽也没有人工看过。
- 没有插件市场或目录，也没有插件签名；只能从文件夹安装。
- 没有代码签名、自动更新和发布渠道：更新由用户从发布页手动下载（关于页如此说明）。
- 在 AltGr 布局上 Ctrl+Alt+M 不可用（可用命令中心或双击标签页）。
- 矩阵中其余开放项：T15、G01、O13、E17、W06、V05（终端配色）、V08（部分动效）、V09（物理 60 Hz 显示器采样）。
- 界面文案里有两处中文术语还不统一：检视器在标题栏里叫“检视器”，在设置里叫“检查器”；侧边问答在面板标题里叫“侧边问答”，在快捷键表里叫“侧聊”。

## 5. 需要所有者授权的事

以下事情没有做，因为它们需要所有者的授权或只有所有者才能提供：

- **推送**：`claude/beichen-integration` 和其他 `claude/*` 分支只在本机，没有任何推送；推送、创建远端或合并到 `main` 都等所有者决定。
- **代码签名**：需要证书。当前的构建没有签名，Windows 会显示 SmartScreen。
- **自动更新**：需要签名和更新服务器。
- **真实供应商**：用 OpenAI、Anthropic、Google 或其他服务的真实账户跑真实回合，包括订阅登录和模型相关的质量、延迟、显存测量。
- **真实 GitHub**：对真实远端的推送、拉取请求和 CI 修复。
- **账户、令牌和其他机器**：任何新账户、访问密钥，以及 macOS、Linux、WSL、容器、SSH 环境。

## 6. 约束（保持有效）

- 不部署本地模型；真实供应商、外部账户与远程推送需要用户单独授权。
- Pi 子进程始终以 `--no-approve` 启动（`tests/project-trust.test.mjs` 守护）。
- Stop 顺序：`onStopRequested` 立即冻结审批与回答，Pi 应用中止，`onStopAborted` 再结算会释放工具调用的项。
- 权限依据来自实际 Pi 会话 ID、规范化目录与代次。
- 不清理 `C:\Users\35439\.codex` 与 `C:\Users\35439\Desktop\.codex`；会话迁移、归档或删除需要明确授权并先做可读备份。
- Windows 上的递归移动或删除先解析绝对路径并确认位于自己创建的临时目录内。
- 不按映像名结束进程；只结束自己启动的 PID。
- 控件只来自控件套件；界面文案中英文各自按母语写，不同时显示两种语言。
