import type { Locale } from "../types.ts";

/**
 * Every setting the Settings center shows, with its copy in both languages. The rows read their label and
 * description from here, and the search box filters this list (label, description and keywords, in both
 * languages), so a setting can never be on a page but missing from search, or the other way round.
 */
export type SettingsPageId = "general" | "appearance" | "layout" | "models" | "agent" | "keyboard" | "plugins" | "about";

export const SETTINGS_PAGES: readonly SettingsPageId[] = ["general", "appearance", "layout", "models", "agent", "keyboard", "plugins", "about"];

export interface Copy { zh: string; en: string }

export interface SettingEntry {
  id: string;
  page: SettingsPageId;
  label: Copy;
  description?: Copy;
  /** Extra search words in either language (synonyms, old names). */
  keywords?: string;
}

/** Old tab ids that App.tsx, the command center and tests still open, and where they land now. */
export const SETTINGS_ALIASES: Readonly<Record<string, { page: SettingsPageId; anchor?: string }>> = {
  performance: { page: "models", anchor: "models.profile" },
  context: { page: "agent", anchor: "agent.contextPolicy" },
  safety: { page: "agent", anchor: "agent.controls" },
  web: { page: "agent", anchor: "agent.web" },
  guide: { page: "about", anchor: "about.guide" },
  shortcuts: { page: "keyboard" },
};

export function resolveSettingsTab(tab: string): { page: SettingsPageId; anchor?: string } {
  if ((SETTINGS_PAGES as readonly string[]).includes(tab)) return { page: tab as SettingsPageId };
  return SETTINGS_ALIASES[tab] ?? { page: "general" };
}

export const PAGE_COPY: Record<SettingsPageId, { title: Copy; description: Copy }> = {
  general: {
    title: { zh: "通用", en: "General" },
    description: { zh: "语言、发送方式、工作区与通知。", en: "Language, sending, workspace and notifications." },
  },
  appearance: {
    title: { zh: "外观", en: "Appearance" },
    description: { zh: "主题、强调色、字体和字号。", en: "Theme, accent color, fonts and sizes." },
  },
  layout: {
    title: { zh: "布局", en: "Layout" },
    description: { zh: "工作台上显示什么，以及显示在哪里。", en: "What the workbench shows, and where." },
  },
  models: {
    title: { zh: "模型", en: "Models" },
    description: { zh: "模型接入、本窗口的模型和思考强度、回应风格。", en: "Model access, this window's model and effort, and the response profile." },
  },
  agent: {
    title: { zh: "权限与安全", en: "Permissions & safety" },
    description: { zh: "权限模式、安全边界、规则、上下文和联网工具。", en: "Permission mode, what protects you, rules, context and web tools." },
  },
  keyboard: {
    title: { zh: "键盘", en: "Keyboard" },
    description: { zh: "查看并修改快捷键。点按一个快捷键即可录制新的组合键。", en: "Review and change shortcuts. Click a shortcut to record a new key combination." },
  },
  plugins: {
    title: { zh: "插件与扩展", en: "Plugins and extensions" },
    description: { zh: "主题、命令、技能和扩展。", en: "Themes, commands, skills and extensions." },
  },
  about: {
    title: { zh: "关于", en: "About" },
    description: { zh: "版本、诊断信息、使用指南和重置。", en: "Version, diagnostics, user guide and reset." },
  },
};

const c = (zh: string, en: string): Copy => ({ zh, en });

