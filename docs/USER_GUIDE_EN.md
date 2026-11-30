# 北辰 Pi user guide

北辰 Pi is a Windows desktop workbench for coding agents that run on models you choose, including models on your own machine. This guide covers what you see and what you can change. Chinese readers: [北辰Pi使用说明.md](北辰Pi使用说明.md).

Contents: [First run](#first-run) · [The three views](#the-three-views) · [Sessions and worktrees](#sessions-and-worktrees) · [The composer](#the-composer) · [Permissions and safety](#permissions-and-safety) · [The inspector](#the-inspector) · [Find, command center and shortcuts](#find-the-command-center-and-shortcuts) · [Settings](#settings) · [Customize and plugins](#customize-and-plugins) · [Agents and missions](#agents-and-missions) · [About, logs and diagnostics](#about-logs-and-diagnostics) · [Troubleshooting](#troubleshooting)

## First run

1. **Security notice.** The first launch shows what protects you and what does not (see [Permissions and safety](#permissions-and-safety)). Choose **I understand and continue**, or **Exit** to close the app.
2. **Setup, three steps** (progress shows as "Step 1 of 3"). You can pick **Set up later** and come back from Settings › General › Setup.
   - **Language and look.** Choose the language (中文 or English) and a look: Obsidian, Paper, or Follow the system. The full gallery, including the art themes, is in Settings › Appearance.
   - **Connect a model.** Sign in with a subscription, add an API key, or add a custom API (Settings › Models later). Choose one of the two cards first; **Continue** stays off until you do. With an API key, a search field narrows the long provider list, and Anthropic, OpenAI, Google and DeepSeek come first. Saving a key sends nothing: the first real message is the first test.
   - **Choose a project folder**, or **Start without a project** to work in a scratch folder.
3. Select **Start**. The Code view opens on an empty session.

Without a connected model you can look around, but sending a message needs one.

## The three views

The sidebar switches between three views.

| View | Use it for |
| --- | --- |
| **Code** | Work on a project: the agent reads and edits files, runs commands in a sandbox, and you review the changes. |
| **Agents** | Hand bigger goals to several agents at once: missions, workflows and automations. Each unit of work runs in its own worktree. |
| **Chat** | Questions, writing and planning. Chat does not read or write project files. Switching between Code and Chat is unavailable while a turn is running. |

Ctrl+Shift+L switches between Code and Agents. **Settings** and **Customize** are pages in the main area, reached from the bottom of the sidebar. They carry no session, so the title bar shows only the page name.

## Sessions and worktrees

A **session** is one conversation with its history. The sidebar lists sessions grouped by Today, Yesterday, Previous 7 days and Older, with pinned ones on top. A colored dot shows a session that is running or needs you, and Ctrl+Alt+A opens the next session that needs you.

- **New session**: Ctrl+N. The arrow beside it opens a menu with **New session in a worktree…** and **New window**.
- **Row actions**: pin, rename (F2), change color, archive. **Fork from here** (message menu or session menu) starts a new session from any message. **Show archived** is in the session list menu.
- **Switch**: Ctrl+Tab and Ctrl+Shift+Tab move between sessions, Ctrl+1 to Ctrl+9 open the first nine in the sidebar. A running turn must stop or finish before you switch.
- **Copy as Markdown**, **Copy session ID** and **Session details** are in the session menu (⋯ in the title bar).

A **worktree** is an isolated checkout of your Git project on its own branch, created from the committed HEAD. A session in a worktree can change files without touching your working folder, and you merge the result when you are happy. Not using a worktree is normal (panes simply say "Available in a worktree" for the features that need one): changes then go straight to the project, and the environment popover (title bar) says so. The **Worktrees** pane lists each worktree with its branch, status and merge state, and removes merged ones.

## The composer

Type in the box at the bottom. **Enter** sends and Shift+Enter adds a line, unless you chose Ctrl+Enter in Settings › General. While a turn runs, a new message steers it after the current step; Settings › General can make it queue until the turn ends instead. Esc stops a running turn, and the work done so far is kept. Pressing Esc twice on an empty box opens Rewind.

- **+ menu**: attach an image or PDF, add a document preview, reference a file (@), open commands (/), and turn next-step suggestions on or off (a ticked box means on).
- **@** references a file, symbol, branch or session. **/** opens the commands: /new, /fork, /rewind, /compact, /btw (side chat), /plan, /swarm, /run-workflow, /mission, /changes, /terminal, /usage, /model, /settings, plus commands from skills and plugins. Plugin commands only insert text; they never send on their own.
- **Permission mode** button (Ctrl+Shift+M), **model and effort** button (Ctrl+Shift+I), the **context ring** (click it for token details) and, if enabled, the generation speed. Settings › Layout can hide any of these. With no model connected, the model button is a single **Connect a model** row that opens Settings › Models, and the suggestion prompts on an empty session stay hidden until a model is connected. A small status dot in the sidebar appears only when something needs attention: amber while the agent starts, red if it failed, and a filled amber dot when no model is connected (it sits on the Settings row at the bottom of the sidebar, with a tooltip).
- **Up arrow** on an empty box recalls earlier prompts of this project. Queued messages can be moved back to the box or removed, and removing one shows an Undo notice.
- After a turn, one grayed next-step suggestion may appear. Tab accepts it.

## Permissions and safety

The permission mode decides what asks first.

| Mode | What happens |
| --- | --- |
| **Manual** | Every file change, search and command asks first. |
| **Accept edits** | Workspace edits apply at once. Commands and sensitive files still ask. |
| **Plan** | Read-only planning. Edits and commands are blocked until you approve the plan. Chosen per session. |
| **Auto** | Safe in-scope actions run. Risky commands and sensitive files still ask. |
| **Bypass permissions** | Stops asking for each action. Hidden until you unlock it in Settings › Permissions & safety. It is never saved: it ends when 北辰 Pi restarts. |

What protects you, exactly as the app states it:

> Commands (the PowerShell the agent runs and the integrated terminal) run in a Windows sandbox: they can write only to this session's worktree and a temporary folder, and have no network access unless you allow it for the session. If the sandbox cannot start (not Windows, or a build without the sandbox helper), commands do not run.
>
> File edits you approve, extensions, MCP servers and plugin code run with your own Windows account rights. 北辰 Pi asks before it reads or changes a file outside the workspace; extensions, MCP servers and plugins are not limited this way.
>
> Bypass permissions stops asking before each action (protected files included), but your deny and ask rules, the workspace limits and the command sandbox still apply. It is never saved.

Rules (Allow, Ask, Deny), project trust, sandbox tools and the settings file are under Settings › Permissions & safety › Safety controls. Deny always wins. A folder's own Pi settings and extensions never load; its skills and prompt templates load only after you trust the folder.

## The inspector

The inspector is a panel beside the conversation (Ctrl+Alt+B shows or hides it; Settings › Layout moves it to the other side or opens it automatically). Panes can be split, dragged, maximized (Ctrl+Alt+M) and closed, and Ctrl+Shift+T reopens the last one. The **Open a panel** menu groups them:

- **Review**: Changes (Ctrl+Shift+D) with line comments, Files with an editor, Code review, Rewind.
- **Run**: Terminal (Ctrl+`), Browser (Ctrl+Shift+B), Browser verification, Document preview.
- **Session**: Session details, Artifacts, Side chat (Ctrl+;), Worktrees, Git publication, Worktree archives.
- **Agent**: Questions and tasks, Project and environment, Index.
- **Configure**: Rules, Skills, Local ecosystem, Web tools.

Session details shows status, context and token use, tool calls and the files the agent changed.

## Find, the command center and shortcuts

- **Ctrl+F** searches the whole conversation, including rows scrolled out of view. It shows "n of m"; Enter and Shift+Enter move between matches; Esc closes.
- **Ctrl+K** opens the command center. Tab and Shift+Tab cycle its scopes: **All**, **Sessions**, **Commands**, **Files** and **Settings**. Type `>` first to see only commands, or `#` for sessions. The Files scope searches the project after two characters, and the Settings scope searches every setting by name. In Chat, Ctrl+K takes you to the sidebar search.
- **Ctrl+/** shows the shortcut sheet. It reads from the same table as Settings › Keyboard, so it always shows your current keys.

## Settings

Open Settings with Ctrl+, or from the sidebar. The search box finds any setting. Every setting is on one of eight pages.

| Page | What it holds |
| --- | --- |
| **General** | Language, send key, what sending during a turn does, workspace folder, new window, keep the computer awake, notifications, setup again, export and import of your settings. |
| **Appearance** | Theme, follow the system (separate light and dark themes), accent color, interface and code fonts and sizes, line spacing, density, reading width, motion, and a custom theme builder. |
| **Layout** | Presets (Focus, Standard, Pro), which composer controls show, title bar path, run context strip, inspector side and auto-open, tool detail, timestamps, new-session suggestions, and reset. |
| **Models** | Connect with a subscription or API key, the default model and effort for new sessions, custom APIs, and the response profile. |
| **Permissions & safety** | Default permission mode, how protection works, safety controls, trimming old tool output, web tools, next-step suggestions. |
| **Keyboard** | Every shortcut, grouped. |
| **Plugins and extensions** | Restricted mode, plugins, slash commands and skills. |
| **About** | Version, diagnostics, user guide, updates, privacy, license, reset. |

**Themes.** Obsidian (default dark) and Paper (default light) are neutral. Art themes add illustrated backgrounds: Creamy Cozy, Ink Wash, Wuxia, Gentle Nekomimi, Midnight Glass and Cyber Tech. Plugins and the custom theme builder can add more; every theme keeps text contrast at 4.5:1 or better.

**Response profile** (Models): Balanced is the everyday default; Thorough measures and verifies before concluding; Fast thinks less; Quiet works without progress notes; Quiet + summarized reasoning and Quiet + drop old reasoning shrink the context of long sessions. The model, effort and profile are independent choices.

**Customizing.** Density has three steps; reading width, line spacing and fonts are free. Settings › Layout presets set several options at once and each stays adjustable; pointing at or focusing a preset previews it, with the sidebar and inspector drawn and hidden ones dashed. Settings › General exports your appearance, layout and shortcuts to a file and restores them.

**Keyboard.** Click a shortcut, press the new keys to record them. A conflict is shown before it is applied. A letter key is recorded as the letter you type, so shortcuts work on AZERTY, Dvorak and other layouts. Esc, Enter, F6, the editing keys (Ctrl+C, V, X, Z, Y, A) and Alt+F4 cannot be changed, and Ctrl+1 to Ctrl+9 are fixed. **Reset all shortcuts** restores the defaults.

## Customize and plugins

**Customize** (sidebar) has five tabs: **Plugins**, **Skills**, **MCP**, **Instructions** and **Commands** (the slash commands, searchable; Insert puts one in the composer).

A **plugin** is a folder with a manifest. It can add themes, slash commands, skills, prompt templates, shortcuts and settings, and, if you allow it, extensions and MCP servers that run code.

- **Install**: Plugins › Install from folder. Installing an older version asks first (downgrade), and uninstalling can keep the plugin's saved settings (**Keep plugin data**). Shortcuts that use Shift plus a digit or punctuation key work as written. Themes, commands and Markdown skills are declarative and turn on immediately.
- **Rows and details**: each plugin row shows its name, one line of description and at most one chip (a kind such as Theme, or "3 parts" when it adds several). Select a row to see its scope (Built-in or User), what it adds and what it can do; the files it adds are behind **Show files**.
- **Trust**: before a plugin that runs code is enabled, a disclosure lists exactly what runs, the capabilities it declares, and states that it runs outside the sandbox with your account rights. The default button is Cancel. 北辰 Pi remembers a fingerprint of the whole folder; if any file changes, the plugin goes back to "needs approval" and its code stops.
- **Restricted mode** (top of Plugins and Settings › Plugins and extensions) turns off every plugin extension and MCP server at once. Declarative parts keep working.
- Plugins in a project's `.beichen/plugins` folder load only when the folder is trusted and never run code.

The developer reference is [PLUGINS.md](PLUGINS.md).

## Agents and missions

**Agents** has three tabs.

- **Missions**: a **mission** splits a goal into tasks that run side by side, each in its own worktree. Choose **New mission**, name it, add tasks (a title, instructions, a role of planner, executor or reviewer, and what each waits for), and **Start mission**. Tasks wait for a free worker, and the number running at once is limited in the parallel-tasks setting. A task that needs you shows **Needs input**; answer it from its row. Details, live output, documents and the activity log are under each task. **Cancel mission** stops the rest.
- **Workflows**: a reusable plan. Plan it, review it, then run it step by step. In the composer, /plan starts one. Check results show the plan version they ran against, newest first; older ones are under **Earlier results**.
- **Automations**: run on a schedule, a Git event or a file change, in their own worktree, and wait for your review.

## About, logs and diagnostics

Settings › About shows the version and the agent engine version. **Copy diagnostics** puts the version, platform, model, window size and your changed preferences on the clipboard, with no prompts or file contents. **Open logs** opens the logs folder. Updates are manual: **Release page** opens the download page. **Reset…** restores appearance, layout and shortcuts after a confirmation; models, permissions and sessions stay.

## Troubleshooting

- **The window stays on "Starting…"**: after 10 seconds it says it is taking longer than usual and offers **Retry** and **Copy diagnostics**. If startup fails it says "Could not start" with a collapsed **Details** section. Retry first. If it repeats, copy the diagnostics and send them with your report; the log files are in the `logs` folder inside the app's data folder, and Settings › About › Open logs opens it once a window starts.
- **"The agent stopped. Your draft is kept."**: a card above the composer when the agent process ended. Select **Restart**; your draft and session are still there. Details shows the reason.
- **A turn failed**: the message shows **Retry**, which puts your last prompt back and sends it, and **Retry with another model**. Rate-limit and quota errors say which, and Settings › Models switches provider or model.
- **A panel stopped working**: only that panel shows an error with **Reload panel**; the conversation continues. **Reload window** is offered for a window-level problem, and saved sessions are not lost.
- **A command did nothing**: commands run only in the sandbox. If the sandbox cannot start, commands do not run; check About › Diagnostics when you report it.
