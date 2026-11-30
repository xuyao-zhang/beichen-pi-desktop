# Changelog

## Unreleased

Rounds 4 to 9 rebuilt how 北辰 Pi looks and feels. Your saved sessions carry over, and your language and theme choices are migrated to the new settings.

### A calmer interface

- A new shell with a title bar that spans the window, a sidebar for sessions, and three views: **Code**, **Agents** and **Chat**. Settings, Agents and Customize are pages that carry no session context, so the title bar shows only the page name.
- The environment popover in the title bar replaces scattered badges. Working outside a worktree is normal and no longer shows a warning.
- The conversation reads quieter: tool activity is flat one-line summaries (with a Tool detail setting), replies have a steadier rhythm, a running turn keeps the composer at full strength, and the inspector's Session details fits in six lines.
- The inspector groups its panes (Review, Run, Session, Agent, Configure) and can sit on either side.
- Empty sessions, failed turns and a stopped agent have their own plain states: the agent-stopped card keeps your draft and offers Restart, and a slow start offers Retry.
- Plain words everywhere: no raw ids, "AppContainer", "telemetry" or "exited with code" in the interface, US spelling in English, and one glossary (Agents, mission, worktree, Permissions & safety).

### Settings center

- One Settings page with eight sections (General, Appearance, Layout, Models, Permissions & safety, Keyboard, Plugins and extensions, About) and a search box that finds every setting.
- Eight themes: Obsidian and Paper, plus the art themes Creamy Cozy, Ink Wash, Wuxia, Gentle Nekomimi, Midnight Glass and Cyber Tech. Follow the system with separate light and dark themes, an accent color, fonts, text sizes, line spacing, three densities, reading width and a motion setting, and a custom theme builder that keeps text contrast at 4.5:1.
- Layout presets (Focus, Standard, Pro) and switches for what the composer and title bar show.
- Keyboard remapping: click a shortcut, press the new keys; conflicts are shown and protected keys stay protected. Export and import your appearance, layout and shortcuts.
- The window now opens in your saved theme colors, size and position instead of flashing the default.

### Customize and plugins

- A Customize page with Plugins, Skills, MCP, Instructions and Commands.
- Plugins: themes, slash commands, skills, prompt templates, shortcuts and settings from a folder with a manifest, with English and Chinese display text. Plugins that run code (extensions, MCP servers) show what they will do first and are pinned to a fingerprint of the whole folder, so a changed file stops the code until you approve again. Restricted mode turns all plugin code off at once. See [docs/PLUGINS.md](docs/PLUGINS.md).

### Control kit

- Buttons, switches, keycaps, tabs, segmented controls, badges, menus, rows and the selection mark come from one set of components, so they look and behave the same on every page. A test fails the build if another stylesheet redraws them. See [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md).

### Find, command center and shortcuts

