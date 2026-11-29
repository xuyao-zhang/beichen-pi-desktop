# 北辰 Pi 插件 / Plugins

插件（plugin）是一个带 `beichen-plugin.json` 清单（manifest）的文件夹。它可以为北辰 Pi 添加主题（themes）、斜杠命令（commands）、
技能（skills）、提示模板（prompt templates）、快捷键（keybindings）、设置（settings），以及会执行代码的 Pi 扩展（extensions）
和 MCP 服务器（MCP servers）。插件在 **自定义 › 插件**（Customize › Plugins）中管理；设置中心只放一个跳转链接。

A plugin is a folder with a `beichen-plugin.json` manifest. Declarative parts (themes, commands, skills, prompt templates,
keybindings, settings) need no approval. Executable parts (Pi extensions, MCP servers, skill folders that ship scripts) are
disclosed and approved first, pinned to a hash of the whole folder, and turned off by restricted mode.

---

## 1. 文件夹结构 / Folder layout

```
my-kit/                      ← 文件夹名必须等于 id
  beichen-plugin.json        ← 清单（≤ 64 KB，UTF-8 JSON）
  icon.svg                   ← 可选，PNG 或 SVG，≤ 128 KB，以 <img> 显示在 24 px 中性底块中
  commands/review.md         ← 命令正文（UTF-8 Markdown，≤ 64 KB）
  prompts/fix.md             ← 提示模板文件夹（--prompt-template）
  skills/release-notes/SKILL.md   ← 技能文件夹（--skill）
  ext/index.ts               ← Pi 扩展入口（可执行）
  mcp/server.mjs             ← MCP 服务器脚本（可执行）
```

规则（每次加载、启用和安装时都会检查）：

- 清单中的路径都是相对路径，用 `realpath` 解析后必须仍在插件文件夹内；不允许绝对路径、`..`、`\\?\` 或 UNC 网络路径。
- 整个插件文件夹里 **不允许任何链接**：符号链接（symlink）、联接点（junction）及其他重解析点都会被拒绝，即使指向文件夹内部。
- 不允许 Windows 保留设备名（`CON`、`NUL`、`COM1`…）、备用数据流（`name:stream`）、以点或空格结尾的名字、只差大小写的同名路径。
- 上限：整个文件夹 64 MB / 4000 项 / 16 层；扩展入口 4 MB；命令文件 64 KB。

## 2. 清单参考 / Manifest reference

`schemaVersion` 为 1，**严格模式**：任何未知键都是错误，并带 JSON 指针（JSON pointer，例如 `/contributes/themes/0/extra`）。

| 键 Key | 必填 | 说明 |
|---|---|---|
| `schemaVersion` | 是 | 必须为 `1` |
| `id` | 是 | `^[a-z0-9][a-z0-9-]{1,63}$`；`beichen-` 前缀保留给内置插件；必须等于文件夹名；跨所有范围唯一（重复的第二个报错） |
| `version` | 是 | 语义化版本 `x.y.z`（可带预发布标签） |
| `name` | 是 | 1–80 字符；可本地化（§2.0） |
| `description` | 是 | 1–280 字符；可本地化 |
| `author` | 否 | `{ "name": "…", "url": "https://…" }` |
| `homepage` | 否 | 必须是 `https://` 地址 |
| `icon` | 否 | 相对路径，`.png` 或 `.svg` |
| `hostVersion` | 否 | 北辰 Pi 版本范围（`>=1.9.0 <2.0.0`、`^1.9.0`、`~1.9.2`、`1.x`、`a || b`）；不满足时状态为「版本不兼容」 |
| `capabilities` | 条件 | 有任何可执行内容时必填；见 §4 |
| `contributes` | 否 | 见下表 |

`contributes`：

| 键 | 形状 | 效果 |
|---|---|---|
| `themes` | `[{ id, label, mode: "light"\|"dark", tokens: { "--wb-…": colour } }]` | 出现在外观主题库中，id 为 `plugin:<pluginId>/<themeId>` |
| `commands` | `[{ id, title, description?, argumentHint?, file }]` | 斜杠命令 `/<pluginId>:<id>`；正文中的 `$ARGUMENTS` 替换为命令后的文字 |
| `promptTemplates` | `string[]`（文件夹） | 以 `--prompt-template <folder>` 交给 Pi |
| `skills` | `string[]`（文件夹） | 以 `--skill <folder>` 交给 Pi |
| `keybindings` | `[{ command, key }]` | `command` 必须是本插件的命令 id；`key` 如 `"ctrl+shift+u"` |
| `settings` | `[{ key, type: "string"\|"number"\|"boolean"\|"enum", title, description?, default, enum?, sensitive? }]` | 在插件详情页显示设置表单，值由宿主保存为 `<pluginId>.<key>` |
| `extensions` | `[{ id, entry, tools? }]` | **可执行**：以 `--extension <entry>` 交给 Pi；`tools` 列出扩展注册的工具名，宿主把它们加入 Pi 的 `--tools` 白名单 |
| `mcpServers` | `[{ id, command, args?, env? }]` | **可执行**：以 `<pluginId>.<serverId>` 注册到现有的 MCP 网关 |

