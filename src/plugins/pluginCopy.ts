import type { Locale } from "../types.ts";
import type { PluginCapability, PluginInventoryItem, PluginScope } from "./pluginTypes.ts";

/** Copy for the plugin manager and Customize, written in both languages (sentence case, no ALL CAPS). */
const COPY = {
  zh: {
    title: "插件",
    description: "主题、命令、技能和扩展。内置插件随应用更新。",
    install: "从文件夹安装…",
    more: "更多操作",
    openRoot: "打开插件文件夹",
    reloadAll: "全部重新加载",
    restricted: "受限模式",
    restrictedDescription: "关闭所有会执行代码的插件内容，包括扩展和 MCP。",
    filters: { all: "全部", enabled: "已启用", builtin: "内置", user: "用户", project: "项目" },
    search: "搜索插件",
    empty: "没有符合条件的插件。",
    emptyAll: "还没有插件。从文件夹安装一个，或打开插件文件夹。",
    emptyTitle: "还没有插件",
    emptyHelp: "从文件夹安装一个，或打开插件文件夹。",
    noMatchHelp: "换个关键词或筛选条件试试。",
    scope: { builtin: "内置", user: "用户", project: "来自此项目" } satisfies Record<PluginScope, string>,
    badges: { themes: "主题", commands: "命令", skills: "技能", promptTemplates: "提示", keybindings: "快捷键", settings: "设置", extensions: "扩展", mcpServers: "MCP" },
    changed: "需重新审核",
    problems: (count: number) => `有 ${count} 个问题`,
    restrictedOff: "受限模式已阻止",
    unverified: "未经北辰 Pi 验证 · 来源：",
    restrictedNote: "受限模式下这些内容不会运行。",
    untrusted: "需信任此工作区",
    incompatible: "版本不兼容",
    enable: (name: string) => `启用 ${name}`,
    select: "选择一个插件查看详情。",
    on: "已启用",
    off: "未启用",
    homepage: "主页",
    openFolder: "打开文件夹",
    reload: "重新加载",
    uninstall: "卸载",
    sections: { about: "说明", adds: "提供的内容", permissions: "权限", settings: "设置", problems: "问题", keys: "快捷键冲突" },
    nothingAdded: "这个插件没有提供内容。",
    noPermissions: "不运行代码，无需额外权限。",
    showText: "查看全文",
    settingsOff: "启用插件后可以修改设置。",
    secretSet: "已保存（加密）",
    secretEmpty: "未设置",
    secretPlaceholder: "输入新值以替换",
    save: "保存",
    clear: "清除",
    conflict: { host: "与内置快捷键冲突，已忽略", user: "与你的自定义快捷键冲突，已忽略", plugin: "与另一个插件冲突，已忽略" },
    disclosureTitle: (name: string) => `启用“${name}”？`,
    disclosureBody: "它会在你的电脑上运行代码：",
    unsandboxed: "在沙箱之外以你的用户权限运行",
    kinds: { extension: "扩展", mcp: "MCP 服务器", skill: "带脚本的技能" },
    capabilitiesTitle: "它声明需要：",
    instructionsTitle: "它添加的规则",
    footnote: "插件文件变化后会自动停用，需要重新确认。",
    cancel: "取消",
    allow: "允许并启用",
    uninstallTitle: (name: string) => `卸载“${name}”？`,
    uninstallBody: "插件文件夹会被删除。内置插件和项目插件不受影响。",
    keepData: "保留插件数据（设置）",
    downgradeTitle: (name: string) => `降级“${name}”？`,
    downgradeBody: (from: string, to: string) => `已安装 ${from}，要安装的版本是 ${to}。降级可能丢失新功能或改变行为。`,
    downgrade: "降级安装",
    installed: (name: string) => `已安装 ${name}`,
    copyPath: "复制路径",
    copiedPath: "已复制",
    showDetails: "详情",
    showFiles: "显示文件",
    parts: (count: number) => `${count} 项内容`,
    failed: "操作没有完成：",
    unavailable: "此窗口无法使用插件。",
    loading: "正在读取插件…",
  },
  en: {
    title: "Plugins",
    description: "Themes, commands, skills and extensions. Built-in plugins update with the app.",
    install: "Install from folder…",
    more: "More actions",
    openRoot: "Open plugins folder",
    reloadAll: "Reload all",
    restricted: "Restricted mode",
    restrictedDescription: "Turns off every plugin part that runs code (extensions and MCP).",
    filters: { all: "All", enabled: "Enabled", builtin: "Built-in", user: "User", project: "Project" },
    search: "Search plugins",
    empty: "No plugins match.",
    emptyAll: "No plugins yet. Install one from a folder, or open the plugins folder.",
    emptyTitle: "No plugins yet",
    emptyHelp: "Install one from a folder, or open the plugins folder.",
    noMatchHelp: "Try another word or filter.",
    scope: { builtin: "Built-in", user: "User", project: "From this project" } satisfies Record<PluginScope, string>,
    badges: { themes: "Theme", commands: "Commands", skills: "Skills", promptTemplates: "Prompts", keybindings: "Shortcuts", settings: "Settings", extensions: "Extension", mcpServers: "MCP" },
    changed: "Review again",
    problems: (count: number) => count === 1 ? "1 problem" : `${count} problems`,
    restrictedOff: "Blocked by Restricted mode",
    unverified: "Not verified by 北辰 Pi · from",
    restrictedNote: "In restricted mode none of this runs.",
    untrusted: "Trust this workspace first",
    incompatible: "Needs another app version",
    enable: (name: string) => `Enable ${name}`,
    select: "Select a plugin to see its details.",
    on: "Enabled",
    off: "Off",
    homepage: "Homepage",
    openFolder: "Open folder",
    reload: "Reload",
    uninstall: "Uninstall",
    sections: { about: "About", adds: "What it adds", permissions: "Permissions", settings: "Settings", problems: "Problems", keys: "Shortcut conflicts" },
    nothingAdded: "This plugin adds nothing.",
    noPermissions: "Runs no code and needs no extra permissions.",
    showText: "Show the text",
    settingsOff: "Enable the plugin to change its settings.",
    secretSet: "Saved (encrypted)",
    secretEmpty: "Not set",
    secretPlaceholder: "Type a new value to replace it",
    save: "Save",
    clear: "Clear",
    conflict: { host: "Used by a built-in shortcut, ignored", user: "Used by one of your shortcuts, ignored", plugin: "Used by another plugin, ignored" },
    disclosureTitle: (name: string) => `Enable “${name}”?`,
    disclosureBody: "It will run code on your computer:",
    unsandboxed: "Runs outside the sandbox with your user rights",
    kinds: { extension: "Extension", mcp: "MCP server", skill: "Skill with scripts" },
    capabilitiesTitle: "It says it needs to:",
    instructionsTitle: "Instructions it adds",
    footnote: "If the plugin's files change, it turns off until you confirm again.",
    cancel: "Cancel",
    allow: "Allow and enable",
    uninstallTitle: (name: string) => `Uninstall “${name}”?`,
    uninstallBody: "The plugin folder is deleted. Built-in and project plugins are not affected.",
    keepData: "Keep plugin data (settings)",
    downgradeTitle: (name: string) => `Downgrade “${name}”?`,
    downgradeBody: (from: string, to: string) => `Version ${from} is installed and this folder holds ${to}. A downgrade can remove features or change behavior.`,
    downgrade: "Downgrade",
    installed: (name: string) => `Installed ${name}`,
    copyPath: "Copy path",
    copiedPath: "Copied",
    showDetails: "Details",
    showFiles: "Show files",
    parts: (count: number) => `${count} parts`,
    failed: "That did not finish: ",
    unavailable: "Plugins are not available in this window.",
    loading: "Reading plugins…",
  },
};

