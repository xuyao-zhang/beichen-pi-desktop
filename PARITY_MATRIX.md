# 北辰 Pi parity matrix

What 北辰 Pi 1.9.0 (branch `claude/beichen-integration`) does compared with the desktop apps it is measured against: the Codex desktop app (now inside the ChatGPT desktop app), the Claude desktop app with Claude Code, and Google Antigravity. Each row is one capability. The status is one of:

- **has**: working in the app and covered by a test named in the Evidence column;
- **partial**: some of it works; the Gaps column says what does not;
- **missing**: not built.

The comparison apps are described from the research notes of 2026-11-28 (official docs where they could be fetched, otherwise secondary sources). Anything those notes marked unverified is not used as a claim here. Evidence is a file or a test; unit tests are `tests/<name>.test.mjs` and desktop tests are `tests/<name>-electron.cjs`, run with `node tools/run-desktop-tests.cjs <name>`. A test marked "offline" uses the loopback model fixture: **no real provider has been exercised**; that needs the owner's authorization (see [Deferred](#deferred-needs-the-owner)).

The earlier item-by-item acceptance log (S01 to W19), with its measured numbers, was replaced by this matrix; it is still readable with `git show 8ded195:PARITY_MATRIX.md`. Its open IDs are carried into [INTEGRATION_HANDOFF.md](docs/INTEGRATION_HANDOFF.md).

**Seen in** names the apps whose documentation, as collected in the research notes, describes the capability: **C** Codex desktop, **CL** Claude desktop / Claude Code, **A** Antigravity. "None documented" means the notes do not show it in any of the three; the row is a 北辰 Pi capability kept for completeness, not a parity claim. An app missing from a cell is not proof that it lacks the feature.

## Shell and navigation

| Capability | Seen in | 北辰 Pi | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Separate views for coding, agent orchestration and plain chat | C, CL, A | Code, Agents and Chat in the sidebar | has | `src/App.tsx` (`navigationViews`), `shell-panes` | Chat has no project tools by design |
| Session list with grouping, pin, rename, color, archive | C, CL, A | Date groups, pin, rename, color, archive, show archived | has | `src/WorkbenchNavigation.tsx`, `session-controls`, `session-attention` |  |
| Full-text search across sessions | A | Command center Sessions scope and history search | has | `session-history-search.test.mjs`, `workbench-keyboard` |  |
| Status per session (working, needs you, unread) and next-needs-you jump | CL, A | Status dots, Ctrl+Alt+A, Shift+Esc mark all read | has | `src/useSessionAttention.ts`, `session-attention` |  |
| Desktop notifications for finished or waiting sessions | C | Windows notifications when the window is not in front | has | `session-notifications.test.mjs`, `settings-center` |  |
| Command center with scopes | C, A | Ctrl+K: All, Sessions, Commands, Files, Settings; `>` and `#` prefixes | has | `src/keyboard/commandScopes.ts`, `workbench-keyboard`, `settings-center` |  |
| Find in conversation | C | Ctrl+F over every row, n of m, Enter and Shift+Enter | has | `find-text.test.mjs`, `workbench-find` |  |
| Shortcut sheet and rebinding | C, CL (sheet), A | Ctrl+/ sheet; click-to-record in Settings; protected keys | has | `workbench-keymap.test.mjs`, `compact-keys.test.mjs`, `workbench-keyboard` |  |
| Settings center with search | C, CL, A | Eight pages, one catalog drives pages and search | has | `src/settings/catalog.ts`, `settings-center`, `settings-copy.test.mjs` |  |
| Themes, accent, fonts, density, contrast | C, A | Eight built-in themes, custom theme builder, plugin themes, accent, fonts, density, reading width, motion | has | `src/settings/themes.ts`, `plugins-themes.test.mjs`, `workbench-visual` |  |
| Layout modes | A | Presets Focus, Standard, Pro | partial | `src/settings/pages/LayoutPage.tsx`, `settings-center` | No Knowledge Work mode that hides code tools |
| Settings export and import | none documented | Appearance, layout and shortcuts to a file | has | `src/settings/pages/GeneralPage.tsx`, `preferences.test.mjs` |  |
| Native window caption buttons, remembered size and theme color | none documented | Title bar overlay recolored per theme; position, size and colors saved | has | `electron/app/window-state.cjs`, `window-chrome` |  |
| First-run setup | none documented | Security notice, then language and look, model, folder | has | `src/settings/FirstRun.tsx`, `settings-center` |  |
| Chinese and English interface | none documented | Every string in both, written natively | has | `settings-copy.test.mjs`, `deferred-ui-copy.test.mjs` |  |
| Keyboard-complete, high contrast and reduced motion | none documented | Focus ring on every control, forced colors, motion setting | has | `accessibility`, `workbench-visual` | |
| Pop-out chat, always on top, quick chat, global hotkey | yes | - | - | Not built | missing | | |
| Deep links (open a thread, settings, plugin by URL) | yes | - | - | Not built | missing | | |
| Voice input | yes | - | - | Not built | missing | | |