### 2.0 本地化文字 / Localized text

`name`、`description`、命令的 `title` / `description`、设置的 `title` / `description` 和主题的 `label` 可以是一个字符串，
也可以是 `{ "en": "…", "zh": "…" }`。只允许 `en` 和 `zh` 两个键，值必须是非空字符串，至少提供一个。界面按当前语言显示：
先用当前语言，没有就用英文，再没有就用中文；切换语言立即生效，无需重新加载。不要把两种语言拼进同一个字符串（例如 "Git helpers · Git 助手"）。

Display fields accept a string or `{ "en": "…", "zh": "…" }` (only en/zh, non-empty, at least one). The UI shows the current
language, falling back to English, then Chinese; a language switch applies at once. The snapshot keeps English-first strings and
an `i18n` map; `localizeSnapshot()` in `src/plugins/localize.ts` resolves it.

```json
"name": { "en": "Git helpers", "zh": "Git 助手" },
"contributes": { "themes": [{ "id": "linen", "label": { "en": "Linen", "zh": "亚麻" }, "mode": "light", "tokens": { "--wb-canvas": "#fbf8f3" } }] }
```

### 2.1 完整示例 / Full example

```json
{
  "schemaVersion": 1,
  "id": "night-ink",
  "version": "1.2.0",
  "name": { "en": "Night Ink", "zh": "夜墨" },
  "description": { "en": "A dark theme, review prompts and a read-only Git MCP server.", "zh": "深色主题、审查提示和只读的 Git MCP 服务器。" },
  "author": { "name": "Example", "url": "https://example.com" },
  "homepage": "https://example.com/night-ink",
  "icon": "icon.svg",
  "hostVersion": ">=1.9.0 <3.0.0",
  "capabilities": ["fs.read.workspace", "mcp.stdio"],
  "contributes": {
    "themes": [{
      "id": "night-ink", "label": "Night Ink", "mode": "dark",
      "tokens": { "--wb-canvas": "#0f1115", "--wb-raised": "#171a20", "--wb-text": "#e6e8ee", "--wb-muted": "#b8bcc8", "--wb-meta": "#9aa0ae" }
    }],
    "commands": [{ "id": "review", "title": "Review the diff", "argumentHint": "[path]", "file": "commands/review.md" }],
    "skills": ["skills"],
    "keybindings": [{ "command": "review", "key": "ctrl+shift+u" }],
    "settings": [
      { "key": "tone", "type": "enum", "enum": ["neutral", "formal"], "default": "neutral", "title": "Tone" },
      { "key": "token", "type": "string", "default": "", "title": "API token", "sensitive": true }
    ],
    "mcpServers": [{ "id": "git", "command": "node", "args": ["mcp/server.mjs"], "env": { "API_TOKEN": "${setting:token}" } }]
  }
}
```

### 2.2 主题 / Themes

- 只能设置调色板角色：`--wb-canvas`、`--wb-sidebar`、`--wb-panel`、`--wb-raised`、`--wb-hover`、`--wb-selected`、`--wb-border`、
  `--wb-strong-border`、`--wb-text`、`--wb-muted`、`--wb-meta`、`--wb-accent`（及 `-hover`、`-text`、`-ink`、`-fg`、`-soft`）、`--wb-focus`、
  `--wb-link`、`--wb-selection`、`--wb-quote`、`--wb-scroll-thumb`、`--wb-overlay`、`--wb-bubble`、`--wb-titlebar`、`--wb-border-hover`、
  代码色（`--wb-code-*`、`--wb-inline-code-*`、`--wb-code-header`）、提示框色（`--wb-tooltip-*`）和语法色（`--wb-syn-*`）。
