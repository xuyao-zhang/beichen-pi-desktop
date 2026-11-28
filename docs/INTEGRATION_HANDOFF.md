# 北辰 Pi 集成交接（claude/beichen-integration）

本文件记录集成分支 `claude/beichen-integration` 的交付状态，供下一位维护者接手。产品背景与不变式见原工作区的 `docs/CLAUDE_CODE_HANDOFF.md`，逐项验收证据见 [PARITY_MATRIX.md](../PARITY_MATRIX.md)，架构见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 1. 分支与提交

- 分支：`claude/beichen-integration`，未推送到任何远端。`codex/beichen-workbench` 保持原样，原工作区（`C:\Users\35439\Documents\ChatGPT\pi优化`）的状态、未跟踪文件与哈希与开始时的快照逐字节一致。
- 第一轮八个领域分支、第二轮（安全、任务与审阅、交互）与第三轮（安全、任务与浏览器、交互与性能）三个分支均已合并，合并提交依次为 `ff18911`、`68c0164`、`861b904`（第二轮）与 `3b0dba4`、`94424ef`、`6427165`（第三轮安全、任务、交互）。之后的集成修复与证据提交见 `git log 6427165..`。
- 所有提交以 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` 结尾，没有改写历史。

## 2. 构建与验证

环境：Windows 11 26200、Node 24.19.0、RTX 5080。所有验证都使用独立的临时配置、临时 Pi 目录、临时 Git 仓库和回环模型夹具，不连接真实供应商。

```powershell
npm ci
npm run dist:dir        # 运行时、两个原生助手、ripgrep/fd、npm run check（类型检查、单元测试、生产构建）、release/win-unpacked
npm run test:desktop    # 逐个运行 50 个桌面验收测试，证据写入 %TEMP%\beichen-*-qa-*
node tests/packaged-launch-smoke.mjs
resources\runtime\node.exe tests/workbench-operator-packaged.mjs release/win-unpacked/resources
```

在 Git Bash 中运行单元测试前执行 `export PATH="$HOME/.pi/agent/bin:$PATH"`，以使用固定版本的 rg/fd。

本次交付的结果（`0b871fb`）：

| 检查 | 结果 |
| --- | --- |
| `npm run dist:dir` | 退出码 0；708 项单元测试中 706 通过、2 项按设计跳过、0 失败；两套 TypeScript 检查通过；首帧包 496 kB（预算 500 kB） |
| 桌面测试（50 项） | 全部通过（RTX 5080 ANGLE/D3D11，真实供应商请求为零） |
| 包内测试（5 项） | 全部通过，包内 Node 为 v24.19.0 |
| 打包启动冒烟 | 通过：独立 profile、Pi 目录与项目，回环模型完整回复，约 7.6 秒退出码 0，无遗留进程 |

## 3. 交付校验值

`release/win-unpacked` 中的 SHA-256：

| 文件 | SHA-256 |
| --- | --- |
| `北辰 Pi.exe` | `3983e68cd0dbb15796b21bd55b88fdd24914688455c8b8e4dcb404373a9c23ee` |
| `resources/app.asar` | `29a0ecc92671aa4c089c818be9aafa0fab763ffb05d7cb005dda0eea105570b5` |
| `resources/runtime/node.exe`（Node 24.19.0） | `3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237` |
| `resources/native/beichen-windows-sandbox.exe` | `ea54aa4f213d31751c4865b55c102bdb1c4fa1e32e75ad548bf9382b26001498` |
| `resources/native/beichen-approved-file.exe` | `ccdaaa7181062e3c9e14a1b3fe036b10c475bc325208ace001fa9b5bac9f8d02` |
| `resources/search-tools/rg.exe` | `14231169855ec5205cf5a1b6f1db358ff4aed4247c86b69ce8aae647c77f6680` |
| `resources/search-tools/fd.exe` | `d67d27a8e375ed7e9bca2b506a9dd5082bc24547aeba908b863f6f8b8ab0c3b9` |

两个原生助手由 `npm run prepare:sandbox` 从 `native/` 与 `electron/escalations/` 的 C# 源码编译，每次编译的字节不同（编译器写入时间戳与模块 ID），因此只与同一次构建的产物对照。更新这些源码后必须重新运行 `prepare:sandbox`：旧助手会被应用识别并拒绝（“隔离的原生 PowerShell 不可用”）。

## 4. 本轮集成中修复的问题

- 打包构建未包含工作树外文件审批助手；`prepare:sandbox` 现在构建两个助手，`build.extraResources` 包含它，单元测试保证二者一致。
- 无法解析 Documents 时首窗口不再挂起，依次改用主目录与临时目录。
- 16 个桌面测试失败时仍以 0 退出；现在全部以非零码退出，并由 `tests/desktop-exit-codes.test.mjs` 守护。由此暴露并修复了两处过时断言。
- 对比度：Diff 注释在着色行上为 4.09:1，范围按钮为 4.32:1；32 个画面现全部不低于 4.5:1，视觉测试也开始断言改动页。
- 合并冲突与交互：重复实现的单实例、崩溃恢复与错误边界各保留一份；Ctrl+Shift+M 指向新的权限菜单；首帧包从 514 kB 降到 496 kB（计划卡与生效规则按需加载，相关文案拆分）；Web 设置测试改为验证就地切换下的 Plan 拒绝；离屏 Diff 的滚轮输入先移动指针并等待两帧。
- README 中“支持软件多开”“不是安全沙箱、会加载 Pi 扩展”的说法已按现状更正。

## 5. 尚未完成的事项

需要真实供应商或外部账户授权（保持开放，矩阵中附有离线证据）：S01–S04、S23、T12、G13、G15–G17、O03、O14、W19。

需要其他平台或环境：E02（Linux）、E03（macOS）、E13（WSL/容器）、E14（SSH）、T11（WSL2 持久 PTY）。

其余开放项与已知限制：

- 沙箱每条命令都新建 AppContainer：空工作树约 0.9 秒，另加每个文件约 0.2 毫秒（目标 P95 < 300 ms 需要稳定的每工作树能力 SID、增量链接检查和常驻 Shell，属于重新设计）；工作树内的链接仍一律拒绝。
- 加固的 Git 入口尚未覆盖 automations、git-publish、checkout-delta、workflows/integration、indexing、branch-review 与 checkpoints 中的调用（指针保护与冻结限制了影响）；被冻结的工作树还没有界面标记与修复操作。
- 权限规则只有用户级，尚无按项目的规则与从 Claude/Codex 设置导入；`/plan` 尚未改为“以任务进入 Plan”，压缩后不会重新注入计划，Plan 下仍拒绝所有 PowerShell。
- Mission 在应用重启后的自动续跑、收件箱中的重新规划/升级决定尚未实现；收件箱“合并到项目”只有单元与集成测试，缺桌面测试。
- 快捷键不可自定义；在 AltGr 布局上 Ctrl+Alt+M 不可用（可用命令中心或双击标签页）。
- 首帧包余量约 4 kB，新增首帧代码需要按 `src/app/deferredUi.tsx` 的方式延迟加载。
- 矩阵中其余开放项：T15、G01、O13、E17、W06、V05（终端配色）、V08（部分动效）、V09（物理 60 Hz 显示器采样）。

## 6. 约束（保持有效）

- 不部署本地模型；真实供应商、外部账户与远程推送需要用户单独授权。
- Pi 子进程始终以 `--no-approve` 启动（`tests/project-trust.test.mjs` 守护）。
- Stop 顺序：onStopRequested 立即冻结审批与回答 → Pi 应用中止 → onStopAborted 再结算会释放工具调用的项。
- 权限依据来自实际 Pi 会话 ID、规范化目录与代次。
- 不清理 `C:\Users\35439\.codex` 与 `C:\Users\35439\Desktop\.codex`；会话迁移、归档或删除需明确授权并先做可读备份。
- Windows 上的递归移动或删除先解析绝对路径并确认位于自己创建的临时目录内。
- GPU 测试保持原分辨率、帧率、色深与画质，每次重新确认设备。