- **Ctrl+F** finds text across the whole conversation, including rows scrolled out of view, with "n of m" and next and previous.
- The command center (**Ctrl+K**) has scopes (All, Sessions, Commands, Files, Settings) that Tab cycles, plus `>` and `#` prefixes; **Ctrl+/** opens a shortcut sheet that always shows your current keys.

### Safety

- One statement of what protects you and what does not, shown word for word in the security notice, first run, Settings and the permission menu.
- Bypass permissions stays hidden until you unlock it in Settings › Permissions & safety, and is never saved.
- Rules, project trust and the settings file are managed under Safety controls; a damaged settings file is restored from the last good copy and you are told.

### First run

- A three-step setup after the security notice: language and look, connect a model, choose a project folder (or start without one). You can set up later and run it again from Settings › General.

### Agents

- The Agents page (Missions, Workflows, Automations) uses plain status words, a single row per task with collapsed details, a parallel-tasks limit, and live output.

### Round 7

- With no model connected, the model button is one readable **Connect a model** row, the title bar status dot is a hollow dot with a plain tooltip (and is hidden when everything is ready), and suggestion prompts wait for a model. The title bar star stays: double-click it for the meteor and a link-free promo for the channel, now written in the interface language.
- Chat shows search and Ctrl+K; in Chat, Ctrl+K moves to the sidebar search. The effort chip shows only a level that is on.
- Settings: no focus line under the title bar, the settings column lines up with the sidebar, first run has provider search and a pinned footer, and **Continue** waits for a choice. Automations are "定时任务" in Chinese, rows show the branch in plain words, and a workflow's primary action is **Review and approve**. Importing a theme without a label is safe.
- Panes: native selects look like kit fields, the four Git publication steps fit, tabs are no longer cut off at the start edge, and "Available in a worktree" is quiet text instead of an amber warning.
- Plugins: downgrade and **Keep plugin data** now reach the main process, shifted chords such as Ctrl+Shift+1 fire, an emptied number setting restores its value, and a plugin reload waits for a busy run.
- Shell fixes: dark custom themes get the dark status and code colors, a failed window-state save no longer throws, Ctrl+Shift+= zooms, and a shortcut recorded by key code no longer captures Esc, Enter or Ctrl+C.

### Round 8

- Shell: the composer's + menu shows a tick for the active choice (a ticked box means next-step suggestions are on), and the model and permission menus open above the whole composer instead of over the input line. The sidebar's no-model dot is a filled amber dot. The title bar star works from the keyboard (Enter or Space sends the meteor) and its promo no longer catches the pointer. In forced-colors mode the Settings search uses system colors, and on very wide windows (2200 px and up) the inspector grows with the window.
- Selects open on the checked option and announce their value to screen readers. Switch to Obsidian follows the theme's light or dark tone, and New window does nothing while the app is shutting down.
- Closing the app quits in a fixed order and waits for the engine's pipes, which makes an exit crash rarer (it is not gone; see the integration handoff). Every pane select is now the kit menu.
- Settings and Agents: the permission rules form no longer paints the Effect select as a button, and the integration actions have one clear primary button. Workflow details use plainer words (Plan version, Repeated failures, Run history), show a one-line check summary and keep digests behind Details. Document and plan previews use the interface font. The model list always shows the selected provider with a check, provider marks fit their tiles, the layout preset you chose carries a check, nested settings blocks lose their extra frames, and the 25th custom theme no longer leaves a stale light or dark pairing. Models shows **No model connected** with a Connect action, and the About author row is back.
- Panes and Customize: disclosures use the kit chevron instead of the system triangle, text fields have a visible edge, and a disabled Verify says which model it needs. Tabs scroll whole at the start edge (a tab may still be partly visible at the right edge as a scroll cue). The Artifacts heading sits at the top, code review shows a short id and "Review in progress", the project pane drops rows that need a worktree, and plugin rows show a name, one line and at most one chip, with files behind **Show files**.

### Round 9

- Shell: toasts are one readable card instead of a one-word column; the composer's + menu opens above the whole composer card; the title bar star's promo hangs below the title bar instead of over the session title (with reduced motion it shows without the flight); the archived list says "No archived sessions."; shortcuts recorded on AZERTY, Dvorak, Colemak and other Latin layouts now fire (a letter is recorded as typed; overrides already recorded on those layouts must be recorded again); the More tabs menu no longer reopens by itself after a resize.
- Settings and agents: with nothing connected the provider list starts at the top and keeps the ticked row in view; the workspace folder shows its drive and last folder with the middle cut; the font sample wraps in the field's width; the layout preview always draws the sidebar and inspector, shows hidden ones as dashed outlines and previews a preset when you point at or focus its card; workflow steps are "步骤" in Chinese; workflow check results read "Plan version N", list the newest first and fold older ones under **Earlier results**; trigger sources line up with the other fields; the mission dialog footer fades the list above it.
- Panes: the browser verification pane and its saved runs wrap inside the pane, skill checkboxes use the accent color, the side chat shows one focus frame, the diff reads unified below 560 px (Split says "Pane too narrow"), and the index note reads "Text search is off. Install ripgrep to turn it on."

### Fixes

- Inspector pin no longer hides a panel you opened when a send is refused.
- The 240 px scrolling tool list no longer drops frames on 120 Hz displays.

## 1.9.0 — 2026-11-26

- Shortened the fixed agent instructions and added an independent local-context policy for recognized local and explicitly enabled self-hosted endpoints, with an optional request token target.
- Added deterministic budgeting for model-bound tool evidence and bounded recovery of exact Pi-persisted tool text on the active session branch. The budgeting step adds zero model calls.
- Added estimated request size and tool evidence usage to the context dashboard. Selected reasoning levels, performance modes, and Pi native compaction keep their independent controls.
- Documented the design and its research basis in [Local context design](docs/LOCAL_CONTEXT.md). Concrete Agent acceptance and model-specific quality, latency, and VRAM measurements are deferred.

## 1.8.2 — 2026-09-05

- Added one-click custom API presets under Settings → Custom API (bundled: Baimeow relay serving `kimi-k3-max` via OpenAI Chat Completions at `https://api.baimeow.icu/v1`). Selecting a preset pre-fills the endpoint and model, so only the API key — stored Windows-encrypted as before — needs to be entered; presets whose endpoint and model already exist hide automatically.
- Hardened the Pi backend lifecycle: unexpected exits recover cleanly, concurrent restarts are serialized, shutdown and window-close paths cannot spawn orphan processes, and synchronous spawn failures no longer leave stale restart state behind.
- Preserved stream correctness across restarts by discarding stale child output, reporting asynchronous stdin failures to the renderer, retaining thinking deltas and tool-call content indexes, and waiting for terminal child events before completing a forced stop.
- Tightened context-mode behavior and UI recovery for Quantum, Ghost, Ultra, and light routes, including bounded local reasoning compression, digest-leak prevention, accurate completed-turn handling, and safe session recovery after interrupted runs.
- Added regression coverage for backend restart/shutdown races, stream assembly, custom API normalization, context controls, session recovery, external-link policy, workspace handling, and related renderer utilities.
- Validation for this release: TypeScript typecheck passed, all 69 tests passed, and the production Vite build completed successfully.

## 1.8.1 — 2026-08-30

- Reframed the project as a local-first minimalist agent platform, moved post-turn context controls to the top of the project introduction, and added a fully bilingual README plus a complete English user guide.
- Added independent model, reasoning, and context-mode controls with complete token telemetry.
- Added Codex, Benchmark, Ultra Max, Quantum Collapse, and Ghost Payload behavior.
- Added custom API and local-model endpoints with Windows-encrypted credentials.
- Added seven visual themes and Chinese/English interface switching.
- Hardened navigation, authentication lifecycle, session continuity, IME input, attachments, and malformed messages.
- Added reasoning-context tests, real-time thinking UI, and digest-leak prevention.
- Upgraded to Electron 44.0.0 and Pi 0.84.4; `npm audit` reports zero known vulnerabilities.
- Prepared the first public source release with MIT licensing, privacy/security documentation, CSP, permission hardening, CI, Dependabot, and reproducible runtime provisioning.