## Composer and conversation

| Capability | Seen in | 北辰 Pi | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Add menu for attachments | C, CL, A | Image or PDF, document preview, @, / | partial | `src/shell/shellCopy.ts`, `workbench-documents`, `documents-preview` | No arbitrary files, folders, zips or Office documents |
| @ references (files, symbols, branches, sessions) | A | Mention menu over the workspace index | has | `workbench-mentions.test.mjs`, `workspace-index.test.mjs` | TypeScript and JavaScript symbols only |
| Slash commands, including plugin and skill commands | C, CL, A | /new, /fork, /rewind, /compact, /btw, /plan, /swarm, /mission and more | has | `slash-commands.test.mjs`, `plugins-commands.test.mjs`, `workbench-skills-composer` |  |
| Steer or queue a message while a turn runs | C, CL | Setting picks steer or queue; queue editable with undo | has | `composer-actions.test.mjs`, `session-controls` |  |
| Stop keeps the work done | CL | Esc; process tree ended; verified with host PID checks | has | `workbench-runtime.test.mjs`, `operator-stop-race.test.mjs` |  |
| Prompt history and next-step suggestion | C, CL | Up arrow history; one grayed suggestion, Tab accepts | has | `composer-assist.test.mjs`, `composer-assist` |  |
| Model and effort picker | C, CL, A | Per-session model and effort, only levels the model supports | has | `thinking-selection.test.mjs`, `session-controls` |  |
| Quote text into the composer | A | Select text, Quote | has | `src/WorkbenchTranscriptQuote.tsx`, `transcript-app` |  |
| Reasoning view with collapse | CL | Streamed provider reasoning, collapsible | has | `reasoning-view.test.mjs`, `streaming-render` | Only what the provider returns |
| Context ring and token details | CL | Ring, used, limit, remaining, token drawer, speed | has | `src/shell/ContextRing.tsx`, `src/app/TokenDrawer.tsx`, `session-details.test.mjs` | Provider plan quota is not shown |
| Rewind to a checkpoint (code, conversation or both) | A | Esc Esc or /rewind; Rewind pane | has | `workspace-checkpoints.test.mjs`, `workbench-rewind-renderer.test.mjs` |  |
| Fork a session from a message | none documented | Message menu, session menu, /fork | has | `session-controls`, `workbench-runtime.test.mjs` |  |
| Side chat that does not disturb the main task | C, CL, A | Ctrl+;, /btw | has | `side-chat.test.mjs`, `side-chat-renderer.test.mjs` |  |

## Safety and permissions

| Capability | Seen in | 北辰 Pi | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Permission modes | C, CL, A | Manual, Accept edits, Plan, Auto, Bypass; switch inside a running turn | has | `permission-modes.test.mjs`, `permission-mode-live.test.mjs`, `workbench-permission-modes` |  |
| Plan mode with a reviewable plan | C, CL, A | Plan card; approve and accept edits, or step by step | has | `workbench-permissions.test.mjs`, `safety` | Plans are not re-injected after compaction; PowerShell is refused in Plan |
| Command sandbox | C, A | Windows AppContainer helper; writes only to the worktree and a temp folder; refuses when unavailable | has | `windows-sandbox.test.mjs`, `windows-terminal.test.mjs`, `safety` | Windows only |
| Network off unless allowed for the session | C, A | Per-session network grant with an audit row | has | `electron/sandbox/network-policy.cjs`, `project-env` |  |
| Allow, ask and deny rules | C, CL, A | Claude-style rule syntax; deny wins | partial | `permission-rules.test.mjs`, `effective-rules.test.mjs` | User-level only: no per-project rules, no import from Claude or Codex settings |
| Project trust | none documented | Trust decision per folder; revocable | has | `project-trust.test.mjs`, `safety` |  |
| Approval for files outside the workspace | C, A | Outside-files dock; approvals tied to session and scope | has | `outside-file-approvals.test.mjs`, `outside-approval` |  |
| Approval and question cards docked above the composer | A | Approval dock, plan card, operator questions | has | `src/WorkbenchApprovalDock.tsx`, `operator-renderer` |  |
| Bypass requires an explicit unlock and is never saved | CL, A | Unlock in Settings; ends on restart | has | `permission-preferences.test.mjs`, `safety` |  |
| One safety statement shown everywhere | none documented | `src/safetyCopy.ts` read by notice, first run, settings and menu | has | `settings-copy.test.mjs` |  |
| Cross-platform sandbox | yes | yes | yes | Windows only | missing | | macOS and Linux helpers not written |