- **状态色不可覆盖**：`--wb-good`、`--wb-wait`、`--wb-fail`、`--wb-info`（以及 warning / danger / success）。失败永远不会被染成"安全"的颜色。
- 值只能是 `#hex`、`rgb()`、`hsl()`、`oklch()` 字面量，最长 64 字符；拒绝 `var(`、`env(`、`attr(`、`url(`、`image-set`、`calc(`、`expression`。
- **加载时检查对比度**（WCAG 2.x）：正文 / 次要 / 元信息文字在每个表面上 ≥ 4.5:1，强调色上的文字 ≥ 4.5:1，代码与语法色在代码底色上 ≥ 4.5:1，
  输入框边框与焦点色 ≥ 3:1；主题没设置的角色按同模式的默认调色板计算。除选区、滚动条和遮罩外，颜色必须不透明。不合格的主题被拒绝，并指出具体的 token。
- 项目插件（§3）的主题 **永远不会出现在主题库中**，打开一个仓库不能改变应用外观。
- 主题的 `label` 是主题自己的名字（如「子夜高对比」/ "Midnight Contrast"），不是插件名；主题库按当前语言显示它。
  The theme `label` is the theme's own name, resolved for the interface language; the gallery shows it, not the plugin name.

### 2.3 命令 / Commands

- 斜杠菜单与命令中心都显示 `/<pluginId>:<id>`；当裸命令名（`/review`）只属于一个插件且不与内置或 Pi 命令重名时，也可以直接输入裸名。
- 选择命令、输入 `/<pluginId>:<id> 参数` 后回车、或按插件快捷键，都只会把正文 **插入输入框**（`$ARGUMENTS` 被替换；正文里没有 `$ARGUMENTS` 时参数追加在末尾）。
  插件命令 **从不自动发送**，你读过之后再发送。

### 2.4 快捷键 / Keybindings

- 只能绑定本插件的命令。按键必须含 Ctrl 或 Alt（功能键 F1–F12 除外）。
- 使用 Ctrl+Alt 会得到警告：在波兰语、德语等键盘布局上它等于 AltGr，输入字符时也会触发。请用 Ctrl+Shift。内置插件不带 Ctrl+Alt 快捷键。
- 受保护的按键永远不能绑定：Esc、Enter、Ctrl+C/V/X/Z/A/Y/W/Q/R、Ctrl+K、Ctrl+Shift+M、Ctrl+Shift+Z、Ctrl+Shift+I、F5、F6、Shift+F6、F11、F12、Alt+F4。
- 与内置快捷键、你的自定义快捷键（Settings › Keyboard）或更早加载的插件冲突的绑定会被忽略，并在插件详情页「快捷键冲突」中列出。用户永远优先。

### 2.5 技能与提示模板 / Skills and prompt templates

- 只含 Markdown 的文件夹是声明式的。**含任何非 Markdown 文件（脚本、二进制）的文件夹被视为可执行**：需要 `capabilities`、披露与批准，受限模式下关闭，项目插件中被拒绝。
- 插件技能不能在 `SKILL.md` 中声明 `allowed-tools`（预先批准工具），也不能改变权限模式或规则；声明了就报错。
- 每个命令和技能的全文都显示在详情页「提供的内容」中，可展开阅读；启用可执行插件时的披露对话框也附上这些文字。

### 2.6 设置 / Settings

- `sensitive: true`（仅限 `string`，默认值必须为空）的值由 Electron `safeStorage`（Windows 上为 DPAPI）加密保存，**从不以明文写入 state.json，也从不发送到界面**；
  界面只知道"已保存 / 未设置"。系统凭据存储不可用时无法保存。
- MCP 服务器的 `env` 值可以写 `${setting:<key>}` 引用本插件的设置；不能引用宿主的其他环境变量。

## 3. 位置与范围 / Locations and scopes

| 范围 Scope | 位置 | 说明 |
|---|---|---|
| 内置 Built-in | `resources/plugins/<id>/`（打包后为 `<resources>/plugins/<id>/`，只读） | 声明式内置插件默认启用；可执行的默认关闭 |
| 用户 User | `<userData>/plugins/<id>/` | 「从文件夹安装…」复制到这里；声明式插件安装后启用，可执行插件等待批准 |
| 项目 Project | `<workspace>/.beichen/plugins/<id>/` | 仅当工作区已被信任（现有的项目信任模型）时出现，默认关闭，标为「来自此项目」；**只加载声明式内容**，扩展、MCP 和带脚本的技能一律不运行 |

状态保存在 `<userData>/plugins/state.json`（原子写入，保留 `.bak`）：