export const SETTINGS_CATALOG: readonly SettingEntry[] = [
  // General
  { id: "general.locale", page: "general", label: c("界面语言", "Language"),
    description: c("菜单、提示和设置使用的语言。", "Used for menus, notices and settings."), keywords: "language locale 中文 english 语言" },
  { id: "general.sendKey", page: "general", label: c("发送消息", "Send messages with"),
    description: c("选择 Ctrl+Enter 时，Enter 只换行。", "With Ctrl+Enter, Enter only adds a new line."), keywords: "enter send submit newline 回车 换行 发送" },
  { id: "general.workspace", page: "general", label: c("工作区", "Workspace"),
    description: c("这个窗口读写的文件夹。", "The folder this window reads and writes."), keywords: "folder directory cwd project 文件夹 目录 项目" },
  { id: "general.newWindow", page: "general", label: c("新窗口", "New window"),
    description: c("在另一个窗口里使用独立的项目和模型。", "Use a separate project and model in another window."), keywords: "window 窗口" },
  { id: "general.restoreLastSession", page: "general", label: c("启动时恢复上次会话", "Restore last session on launch"),
    description: c("重新打开工作区时自动回到上次的会话。", "Reopen your last active session when returning to a workspace."),
    keywords: "restore last session launch startup resume reopen 恢复会话 恢复上次会话 启动 续接 上次" },
  { id: "general.followUp", page: "general", label: c("运行中发送消息时", "Sending while a turn runs"),
    description: c("“立即发送”在当前步骤后生效，“排队”等这一回合结束。", "Steer applies after the current step; Queue waits for the turn."), keywords: "steer queue follow up 插话 排队 引导" },
  { id: "general.preventSleep", page: "general", label: c("运行时保持唤醒", "Keep the computer awake while running"),
    description: c("回合运行期间不让电脑进入睡眠。", "Stops the computer from sleeping while a turn runs."), keywords: "sleep power awake 睡眠 电源" },
  { id: "general.setup", page: "general", label: c("首次设置", "Setup"),
    description: c("重新设置语言、模型和项目文件夹。", "Go through language, model and folder setup again."), keywords: "first run onboarding welcome 引导 欢迎 向导" },
  { id: "general.backup", page: "general", label: c("导出或导入设置", "Export or import settings"),
    description: c("把外观、布局和快捷键存成文件，或从文件恢复。", "Save your appearance, layout and shortcuts to a file, or restore them."), keywords: "export import backup json 备份 导出 导入" },
  { id: "general.notifications", page: "general", label: c("通知", "Notifications"),
    description: c("北辰 Pi 不在最前面时，用 Windows 通知提醒你。", "Show a Windows notification when 北辰 Pi is not the window in front."), keywords: "notify alert 提醒 系统通知" },
  { id: "general.quickChat", page: "general", label: c("快捷对话", "Desktop Quick Chat"),
    description: c("在任意应用上用全局快捷键呼出悬浮小窗，快速提问并可升级到主窗口。", "Summon a compact floating window from any app with a global hotkey and promote into the main window."),
    keywords: "quick chat hotkey global shortcut floating always on top 快捷对话 快捷 全局快捷键 悬浮 置顶" },

  // Appearance
  { id: "appearance.theme", page: "appearance", label: c("主题", "Theme"),
    description: c("内置主题和插件提供的主题。", "Built-in themes and themes from plugins."), keywords: "theme dark light colour color palette 深色 浅色 配色 黑曜 纸张 obsidian paper" },
  { id: "appearance.followSystem", page: "appearance", label: c("跟随系统", "Follow the system"),
    description: c("Windows 切换深色或浅色模式时，跟着换主题。", "Switch themes when Windows switches between dark and light mode."), keywords: "system auto dark light 自动 深色 浅色" },
  { id: "appearance.lightTheme", page: "appearance", label: c("浅色模式下", "In light mode"),
    description: c("系统为浅色时使用的主题。", "The theme used while the system is light.") },
  { id: "appearance.darkTheme", page: "appearance", label: c("深色模式下", "In dark mode"),
    description: c("系统为深色时使用的主题。", "The theme used while the system is dark.") },
  { id: "appearance.accent", page: "appearance", label: c("强调色", "Accent color"),
    description: c("用于焦点、选中项和主要按钮。", "Used for focus, selection and the primary button."), keywords: "accent colour color highlight 颜色 主色 高亮" },
  { id: "appearance.uiFont", page: "appearance", label: c("界面字体", "Interface font"),
    description: c("留空使用系统默认字体。", "Leave empty for the system default."), keywords: "font typeface family 字体 字型" },
  { id: "appearance.uiFontSize", page: "appearance", label: c("界面字号", "Interface text size"),
    description: c("对话正文比界面文字大一级。", "Conversation text is one step larger."), keywords: "font size text zoom 字号 文字大小 字体大小" },
  { id: "appearance.codeFont", page: "appearance", label: c("代码字体", "Code font"),
    description: c("代码块、差异和终端使用的等宽字体。", "The monospace font for code, diffs and the terminal."), keywords: "monospace mono font 等宽 字体" },
  { id: "appearance.codeFontSize", page: "appearance", label: c("代码字号", "Code text size"),
    description: c("代码块、差异和终端的字号。", "Text size for code, diffs and the terminal."), keywords: "font size code 字号 字体大小" },
  { id: "appearance.lineHeight", page: "appearance", label: c("行距", "Line spacing"),
    description: c("对话正文的行距。", "Line spacing of conversation text."), keywords: "line height leading 行高" },
  { id: "appearance.density", page: "appearance", label: c("密度", "Density"),
    description: c("行、按钮和标题栏的高度。", "Height of rows, buttons and the title bar."), keywords: "compact comfortable spacious 紧凑 宽松" },
  { id: "appearance.transcriptWidth", page: "appearance", label: c("阅读宽度", "Reading width"),
    description: c("对话栏和输入框的最大宽度。", "Maximum width of the conversation and the composer."), keywords: "width column 宽度" },
  { id: "appearance.motion", page: "appearance", label: c("动画", "Motion"),
    description: c("“跟随系统”遵循 Windows 的“动画效果”设置。", "System follows the Windows animation effects setting."), keywords: "animation reduce motion 动画 减少动态" },
  { id: "appearance.customTheme", page: "appearance", label: c("自定义主题", "Custom theme"),
    description: c("用底色和强调色生成配色，文字对比度不低于 4.5:1。", "Make a palette from two colors; text contrast stays at 4.5:1 or more."),
    keywords: "custom theme builder generate export 自定义 生成 导出" },

  // Layout
  { id: "layout.preset", page: "layout", label: c("布局预设", "Layout preset"),
    description: c("一次设置下面的多项。之后仍可逐项调整。", "Sets several of the options below at once. You can still change each one."),
    keywords: "focus standard pro knowledge work writing research preset 专注 标准 专业 知识工作 写作 研究" },
  { id: "interface.composer.permission", page: "layout", label: c("权限模式", "Permission mode"),
    description: c("在输入框里显示权限模式按钮。", "Show the permission mode button in the composer."), keywords: "composer 输入框 输入舱" },
  { id: "interface.composer.model", page: "layout", label: c("模型和思考强度", "Model and effort"),
    description: c("在输入框里显示模型选择。", "Show the model picker in the composer."), keywords: "composer 输入框 输入舱" },
  { id: "interface.composer.context", page: "layout", label: c("上下文用量", "Context usage"),
    description: c("在输入框里显示上下文圆环。", "Show the context ring in the composer."), keywords: "composer tokens ring 输入框 圆环" },
  { id: "interface.composer.tokenRate", page: "layout", label: c("生成速度", "Generation speed"),
    description: c("在输入框里显示每秒 token 数。", "Show tokens per second in the composer."), keywords: "tok/s token rate 速度" },
  { id: "interface.breadcrumb", page: "layout", label: c("标题栏路径", "Title bar path"),
    description: c("在标题栏显示“项目 › 分支 · 环境”。", "Show project › branch · environment in the title bar."), keywords: "breadcrumb branch 面包屑 分支" },
  { id: "interface.runContext", page: "layout", label: c("运行环境条", "Run context strip"),
    description: c("在输入框上方显示环境、工作树和网络。", "Show environment, worktree and network above the composer."), keywords: "environment worktree network 环境 工作树 网络" },
  { id: "interface.inspectorAutoOpen", page: "layout", label: c("自动打开检视器", "Open the inspector automatically"),
    description: c("回合产生改动、文件或浏览器检查时打开。", "When a turn produces changes, files or a browser check."), keywords: "inspector panel 检视器 检查器 面板" },
  { id: "layout.inspectorSide", page: "layout", label: c("检视器位置", "Inspector side"),
    description: c("检视器显示在对话的哪一侧。", "Which side of the conversation the inspector sits on."), keywords: "inspector left right 检视器 检查器 左 右" },
  { id: "interface.toolDetail", page: "layout", label: c("工具调用详情", "Tool activity detail"),
    description: c("对话里的工具调用默认显示多少。", "How much of the tool activity the conversation shows."), keywords: "tools collapsed summary detailed 折叠 摘要 详细" },
  { id: "interface.timestamps", page: "layout", label: c("时间", "Timestamps"),
    description: c("消息旁的时间。", "Times next to messages."), keywords: "time 时间戳" },
  { id: "interface.welcomeSuggestions", page: "layout", label: c("新会话建议", "Suggestions in new sessions"),
    description: c("空白会话页面上的三条提示。", "Three prompt ideas on an empty session."), keywords: "empty welcome prompt 空白 欢迎" },
  { id: "layout.reset", page: "layout", label: c("恢复默认布局", "Reset the layout"),
    description: c("恢复面板宽度、位置和本页所有选项。", "Restores pane widths, positions and every option on this page."), keywords: "reset default 重置 恢复" },

  // Models
  { id: "models.access", page: "models", label: c("连接方式", "Connect with"),
    description: c("用会员订阅或 API 密钥连接模型服务。", "Connect a model provider with a subscription or an API key."), keywords: "model access 模型接入 provider login subscription api key oauth 登录 订阅 密钥 服务商" },
  { id: "models.connection", page: "models", label: c("连接", "Connection"), keywords: "sign in login disconnect 登录 断开" },
  { id: "models.windowModel", page: "models", label: c("新会话的默认模型", "Default for new sessions"),
    description: c("输入框里的模型按钮只改变当前会话。", "The model button in the composer changes only the current session."), keywords: "model default 模型 默认" },
  { id: "models.effort", page: "models", label: c("思考强度", "Effort"),
    description: c("模型在回答前思考多少。", "How much the model thinks before it answers."), keywords: "thinking reasoning effort 思考 推理" },
  { id: "models.customApi", page: "models", label: c("自定义 API", "Custom APIs"),
    description: c("接入兼容 OpenAI、Anthropic 或 Google 协议的服务。", "Add a service that speaks the OpenAI, Anthropic or Google protocol."), keywords: "custom api endpoint base url local 自定义 接口 本地" },
  { id: "models.privacyMode", page: "models", label: c("算力与隐私模式", "Compute & privacy mode"),
    description: c("在纯本地离线、智能混合与云端模式间切换，并控制 5 路离线硬锁。", "Switch between Air-Gapped local, Hybrid and Cloud modes with 5-way offline locks."),
    keywords: "air gap air-gap airgap offline local privacy shield hybrid cloud 离线 纯本地 隐私 混合 算力" },
  { id: "models.localRadar", page: "models", label: c("本机推理引擎雷达", "Local inference radar"),
    description: c("按需扫描 Ollama、LM Studio、llama.cpp、vLLM 与 SGLang 回环服务并一键接入。", "Scan loopback Ollama, LM Studio, llama.cpp, vLLM and SGLang servers on demand and adopt in one click."),
    keywords: "radar local engine ollama lm studio lmstudio llama.cpp vllm sglang loopback vram 雷达 本地 本机 引擎 推理 扫描 显存" },
  { id: "models.router", page: "models", label: c("智能模型路由", "Smart model router"),
    description: c("为侧边问答、标题生成、上下文压缩与快速检索指定轻量或本地模型及自动回退链。", "Route side chat, title generation, compaction and fast queries to fast or local models with ordered fallbacks."),
    keywords: "router routing fallback side chat btw title compaction fast query 路由 智能路由 回退 侧边问答 标题 压缩" },
  { id: "models.profile", page: "models", label: c("回复风格", "Response profile"),
    description: c("智能体怎样汇报进度，以及回合结束后保留多少思考。", "How the agent reports progress, and how much reasoning it keeps after a turn."),
    keywords: "performance profile mode balanced thorough quiet 均衡 深入 安静 性能 模式 风格" },

  // Agent
  { id: "agent.permissionMode", page: "agent", label: c("默认权限模式", "Default permission mode"),
    description: c("新窗口和未单独设置的文件夹使用它。“计划”按会话选择。", "New windows and folders without their own setting use this. Plan is per session."),
    keywords: "permission approval manual auto accept edits 权限 审批 手动 自动" },
  { id: "agent.safety", page: "agent", label: c("保护机制如何运作", "How protection works"),
    description: c("沙箱怎样限制命令，哪些内容以你的账户权限运行。", "How the sandbox limits commands and what runs with your own rights."),
    keywords: "safety sandbox network security 安全 沙箱 沙盒 边界 联网" },
  { id: "agent.controls", page: "agent", label: c("安全控制", "Safety controls"),
    description: c("解锁跳过逐项审批、项目信任、权限规则、沙箱工具和设置文件。", "Unlock bypass permissions, project trust, permission rules, sandbox tools and the settings file."),
    keywords: "safety bypass trust rules allow ask deny sandbox toolchain 安全 信任 规则 允许 询问 拒绝 沙箱 沙盒 沙箱工具 沙盒工具 解锁" },
  { id: "agent.contextPolicy", page: "agent", label: c("精简旧的工具输出", "Trim old tool output"),
    description: c("长会话中压缩较早回合的大段输出。", "Shortens large output from earlier turns in long sessions."), keywords: "context compaction tokens 上下文 压缩" },
  { id: "agent.contextTarget", page: "agent", label: c("目标长度", "Target size"),
    description: c("精简后希望保留的上下文长度。", "The context size to aim for after trimming."), keywords: "context target tokens 上下文 目标" },
  { id: "agent.web", page: "agent", label: c("联网工具", "Web tools"),
    description: c("智能体可以搜索和读取哪些网站。", "Which websites the agent may search and read."), keywords: "web search fetch browser evidence 联网 搜索 网页 来源" },
  { id: "agent.suggestions", page: "agent", label: c("下一步建议", "Next-step suggestions"),
    description: c("回合结束后在输入框里给出一条可采用的建议。", "After a turn, offer one suggestion you can accept in the composer."), keywords: "suggestion ghost 建议" },

  // Keyboard
  { id: "keyboard.shortcuts", page: "keyboard", label: c("快捷键", "Shortcuts"),
    description: c("点按一个快捷键录制新的组合键。", "Click a shortcut to record a new key combination."),
    keywords: "keyboard shortcuts keybindings hotkeys side chat btw inspector 键盘 快捷键 热键 侧边问答 侧聊 检视器 检查器" },
  { id: "keyboard.reset", page: "keyboard", label: c("全部恢复默认", "Reset all shortcuts"),
    description: c("撤销所有自定义的快捷键。", "Undo every shortcut you changed."), keywords: "reset 重置" },

  // Plugins
  { id: "plugins.manager", page: "plugins", label: c("插件", "Plugins"),
    description: c("启用、停用和安装插件。", "Enable, disable and install plugins."), keywords: "plugin extension theme customize 插件 扩展 自定义" },
  { id: "plugins.restricted", page: "plugins", label: c("受限模式", "Restricted mode"),
    description: c("关闭所有插件中会运行代码的部分，包括扩展和 MCP 服务器。", "Turns off every plugin part that runs code (extensions and MCP servers)."), keywords: "restricted safe plugin 受限 安全 插件" },
  { id: "plugins.commands", page: "plugins", label: c("斜杠命令和技能", "Slash commands and skills"),
    description: c("从提示模板、技能和扩展加载的命令。", "Commands loaded from prompt templates, skills and extensions."), keywords: "slash commands skills prompts 斜杠 命令 技能" },

  // About
  { id: "about.version", page: "about", label: c("版本", "Version"), keywords: "version update engine pi 版本 更新 引擎" },
  { id: "about.privacy", page: "about", label: c("隐私", "Privacy"),
    description: c("北辰 Pi 不收集使用数据，只向你选择的模型服务发送请求。", "北辰 Pi collects no usage data and sends requests only to the model provider you chose."), keywords: "privacy telemetry data 隐私 遥测 数据" },
  { id: "about.guide", page: "about", label: c("使用指南", "User guide"),
    description: c("每种回复风格做什么、适合什么任务。", "What each response profile does and which tasks it suits."), keywords: "guide help modes manual 指南 帮助 说明" },
  { id: "about.diagnostics", page: "about", label: c("诊断信息", "Diagnostics"),
    description: c("复制版本和设置摘要，反馈问题时附上。", "Copy the version and a settings summary for a report."), keywords: "diagnostics debug report support logs 诊断 反馈 日志" },
  { id: "about.updates", page: "about", label: c("更新", "Updates"),
    description: c("更新需要手动进行：请从发布页下载新版本。", "Updates are manual. Download new versions from the release page."), keywords: "update upgrade release download version 更新 升级 下载 发布" },
  { id: "about.reset", page: "about", label: c("重置所有偏好", "Reset all preferences"),
    description: c("外观、布局和快捷键恢复默认；模型、权限和会话不变。", "Appearance, layout and shortcuts return to defaults; models and sessions stay."),
    keywords: "reset default 重置 默认" },
  { id: "about.license", page: "about", label: c("许可", "License"),
    description: c("北辰 Pi 以 MIT 许可发布，基于 Pi 编码智能体。", "北辰 Pi is released under the MIT license and builds on the Pi coding agent."), keywords: "license licence mit 许可 开源" },
  { id: "about.author", page: "about", label: c("作者", "Author"), keywords: "author bilibili b站 作者" },
];

