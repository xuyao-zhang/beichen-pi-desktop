# 北辰 Pi 2.0.0 Parity Matrix ("Polaris Next")

What **北辰 Pi 2.0.0** delivers compared with the desktop AI coding workbenches it is measured against — the Codex desktop app, the Claude desktop app with Claude Code, and Google Antigravity — plus the **Local-First Polaris Next Differentiators** unique to 北辰 Pi.

Each row is one capability with status:

- **implemented**: working in v2.0.0 and covered by automated unit or desktop tests in the Evidence column;
- **partial**: works locally/offline; the Gaps column notes remaining scope or owner-gated external integrations;
- **missing**: not built.

Unit tests live under `tests/<name>.test.mjs` (216+ suites) and Electron desktop E2E tests live under `tests/<name>-electron.cjs` (68+ suites), run via `node tools/run-desktop-tests.cjs <name>`. Offline suites use the loopback model fixture (`tests/fixtures/scripted-openai.cjs`); real hosted provider sessions require owner authorization (see [Deferred: needs the owner](#deferred-needs-the-owner)).

**Seen in**: **C** Codex desktop, **CL** Claude desktop / Claude Code, **A** Antigravity. "None documented" indicates a 北辰 Pi capability not documented in the comparison notes.

## Local-First Polaris Next Differentiators

Capabilities built specifically for sovereign local inference, hybrid cloud control, and verifiable local execution:

| Capability | Seen in | 北辰 Pi 2.0.0 | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| 5-engine Local Inference Radar | none documented | On-demand loopback discovery for Ollama (`:11434`), LM Studio (`:1234`), llama.cpp (`:8080`), vLLM (`:8000`), and SGLang (`:30000`) with real `n_ctx` detection | implemented | `electron/local-compute/radar.cjs`, `local-compute-radar.test.mjs` | |
| Zero-idle GPU Compute HUD (`Ctrl+Alt+G`) | none documented | Local-only read-only `nvidia-smi` VRAM/temp/util HUD, zero polling when idle, context-cliff warnings | implemented | `electron/local-compute/gpu-telemetry.cjs`, `src/computeHud/` | NVIDIA GPUs via `nvidia-smi`; graceful degrade otherwise |
| 5-way fail-closed Air-Gapped Privacy Shield | none documented | Locks non-loopback models, web tools, sandbox networking, remote HTTP MCP servers, and cloud presets simultaneously | implemented | `electron/local-compute/privacy-gate.cjs`, `airgap-privacy-lock.test.mjs` | |
| 3-Zone Immutable KV-Cache Prefix Compiler & Context X-Ray (`Ctrl+Shift+X`) | none documented | Zone 0 / Zone 1 / Zone 2 boundary inspection + zero-LLM Stage-1 Observation Masking with exact tool recall | implemented | `electron/context-xray/`, `kv-prefix-stability.test.mjs`, `context-xray.test.mjs` | |
| Time-Travel Unified Branch DAG | none documented | Unified conversation fork + workspace checkpoint tree with keyboard scrubbing and rewind | implemented | `electron/branch-dag/`, `src/branchDag/`, `branch-dag-tree.test.mjs` | |
| Read-only Multi-Model Arena (`Ctrl+Shift+A`) | none documented | Side-by-side concurrent streaming (local/cloud) on isolated snapshots with TTFT, tok/s, diff, and 1-click promotion | implemented | `electron/arena/`, `src/arena/`, `multi-model-arena.test.mjs` | |
| GenUI Sandbox Studio (`beichen-canvas://`) | A | Isolated custom-scheme HTML/SVG/MCP/Chart/Mermaid/MathML interactive canvas + browser verification replay | implemented | `electron/artifacts/`, `sandboxed-canvas-security.test.mjs`, `generative-ui` | |
| Self-Distilling Skills (`> distill`) | none documented | Offline deterministic distillation of sessions into validated `SKILL.md` entries (retry pruning, pitfall extraction, path parameterization) | implemented | `electron/skill-distiller/`, `skill-distiller.test.mjs` | |
| Smart Model Router | none documented | Automatic task-aware routing across local and cloud tiers while honoring Air-Gapped boundaries | implemented | `electron/workbench/model-router*.cjs`, `model-router.test.mjs`, `auto-router.test.mjs` | |
| Local-LLM Reliability Shield | none documented | Inline `<think>` normalizer, 3-gram loop breaker, 4-stage zero-LLM tool-arg repair, 5-pass Windows CRLF/fuzzy patch | implemented | `think-normalizer.test.mjs`, `fuzzy-patch-repair.test.mjs`, `resources/pi-extensions/local-reliability-guard.ts` | |
| Hash-Chained Execution Receipts | none documented | Tamper-evident cryptographic chain recording verified tool, file, and command actions per session | implemented | `electron/receipts/`, `src/receipts/`, `execution-receipts.test.mjs` | |

## Shell and navigation

| Capability | Seen in | 北辰 Pi 2.0.0 | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Separate views for coding, agent orchestration and plain chat | C, CL, A | Code, Agents and Chat in the sidebar | implemented | `src/App.tsx`, `shell-panes` | Chat has no project tools by design |
| Session list with grouping, pin, rename, color, archive, restore | C, CL, A | Date groups, pin, rename, color, archive, show archived, restore last session | implemented | `src/WorkbenchNavigation.tsx`, `session-controls`, `session-attention` | |
| Full-text search across sessions | A | Command center Sessions scope and history search | implemented | `session-history-search.test.mjs`, `workbench-keyboard` | |
| Status per session (working, needs you, unread) and next-needs-you jump | CL, A | Status dots, `Ctrl+Alt+A`, `Shift+Esc` mark all read | implemented | `src/useSessionAttention.ts`, `session-attention` | |
| Desktop notifications for finished or waiting sessions | C | Windows notifications when the window is not in front | implemented | `session-notifications.test.mjs`, `settings-center` | |
| Raycast-style Command Center with scopes and prefixes | C, A | `Ctrl+K`: All, Sessions, Commands, Files, Settings; `>`/`#` + 6 instant prefixes (`> arena`, `> xray`, `> airgap`, `> radar`, `> distill`, `> branch`) | implemented | `src/WorkbenchCommandCenter.tsx`, `src/keyboard/commandScopes.ts`, `workbench-keyboard` | |
| Find in conversation | C | `Ctrl+F` over every row, n of m, Enter and Shift+Enter | implemented | `find-text.test.mjs`, `workbench-find` | |
| Shortcut sheet and rebinding | C, CL, A | `Ctrl+/` sheet; click-to-record in Settings; protected keys; Latin layout support | implemented | `workbench-keymap.test.mjs`, `compact-keys.test.mjs`, `workbench-keyboard` | |
| Settings center with unified search | C, CL, A | Eight pages driven by one searchable catalog (`src/settings/catalog.ts`) | implemented | `src/settings/catalog.ts`, `settings-center`, `settings-copy.test.mjs` | |
| Themes, accent, fonts, density, contrast | C, A | Eight built-in themes, custom theme builder (4.5:1 contrast), plugin themes, accent, fonts, density, reading width, motion | implemented | `src/settings/themes.ts`, `plugins-themes.test.mjs`, `workbench-visual` | |
| Layout modes (incl. Knowledge work) | A | Four presets: Focus, Standard, Pro, and **Knowledge work** | implemented | `src/settings/layoutPresets.ts`, `src/settings/pages/LayoutPage.tsx`, `settings-center` | |
| Settings export and import | none documented | Appearance, layout and shortcuts to/from a file | implemented | `src/settings/pages/GeneralPage.tsx`, `preferences.test.mjs` | |
| Native window caption buttons, remembered size and theme color | none documented | Title bar overlay recolored per theme; position, size and colors persisted | implemented | `electron/app/window-state.cjs`, `window-chrome` | |
| First-run setup (incl. local engine radar) | none documented | Security notice, then language & look, connect model (Local engine / Subscription / API key), folder | implemented | `src/settings/FirstRun.tsx`, `settings-center` | |
| Chinese and English interface | none documented | Native bilingual copy across every surface | implemented | `settings-copy.test.mjs`, `deferred-ui-copy.test.mjs` | |
| Keyboard-complete, high contrast and reduced motion | none documented | Focus ring on every control, forced-colors contrast, motion setting | implemented | `accessibility`, `workbench-visual` | |
| Pop-out / Quick Chat with global hotkey | C, CL | Global Quick Chat overlay (`Ctrl+Alt+Space`) with always-on-top & pop-into-main-window | implemented | `electron/ambient/quick-chat.cjs`, `src/ambient/` | |
| Deep links (`beichen://` URLs) | C, CL | Open sessions, settings, or actions by protocol URL | implemented | `electron/ambient/deep-links.cjs`, `ambient-deep-links.test.mjs` | |
| Voice input | C, CL | Not built | missing | | |

## Composer and conversation

| Capability | Seen in | 北辰 Pi 2.0.0 | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Universal attachment `+` menu | C, CL, A | Images, PDFs, Office/text docs, code files, archives, and folders + document preview, `@`, `/` | implemented | `universal-attachments.test.mjs`, `workbench-documents`, `documents-preview` | |
| Polyglot `@` references (files, symbols, branches, sessions) | A | Multi-language workspace symbol indexing + files, branches, sessions | implemented | `polyglot-indexing.test.mjs`, `workbench-mentions.test.mjs`, `workspace-index.test.mjs` | |
| Slash commands (built-in, skill, plugin) | C, CL, A | `/new`, `/fork`, `/rewind`, `/compact`, `/btw`, `/plan`, `/plan <goal>`, `/arena`, `/swarm`, `/mission`, and more | implemented | `slash-commands.test.mjs`, `plugins-commands.test.mjs`, `workbench-skills-composer` | |
| Steer or queue a message while a turn runs | C, CL | Setting picks steer or queue; queue editable with Undo | implemented | `composer-actions.test.mjs`, `session-controls` | |
| Stop keeps the work done | CL | `Esc`; process tree ended; verified with host PID checks | implemented | `workbench-runtime.test.mjs`, `operator-stop-race.test.mjs` | |
| Prompt history and next-step suggestion | C, CL | Up arrow history; grayed suggestion accepted with `Tab` | implemented | `composer-assist.test.mjs`, `composer-assist` | |
| Model and effort picker | C, CL, A | Per-session model & effort filtered to supported levels | implemented | `thinking-selection.test.mjs`, `session-controls` | |
| Quote text into the composer | A | Select text, Quote | implemented | `src/WorkbenchTranscriptQuote.tsx`, `transcript-app` | |
| Reasoning view with collapse & `<think>` normalization | CL | Streamed provider reasoning + inline `<think>` normalizer, collapsible | implemented | `reasoning-view.test.mjs`, `think-normalizer.test.mjs`, `streaming-render` | |
| Context ring, token details & Context X-Ray | CL | Ring, used/limit/remaining, token drawer, speed, plus 3-Zone Context X-Ray | implemented | `src/shell/ContextRing.tsx`, `src/app/TokenDrawer.tsx`, `context-xray.test.mjs` | Provider plan billing quota not shown |
| Rewind to checkpoint & Branch DAG | A | `Esc Esc` / `/rewind` + unified Branch DAG scrubber | implemented | `workspace-checkpoints.test.mjs`, `branch-dag-tree.test.mjs`, `workbench-rewind-renderer.test.mjs` | |
| Fork a session from any message | none documented | Message menu, session menu, `/fork`, Branch DAG | implemented | `session-controls`, `workbench-runtime.test.mjs` | |
| Side chat that does not disturb the main task | C, CL, A | `Ctrl+;`, `/btw` | implemented | `side-chat.test.mjs`, `side-chat-renderer.test.mjs` | |

## Safety and permissions

| Capability | Seen in | 北辰 Pi 2.0.0 | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Permission modes | C, CL, A | Manual, Accept edits, Plan, Auto, Bypass; switch live inside a running turn | implemented | `permission-modes.test.mjs`, `permission-mode-live.test.mjs`, `workbench-permission-modes` | |
| Plan mode with reviewable plan & post-compaction re-injection | C, CL, A | Direct `/plan` mode toggle, `/plan <goal>` workflow planner, plan card, automatic plan re-injection after compaction | implemented | `plan-mode-deep.test.mjs`, `workbench-permissions.test.mjs`, `safety` | PowerShell remains blocked during read-only Plan by design |
| Command sandbox | C, A | Windows sandbox helper; writes only to worktree & temp folder; fails closed when unavailable | implemented | `windows-sandbox.test.mjs`, `windows-terminal.test.mjs`, `safety` | Windows only |
| Network off unless allowed (and locked off in Air-Gapped mode) | C, A | Per-session network grant with audit row; forced blocked in Air-Gapped mode | implemented | `electron/sandbox/network-policy.cjs`, `airgap-privacy-lock.test.mjs`, `project-env` | |
| User-level and per-project Allow / Ask / Deny rules | C, CL, A | Claude-style rule syntax at both user and per-project levels; Deny always wins | implemented | `permission-rules.test.mjs`, `project-permission-rules.test.mjs`, `effective-rules.test.mjs` | |
| Project trust | none documented | Per-folder revocable trust; project `.pi` extensions never load | implemented | `project-trust.test.mjs`, `safety` | |
| Approval for files outside the workspace | C, A | Outside-files dock; approvals scoped by session | implemented | `outside-file-approvals.test.mjs`, `outside-approval` | |
| Approval and question cards docked above composer | A | Approval dock, plan card, operator questions | implemented | `src/WorkbenchApprovalDock.tsx`, `operator-renderer` | |
| Bypass requires explicit unlock and is never saved | CL, A | Unlock in Settings; ends on restart | implemented | `permission-preferences.test.mjs`, `safety` | |
| One unified safety statement everywhere | none documented | `src/safetyCopy.ts` shared across notice, first run, Settings, and menu | implemented | `settings-copy.test.mjs` | |
| Cross-platform sandbox | C, CL, A | Windows only | missing | | macOS and Linux helpers not written |

## Code work

| Capability | Seen in | 北辰 Pi 2.0.0 | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Diff pane with line comments and staging | C, CL, A | Changes pane, unified and split, line comments, discard | implemented | `diff-renderer`, `workbench-review.test.mjs`, `code-review-panel` | |
| File browser, editor & external conflict diff | C, CL, A | Files pane with editor, save, and **File conflict diff** dialog (Override / Reload / Diff) | implemented | `src/WorkbenchFileEditor.tsx`, `file-editor-conflict.test.mjs`, `workbench-multiedit` | |
| Integrated terminal | C, CL, A | `Ctrl+` `, sandboxed ConPTY | implemented | `terminal-renderer.test.mjs`, `windows-terminal.test.mjs` | |
| Built-in browser with dev-server discovery | C, CL, A | Browser pane, loopback pages, dev-server picker | implemented | `browser-preview`, `browser-dev-discovery` | Loopback pages only |
| Agent checks its own UI work in a browser | CL, A | `browser_check` + independent verifier role with verification replay | partial | `browser-check`, `browser-verifier`, `workbench-browser-verification` | Loopback pages only |
| Git worktrees for isolated work | C, CL, A | New session in worktree, Worktrees pane, merge, archive, remove | implemented | `workspace-worktrees.test.mjs`, `worktree-integration`, `worktree-git-pointer.test.mjs` | |
| Commit, push, pull request, CI repair | C, CL | Git publication pane | partial | `git-publish.test.mjs`, `git-publish-panel`, `workbench-git-publish-app` | Verified on local Git & fixtures; live GitHub deferred |
| Local code review | CL, A | `/code-review`, findings, one-click fix | implemented | `code-review.test.mjs`, `code-review-app` | |
| Execution environments (local, WSL, container, SSH) | CL | Environment model and run context | partial | `execution-environments.test.mjs`, `environment-profiles.test.mjs`, `environment-renderer` | Local verified; remote WSL/container/SSH need target hosts |
| Open in external editor / IDE handoff | C, A | Detects and opens files/projects in VS Code, Cursor, Windsurf, and system editors | implemented | `electron/ambient/external-editors.cjs`, `external-editors.test.mjs` | |
| Computer use (control the desktop) | C, CL | Not built | missing | | |
| Cloud sessions and remote control | CL | Not built | missing | | |

## Agents

| Capability | Seen in | 北辰 Pi 2.0.0 | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Parallel agents in isolated worktrees + Live Swarm SVG DAG | C, CL, A | Missions with planner, executor, reviewer, and custom roles rendered as a live SVG DAG | implemented | `mission-scheduler.test.mjs`, `mission-dag-telemetry.test.mjs`, `mission-control`, `mission-live` | |
| Live view of running tasks, answer or cancel | CL, A | Mission deck: live output, answer, cancel, activity log | implemented | `mission-live.test.mjs`, `mission-live`, `delegation` | |
| Plan, review, then run (workflows) | A | Workflows and `/plan <goal>`, `/swarm`, `/run-workflow` | implemented | `workflow-core.test.mjs`, `workflow-planner-revision.test.mjs`, `workbench-workflow` | |
| Scheduled or event-triggered runs | C, CL, A | Automations: schedule, Git, file change; review inbox with merge | partial | `automation-runtime.test.mjs`, `automation-merge.test.mjs`, `workbench-ecosystem` | Missions do not auto-resume across app restarts |
| Interactive artifacts (plans, diagrams, GenUI) with comments | A | Artifacts pane, feedback to agent, `beichen-canvas://` GenUI Sandbox Studio | implemented | `artifact-store.test.mjs`, `sandboxed-canvas-security.test.mjs`, `generative-ui` | |
| Structured questions and task lists from the agent | A | Questions and tasks pane, `/grill-me` | implemented | `operator-tools.test.mjs`, `workbench-operator-app` | |
| Notifications when a background task needs a decision | A | Notify on needs-you, done, failed | implemented | `mission-notifications.test.mjs` | |
| Custom agents & subagent definitions (Agent Studio) | A | Full **Agent Studio** for user-defined agents (prompts, model pins, permissions, tool allow-lists) | implemented | `electron/agents/`, `src/agents/`, `agent-studio.test.mjs` | |
| Cross-session agent memory (Memory Graph) | C, CL, A | Local `node:sqlite` FTS5 + offline Hybrid RRF memory extraction, inspection, and injection | implemented | `electron/memory/`, `memory-graph.test.mjs`, `hybrid-memory-rrf.test.mjs`, `memory-tools.test.mjs` | |

## Customization and extensibility

| Capability | Seen in | 北辰 Pi 2.0.0 | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Plugins with manifest, trust and SHA-256 tree hash | C, CL, A | Folder plugins; whole-folder tree hash; Restricted mode; localized fields | implemented | `plugins-manifest.test.mjs`, `plugins-trust.test.mjs`, `plugins-registry.test.mjs`, `plugins-docs.test.mjs`, `plugins` | |
| Plugin gallery & scaffolder | C, CL, A | Built-in Plugin Gallery + interactive Plugin Scaffolder + folder install | implemented | `electron/plugins/scaffold.cjs`, `plugin-scaffolder.test.mjs`, `plugins` | Third-party cryptographic plugin signing deferred |
| Skills & Self-Distilling Skills | CL, A | Customize › Skills, project/imported skills, composer use, plus offline session-to-`SKILL.md` distillation | implemented | `skill-library.test.mjs`, `skill-distiller.test.mjs`, `skill-library` | |
| MCP servers | C, CL, A | Gateway and broker, per-tool grants, plugin servers, Air-Gapped transport lock | implemented | `mcp-gateway.test.mjs`, `mcp-broker.test.mjs`, `workbench-ecosystem` | |
| Rules and instruction files | C, A | Customize › Instructions, effective-rules view | implemented | `workbench-rules.test.mjs`, `effective-rules.test.mjs` | |
| Lifecycle hooks | A | Rule files and hooks | implemented | `workbench-hooks.test.mjs`, `mission-rules.test.mjs` | |
| Import another app's setup | A | Claude, Codex and Gemini config import | implemented | `ecosystem-import.test.mjs`, `ecosystem-renderer.test.mjs` | |
| Web search and fetch tools with evidence | none documented | Web tools with source rules, approval, and Air-Gapped auto-lock | implemented | `web-tools.test.mjs`, `workbench-web-settings` | |

## Models

| Capability | Seen in | 北辰 Pi 2.0.0 | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Local & custom endpoints + 5-engine radar | none documented | Ollama, LM Studio, llama.cpp, vLLM, SGLang radar + custom OpenAI-compatible APIs (keys encrypted via Windows `safeStorage`) | implemented | `local-compute-radar.test.mjs`, `custom-api.test.mjs`, `tools/custom-api-transport-smoke.mjs` | |
| Subscription and API-key sign-in to hosted providers | C, CL, A | Through Pi | partial | `src/settings/pages/ModelsPage.tsx`, `settings-center` | Live turns against paid hosted accounts deferred to owner |
| Response profiles and post-turn context control | none documented | Balanced, Thorough, Fast, Quiet and two reasoning-trim variants | implemented | `context-modes.test.mjs`, `reasoning-view.test.mjs`, `prompts.test.mjs` | |
| Local-model context budgeting & KV-cache prefix compiler | none documented | 3-Zone prefix compiler, Stage-1 Observation Masking, exact tool recall | implemented | `context-policy.test.mjs`, `kv-prefix-stability.test.mjs`, `docs/LOCAL_CONTEXT.md` | Model-specific VRAM/latency benchmarks deferred |

## Distribution and platform

| Capability | Seen in | 北辰 Pi 2.0.0 | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Windows installer and portable build | C, CL, A | `npm run dist` builds NSIS installer and portable `.exe`; `dist:dir` builds unpacked app | implemented | `package.json` `build`, `packaged-resources.test.mjs`, `tests/packaged-launch-smoke.mjs` | Unsigned |
| Code signing | C, CL, A | Not set up | missing | | Needs a certificate (owner decision) |
| Automatic updates and release channels | C, CL, A | Manual: About opens GitHub Releases | missing | | |
| macOS and Linux builds | C, CL, A | Windows only | missing | | |
| One instance per profile, crash and hang recovery | none documented | Hand-off to running instance; renderer reload preserving draft | implemented | `single-instance`, `renderer-recovery`, `error-boundary` | |
| Entry bundle budget and frame time | none documented | Entry bundle budget guard (`< 410 KB` target / `500 KB` ceiling) + 60/120 Hz frame & CLS=0 streaming checks | implemented | `arch-budgets.test.mjs`, `entry-bundle-budget.test.mjs`, `streaming-render`, `workbench-frame-timing` | |

## Deferred: needs the owner

Items marked partial or missing above require owner authorization or infrastructure:

- **Live hosted providers**: Paid account sign-in and benchmarks against OpenAI, Anthropic, and Google.
- **Live GitHub integration**: Remote push, PR creation, and CI repair against live repositories.
- **Code signing & auto-update**: Code-signing certificate and update distribution infrastructure.
- **Additional OS/environments**: macOS, Linux, and live remote WSL/container/SSH machines.