export type PluginCopy = (typeof COPY)["en"];
export const pluginCopy = (locale: Locale): PluginCopy => COPY[locale] as PluginCopy;

/** A capability as a plain sentence. */
export function capabilitySentence(capability: PluginCapability | string, locale: Locale) {
  const zh = locale === "zh";
  if (capability.startsWith("net.host:")) {
    const host = capability.slice("net.host:".length);
    return zh ? `向 ${host} 发送数据` : `Sends data to ${host}`;
  }
  if (capability.startsWith("env.read:")) {
    const name = capability.slice("env.read:".length);
    return zh ? `读取环境变量 ${name}` : `Reads the environment variable ${name}`;
  }
  const sentences: Record<string, [string, string]> = {
    "fs.read.workspace": ["读取当前工作区中的文件", "Reads files in the open workspace"],
    "fs.write.workspace": ["修改当前工作区中的文件", "Changes files in the open workspace"],
    "fs.read.outside": ["读取工作区之外的文件", "Reads files outside the workspace"],
    "exec.process": ["启动其他程序", "Starts other programs"],
    "mcp.stdio": ["启动本地 MCP 服务器进程", "Starts a local MCP server process"],
    "mcp.http": ["连接远程 MCP 服务器", "Connects to a remote MCP server"],
  };
  const sentence = sentences[capability];
  return sentence ? sentence[zh ? 0 : 1] : capability;
}