```json
{ "version": 1, "enabled": { "my-kit": true },
  "approvals": { "night-ink": { "manifestSha256": "…", "filesSha256": "…", "capabilities": ["fs.read.workspace", "mcp.stdio"], "approvedAt": 0 } },
  "settings": { "night-ink.tone": "formal", "night-ink.token": { "sealed": "…" } },
  "restricted": false }
```

测试永远使用临时 `userData`（`app.setPath("userData", …)`），从不写入真实配置 `%APPDATA%\beichen-pi-desktop`。

## 4. 信任模型 / Trust model

- **声明式**（主题、命令、只含 Markdown 的技能与提示模板、快捷键、设置）：无需批准。
- **可执行**（Pi 扩展、stdio MCP 服务器、带脚本的技能文件夹）：启用时弹出披露对话框，逐项列出入口文件或命令行、声明的能力（用平实的句子），并明确写出
  「在沙箱之外以你的用户权限运行」。默认按钮是「取消」。批准记录清单的 SHA-256、**整个文件夹的树哈希**（排序后的相对路径 + 每个文件内容的 SHA-256）和能力列表。启用时必须带上对话框显示的树哈希（`filesSha256`），并且必须与此刻磁盘上的内容一致，否则拒绝（`plugin_approval_incomplete` / `plugin_approval_mismatch`），插件保持关闭。对话框还显示插件文件夹路径、「未经北辰 Pi 验证」，以及「受限模式会关闭以上全部内容」。
- 每次加载、启用和启动 Pi 时都会从文件内容重新计算哈希，没有按路径、大小或时间戳的缓存（这些都可以伪造）。任何文件变化（包括入口引用的兄弟模块、新增文件）都会让插件回到「需重新审核」，代码不再运行。
- **受限模式**（Customize › Plugins 顶部）：关闭所有可执行内容，不论是否已批准；声明式内容继续生效。被阻止的插件开关显示为关闭且不可用，并注明「受限模式已阻止」。
- 能力词汇（capabilities）：`fs.read.workspace`、`fs.write.workspace`、`fs.read.outside`、`exec.process`、`mcp.stdio`、`mcp.http`、`net.host:<host>`、`env.read:<NAME>`。
  能力是插件作者的 **声明**，用于披露；Pi 扩展和 MCP 进程本身不在沙箱内，宿主不能强制它们只做声明的事。请只安装你信任的插件。
- Pi 始终以 `--no-approve` 启动（项目自己的 `.pi` 设置和扩展不会运行），插件内容只通过上面列出的明确参数传入。

## 5. Pi 接入与重启 / How Pi picks plugins up

- 每个窗口的 Pi 进程启动时，宿主追加：已启用插件的 `--skill` / `--prompt-template` 文件夹；已批准、未受限、非项目插件的 `--extension` 入口，以及它们声明的工具名（加入 `--tools`）。
  只有带工作区工具的 Code 路线加载这些参数（轻量路线和 Chat 不加载）。
- 改变 Pi 参数的操作（启用 / 停用技能或扩展、批准、受限模式、卸载、文件变化后重新加载）会在 **回合之间** 重启该窗口的 Pi：空闲时立即重启，运行中则等本回合结束（`agent_settled`）后重启，会话继续。
  只影响界面的声明式变化（主题、命令、快捷键、设置）立即生效，不重启。
- 已批准插件的 MCP 服务器以 `<pluginId>.<serverId>` 加入 **自定义 › MCP** 的服务器目录（来源标为「Plugin」），无需重启 Pi；和其他服务器一样，每个工具仍需在 MCP 页中单独授权后才会提供给智能体。
  命令为 `node` 时使用应用自带的 Node 运行时，工作目录为插件文件夹。

## 6. 安装、更新、降级、卸载 / Install, update, downgrade, uninstall

- **从文件夹安装…**：选择文件夹 → 完整校验 → 复制到暂存目录 → 再次校验 → 改名为 `<userData>/plugins/<id>`。含链接、无效、`beichen-` 前缀或与其他范围重名的插件被拒绝。
- 同一 id、更高（或相同）版本 = 更新：旧副本先移到 `<userData>/plugin-backups/` 再删除；可执行插件需要重新批准（哈希变了）。
- 同一 id、更低版本 = 降级：需要在对话框中明确确认。
- 用户文件夹中已有一个 **不同** 插件（清单 id 不同或无法读取）时，绝不覆盖。
- **卸载**（仅用户插件）：先移到备份目录，再在确认路径位于备份目录内之后删除；「保留插件数据（设置）」默认不勾选。

