import type { Locale } from "./types";

/**
 * What protects you, stated once and used everywhere (the security notice, first run, Settings › Permissions &
 * safety, the permission menu). Every sentence matches what the code enforces:
 *   - Commands: beichen_powershell and the integrated terminal always run through the Windows AppContainer helper
 *     (electron/workbench/powershell-host.cjs runManaged, electron/terminal/terminal-service.cjs). The sandbox may write
 *     only to the session's worktree and a temporary folder (native/windows-sandbox/Program.cs), network is off unless
 *     granted for the session (electron/sandbox/windows-sandbox.cjs), and when the helper is unavailable (not Windows,
 *     or a build without it) commands are refused, never run unsandboxed.
 *   - Edits, Pi extensions, MCP servers and plugin code run with the user's own rights; edits are kept to the
 *     workspace by the app (electron/workbench/permissions.cjs), files outside need their own approval.
 *   - Bypass skips approval prompts (protected files included); deny/ask rules, workspace limits and the command
 *     sandbox still apply, and it is never saved (electron/workbench/permission-rules.cjs, permission-preferences.cjs).
 */
const COPY = {
  zh: {
    commands: "命令（代理运行的 PowerShell 和集成终端）在 Windows 沙箱中运行：只能写入当前会话的工作树和一个临时文件夹，除非你为这个会话允许联网，否则不能访问网络。沙箱无法启动时（不是 Windows，或这个版本缺少沙箱组件），命令不会运行。",
    ownRights: "你批准的文件编辑、Pi 扩展、MCP 服务器和插件代码以你的 Windows 账户权限运行。编辑由北辰 Pi 限制在工作区内，工作区外的文件需要逐个批准；扩展、MCP 服务器和插件不受这个限制。",
    bypass: "“跳过审批”模式不再逐项询问（包括受保护的文件），但你的拒绝和询问规则、工作区限制和命令沙箱仍然有效。这个模式从不保存。",
    bypassShort: "不再逐项询问。拒绝和询问规则、工作区限制和命令沙箱仍然有效。",
    folder: "代理只在这个文件夹（工作区）里编辑文件，命令只能写入会话的工作树。也可以先不选项目，在单独的草稿文件夹中开始。",
  },
  en: {
    commands: "Commands (the PowerShell the agent runs and the integrated terminal) run in a Windows sandbox: they can write only to this session's worktree and a temporary folder, and have no network access unless you allow it for the session. If the sandbox cannot start (not Windows, or a build without the sandbox helper), commands do not run.",
    ownRights: "File edits you approve, Pi extensions, MCP servers and plugin code run with your own Windows account rights. Beichen Pi keeps edits inside the workspace and asks before each file outside it; extensions, MCP servers and plugins are not limited this way.",
    bypass: "Bypass permissions stops asking before each action (protected files included), but your deny and ask rules, the workspace limits and the command sandbox still apply. It is never saved.",
    bypassShort: "No approval prompts. Your deny and ask rules, the workspace limits and the command sandbox still apply.",
    folder: "The agent edits files only in this folder (the workspace), and commands can write only to the session's worktree. You can also start without a project, in a separate scratch folder.",
  },
} as const;

export type SafetyCopy = (typeof COPY)[Locale];
export const safetyCopy = (locale: Locale): SafetyCopy => COPY[locale];

/** The full statement: what is sandboxed, what runs with your rights, and what Bypass changes. */
export const safetyStatement = (locale: Locale) => { const text = COPY[locale]; return [text.commands, text.ownRights, text.bypass]; };