export function inventoryKindLabel(kind: PluginInventoryItem["kind"], locale: Locale) {
  const labels: Record<PluginInventoryItem["kind"], [string, string]> = {
    theme: ["主题", "Theme"], command: ["命令", "Command"], skill: ["技能", "Skill"], promptTemplate: ["提示模板", "Prompt template"],
    keybinding: ["快捷键", "Shortcut"], setting: ["设置", "Setting"], extension: ["扩展", "Extension"], mcp: ["MCP 服务器", "MCP server"],
    executableFiles: ["可执行文件", "Executable files"],
  };
  return labels[kind][locale === "zh" ? 0 : 1];
}

/** Error codes from the host, in words. */
export function pluginErrorText(error: unknown, locale: Locale) {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const code = /plugin_[a-z_]+/.exec(raw)?.[0] ?? "";
  const zh = locale === "zh";
  const known: Record<string, [string, string]> = {
    plugin_invalid: ["插件清单有问题", "The plugin manifest has problems"],
    plugin_approval_mismatch: ["插件在确认后发生了变化，请重新审核", "The plugin changed after you reviewed it; review it again"],
    plugin_approval_incomplete: ["确认信息不完整，请重新审核", "The review is incomplete; review the plugin again"],
    plugin_target_occupied: ["插件文件夹中已有另一个同名的插件", "Another plugin already uses that folder name"],
    plugin_id_taken: ["已有一个插件使用这个 ID", "Another plugin already uses this id"],
    plugin_source_links: ["插件文件夹中有链接或联接点", "The plugin folder contains links or junctions"],
    plugin_source_inside_plugins: ["请选择插件文件夹之外的源文件夹", "Choose a source folder outside the plugins folder"],
    plugin_workspace_untrusted: ["请先信任此工作区", "Trust this workspace first"],
    plugin_incompatible: ["这个插件需要另一个应用版本", "This plugin needs another app version"],
    plugin_secure_storage_unavailable: ["系统凭据存储不可用", "The system credential store is unavailable"],
    plugin_not_removable: ["只能卸载用户插件", "Only user plugins can be uninstalled"],
  };
  const words = known[code];
  const detail = code === "plugin_invalid" ? raw.split(": ").slice(1).join(": ") : "";
  return (words ? words[zh ? 0 : 1] : raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")) + (detail ? ` — ${detail}` : "");
}