## Code work

| Capability | Seen in | 北辰 Pi | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Diff pane with line comments and staging | C, CL, A | Changes pane, unified and split, line comments, discard | has | `diff-renderer`, `workbench-review.test.mjs`, `code-review-panel` |  |
| File browser and editor | C, CL, A | Files pane with editor, save and reload | has | `src/WorkbenchFileEditor.tsx`, `workbench-multiedit` | Reload from disk instead of an Override and Discard prompt |
| Integrated terminal | C, CL, A | Ctrl+`, sandboxed ConPTY | has | `terminal-renderer.test.mjs`, `windows-terminal.test.mjs` |  |
| Built-in browser with dev-server discovery | C, CL, A | Browser pane, loopback pages, dev-server picker | has | `browser-preview`, `browser-dev-discovery` | Local pages only |
| Agent checks its own UI work in a browser | CL, A | `browser_check` and a verifier role with evidence | partial | `browser-check`, `browser-verifier`, `workbench-browser-verification` | Loopback pages only; no recorded sessions as artifacts |
| Git worktrees for isolated work | C, CL, A | New session in a worktree, Worktrees pane, archive, remove | has | `workspace-worktrees.test.mjs`, `worktree-integration`, `worktree-git-pointer.test.mjs` |  |
| Commit, push, pull request, CI repair | C, CL | Git publication pane | partial | `git-publish.test.mjs`, `git-publish-panel`, `workbench-git-publish-app` | Verified against local Git and fixtures; real GitHub deferred |
| Local code review | CL, A | /code-review, findings, fix | has | `code-review.test.mjs`, `code-review-app` |  |
| Execution environments (local, WSL, container, SSH) | CL | Environment model and run context | partial | `execution-environments.test.mjs`, `environment-profiles.test.mjs`, `environment-renderer` | Only local is exercised for real; WSL, container and SSH need real machines |
| Computer use (control the desktop) | yes | yes | - | Not built | missing | | |
| Open in external editor, IDE handoff | yes | - | yes | Not built | missing | | |
| Cloud sessions and remote control | - | yes | - | Not built | missing | | |

## Agents

| Capability | Seen in | 北辰 Pi | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Parallel agents, each in its own worktree | C, CL, A | Missions with planner, executor and reviewer tasks | has | `mission-scheduler.test.mjs`, `mission-control`, `mission-live`, `workflow-orchestration` |  |
| Live view of running tasks, answer or cancel | CL, A | Mission deck: live output, answer, cancel, activity log | has | `mission-live.test.mjs`, `mission-live`, `delegation` |  |
| Plan, review, then run (workflows) | A | Workflows and /plan, /swarm, /run-workflow | has | `workflow-core.test.mjs`, `workflow-planner-revision.test.mjs`, `workbench-workflow` |  |
| Scheduled or event-triggered runs | C, CL, A | Automations: schedule, Git, file change; review inbox | partial | `automation-runtime.test.mjs`, `automation-merge.test.mjs`, `workbench-ecosystem` | Missions do not resume by themselves after an app restart; the inbox cannot re-plan |
| Artifacts (plans, diagrams, walkthroughs) with comments | A | Artifacts pane, feedback to the agent, generative UI | has | `artifact-store.test.mjs`, `artifact-feedback-rpc.test.mjs`, `generative-ui` | No screenshot or recording artifacts |
| Structured questions and task lists from the agent | A | Questions and tasks pane, /grill-me | has | `operator-tools.test.mjs`, `workbench-operator-app` |  |
| Notifications when a background task needs a decision | A | Notify on needs-you, done, failed | has | `mission-notifications.test.mjs` |  |
| Custom agents and subagent definitions | A | Roles inside a mission only | partial | `missionCopy.ts` roles, `mission-delegation.test.mjs` | No user-defined agents |
| Agent memory across sessions | yes | yes | yes | Not built | missing | | |

## Customization and extensibility

| Capability | Seen in | 北辰 Pi | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Plugins with a manifest, trust and an integrity pin | C, CL, A | Folder plugins; tree hash; Restricted mode; localized fields | has | `plugins-manifest.test.mjs`, `plugins-trust.test.mjs`, `plugins-registry.test.mjs`, `plugins-docs.test.mjs`, `plugins` |  |
| Plugin marketplace or catalog | yes | yes | yes | Install from a folder only; three built-in plugins | missing | | No catalog, no signing of plugins |
| Skills | CL, A | Customize › Skills, project and imported skills, composer use | has | `skill-library.test.mjs`, `skill-composer-host.test.mjs`, `skill-library` |  |
| MCP servers | C, CL, A | Gateway and broker, per-tool grants, plugin servers | has | `mcp-gateway.test.mjs`, `mcp-broker.test.mjs`, `workbench-ecosystem` |  |
| Rules and instruction files | C, A | Customize › Instructions, effective-rules view | has | `workbench-rules.test.mjs`, `effective-rules.test.mjs` |  |
| Lifecycle hooks | A | Rule files and hooks | has | `workbench-hooks.test.mjs`, `mission-rules.test.mjs` |  |
| Import another app's setup | A | Claude, Codex and Gemini config import | has | `ecosystem-import.test.mjs`, `ecosystem-renderer.test.mjs` |  |
| Web search and fetch tools with evidence | none documented | Web tools with source rules and approval | has | `web-tools.test.mjs`, `workbench-web-settings` |  |

## Models

| Capability | Seen in | 北辰 Pi | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Local and custom endpoints | none documented | Ollama, LM Studio, vLLM, OpenAI-compatible; keys encrypted by Windows | has | `custom-api.test.mjs`, `tools/custom-api-transport-smoke.mjs` |  |
| Subscription and API-key sign-in to hosted providers | C, CL, A | Through Pi | partial | `src/settings/pages/ModelsPage.tsx`, `settings-center` | Sign-in and real turns with OpenAI, Anthropic and Google are untested: deferred |
| Response profiles and post-turn context control | none documented | Balanced, Thorough, Fast, Quiet and two reasoning-trim variants | has | `context-modes.test.mjs`, `reasoning-view.test.mjs`, `prompts.test.mjs` |  |
| Local-model context budgeting | none documented | Request budgets and exact recall of saved tool output | has | `context-policy.test.mjs`, `docs/LOCAL_CONTEXT.md` | VRAM and latency measurements for specific models are deferred |

## Distribution and platform

| Capability | Seen in | 北辰 Pi | Status | Evidence | Gaps |
| --- | --- | --- | --- | --- | --- |
| Windows installer and portable build | C, CL, A | `npm run dist` builds NSIS and portable; `dist:dir` builds the unpacked app | has | `package.json` `build`, `packaged-resources.test.mjs`, `tests/packaged-launch-smoke.mjs` | Unsigned |
| Code signing | yes | yes | yes | Not set up | missing | | Needs a certificate: the owner's decision |
| Automatic updates and release channels | yes | yes | yes | Manual: About opens the release page | missing | | |
| macOS and Linux builds | yes | yes | yes | Windows only | missing | | |
| One instance per profile, crash and hang recovery | none documented | Hand-off to the running instance; renderer reload with a draft kept | has | `single-instance`, `renderer-recovery`, `error-boundary` |  |
| Entry bundle budget and frame time | none documented | 500,000 byte entry limit; 60 and 120 Hz frame tests | has | `entry-bundle-budget.test.mjs`, `workbench-frame-timing` | The offscreen 120 Hz harness stalls about one run in eight |

## Deferred: needs the owner

These are marked partial or missing because finishing them needs something only the owner can authorize or provide:

- **Real model providers.** Sign-in and turns against OpenAI, Anthropic and Google, and model-specific quality, latency and VRAM numbers.
- **Real GitHub.** Push, pull request creation and CI repair against a real remote.
- **Code signing** and **auto-update**: a certificate and an update host.
- **Other platforms and environments**: macOS, Linux, WSL, container and SSH machines.
- **Pushing** the integration branch to a remote.
