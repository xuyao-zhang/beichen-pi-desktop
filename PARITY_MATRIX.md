# 北辰工作台验收矩阵

基线为 `a7fedc6`。北辰 Pi 1.9.0 使用 Electron 44、React 19、Vite 和 Pi 0.84.4 RPC。主进程按窗口管理 Pi 子进程，preload 提供 IPC，`src/App.tsx` 承担现有聊天与设置界面。Pi JSONL 与应用设置分别持久化会话和偏好。基线的上下文工具回读、预算、模型接入和构建产物可用于回归对照。

本机只读审计确认 Claude Desktop 6.28899.6.0、Codex 26.1120.6357.0、Antigravity 2.35.2 已安装。Codex CLI 可从 PATH 发现。Claude 用户配置包含权限和环境字段，Codex TOML 包含 MCP、项目、沙箱和审批字段，Gemini 配置中存在 `mcpServers`。本地审计记录配置键与类型，兼容验证使用单独的合成数据和产品实际解析路径。

Claude 对标会话与编码交互。Antigravity 对标任务编排、产物与浏览器验收。Codex 对标权限、隔离工作树与自动化。北辰保留这些可验证的交互能力，自行设计组件、布局、颜色和视觉资产。各产品的公开机制以官方文档为准。 [Claude 桌面](https://code.claude.com/docs/en/desktop)、[Claude 检查点](https://code.claude.com/docs/en/checkpointing)、[Claude 交互命令](https://code.claude.com/docs/en/interactive-mode)、[Antigravity 工作流](https://antigravity.google/docs/dynamic-workflows)、[Antigravity 产物审查](https://antigravity.google/docs/artifact-review)、[Antigravity 浏览器录制](https://antigravity.google/docs/ide/browser-recordings)、[Codex 工作树](https://learn.chatgpt.com/docs/environments/git-worktrees)、[Codex 权限](https://learn.chatgpt.com/docs/permission-modes)、[Codex 定时任务](https://learn.chatgpt.com/docs/automations)。

每项初始开放。核销时在该项附上提交、环境、命令或交互记录、产物路径及观察结果。**I** 为真实进程、数据库、文件系统、Git 或协议的集成证据。**U** 为桌面入口到对应服务的实际操作。**H** 为宿主 OS 隔离及设备遥测。**P** 为有权限的真实供应商、远程服务或模型任务证据。**V** 为截图、Chromium trace 或计时数据。离线夹具可以证明本机链路和协议契约，供应商质量、账户流程和外部交付按相应证据核销。

## S 会话、模型与纠偏

- [ ] **S01 · Claude · I/P** Anthropic Messages 的原生入口发送正确格式，流式回复和工具结果闭环。
- [ ] **S02 · Codex · I/P** OpenAI GPT/Codex 模型经配置的官方协议运行，模型选择和用量反映实际供应商。
- [ ] **S03 · Antigravity · I/P** Google Gemini 接入经原生协议运行并处理工具状态。
- [ ] **S04 · 北辰 · I/P** OpenAI 兼容及本地端点按配置接入，认证可选且保留现有 Pi 模式。
- [ ] **S05 · Claude · I/U** 相邻对话轮次可切换思考等级，实际请求预算随所选模型能力变化。
- [ ] **S06 · Claude · I/U** 流式渲染可见的供应商推理并提供折叠控制，展开或收起后仍能继续流式更新。
- [ ] **S07 · Claude · I/U/V** Stop 停止接收当前流并准确展示中止，记录按钮响应与实际流停止的毫秒延迟。
- [x] **S08 · Claude · I/H** Stop 终止受控命令的整个进程树，用宿主 PID 检查证明子进程退出。Windows 26200 下的真实 Pi RPC 用例启动带子 PID 的命令，调用工作台 Stop 后检查取消结果、宿主 `ESRCH` 与 Pi 空闲状态。 [测试](tests/workbench-runtime.test.mjs)。
- [ ] **S09 · Claude · I/U** 运行中回车提交纠偏消息，当前原子操作执行完毕后，下一步按新消息转向，原结果保持完整。
- [ ] **S10 · Claude · I/U** 在任意历史消息的右键或悬停菜单选择 Fork from here，生成新的会话 ID 和准确父节点。
- [ ] **S11 · Claude · I/U** `/fork` 和 `/branch` 进入相同的分叉服务，能从目标消息恢复上下文。
- [x] **S12 · Claude · I** CLI `--fork-session` 创建可在桌面重新打开的分叉会话。隔离 Electron 由 `--fork-session` 和 `--fork-entry` 启动，原生 Pi 加载新的会话 ID，目录、父会话和选中节点经目录索引回读。
- [x] **S13 · Claude · I** 分叉保留节点前的文本、可见推理、工具参数与状态，修改分叉后父会话仍逐字节一致。真实 Pi 会话在工具批次内部和已保存消息处分叉并回读，Windows 独立桌面验证校对了分叉原文、思考签名、父会话 SHA-256 和重启后的父子关系。 [测试](tests/workbench-runtime.test.mjs)。
- [ ] **S14 · Claude · I/U** 会话树显示父子层级与当前分支，重启后仍可定位。
- [x] **S15 · Claude · I/U** 会话重命名、颜色标签和置顶可实际保存，并反映在树上。隔离 Electron 在 `2a4b174` 的 RTX 5080 ANGLE/D3D11 下对真实 Pi 分叉会话完成重命名、olive 颜色和置顶，分叉图标的计算颜色与标签色一致（rgb(167, 179, 140)）且区别于置顶图标。重启后从会话目录回读相同标题、颜色、置顶及父会话，父子 JSONL 的 SHA-256 不变，模型请求为零。证据为本机 TEMP 中的 `beichen-session-label-qa-claude-nMplin/report.json` 与 `report-reopen.json`。 [桌面测试](tests/workbench-session-label-electron.cjs)。
- [ ] **S16 · Claude · I/U** 全文检索能命中历史正文并跳转到消息，归档项保留可恢复内容。
- [ ] **S17 · Claude · I** 用户提交一轮后，第一步运行前形成可重新打开的持久化文件检查点。
- [ ] **S18 · Claude · I** 每次受控写入前捕获增量快照，跨重启至少仍可读回 100 个检查点。
- [x] **S19 · Claude · I/U** 空输入框双按 Esc 和 `/rewind` 均打开时间轴，目标 Prompt 与实际增删行数一致。Windows 隔离 Electron 在 `e2988e2` 通过这两个入口向实际 Pi 会话读取检查点。首个 Prompt 的预览精确显示 +1/−2 行，二进制文件单独标记。双 Esc 保留已输入草稿并避开 IME。证据为本机 TEMP 中的 `beichen-rewind-bridge-qa-3c00f5eb9bf94b509bf286415ae3897d/report.json`。
- [x] **S20 · Claude · I/U** 回退代码与会话时，哈希和对话节点都回到所选检查点。桌面确认恢复后，临时工作区文件回到快照，Pi 新分支止于所选历史节点，源 JSONL 的 SHA‑256 不变。真实 Pi 拒绝选中分支的测试验证了文件回滚、活动会话保留和恢复分支归档。 [测试](tests/workbench-runtime.test.mjs)。
- [x] **S21 · Claude · I/U** 仅回退会话时，活动节点改变，当前工作树哈希保持原值。桌面从空节点恢复到一个新 Pi 分支，工作区测试文件的组合 SHA‑256 与恢复前一致。 [测试](tests/workbench-runtime.test.mjs)。
- [x] **S22 · Claude · I/U** 仅回退代码时恢复旧文件，消息与当前会话节点保持原值。桌面恢复了文本和二进制原始字节，Pi 会话 ID、源 JSONL 哈希及活动末端节点不变。预览后另行修改文件时，恢复遭拒，新字节保留。 [测试](tests/workspace-checkpoints.test.mjs)。
- [ ] **S23 · Claude · I/U/P** Summarize from here 从指定节点折叠后续记录，并验证任务约束和证据仍可用于下一步。
- [x] **S24 · Claude · I/U** 侧边入口和 `/btw` 打开独立 Side Chat，取用当前代码及会话证据。实际 Electron 经侧栏、Ctrl+K 和命令打开独立内存 Pi 会话，两个主会话分别继承 30 条和 1 条原生记录。实际只读工具检查了工作区和链接边界。 [侧聊测试](tests/side-chat.test.mjs)。
- [ ] **S25 · Claude · I/U** Side Chat 可以在主任务运行时交互，关闭并重启后主线的历史哈希和任务状态一致。
- [ ] **S26 · 北辰 · I/U** 现有 Pi 原生压缩、Quantum、Ghost、结构化工具回读和 Token 用量显示通过回归。
- [ ] **S27 · Claude/Codex · I/U** `/compact` 经实际会话压缩链路写入可恢复节点，并更新上下文仪表。

## T 工具、索引与输入确认

- [ ] **T01 · Claude · I** Read 返回稳定行号及区间，大文件可按页分段恢复完整文本。
- [x] **T02 · Claude · I/U** 图像读取和 PDF 按页读取返回正确内容和页面坐标，能从工作台引用。
- [ ] **T03 · Claude · I** Write 与 Edit 对真实文件生效，写入编码、换行与权限错误可验证。
- [x] **T04 · Claude · I** MultiEdit 确定应用多个编辑，任一上下文失配时保留写入前内容。已验证原生工具注册和写入后回滚。
- [ ] **T05 · Codex · I** 单次 `apply_patch` 可添加、修改、删除和重命名多个真实文件，返回可核对的 Diff。
- [ ] **T06 · Codex · I** 补丁上下文失配、目标冲突或中途写入失败后，全部涉及文件和路径恢复至调用前状态。
- [ ] **T07 · Codex · I/H** 补丁路径越界、链接或越权目标被拒绝，工作区外的检测文件哈希一致。
- [ ] **T08 · Claude/Codex · I** Glob 执行真实路径匹配，Grep 执行真实文本检索，并返回文件、行号和区间。
- [x] **T09 · Codex · I** 初开仓库建立目录树与符号索引，新增、删除和重命名只更新受影响记录，重启复用缓存。Windows 隔离桌面初开索引记录 484 项，耗时 405.94ms。新增与重命名各解析一个文件，删除只移除对应记录。重启耗时 151.23ms，复用 485 项，重新解析 0 项。 [索引测试](tests/workspace-index.test.mjs)。
- [x] **T10 · Codex · I/V** TypeScript 和 JavaScript 的跨文件定义与引用在 Windows 隔离桌面定位到实际源码的 UTF-16 范围。首次查询耗时 27.9ms，40 次热查询 P95 为 2.5ms。 [索引测试](tests/workspace-index.test.mjs)。
- [ ] **T11 · Claude · I/H/U** Windows PowerShell 与已配置的 WSL2 Bash 各自拥有持久 PTY，切换后可继续原目录与交互状态。
- [ ] **T12 · Claude · I/P** WebSearch 按实际搜索条件返回可追溯来源，WebFetch 按地址提取正文并记录网络失败。原生工具、桌面设置及本机 HTTP 验收已通过，真实模型发起的验收仍待进行。
- [x] **T13 · Claude · I/U** TodoWrite 更新吸顶 Checklist，并在重新打开会话后显示已保存的步骤与状态。真实 Pi 扩展注册的 TodoWrite 经本地命名管道写入应用 SQLite，按会话、规范化目录和任务 ID 隔离，按 expectedRevision 拒绝过期更新，重放同一调用 ID 保持幂等。隔离 Electron 在 `49c1b91`+ 的 RTX 5080 ANGLE/D3D11 下由实际工作台打开会话，关闭重启后输入舱的吸顶清单按原顺序显示 `completed`/`in_progress` 状态及进行中的 activeForm，检查器历史同时回读。路径经 junction 打开时以规范路径授权，OpenAI Responses 形式的 `call|item` 调用 ID 可用。模型请求为零。证据为本机 TEMP 中的 `beichen-operator-app-qa-claude-8EnewV/report.json` 与 `report-reopen.json`，以及解包目录内固定 Node 24.19.0 的包内验证。 [原生工具测试](tests/operator-tools.test.mjs)、[桌面测试](tests/workbench-operator-app-electron.cjs)、[包内验证](tests/workbench-operator-packaged.mjs)。
- [x] **T14 · Claude · I/U** AskUserQuestion 展示结构化单选与多选卡，答案以结构化数据回到原任务。真实 Pi RPC 子进程向本机脚本化回环模型发起回合，模型调用 AskUserQuestion 后，桌面卡片显示单选与多选问题。提交答案后，同一回合的下一次模型请求携带按选项顺序规范化的结构化工具结果，随后回合正常结束。隔离 Electron 渲染器验证单选、限定数量多选、补充文本与 Esc 取消，新卡片不会抢走正在其他输入框中的键盘焦点。在卡片等待期间 Stop 时，先隔离授权并等待 Pi 应用中止，再结束问题：真实 Pi 竞态测试在新顺序下 9/9 次没有后续模型请求，旧顺序 9/9 次出现请求。同目录切换会话、A→B→A 与重启后均拒绝旧答案。证据为本机 TEMP 中的 `beichen-operator-app-qa-claude-8EnewV/report.json`。 [回合与竞态测试](tests/operator-stop-race.test.mjs)、[渲染器测试](tests/operator-renderer-electron.cjs)、[桌面测试](tests/workbench-operator-app-electron.cjs)。
- [ ] **T15 · Claude · I/U** `/grill-me` 能发起连续的问题与实质决策，已回答选择进入会话状态。

## G Git、Diff 与工作树生命周期

- [ ] **G01 · Codex · I/U** 为任务创建命名 Git 分支和独立 Worktree，两份任务可并发修改同一文件而互不覆盖。
- [x] **G02 · Claude/Codex · I/U** 分叉时可勾选创建 Worktree，当前代码快照与会话父节点正确关联。隔离桌面从指定原生 Pi 节点分叉，按实际 Git 索引捕获暂存内容、工作目录字节及所选未跟踪文件，源索引 SHA-256 不变。 [工作树测试](tests/workspace-worktrees.test.mjs)。
- [x] **G03 · Codex · I/U** 一键本地检出预览目标任务代码，在结束预览时恢复原分支和原未提交改动。隔离桌面检出任务提交，恢复原分支、HEAD、索引 SHA-256 及本地改动字节。预览期间的新增内容写入独立恢复工作树。 [工作树测试](tests/workspace-worktrees.test.mjs)。
- [x] **G04 · Codex · I/U** 工作树存在冲突时提供可执行的解决流程，冲突解决结果可从真实 Git 索引和提交核对。隔离 Electron 在 `2a4b174` 的 RTX 5080 ANGLE/D3D11 下对任务工作树执行 Rebase 合并，`shared.txt` 进入三方冲突阶段，Git 索引有 3 个未合并条目。通过界面写入并标记解决后，未合并条目清空，暂存内容为选定的解决文本，原有用户数据字节保持一致，模型与渲染进程外部请求均为零。证据为本机 TEMP 中的 `beichen-g04-g06-electron-voijkW/report.json`。 [桌面测试](tests/worktree-integration-electron.cjs)。
- [x] **G05 · Codex · I/U** Squash 合并产生包含任务完整变更的单个目标提交。桌面创建实际审阅记录并打开其隔离目录，确认应用后通过 Git 核对目标仅新增一个提交，结果提交 ID 与审阅记录一致。 [工作树测试](tests/workspace-worktrees.test.mjs)。
- [x] **G06 · Codex · I/U** Rebase 合并在正确基线上重放任务提交，原始变更和验证结果可核对。同一桌面用例中，两个任务提交按原顺序重放到较新的目标提交之上（`目标..结果` 恰为 2 个提交，主题一致），目标独有文件和后续修改保留。确认应用后项目 `main` 指向结果提交、`HEAD~2` 为目标提交，任务工作树仍保留原始提交和基线。证据为本机 TEMP 中的 `beichen-g04-g06-electron-voijkW/report.json`。 [桌面测试](tests/worktree-integration-electron.cjs)。
- [x] **G07 · Codex · I** 归档未提交工作树时保留可恢复修改的 stash 或快照，恢复后内容哈希一致。实际 Windows 打包界面选择未跟踪文件、保存并确认恢复，核验新 Worktree 的暂存版本、未暂存字节和所选文件一致，原 Git 工作区及源 Pi 会话文件保留。 [归档回归](tests/worktree-archive-gc.test.mjs)、[归档入口](electron/workbench/worktree-archive-ipc.cjs)。
- [x] **G08 · Codex · I/H** 已合并任务关闭后，受管 Worktree 与临时目录被回收，未合并任务和外部目录得到保护。打包界面关闭会话后，真实 ConPTY 继续持有已合并工作树，退出后目录和原生临时文件回收，已合并提交和会话恢复快照保留。回归覆盖未合并、目录替换及后台租约不可读取的拒绝路径。 [归档和回收](tests/worktree-archive-gc.test.mjs)、[原生终端](tests/windows-terminal.test.mjs)。
- [ ] **G09 · Codex · I/U** 文件与整体 +X/-Y 徽章跟随实时仓库变化，与 Git 统计一致。
- [ ] **G10 · Codex · U/V** Diff 可切换 Unified/Split，语法高亮与忽略空白可在同一份真实改动上验证。
- [x] **G11 · Codex · I/U** 文件与单独 Hunk 可 Stage 和 Unstage，真实 Git index 反映所选范围。Windows 隔离 Electron 在 `155a8e3` 对一个有两个独立 Hunk 的文件做单块和整文件暂存及取消暂存，检查 Git index 的内容和 Blob ID，同时核对工作区字节。证据为本机 TEMP 中的 `beichen-review-bridge-qa-6b0268b0ea0845248e8d6fec5baec12d/report.json`。 [测试](tests/workbench-review.test.mjs)。
- [ ] **G12 · Codex · I/U** 文件与单独 Hunk 可 Discard，所选范围恢复，其余变更保留。
- [ ] **G13 · Codex · I/U/P** 提交消息由模型基于真实 Diff 形成并可编辑，确认后生成可核对的 Git 提交。已接入实际工作台检查器（Ctrl+K 懒加载）：消息预览使用当前所选模型与思考档且零请求，显式生成会启动只读 Pi 审阅角色，Stop 和 A→B 切换都会在请求前取消；编辑后须重新审阅，确认后经守护的 update-ref 生成可核对提交，未暂存改动保留，活跃 ConPTY 和受管工作树租约阻断提交。真实模型生成的提交消息待供应商授权后验收。 [实际应用测试](tests/workbench-git-publish-app-electron.cjs)。
- [x] **G14 · Codex · I/U** 推送入口展示分支与目的地，获得授权时向真实测试 remote 推送目标提交。隔离 Electron 在 `claude/beichen-integration` 合并构建的 RTX 5080 ANGLE/D3D11 下，推送视图仅列出显式配置的本地裸仓库，预览显示目的地与 `refs/heads/verified/only`，此时裸仓库无引用。推送前 Stop 保持远端不变，重新预览并明确批准后报告新建分支，裸仓库 `show-ref` 为批准的提交。https 远端未被推送，模型请求为零。证据为本机 TEMP 中的 `beichen-git-publish-app-fVzw5Z` 与 `beichen-git-publish-app-siJGWY/report.json`。 [实际应用测试](tests/workbench-git-publish-app-electron.cjs)、[宿主测试](tests/git-publish-host.test.mjs)。
- [ ] **G15 · Claude/Codex · I/U/P** PR 创建返回真实评论与状态链接，CI 更新可同步到相应会话。回环 GitHub REST 夹具下，PR 预览零调用，Stop 在首个请求挂起时阻止后续请求，确认后返回 PR 回执，链接仅在真实点击后打开，检查结果固定到批准的提交，凭据经 safeStorage 密封且不出现在渲染进程。真实 GitHub 与凭据配置界面待授权和后续实现。
- [ ] **G16 · Claude/Codex · I/U/P** 已授权 CI 失败进入修复循环，验证后的补丁与新一次检查关联。回环夹具下，CI 证据预览零调用，批准后读取注解并丢弃越界路径，源码视图显示提交时的内容，生成并批准绑定该提交的修复工作流，现有 WorkflowService 经 verifyCiEvidence 复核来源。实际启动修复、生成补丁和关联新检查需真实模型与 CI。
- [ ] **G17 · Codex · I/U/P** Diff 行级多条评论保存坐标及变更版本，送回 Agent 后逐条对应生成新的可审 Diff。
- [ ] **G18 · Codex · I/U** `/code-review` 读取当前改动并把可复核的发现绑定到实际文件与行号。

## O 并发指挥、结构化交付与自验

- [ ] **O01 · Antigravity · I/U** Planner/Executor 模式为两角色选择不同模型与思考预算，角色分配在运行记录中可查。
- [ ] **O02 · Antigravity/Codex · I/H** Planner 实际只读，规划批准后 Executor 获得限定范围的写入与测试权限。
- [ ] **O03 · Antigravity · I/U/P** 规划、实施、验收三段有真实数据流，验证失败会回到相应阶段并保留证据。
- [ ] **O04 · Antigravity · I/U** Mission Control 与 Code 快捷切换后保留主会话、选中任务和运行状态。
- [ ] **O05 · Antigravity · I/U/V** 用真实调度进程分别运行 3 和 10 个并发任务，指挥舱实时反映每项进度及活跃工具。
- [ ] **O06 · Antigravity · I/U** 任务卡可打开对应产物，等待人工决定的任务进入置顶审批收件箱。
- [ ] **O07 · Antigravity · I/U** `/swarm` 将任务拆为互相隔离可并发的子任务，各自遵循 AGENTS.md 与文件边界并汇合 Diff。
- [ ] **O08 · Antigravity · I/U** `/run-workflow` 运行串并联依赖，任务失败时按真实状态阻断或恢复后续步骤。
- [ ] **O09 · 北辰 · I/U** GUARDRAILS.md 生效，重复同一错误达阈值后暂停，能升级可用推理级别或请求结构化决定。
- [ ] **O10 · Antigravity/Claude · I/U** `/plan` 生成实施蓝图产物，含模块、影响范围和验证动作，可从审阅进入执行。
- [x] **O11 · Antigravity · I/U** 架构图或时序图支持缩放、节点高亮和源码位置跳转。实际 Pi SDK 工具处理器发布节点、边及代码位置。隔离 Electron 在 RTX 5080 上以 150% 缩放图表，高亮选中节点及其关联边，点击源码位置后由实际文件编辑器选中第 2 行。
- [ ] **O12 · Antigravity · I/U** `/generative_ui` 挂载可交互调试控件，允许的输入与状态更新可复现，组件执行边界可测试。
- [ ] **O13 · Antigravity · I/U** 验证报告及录制在独立产物标签显示，打开后可关联原任务、版本和操作步骤。
- [ ] **O14 · Antigravity · I/U/P** 文本划选和截图区域批注支持多条定位，能送回原任务并核对修订后的版本。
- [ ] **O15 · Antigravity · I/U** Built-in Browser 在真实本地页面上发现 dev server，记录 Console 错误与 Network 失败。
- [x] **O16 · Antigravity · I/U/H** Browser Subagent 使用独立上下文与浏览器会话，实际执行点击、输入、路由、响应视口及截图断言。已验证原生工具和桌面准备链。
- [x] **O17 · Antigravity · I/U/V** 浏览器操作产物能逐步回放，步骤、时间线、页面状态与录制相符。已验证内置预览录制与逐步执行结果。

## E 权限、运行环境与生态兼容

- [x] **E01 · Codex · I/H** Windows 原生受限执行在工作树和临时目录内可写，子进程在范围外真实写入被拒绝。Windows 26200 的 AppContainer 用例检查真实 PowerShell 写入、临时路径、宿主探针和清理后 ACL。实际 Pi RPC 用例从绑定的 Git 工作树经单次授权运行原生 PowerShell。 [Windows 沙箱](tests/windows-sandbox.test.mjs)、[权限测试](tests/workbench-permissions.test.mjs)。
- [ ] **E02 · Codex · I/H** Linux 原生 Landlock 或命名空间与写入根配合，真实子进程的宿主越界写入被拒绝。
- [ ] **E03 · Codex · I/H** macOS 原生 Seatbelt 策略限制真实子进程写入，宿主外部检测文件保持原 SHA。
- [ ] **E04 · Codex · I/H** 实际沙箱阻断符号链接、父目录跳转与孙进程越界，策略覆盖从 Agent 与终端启动的任务。
- [ ] **E05 · Codex · I/H/U** 网络开关改变受限子进程访问测试服务的结果，并在执行审计中记录生效策略。
- [ ] **E06 · Claude/Codex · I/U** 越界操作显示停靠审批卡，拒绝不产生副作用，同意授权限定的单次范围。
- [ ] **E07 · Claude/Codex · I/U** 项目级批准仅使对应项目的操作通过，可撤回并在下一次运行生效。
- [ ] **E08 · Claude · I/U** Manual 模式按条审批，拒绝后磁盘及 Git 状态未改变。
- [ ] **E09 · Claude · I/U** Accept Edits 自动接受合法编辑，危险命令仍进入审批。
- [ ] **E10 · Claude · I/U** Plan 模式实际拦截写入，批准实施蓝图后才允许 Executor 执行。
- [ ] **E11 · Claude/Codex · I/H/U** Auto 放行范围内安全操作，风险分类和系统边界仍拦截越界。
- [ ] **E12 · Claude · I/H/U** Bypass Permissions 在受控容器内可执行，无宿主工作区外写入。
- [ ] **E13 · Codex · I/H/U** Local、WSL 与容器选择将命令送到实际目标，文件系统和进程证据对应各环境。
- [ ] **E14 · Codex · I/H/U** SSH 使用现有密钥配置连接授权主机，支持主机身份验证、安全端口转发与断开清理。
- [x] **E15 · Claude/Codex/Antigravity · I/U** 全局及多级仓库的 CLAUDE.md、AGENTS.md、GEMINI.md 和 GUARDRAILS.md 按实际目录加载。打包界面明确确认导入一份全局规则，四种项目来源与有效规则同时可见。Git 测试覆盖多级目录、独立 Worktree、路径筛选与覆盖文件。 [规则发现](tests/workbench-rules.test.mjs)、[规则面板](src/WorkbenchRulesPanel.tsx)。
- [x] **E16 · 北辰 · I/U** 规则管理器展示来源、作用域与冲突优先顺序，有效指令与 Agent 收到的规则一致。打包程序核对实际 Pi 扩展准备的系统提示词和界面摘要，核验重叠章节的优先顺序、应用预算、重复排除和原生上层指令保留。真实提供商请求与模型任务验收待测。 [Pi 事件与摘要](tests/workbench-hooks.test.mjs)。
- [ ] **E17 · Claude/Codex/Antigravity · I/U** 一键预览并确认导入三种本机来源的 MCP、技能、全局指令与常用项目，来源保持原样。
- [x] **E18 · Claude/Codex/Antigravity · I** JSON 和 TOML 兼容 `url` 与 `serverUrl`，重复导入幂等，冲突可辨且凭据不出现在日志或预览。
- [x] **E19 · Claude/Antigravity · I** MCP stdio 完成实际初始化、工具发现、调用和断开。
- [x] **E20 · Claude/Antigravity · I** MCP Streamable HTTP 与 SSE 各自完成实际协议交互，错误可诊断。
- [x] **E21 · Claude/Codex · I/U/V** MCP 工具可单独禁用，未使用服务保持懒加载，记录首轮与按需加载的耗时和工具定义体积。真实 Pi 会话加载 MCP 扩展后，1 个和 4 个已批准 stdio 服务（共 12 与 48 个已批准定义）的首轮工具定义均为 683 字节，按全量预载计算分别为 4,457 与 17,825 字节。绑定会话和列出服务不启动进程，只有按需读取的服务启动，其余保持断开。Windows 26200 上冷启动读取 8 次的 P50/P95 为 201.9/222.5 ms（4 服务为 195.2/206.4 ms），其中连接 194 ms、发现 2 ms；热读取 30 次 P95 为 4.8 ms，热调用 P95 为 3.0 ms。单独禁用一个工具后调用遭拒，列表只剩 11 个，同服务其他工具照常调用，模型提示为零。桌面面板显示同一连接耗时与定义体积，单独授权与撤销见 `5eaa5de` 的桌面证据。实测位于本机 TEMP 的 `beichen-mcp-lazy-qa-UrovqI/report.json`。 [懒加载测量](tests/mcp-lazy-metrics.test.mjs)、[桌面测试](tests/workbench-ecosystem-electron.cjs)。
- [ ] **E22 · Claude/Codex · I/U** `.claude/skills/` 和 `.agents/skills/` 的 SKILL.md 按需加载，并可在独立上下文中运行。
- [ ] **E23 · Claude/Codex · I/U** 技能可一键导出团队共享包，另一测试环境能导入并保留完整内容。
- [x] **E24 · Claude · I** PreToolUse、PostToolUse、UserPromptSubmit 和 Stop 钩子在实际生命周期触发，拒绝或改写被执行管道遵循。离线用 Pi 原生生命周期调用已明确批准的脚本，经真实 Windows AppContainer 执行拦截和格式化，并通过打包程序的停止控制取消正在执行的前置钩子。 [钩子与 Pi](tests/workbench-hooks.test.mjs)、[原生隔离与暂存](tests/windows-sandbox-hook.test.mjs)。

## W 自动化与编码工作台

- [x] **W01 · Codex/Antigravity · I/U** 定时任务真实调度并持久化下一次触发时间，重启后继续按规则运行。独立 Electron 进程重启后读回相同的下次触发时间及任务版本。到期模拟时钟经实际调度器运行隔离进程，保存结果并更新下次触发时间。 [计划测试](tests/automation-store.test.mjs)。
- [x] **W02 · Codex/Antigravity · I** 本地 Git 事件可触发独立任务，重复投递可辨识。实际 Git 提交触发一个进程任务，独立工作树的基准提交与事件一致，重复轮询保持同一条记录。 [触发器测试](tests/automation-runtime.test.mjs)。
- [x] **W03 · Codex/Antigravity · I** 文件监听将符合条件的实际变更转成任务，并忽略无关路径。隔离项目中已启用的文件监听触发实际子进程，改动保存在独立工作树，暂停后文件变更保留在原项目且没有生成记录。 [触发器测试](tests/automation-runtime.test.mjs)。
- [x] **W04 · 北辰 · I** 启用的 Webhook 接收经验证载荷并生成任务，错误凭据或重放不重复执行。实际环回监听核对认证及幂等键，合法请求只执行一次，未认证和冲突重放遭拒，持久化记录保留摘要。 [触发器测试](tests/automation-runtime.test.mjs)。
- [ ] **W05 · Codex · I/H** Automation 走真实沙箱和独立 Worktree，后台完成后主会话和主工作树可继续工作。
- [ ] **W06 · Codex/Antigravity · I/U** Triage Inbox 按任务展示 Diff 和验证报告，可审阅并通过正式 Git 服务合并。
- [ ] **W07 · Claude · I/U** Chat 与 Overview 读取实际会话流与大纲，导航后定位到对应消息。
- [ ] **W08 · Claude/Codex · I/U** Diff、Artifacts 与 Session Details 分栏显示同一会话的真实变更、产物和遥测。
- [x] **W09 · Claude · I/U** Terminal 可添加多标签，Ctrl+反引号可聚焦已保留的真实 PTY。隔离桌面实际输入、渲染和停止 Windows ConPTY PowerShell，验证两个终端标签、同一存活进程重新聚焦，以及从保存的嵌套目录重开。每个受管工作树保持一个活跃的原生终端。 [终端测试](tests/windows-terminal.test.mjs)。
- [x] **W10 · Claude · I/U** File Editor 从实际工作区加载并按文件权限保存修改，内置 Browser 支持实时预览。隔离桌面完成文件打开、编辑、保存和重开，检查了作用域与并发版本。内置 Browser 加载临时环回测试页面，通过实际页面视图验证尺寸、显示状态和本地请求。 [文件测试](tests/workbench-review.test.mjs)、[浏览器测试](tests/browser-preview-electron.cjs)。
- [ ] **W11 · Claude · U** 面板可拖拽组合、自由调整比例、折叠和重新展开，工作台恢复后布局一致。
- [ ] **W12 · Claude · U** Cmd/Ctrl+Shift+M 最大化和还原面板，同时保留编辑、浏览或终端状态。
- [ ] **W13 · Claude · U** Cmd/Ctrl+Shift+T 恢复最近关闭的标签页及原滚动位置。
- [ ] **W14 · Claude/Codex · I/U** 输入舱集中显示环境、多文件夹 Project、Worktree、权限、模型、角色和思考级别，实际运行跟随选择。
- [x] **W15 · Claude/Codex · I/U/V** Windows 隔离桌面实测 `@` 模糊查询并打开文件、目录、符号、分支和同项目会话。键盘选中保留光标后文字，输入法组合期间保持草稿。会话引用仅将实际会话 ID 传入发送请求。484 项夹具的 32 次输入至候选项 DOM 可见 P95 为 135.6ms。 [光标与引用测试](tests/workbench-mentions.test.mjs)。
- [ ] **W16 · Claude · I/U** 选取代码或回复生成内联引用，保留选区与来源，上下文随下一条消息发送。
- [ ] **W17 · Claude · I/U** `/` 菜单按功能分组，鼠标与键盘均可执行已注册命令。
- [ ] **W18 · Claude · I/U** 拖放、添加与粘贴图片和 PDF 都可预览及移除，发送内容匹配实际文件。
- [ ] **W19 · Claude · I/U/P** 回复完成后空输入框显示下一步建议，Tab 和右箭头可采纳，开始输入立即隐藏。
- [ ] **W20 · Codex · I/U** Cmd/Ctrl+K 命令中心可键盘执行会话导航、视图切换、分叉、回退、最大化与 Worktree 检出。

## V 视觉、性能与交付

- [ ] **V01 · Claude · U/V** 暖曜石暗色和羊皮纸亮色独立设计，截图覆盖工作台、指挥舱、侧聊和审批层。
- [ ] **V02 · Claude · U/V** 主正文与背景符合 4.5:1 对比度，状态色、滚动条、对话框和层级过渡统一。
- [ ] **V03 · Claude · U/V** 两个主题热切换时保持内容位置、焦点和布局，逐帧结果无白屏闪烁。
- [ ] **V04 · Claude/Codex · U/V** 无衬线界面与代码等宽栈可通过 computed styles 检查，计数、百分比、耗时和 Token 使用等宽数字。
- [ ] **V05 · Codex · U/V** 编辑器、Diff 与终端保留辨识清晰的语法颜色与选中态，跨主题可读。
- [ ] **V06 · Claude · U/V** Comfortable 和 Compact 可持久切换，两种布局均可操作输入舱、侧聊和多面板。
- [ ] **V07 · Claude/Antigravity · I/U/V** 连续 30 次 Read、10 次 Grep 和测试产生一行可折叠聚合，计数正确且单步可展开原证据。
- [ ] **V08 · Claude/Antigravity · U/V** 分栏、Code/Mission Control、Side Chat 和批注反馈在普通动效模式使用 `cubic-bezier(0.16, 1, 0.3, 1)`，时长 140–200ms。
- [ ] **V09 · Claude · H/V** 记录实际渲染设备和刷新率。支持的 60Hz 与 120Hz 档实测 P95 帧时长分别在 16.7ms 与 8.34ms 内。
- [x] **V10 · Claude · I/U/V** 大段流式 Markdown 和推理增量呈现，持续流式输入实测 CLS 0，用户上滚后保持阅读位置。证据见 Windows 工作台实测。
- [x] **V11 · Codex · I/U/V** 超大 Diff 采用虚拟视窗，长文件初开及滚动无全量 DOM 重建，记录帧时长与挂载元素数。证据见 Windows 大型 Git 差异实测。
- [ ] **V12 · Claude/Codex · U/V** 核心快捷键与菜单可完全用键盘操作，焦点环、菜单关闭与 IME 输入符合实际体验。
- [ ] **V13 · 北辰 · I** 编译、类型检查、真实集成验证和生产构建均以退出码 0 结束。
- [ ] **V14 · 北辰 · I/U** Windows 包内执行文件与运行时版本可核对，独立设置环境能完成启动并加载真实工作台。
- [ ] **V15 · 北辰 · I/U** 架构文档、启动步骤和校验值与交付版本相符，已标完成的每项均可定位到对应证据。
- [ ] **V16 · Claude · U/V** 截图和计算样式验证暖灰层次与单一低饱和强调色，滚动条和审批浮层使用自定义视觉。

## 已取得的部分证据

Windows 26200 的隔离 Electron 实验完成双语界面分叉、设置保存、重启回读、Ctrl+K、Ctrl+Shift+M、Ctrl+Shift+T 与视图切换。RTX 5080 的 D3D11 合成已启用，测试屏幕刷新率为 120Hz。相应的帧时长、全类型消息入口和完整面板状态继续按上表分别核实。

变更 `1be27ab` 下，两套类型检查、116 项测试及生产构建均通过。独立接口测试确认 Windows 目录安装前的所有权记录可在进程中断后回滚工作区文件和所拥有的空目录，外部替换目录和用户新增文件保留。真实 Git 复合测试确认分叉根据提交创建对应子目录，源工作区的未提交文件完整保留。 [补丁测试](tests/workspace-apply-patch.test.mjs)、[Git 分叉测试](tests/workbench-bridge.test.mjs)。

变更 `e2988e2` 在 Windows 26200 运行完整 `npm run check`，134 项测试通过，两个 TypeScript 项目和生产构建均成功。RTX 5080 的 ANGLE/D3D11 合成用于隔离桌面验证。实际 Diff 夹具共 1,501 行，初始 DOM 挂载 26 行，滚动后从第 446 行开始挂载。隐藏窗口限频影响了帧时长采样，前台帧率仍待核实。

变更 `6e4161c` 的完整 `npm run check` 通过 174 项测试、两个 TypeScript 项目和生产构建。隔离 Electron 用 RTX 5080 的 ANGLE/D3D11 合成验证实际 360×640 浏览器视口、分栏缩放、遮挡与焦点恢复。浏览器在隔离的新上下文回放真实录制，截图断言分别核实相同与变化的页面。预览关闭前启动自带 Service Worker，关闭后的分区拒绝请求，两个本机服务均未收到关闭后的探测请求。浏览器界面和分区证据位于本机 TEMP 的 `beichen-browser-mission-permissions-qa-8ceea5d10585459085259c2a0b3a7608/report.json` 和 `beichen-preview-desktop-eiVTM3/report.json`。 [浏览器测试](tests/browser-preview-electron.cjs)。

同一隔离实例保存角色、任务依赖与工作树键，取消草稿，并以当前开发版 Electron 的 Node 路径启动真实 Pi 工作进程。测试通过离线会话夹具核对终态会话初次打开后持久绑定工作树，重新从会话导航打开时原生权限依旧有效。既有会话正文原样保留，Pi 按会话选择行为可追加思考级别设置。全局任务列表仅含展示字段。测试未提交模型请求。 [原生进程及取消测试](tests/mission-ipc.test.mjs)、[会话绑定测试](tests/workbench-runtime.test.mjs)。

变更 `ac49782` 的完整检查通过 182 项测试、两个 TypeScript 项目和生产构建。隔离 Electron 使用实际 Pi SDK 工具发布计划、架构、交互和验收产物，验证了版本浏览、跨会话读取拒绝、精确行批注与章节批注、批注解决、反馈排队和空闲会话拒绝派送。滑块使实际筛选结果从 2 行变为 1 行。同一会话中录制的浏览器操作可从验收产物回读，另一会话引用时遭拒。RTX 5080 D3D11 界面证据位于本机 TEMP 的 `beichen-artifact-desktop-qa-69d59cbd628c4b67b6d53808244c0e4e/report.json`。已登记的反馈在真实模型运行中的接收与修订还需模型验收。 [产物与回复测试](tests/artifact-store.test.mjs)、[界面选择测试](tests/artifact-renderer.test.mjs)。

Windows x64 解包目录由 `electron-builder --win dir` 生成。包内 Node `v24.19.0` 的 SHA-256 与固定运行时一致，直接从 `app.asar.unpacked` 加载实际 Pi SDK 与产物扩展并完成离线发布和回读。证据位于本机 TEMP 的 `beichen-artifact-packaged-native-egWuo4/report.json`。

变更 `fd2c837` 的完整检查通过 197 项测试、两个 TypeScript 项目和生产构建。RTX 5080 D3D11 隔离桌面验证了原生工作树租约阻断、含未提交改动的检出与恢复、恢复工作树开窗、压缩合并审阅与手动回收。手动回收保留含本地改动的独立工作树；任务关闭后的自动回收仍待核实。主界面及 CLI 证据位于本机 TEMP 的 `beichen-lifecycle-desktop-qa-f4a51f9accff4756bc479c525e07a101/report.json` 和 `beichen-lifecycle-cli-qa-ef54aedca071449db97dc523d0e1f3fc/report.json`。

变更 `217410e` 的完整检查通过 215 项测试、两个 TypeScript 项目和生产构建。RTX 5080 的隔离桌面验证了定时任务保存、暂停、启用与跨进程重启，跨项目读取和审查遭拒。待审收件箱显示实际子进程的退出码和 Git 差异，批准报告时目标分支 HEAD 保持原值。原生调度测试覆盖等待 Git 创建工作树、跨 SQLite 连接和进入实际 Pi 请求之前的暂停边界。模型验收继续单独记录。实验证据位于本机 TEMP 的 `beichen-automation-desktop-qa-9625d6e176d946449b2f1f923a019f79` 和 `beichen-automation-trigger-qa-5DOrBK/report.json`。 [自动化运行测试](tests/automation-runtime.test.mjs)、[行尾差异测试](tests/automation-triage.test.mjs)。

变更 `02c4942` 的完整检查通过 222 项测试、两个 TypeScript 项目和生产构建。RTX 5080 D3D11 隔离桌面打开、切换和关闭实际侧聊进程，主输入草稿及滚动位置不变，源 JSONL 原始字节保持一致。切换主会话后注销旧侧聊，历史索引中仍只有源会话。主会话 ID 不变时，改变实际 Pi 推理级别会使旧侧聊失效，重新打开得到最新级别。命令携带的文字进入侧聊草稿。模型请求数为零，主任务运行中的真实模型交互仍待核实。证据位于本机 TEMP 的 `beichen-side-chat-desktop-qa-999e14df4d894d8abcb8d24670cdfe03/report.json`。 [侧聊界面状态测试](tests/side-chat-renderer.test.mjs)。

变更 `e5def80` 的完整检查通过 229 项测试、两个 TypeScript 项目和生产构建。隔离桌面用 RTX 5080 D3D11 核验 Windows ConPTY 的真实显示与输入、进程保留和退出、跨会话输出保护、宿主目录探针及工作树租约。实际终端持有租约时，编辑保存、Git 暂存、代码回退和原生 Pi 写入工具遭拒，读取与仅会话回退成功。无模型请求。WSL 入口保持未开放。证据位于本机 TEMP 的 `beichen-terminal-desktop-qa-1dcc24080a214e9d9c227aa091bb4ce2/report.json`。 [原生终端测试](tests/windows-terminal.test.mjs)。

变更 `6f9e2e7` 的完整检查通过 241 项测试、两个 TypeScript 项目和生产构建。RTX 5080 D3D11 隔离桌面验证了索引增量、重启复用、同项目引用、准确源码范围与保留未保存编辑。普通会话搜索可以按历史正文查找，`@` 候选项及向真实 Pi 进程准备发送的请求均未包含夹具中的历史正文探针。测试在写入请求前拦截，模型请求数为零。Windows 测量报告位于本机 TEMP 的 `beichen-index-desktop-qa-6ba32f278326499a92449ca8362223f2/cold-report.json` 和 `reopen-report.json`。 [引用安全测试](tests/workspace-index.test.mjs)、[会话目录与请求测试](tests/workbench-runtime.test.mjs)。

变更 `4972fa7` 的离线 `npm run check` 通过 268 项测试、两套 TypeScript 检查及生产构建。实际 Electron 在 RTX 5080 的 ANGLE/D3D11 合成下核实 `/plan`、`/swarm` 与 `/run-workflow` 打开对应草稿，普通工作流可以保存、审核并在启动前取消。隔离测试核对真实 Git 工作树和 Pi 进程记录，核实已审核目录与精确文件范围进入任务记录，阻止越界修改、重命名和绕过工作流的审批。原工作树仍有窗口、租约状态未知或最终准备阶段失去授权时，任务无法提交，后续可在授权释放后恢复原工作树。模型请求数为零。规划模型生成蓝图、原生执行结果和任务汇合的完整验收待进行。 [工作流集成测试](tests/workflow-core.test.mjs)、[实际桌面测试](tests/workbench-workflow-electron.cjs)。

变更 `5eaa5de` 的离线检查通过 287 项测试、两套 TypeScript 检查及生产构建。源文件夹具覆盖 Claude JSON、Codex TOML 和 Gemini 的配置形状与带认证的导入，同源重复导入保持版本一致，来源变化须重新确认。真实 Electron 在 RTX 5080 ANGLE/D3D11 下验证单独选择、授权、诊断及撤销 MCP 工具，原文件保持字节一致。启用配置后仍保持断开，诊断启动一个 stdio 进程。本次隔离样本使用 2025-11-25 协议，连接耗时 407 毫秒，发现耗时 3 毫秒，定义 75 字节。测试还完成真实 Streamable HTTP 有状态、无状态及旧版 SSE 的协商与工具调用。实际打包的 Node 24.19.0 从 `app.asar.unpacked` 加载两个 MCP 工具，验证私有绑定不在运行时环境中。实际同一 Pi 进程更换工作树后接受新作用域并拒绝旧请求。模型请求数为零。三家供应商的完整界面导入流程、技能激活和首轮性能分布仍待核实。 [导入测试](tests/ecosystem-import.test.mjs)、[协议测试](tests/mcp-gateway.test.mjs)、[原生绑定测试](tests/mcp-broker.test.mjs)、[实际桌面测试](tests/workbench-ecosystem-electron.cjs)、[包内扩展验证](tests/workbench-mcp-packaged.mjs)。

变更 `08bd96f` 的离线检查通过 294 项测试、两套 TypeScript 检查及生产构建。实际 Electron 使用 RTX 5080 ANGLE/D3D11 的 Canvas 与合成，从文件列表打开 PDF 并得到 300×240 的页面像素。编号文本从第 1 行翻到第 121 行并返回。拖入的 PDF 原始字节保留，用户可明确添加或移除当前页文本，原输入草稿保持一致。同目录下真实切换 Pi 会话时，延迟的文件与附件结果被拒绝。发送前的原生请求夹具核对选中第 2 页的来源签名、准确文本和原样保留的图像块，记录中没有模型消息。Windows 解包目录内的固定哈希 Node 24.19.0 通过真实 Pi 扩展返回中文坐标 (70, 12)，并按图像能力返回原始 PNG 字节。系统剪贴板和真实模型端的完整附件验收仍待核实。 [文档与作用域测试](tests/workspace-documents.test.mjs)、[请求边界测试](tests/workbench-runtime.test.mjs)、[桌面测试](tests/workbench-documents-electron.cjs)、[包内工具测试](tests/workbench-documents-packaged.mjs)。

变更 `ffd21a5` 在 Windows 的完整检查通过 301 项测试、两套 TypeScript 检查及生产构建。生产工作台从原生 Pi 读取 4,400 条消息，首屏挂载 16 条，测试上滚时最多挂载 23 条。展开旧工具记录保持阅读位置，切回原会话和缩窄窗口时偏移分别为 0.688 和 0.563 像素。延迟跳转无法作用于同键值的另一会话，从虚拟视窗中选定旧节点可打开包含 2,001 条消息的实际分支。滚轮解除跟随，可信指针按住 1.35 秒期间滚动保留新位置。隔离 Pi 子进程的输出通道回放同时增长的 Markdown（最多 10,332 字符）和推理（最多 6,730 字符），跟随和上滚阅读阶段的 CLS 均为 0。RTX 5080 ANGLE/D3D11 的离屏共享纹理在 60 和 120 Hz 档的合成 P95 分别为 16.666 和 8.333 毫秒，同次页面回调为 16.8 和 8.4 毫秒。实际显示器为 120 Hz，物理 60 Hz 桌面采样仍待完成。模型请求为零，临时源会话字节保持一致。实测位于本机 TEMP 的 `beichen-transcript-production-qa-3c261f8a554149419b55d93bf050b755/report.json`。 [生产工作台测试](tests/transcript-app-electron.cjs)。

同一变更下的独立 Diff 视图使用实际 Git 的 10,000 行补丁。统一和分栏逻辑行数分别为 10,001 和 5,001 行，初始挂载 26 行，滚轮和键盘持续滚动最多挂载 54 行。RTX 5080 的离屏合成 P95 为 16.666 和 8.333 毫秒。Git 索引的哈希保持一致。实测位于本机 TEMP 的 `beichen-transcript-diff-qa-cd15db9e29b14ef494b4c028d2312032/report.json`。 [大型 Git 差异视图测试](tests/diff-renderer-electron.cjs)。

变更 `7c5f136` 的完整检查通过 307 项测试、两套 TypeScript 检查与生产构建。实际 Electron 与 Pi RPC 确认完整 Code 的原生活动工具包含 MultiEdit，轻量 Code 和 Chat 的活动工具为空。离线 Pi 工具测试验证精确匹配、Plan 权限拒绝、受保护路径、Windows 工作树租约及真实回退点。事务取消测试先观察两个文件都已被替换，再触发取消并核对两个原始文件的字节，保留 UTF-8 BOM 和 CRLF。测试模型请求数为零。实测位于本机 TEMP 的 `beichen-multiedit-app-qa-8223ea12cdd8427495b57f591e982ab3/report.json`。 [多文件事务测试](tests/workspace-multi-edit.test.mjs)、[实际桌面路由验证](tests/workbench-multiedit-electron.cjs)。

变更 `f405ea2` 的完整检查通过 311 项测试、两套 TypeScript 检查及生产构建。Windows 桌面使用 RTX 5080 ANGLE/D3D11，验证本机来源默认不授权、明确授权后创建独立 Pi 进程及零历史的 474 字节初始提示。独立原生工具夹具执行 19 步实测动作，覆盖输入、点击、路由、响应式视口及截图相同和不同的断言。生产界面在授权的 390 像素视口保存五个已执行步骤和 PNG，可重开记录并核对来源。另一个会话读取遭拒，切换会话回收旧进程，Plan 模式可读取资料。A→B→A 使旧请求失效。Win 解包目录内固定 Node 24.19.0 加载 `browser_verify` 并返回该模型的真实思考选项。内置手动预览的隔离回放匹配五个原始动作的顺序和成功结果，变化的截图触发失败，关闭后旧浏览器分区拒绝请求。所有试验的跨来源探针与模型请求数均为零。主 Agent 发起的模型验收、自动发现开发服务器继续待验证。实测位于本机 TEMP 的 `beichen-browser-role-app-qa-b46fd116f2ca449290915a8b3caded36/report.json`、`beichen-browser-role-handler-qa-943084d471674e44b27ea5c5416bca86/report.json` 和 `beichen-preview-desktop-0YGC2a/report.json`。 [原生工具](tests/browser-verifier-electron.cjs)、[桌面验证](tests/workbench-browser-verification-electron.cjs)、[作用域](tests/workbench-control-authority.test.mjs)、[回放](tests/browser-preview-electron.cjs)、[包内验证](tests/workbench-browser-role-packaged.mjs)。

变更 `39e4ee7` 通过 320 项测试、两套 TypeScript 检查和生产构建。隔离 Windows 桌面在 RTX 5080 ANGLE/D3D11 下验证设置保存、凭据关联、取消诊断均无网络请求。明确批准诊断后，仅向指定环回来源发出实际请求。三次搜索和四次网页读取均来自本机夹具。证据保留稳定来源 URL，脚本和嵌入资源没有执行，跨来源跳转遭拒。DPAPI 密封凭据绑定确切项目与搜索来源。另行授权的 MCP 也无法读取保留的 Web 变量，随后正常 Web 搜索通过。同一 Pi 进程更换会话后拒绝旧请求，修改策略使等待批准的旧诊断失效。Manual 和 Accept Edits 逐次确认，Auto 和 Bypass 仍使用已保存权限，Plan 拒绝通过原生工具连接 Web。包内 Node 24.19.0 加载原生搜索与读取工具并完成两次实际环回请求。模型请求数为零。初始渲染入口为 493.83 kB，浏览器、交付物及 Web 面板按需加载。原有 773 个依赖记录保持一致，新增固定版本的 parse5 与 entities。实测位于本机 TEMP 的 `beichen-web-production-qa-bd92d355c9ba428d99188e032d770617/report.json`。 [工具与网络测试](tests/web-tools.test.mjs)、[MCP 隔离测试](tests/mcp-gateway.test.mjs)、[桌面验证](tests/workbench-web-settings-electron.cjs)、[包内验证](tests/workbench-web-packaged.mjs)。
