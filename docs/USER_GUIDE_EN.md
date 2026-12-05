# 北辰 Pi 2.0.0 User Guide ("Polaris Next")

北辰 Pi is a Windows desktop AI engineering workbench built for locally deployed models and hybrid cloud workflows. This guide explains everything on screen, how local-first controls work, and what you can customize. Chinese readers: [北辰Pi使用说明.md](北辰Pi使用说明.md).

Contents: [First run](#first-run) · [The three views](#the-three-views) · [Sessions, worktrees and Branch DAG](#sessions-worktrees-and-branch-dag) · [The composer](#the-composer) · [Local inference, Compute HUD and privacy shield](#local-inference-compute-hud-and-privacy-shield) · [Context X-Ray, Arena and GenUI Studio](#context-x-ray-arena-and-genui-studio) · [Permissions and safety](#permissions-and-safety) · [The inspector and external editors](#the-inspector-and-external-editors) · [Find, command center, Quick Chat and shortcuts](#find-command-center-quick-chat-and-shortcuts) · [Settings](#settings) · [Customize, plugins, memory and skill distillation](#customize-plugins-memory-and-skill-distillation) · [Agents, Agent Studio and Swarm DAG](#agents-agent-studio-and-swarm-dag) · [About, logs and diagnostics](#about-logs-and-diagnostics) · [Troubleshooting](#troubleshooting)

## First run

1. **Security notice.** First launch explains what protects you and what does not (see [Permissions and safety](#permissions-and-safety)). Choose **I understand and continue**, or **Exit** to close the app.
2. **Setup, three steps** (progress shows as "Step 1 of 3"). You can choose **Set up later** and reopen setup from **Settings › General › Setup**.
   - **Language and look.** Choose the interface language (中文 or English) and appearance: Obsidian, Paper, or Follow the system. The full gallery, including six art themes and custom theme builder, lives in **Settings › Appearance**.
   - **Connect a model.** Choose from **Local engine** (scans loopback Ollama, LM Studio, llama.cpp, vLLM, and SGLang), **Subscription**, or **API key** (searchable provider list with Anthropic, OpenAI, Google, and DeepSeek first). Custom APIs can also be configured in **Settings › Models**. Saving a key sends nothing; your first real message is the first connection.
   - **Choose a project folder**, or **Start without a project** to work in a scratch folder.
3. Select **Start**. The Code view opens on an empty session.

Without a connected model you can explore the interface, but sending a message requires one.

## The three views

Switch between three views at the top of the sidebar.

| View | Use it for |
| --- | --- |
| **Code** | Project engineering: the agent reads and edits files, runs commands in the Windows sandbox, and you inspect diffs, receipts, and previews. |
| **Agents** | Multi-agent orchestration: custom agents (**Agent Studio**), parallel **Missions** with a live Swarm SVG DAG, reusable **Workflows**, and scheduled/event **Automations**. Each unit runs in its own Git worktree. |
| **Chat** | Questions, writing, and brainstorming without project file access. Switching between Code and Chat is disabled while a turn is running. |

`Ctrl+Shift+L` toggles between **Code** and **Agents**. **Settings** (`Ctrl+,`) and **Customize** open as main-area pages from the bottom of the sidebar; they carry no session context, so the title bar shows only the page name.

## Sessions, worktrees and Branch DAG

A **session** is one conversation with its complete history. The sidebar groups sessions into Today, Yesterday, Previous 7 days, and Older, with pinned sessions at the top. Colored dots show running or attention-needed sessions, and `Ctrl+Alt+A` jumps to the next session that needs you.

- **New session**: `Ctrl+N`. The arrow beside it offers **New session in a worktree…** and **New window**.
- **Row actions**: pin, rename (`F2`), color tag, archive, and **Show archived** in the list menu. **Fork from here** starts a new branch from any message.
- **Time-Travel Branch DAG**: open via `Ctrl+K` → `> branch` or the Rewind/Branch controls to inspect conversation forks and workspace code checkpoints in one unified branch tree. Use arrow keys to scrub nodes and rewind code, conversation, or both (`Esc Esc` on an empty box or `/rewind`).
- **Switch & restore**: `Ctrl+Tab` / `Ctrl+Shift+Tab` cycle sessions; `Ctrl+1`–`Ctrl+9` jump to the first nine. Enable **Restore last session** in **Settings › General** to reopen where you left off.
- **Session menu** (`⋯` in the title bar): **Copy as Markdown**, **Copy session ID**, and **Session details**.

A **worktree** is an isolated Git checkout on its own branch created from committed `HEAD`. Working directly in the project folder without a worktree is normal (worktree-only panels note "Available in a worktree"). The **Worktrees** pane tracks branch status, merges, and cleanup.

## The composer

Type at the bottom of the workspace. **Enter** sends and `Shift+Enter` inserts a newline (configurable to `Ctrl+Enter` in **Settings › General**). Sending while a turn runs either steers after the current step or queues until the turn finishes. `Esc` stops a running turn while keeping completed work.

- **`+` menu (Universal attachments & tools)**: attach **images, PDFs, documents, code files, archives, or folders**, add a document preview, insert `@` references, open `/` slash commands, or toggle next-step suggestions.
- **Polyglot `@` references**: reference files, multi-language code symbols, Git branches, and earlier sessions from the workspace index.
- **`/` slash commands**: `/new`, `/fork`, `/rewind`, `/compact`, `/btw` (side chat), `/plan` (toggles Plan permission mode), `/plan <goal>` (opens the reviewable workflow planner), `/arena` (opens Multi-Model Arena), `/swarm`, `/run-workflow`, `/mission`, `/changes`, `/terminal`, `/usage`, `/model`, `/settings`, plus commands from skills and plugins. Plugin commands insert text only and never auto-send.
- **Controls & receipts**: **Permission mode** (`Ctrl+Shift+M`), **Model and effort** (`Ctrl+Shift+I`), **Context ring** (opens token, cache, cost, and speed details), generation speed, and the **Hash-Chained Execution Receipts** strip summarizing verified file and command actions.
- **Prompt history & suggestions**: press **Up arrow** on an empty box to recall project prompt history. After a turn, accept a grayed next-step suggestion with `Tab`.

## Local inference, Compute HUD and privacy shield

北辰 Pi 2.0.0 is built from the ground up for sovereign local inference alongside optional cloud models:

- **5-Engine Local Inference Radar** (**Settings › Models** or `Ctrl+K` → `> radar`): probes loopback endpoints for **Ollama** (`127.0.0.1:11434`), **LM Studio** (`127.0.0.1:1234`), **llama.cpp** (`127.0.0.1:8080`), **vLLM** (`127.0.0.1:8000`), and **SGLang** (`127.0.0.1:30000`). Displays real loaded context windows (`n_ctx`), reasoning capabilities, and VRAM status for one-click model adoption.
- **Zero-Idle GPU Compute HUD (`Ctrl+Alt+G`)**: opens a compact local hardware overlay showing read-only GPU VRAM usage, utilization, temperature, KV-cache health, and context-cliff warnings. Polling runs only while open or during active inference—zero overhead when idle, and hardware data never leaves your machine.
- **5-Way Fail-Closed Air-Gapped Privacy Shield** (**Settings › Models** or `Ctrl+K` → `> airgap`): switch between **Air-Gapped (local-only)**, **Smart Hybrid**, and **Cloud**. In **Air-Gapped** mode, five locks engage simultaneously:
  1. Non-loopback model requests and cloud fallback are blocked.
  2. `web_search` and `web_fetch` are disabled.
  3. The Windows command sandbox network policy is locked to blocked.
  4. Remote HTTP/SSE MCP servers are blocked (local `stdio` and loopback HTTP/SSE remain allowed).
  5. Cloud/relay presets are hidden and non-loopback custom API endpoints cannot be saved.
- **Smart Model Router** (**Settings › Models**): automatically routes lightweight tasks to fast local models and complex reasoning tasks to stronger models according to your rules (respecting Air-Gapped boundaries).
- **Local-LLM Reliability Shield**: automatically active for local models—normalizes inline `<think>` blocks, breaks 3-gram repetition loops, repairs malformed tool arguments offline in 4 deterministic stages, and applies a 5-pass Windows CRLF/fuzzy patch engine.

## Context X-Ray, Arena and GenUI Studio

- **Visual Context X-Ray (`Ctrl+Shift+X` or `Ctrl+K` → `> xray`)**: visualizes your request across the **3-Zone Immutable KV-Cache Prefix Compiler**—**Zone 0** (fixed system prompt & tool schema), **Zone 1** (stable cached history), and **Zone 2** (trailing dynamic turn)—pinpointing the exact KV-cache boundary. Use **Stage-1 Observation Masking** to reversibly fold verbose older tool outputs with zero extra model calls while keeping exact recall (`beichen_recall_tool_result`). See [LOCAL_CONTEXT.md](LOCAL_CONTEXT.md).
- **Read-Only Multi-Model Arena (`Ctrl+Shift+A` or `/arena` or `Ctrl+K` → `> arena`)**: streams two models side by side against an isolated read-only snapshot (local vs. local or local vs. cloud). Compare TTFT, tok/s, response diffs, and estimated cost live, then promote the winning reply into your main conversation in one click.
- **GenUI Sandbox Studio (`beichen-canvas://`)**: when an agent publishes interactive HTML, SVG, MCP views, charts, Mermaid diagrams, or MathML in the **Artifacts** pane, 北辰 Pi renders them inside an isolated `beichen-canvas://` sandbox rather than the host renderer origin. Pair with **Browser verification** to replay and inspect local UI checks.

## Permissions and safety

The permission mode decides what asks first.

| Mode | What happens |
| --- | --- |
| **Manual** | Every file edit, search, and command asks first. |
| **Accept edits** | Workspace edits apply immediately. Commands and sensitive files still ask. |
| **Plan** | Read-only planning. Edits and commands are blocked until you approve the plan; approved plans are automatically re-injected even after context compaction. |
| **Auto** | Safe in-scope actions run. Risky commands and sensitive files still ask. |
| **Bypass permissions** | Stops asking per action. Hidden until unlocked in **Settings › Permissions & safety** and never saved across restarts. |

What protects you, exactly as stated in the app:

> Commands (the PowerShell the agent runs and the integrated terminal) run in a Windows sandbox: they can write only to this session's worktree and a temporary folder, and have no network access unless you allow it for the session. If the sandbox cannot start (not Windows, or a build without the sandbox helper), commands do not run.
>
> File edits you approve, extensions, MCP servers and plugin code run with your own Windows account rights. 北辰 Pi asks before it reads or changes a file outside the workspace; extensions, MCP servers and plugins are not limited this way.
>
> Bypass permissions stops asking before each action (protected files included), but your deny and ask rules, the workspace limits and the command sandbox still apply. It is never saved.

Manage **Allow / Ask / Deny rules** (both user-level and per-project rules—Deny always wins), project trust, sandbox toolchains, and local context budgeting under **Settings › Permissions & safety**. A project's own `.pi` settings and extensions never load; its skills and prompt templates load only after you trust the folder.

## The inspector and external editors

Toggle the inspector beside the conversation with `Ctrl+Alt+B` (**Settings › Layout** configures side and auto-open). Panes can be split, dragged, maximized (`Ctrl+Alt+M`), closed (with a 6-second Undo toast), and reopened (`Ctrl+Shift+T`).

- **Review**: Changes (`Ctrl+Shift+D`, unified/split diff with line comments), Files (built-in editor with **Open in external editor** for VS Code/Cursor/Windsurf and a **File conflict diff** dialog when files change on disk), Code review, Rewind.
- **Run**: Terminal (`Ctrl+` `), Browser (`Ctrl+Shift+B` with dev-server discovery), Browser verification, Document preview.
- **Session**: Session details, Artifacts (GenUI Sandbox Studio), Side chat (`Ctrl+;`), Worktrees, Git publication, Worktree archives.
- **Agent**: Questions and tasks, Project and environment, Index.
- **Configure**: Rules, Skills, Local ecosystem, Web tools.

## Find, command center, Quick Chat and shortcuts

- **Find in conversation (`Ctrl+F`)**: searches every row including scrolled-out turns (`n of m`, `Enter` / `Shift+Enter`, `Esc`).
- **6-Prefix Command Center (`Ctrl+K`)**: cycle scopes with `Tab` / `Shift+Tab` (**All**, **Sessions**, **Commands**, **Files**, **Settings**). Type `>` for commands, `#` for sessions, or jump straight to flagship tools with six Raycast-style prefixes:
  - `> arena` — Multi-Model Arena (`Ctrl+Shift+A`)
  - `> xray` — Context X-Ray (`Ctrl+Shift+X`)
  - `> airgap` — Toggle Air-Gapped local-only mode
  - `> radar` — Scan local inference engines / Compute HUD (`Ctrl+Alt+G`)
  - `> distill` — Distill current session into a reusable `SKILL.md`
  - `> branch` — Open the unified Branch DAG timeline
- **Global Quick Chat (`Ctrl+Alt+Space`)**: summon a lightweight desktop overlay from anywhere in Windows to ask a quick question, capture a snippet, or pop it into the main window (configure in **Settings › General**).
- **Shortcut sheet (`Ctrl+/`)**: always reflects your live bindings from **Settings › Keyboard**. Every non-protected shortcut can be rebound cleanly across Latin layouts (QWERTY, AZERTY, Dvorak, Colemak).

## Settings

Open Settings with `Ctrl+,` or from the sidebar. The top search box matches every setting across all eight pages:

| Page | What it holds |
| --- | --- |
| **General** | Language, send key, steer vs. queue during a turn, workspace folder, **Restore last session**, **Desktop Quick Chat** (`Ctrl+Alt+Space`), new window, keep awake, notifications, rerun setup, export/import settings. |
| **Appearance** | Theme (Obsidian, Paper, 6 art themes, plugin & custom themes with 4.5:1 contrast), follow system, accent color, fonts & sizes, line spacing, density, reading width, motion. |
| **Layout** | Four presets (**Focus**, **Standard**, **Pro**, **Knowledge work**), composer toggles, title bar path, run context strip, inspector side & auto-open, tool detail, timestamps, new-session suggestions, reset. |
| **Models** | **Local inference radar & privacy shield** (Air-Gapped / Smart Hybrid / Cloud), **Smart model router**, subscription/API key login, default model & effort, custom APIs, response profile. |
| **Permissions & safety** | Default permission mode, safety statement, user & per-project safety rules, **Context** (local context budgeting & observation masking), web tools, next-step suggestions. |
| **Keyboard** | Grouped shortcut recorder with conflict detection and reset. |
| **Plugins and extensions** | Restricted mode, installed plugins, gallery & scaffolder, slash commands, skills. |
| **About** | Version, engine version, diagnostics, user guide, release page, privacy, license, author, reset. |

**Layout presets.** Choose **Focus** (conversation & composer only), **Standard** (sidebar & core controls), **Pro** (inspector, run context, speed, full tool detail), or **Knowledge work** (generous reading width, relaxed spacing, inspector ready for artifacts, browser, and documents). Pointing at or focusing any preset previews it live.

**Response profiles** (**Settings › Models**): Balanced, Thorough, Fast, Quiet, Quiet + summarized reasoning, and Quiet + drop old reasoning—independent of model and effort level.

## Customize, plugins, memory and skill distillation

Open **Customize** from the sidebar to manage **Plugins**, **Skills**, **MCP**, **Instructions**, **Commands**, and **Memory**:

- **Plugins, Gallery & Scaffolder**: browse built-in and catalog plugins in the **Plugin Gallery**, install from a local folder, or generate a valid new plugin skeleton with the interactive **Plugin Scaffolder**. Declarative parts (themes, commands, Markdown skills) enable immediately; executable parts (extensions, MCP servers) disclose capabilities first, require approval, and are pinned to a whole-folder SHA-256 tree hash. **Restricted mode** turns off all plugin code globally. See [PLUGINS.md](PLUGINS.md).
- **Self-Distilling Skills**: click **Distill from session** inside **Customize › Skills** (or run `Ctrl+K` → `> distill`) to offline-distill the current conversation into a validated `SKILL.md`—automatically pruning failed retries, extracting pitfalls, and parameterizing paths.
- **Cross-Session Memory Graph**: locally backed by `node:sqlite` FTS5 + offline **Hybrid RRF** retrieval. View, edit, pin, or delete remembered project conventions, pitfalls, and preferences—everything stays on disk and works completely offline in Air-Gapped mode.

## Agents, Agent Studio and Swarm DAG

**Agents** (`Ctrl+Shift+L`) provides four capabilities:

- **Agent Studio**: define custom reusable agents with dedicated system instructions, model/effort pins, permission defaults, and scoped tool allow-lists.
- **Missions & Live Swarm DAG**: split large goals into dependent tasks running in parallel worktrees (planner, executor, reviewer, or custom agents). Watch progress on the interactive **Live Swarm SVG DAG**, inspect live output, answer tasks that need input, or cancel remaining work.
- **Workflows**: reviewable multi-step plans started from the Agents view or via `/plan <goal>`. Results record the exact plan version they ran against.
- **Automations**: scheduled, Git-triggered, or file-change tasks that execute inside isolated worktrees and wait in the review inbox before merging.

## About, logs and diagnostics

**Settings › About** shows the app and Pi engine versions. **Copy diagnostics** copies environment metadata and changed preferences (never prompts or file contents). **Open logs** opens the logs folder. Updates are manual via **Release page** (`https://github.com/xuyao-zhang/beichen-pi-desktop/releases`).

## Troubleshooting

- **Stuck on "Starting…"**: after 10 seconds, **Retry** and **Copy diagnostics** appear. If startup fails, expand **Details** and check `logs` under app data.
- **"The agent stopped. Your draft is kept."**: select **Restart**; your draft and session remain intact.
- **A turn failed**: choose **Retry** or **Retry with another model**; rate-limit, quota, and Air-Gapped block reasons are shown plainly.
- **A panel stopped working**: select **Reload panel** without interrupting the conversation, or **Reload window** while preserving saved sessions and drafts.
- **Commands did nothing**: commands run only inside the Windows sandbox; if the sandbox helper cannot start, commands are refused fail-closed.