export const settingEntry = (id: string) => SETTINGS_CATALOG.find((entry) => entry.id === id);

export const copyOf = (value: Copy | undefined, locale: Locale) => value?.[locale] ?? "";

/** Lower-cases and drops spacing and punctuation differences, so "ctrl + k" finds "Ctrl+K". */
const fold = (value: string) => value.toLowerCase().replace(/[\s+·,，。、:：()（）\-_/]+/g, " ").trim();

export interface SearchableEntry extends SettingEntry { extra?: string }

/** Entries matching every word of the query, best first: label matches, then description, then keywords. */
export function searchSettings(query: string, entries: readonly SearchableEntry[] = SETTINGS_CATALOG): SearchableEntry[] {
  const words = fold(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  const scored: Array<{ entry: SearchableEntry; score: number }> = [];
  for (const entry of entries) {
    const label = fold(`${entry.label.zh} ${entry.label.en}`);
    const description = fold(`${entry.description?.zh ?? ""} ${entry.description?.en ?? ""}`);
    const keywords = fold(`${entry.keywords ?? ""} ${entry.extra ?? ""} ${PAGE_COPY[entry.page].title.zh} ${PAGE_COPY[entry.page].title.en}`);
    let score = 0;
    let all = true;
    for (const word of words) {
      if (label.includes(word)) score += label.split(" ").some((token) => token.startsWith(word)) ? 4 : 3;
      else if (description.includes(word)) score += 2;
      else if (keywords.includes(word)) score += 1;
      else { all = false; break; }
    }
    if (all) scored.push({ entry, score });
  }
  return scored.sort((one, two) => two.score - one.score || SETTINGS_PAGES.indexOf(one.entry.page) - SETTINGS_PAGES.indexOf(two.entry.page))
    .map((item) => item.entry);
}