## 7. 编写与测试插件 / Build and test a plugin

1. 新建文件夹 `my-kit/`，写 `beichen-plugin.json`（参照 §2.1），文件夹名等于 `id`，不要用 `beichen-` 前缀。
2. 命令正文写在 `commands/*.md`，用 `$ARGUMENTS` 表示命令后输入的文字。
3. 打开 **自定义 › 插件 › 从文件夹安装…**，选择该文件夹。详情页「问题」一栏列出每个错误及其 JSON 指针；修改后点「全部重新加载」。
4. Pi 扩展示例（`ext/index.ts`）：

   ```ts
   export default function (pi: any) {
     pi.registerTool({
       name: "my_kit_ping", label: "Ping", description: "Answers pong.",
       parameters: { type: "object", properties: {}, additionalProperties: false },
       async execute() { return { content: [{ type: "text", text: "pong" }], details: {} }; },
     });
   }
   ```

   在清单中声明 `"extensions": [{ "id": "ping", "entry": "ext/index.ts", "tools": ["my_kit_ping"] }]` 和 `capabilities`。
5. 自动化测试：`node --test tests/plugins-*.test.mjs`（单元）；`npm run build` 后 `node tools/run-desktop-tests.cjs plugins`（桌面验收，使用临时配置和本地回环模型）。

## 8. 内置插件 / Built-ins

| id | 内容 |
|---|---|
| `beichen-themes-classic` | 两套主题：「子夜高对比」Midnight Contrast（深色、高对比）和「亚麻」Linen（柔和浅色），所有文字对比度 ≥ 4.5:1 |
| `beichen-git-helpers` | 命令 `/beichen-git-helpers:review-diff`（审查当前改动）、`:commit-message`（撰写 Conventional Commits 提交说明）、`:explain-test`（解释失败的测试）；双语提示 |
| `beichen-writing` | 技能 `docs-writing`：撰写 README、指南、参考文档和更新日志 |

### 8.1 在「自定义」中怎么显示 / How Customize shows a plugin

- 「提供的内容」每一行用固定图标：命令 `/`（Slash）、快捷键（Keyboard，按键帽 Ctrl · Shift · 字母 + 目标命令的名字）、主题（Palette）、技能（BookOpen）、
  MCP（Plug）、扩展（Cpu）。**不显示 JSON 指针**；只有来自文件的条目才显示文件路径，指针只出现在「问题」里。
  Each row of "What it adds" has one fixed icon; chords are keycaps plus the command's localized title; JSON pointers appear only under Problems.
- 内置插件的图标是单色（`--wb-muted`），放在 32 px 的 `--wb-hover` 方块里；徽章 20 px 高、圆角 4、12/400。会运行代码的插件用 `--wb-wait` 淡色底加 Cpu 图标。
- 开关：开 = 实心轨道加勾，关 = 描边轨道（颜色之外还有形状）。受限模式阻止的插件显示为禁用的开关和「受限模式已阻止」。
  Switch: on is a filled track with a check on the thumb, off is an outline track; a plugin blocked by Restricted mode shows a disabled switch.
- 内置插件不带 Ctrl+Alt 快捷键（AltGr 冲突）。Built-ins ship no Ctrl+Alt chords.

## 9. 接口 / IPC surface (`window.beichen.plugins`)

| 方法 | 说明 |
|---|---|
| `list()` | 当前窗口（含其工作区的项目插件）的 `PluginSnapshot` |
| `describe(id)` | 披露内容：`manifestSha256`、`filesSha256`、`capabilities`、`executables` |
| `setEnabled(id, enabled, approval?)` | 可执行插件需要与 `describe` 结果一致的 `approval`，包括 `filesSha256` |
| `installFromFolder(options?)` | 弹出文件夹选择；返回 `{snapshot, installed}`、`{downgrade}`（再以 `{ confirmDowngrade: token }` 调用确认）或 `null` |
| `uninstall(id, { keepData }?)` | 仅用户插件 |
| `setSetting(key, value)` | `key` 为 `<pluginId>.<key>`；敏感值加密保存 |
| `setRestricted(bool)`、`reload()`、`openFolder(id?)` | |
| `onChanged(listener)` | 任何窗口中的变化都会广播给所有窗口 |

渲染端契约见 `src/plugins/pluginTypes.ts`，主进程实现见 `electron/plugins/`。
