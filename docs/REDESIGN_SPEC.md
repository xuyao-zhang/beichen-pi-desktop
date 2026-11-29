# 北辰 Pi redesign spec — "Polaris" design language (round 4)

Status: binding for the round-4 executors, critic and aesthetics reviewer. Owner: integration lead.
Goal (from the product owner, verbatim intent): the product today is "a framework shell with complete
features" — bloated, everything piled on screen, no design language, no settings that let people choose,
too little customisation, no plugins. Bring every implemented surface to the finish of the ChatGPT desktop
app (Codex), Claude desktop (Code tab) and Google Antigravity, with no aspect left open to criticism.

Research inputs (read them): `research-desktop-apps.md`, `research-antigravity.md`,
`research-design-language.md`, `research-plugins.md` in the session scratchpad
(`C:\Users\35439\AppData\Local\Temp\claude\a1316ea9f7983b78\0f0d0041-4d2e-4d72-b878-28858004ee28\scratchpad\`).
Current screenshots (before): `C:\Users\35439\AppData\Local\Temp\beichen-visual-qa-8RDWXU\*.png`.

---

## 1. Diagnosis of the current UI (what must not survive)

Measured on `charcoal-workbench.png` (1862×1173):

1. **Five stacked bars before content**: native-like title bar (with a meteor star) → view tabs bar
   (Code / Mission Control / Workflows / Automations / Chat + command center + 2 toggles) → session toolbar
   (title, CODEX profile chip, tok/s, context ring, model chip, 中/EN, theme toggle, +, maximise) → content
   → under the composer a meta line ("CODEX · Thinking OFF … Context 0.37%") → a token telemetry footer.
2. **The composer is a dashboard**: 8 run-context chips in two rows (Environment, Project, Worktree,
   Permission, Network, Model, Role, Thinking), a worktree warning sentence, then attach, documents,
   folder, shield, permission, a wide model pill, suggestion bulb, send. Model appears 3 times on screen
   (session toolbar, composer, run context), thinking level 3 times, project 4 times.
3. **Preferences live on the surface**: language toggle, theme toggle, density toggle, new-window button,
   suggestion toggle are all permanent buttons. Settings is a narrow modal with 8 tabs that does not hold
   these, cannot be searched and has no keyboard or layout section.
4. **The inspector is a junk drawer**: 21 tab kinds (overview, details, worktrees, files, documents,
   changes, index, rules, skills, ecosystem, web, operator, archives, rewind, browser, browser-verification,
   artifacts, side-chat, terminal, publish, project). It opens by default with "Overview".
5. **No hierarchy in the sidebar**: "New session" big button + "New managed session" + search + archived
   link + flat list; views live in a separate tab bar.
6. **Ornament without system**: spinner avatars next to every assistant message, borders on every card,
   pill chips everywhere, mixed radii (6/8/10/12/14/999), more than five font sizes per screen, uppercase
   "CODEX" labels.
7. **Two shells**: Chat (`config.surface === "chatgpt"`) renders a completely different legacy sidebar,
   toolbar and composer.

## 2. Principles

1. **One focus per screen.** The conversation (or the page's main object) is the work; chrome recedes.
2. **Quiet by default, detail on demand.** Show a status only when it changes the person's next decision
   (an approval, a failure, an unsafe mode). Everything else is one click away: a popover, the inspector,
   Settings. Never show the same fact twice on one screen.
3. **One home per setting.** Every preference lives in Settings. A surface may carry a control only when
   it is used per task (model, effort, permission mode) or the person pinned it.
4. **Rhythm.** 4 px grid; at most three text sizes per surface; one accent hue, used only for focus,
   selection and the primary action; status colours only for state.
5. **Malleable.** Theme, accent, fonts, sizes, density, reading width, motion, layout, shortcuts, what the
   composer shows — and plugins that add themes, commands, skills, keybindings, Pi extensions and MCP.
6. **Bilingual by construction.** Chinese and English copy are written, not translated: short, sentence
   case, no ALL CAPS, no "Complete token telemetry"-style engineering labels in primary UI.

## 3. Tokens

Keep the existing `--wb-*` token names (30+ stylesheets use them) and add the ones below. All values
live in `src/workbenchTheme.css` (palettes) and a new `src/design/tokens.css` (scale tokens). No
stylesheet may hard-code a colour, radius, shadow, font size or duration after round 4 (exceptions:
syntax/terminal palettes, theme art). `tests/design-tokens.test.mjs` enforces it for the files the
round touched.

### 3.1 Type

| Token | Value | Use |
|---|---|---|
| `--wb-font-ui` | set by preferences (Segoe UI Variable Text first) | all UI |
| `--wb-font-mono` | set by preferences (Cascadia Code first) | code, paths, diffs |
| `--wb-font-size-ui` | 13px (pref 12–16) | default UI text, sidebar rows, menus |
| `--wb-text-xs` | calc(ui − 2px) = 11px | keycaps, badges, timestamps only |
| `--wb-text-sm` | calc(ui − 1px) = 12px | secondary/meta lines |
| `--wb-font-size-body` | ui + 1.5px = 14.5px | transcript prose, composer text |
| `--wb-text-lg` | calc(ui + 3px) = 16px | section titles in pages/settings |
| `--wb-text-xl` | calc(ui + 7px) = 20px | page titles |
| `--wb-text-2xl` | calc(ui + 15px) = 28px | empty-state headline only |
| `--wb-font-size-code` | 13px (pref 11–16) | code blocks; diffs use calc(code − 1px) |
| `--wb-line-height-body` | 1.65 (pref 1.5/1.65/1.8) | prose; UI rows use 1.4 |

Weights: 400 and 600 only (500 allowed for labels in segmented controls). No italic in chrome. No
uppercase or letter-spaced labels. Numbers in tables/meters use `font-variant-numeric: tabular-nums`.

### 3.2 Space, size, radius, elevation, motion

- Space: `--wb-space-1..12` = 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64 px.
- Control heights by density (data-density): compact / comfortable / spacious →
  row 28/32/36, button 26/30/34, icon button 26/28/32, title bar 40/44/48, composer min 88/96/104.
- Icons: lucide 16 px, `strokeWidth={1.75}` in chrome; 14 px inline with small text; 20 px in empty
  states. Icon colour = `--wb-muted`; active = `--wb-text`.
- Radius: `--wb-radius-xs` 4 (keycaps, badges), `-sm` 6 (buttons, inputs, rows), `-md` 8 (menus,
  popovers, code blocks, cards), `-lg` 12 (dialogs, palette), `-xl` 16 (composer). `999px` only for
  status dots and the send button.
- Elevation: e0 flat (panes are separated by surface steps and one hairline, never by shadows);
  e1 composer/cards `0 1px 2px` + hairline; e2 menus/popovers; e3 dialogs/palette. Dark themes add an
  inner top highlight `inset 0 1px 0 rgb(255 255 255 / 4%)` from e2 up.
- Borders: 1 px `--wb-border` between panes and around the composer and menus only. Lists, rows,
  settings groups use spacing and surface steps, not boxes. Inputs use `--wb-strong-border` (3:1).
- Motion: `--wb-motion-fast` 120ms (hover, press), `--wb-motion-base` 180ms (popover, tooltip),
  `--wb-motion-slow` 240ms (panel open/close). Enter `cubic-bezier(.2,0,0,1)`, exit
  `cubic-bezier(.4,0,1,1)`. Only opacity and transform animate. `[data-motion="reduce"]` sets all to 0.
- Focus: 2 px `--wb-focus` outline, 2 px offset, `:focus-visible` only.

### 3.3 Palettes

Default dark ("Obsidian", id `codex`) and default light ("Paper", id `cream`) are retuned to calmer,
less brown neutrals with one clay accent. Starting values (the aesthetics reviewer may tune them; every
text/background pair must keep WCAG 4.5:1, borders of inputs 3:1):

| Role | Obsidian | Paper |
|---|---|---|
| `--wb-canvas` (main) | #1c1c1b | #faf9f6 |
| `--wb-sidebar` (new) | #171716 | #f3f1ec |
| `--wb-panel` (inspector, settings nav) | #1f1f1e | #f6f4ef |
| `--wb-raised` (composer, menus, cards) | #262625 | #ffffff |
| `--wb-hover` | #2e2d2b | #ecebe5 |
| `--wb-selected` (new) | #34322f | #e6e3db |
| `--wb-border` | #2f2e2c | #e6e3dc |
| `--wb-strong-border` | #4a4844 | #c9c4ba |
| `--wb-text` | #ecebe7 | #1f1e1c |
| `--wb-muted` | #b5b2ab | #57544e |
| `--wb-meta` | #8f8b84 | #6f6b64 |
| `--wb-accent` | #d97757 | #b85a35 |
| `--wb-accent-text` | #1c1c1b | #ffffff |

The seven legacy visual themes (Ink Wash, Wuxia, Catgirl, Creamy Cozy, Midnight Glass, Cyber Tech, plus
Minimal Codex = Obsidian) stay as presets in the theme gallery, re-based on the same roles so that the new
layout reads correctly in all of them (art backgrounds stay, but behind the sidebar/canvas surfaces at
low opacity, never behind text without a surface).

### 3.4 Preferences contract (already committed)

`src/settings/preferences.ts` + `src/settings/usePreferences.ts` define the typed preferences store,
validation, legacy migration and `appearanceAttributes()`. The shell spreads `appearanceAttributes(...)`
on `.app-shell`; CSS reads the variables and `data-density`, `data-motion`, `data-tool-detail`,
`data-timestamps`, `data-theme-dark`. Settings is the only writer (via `setPreference`). New preference
keys are added there, with validator, default and a test.

## 4. Layout

```
┌──────────────┬───────────────────────────────────────────────────────────┬────────────┐
│ ◧  北辰 Pi   │  Session title ▾   project › main · Local          ⌘K  ◨ ⋯ │ – □ ×      │ 44 px title bar (drag region)
├──────────────┼───────────────────────────────────────────────────────────┼────────────┤
│ ✎ New session│                                                           │ Inspector  │
│ ⌕ Search  ⌃K │      user bubble (right, raised surface, radius 12) ▸     │ (closed by │
│              │                                                           │  default;  │
│ ▣ Code       │   Assistant prose, full column width, no avatar           │  opens on  │
│ ◎ Missions 2 │   ▸ Worked for 1m 12s · read 30 files · ran tests ✓       │  demand)   │
│ ⇶ Workflows  │                                                           │            │
│ ↻ Automations│                                                           │            │
│ ◌ Chat       │   ┌──────────────── composer (radius 16, e1) ─────────┐   │            │
│ ─ project ▾ ─│   │ Ask, @ to reference, / for commands               │   │            │
│ Needs you  1 │   │ [+] [◐ Auto ▾]            [GPT-5 · High ▾] ◔ [↑]  │   │            │
│ Today        │   └───────────────────────────────────────────────────┘   │            │
│ · Fix tests  │                                                           │            │
│ Yesterday    │                                                           │            │
├──────────────┤                                                           │            │
│ ⚙ Settings ⧉ │                                                           │            │
└──────────────┴───────────────────────────────────────────────────────────┴────────────┘
```

### 4.1 Title bar (replaces titlebar + WorkbenchHeader + workspace-toolbar)

- One 44 px row (density-scaled), `-webkit-app-region: drag`, interactive children `no-drag`.
- Over the sidebar column: sidebar toggle + brand mark (logo, "北辰 Pi"). The meteor easter egg moves onto
  the brand mark (click the star glyph next to the name); the B 站 promo text appears only during the
  flight, as today.
- Main column: session title (click to rename inline; ▾ menu: Rename, Fork, Archive, Copy session ID,
  Transcript view Normal/Thinking/Verbose), then the breadcrumb `project › branch · environment` in
  `--wb-meta` (pref `interface.breadcrumb`). Clicking the breadcrumb opens the **environment popover**:
  the full run context (environment, sandbox, network, worktree, role) with links to switch workspace,
  start a worktree session, and open Settings › Agent. A non-default/unsafe state (network allowed,
  Bypass mode, sandbox unavailable, run-context failure) shows as one small warning badge in the
  breadcrumb — never as a sentence under the composer.
- Right: command center button (icon; `Ctrl K` hint only when the window is wider than 1100 px),
  changes counter (`+12 −3`, appears only when the session has changes; opens Changes), inspector toggle,
  overflow `⋯` (New window, Keyboard shortcuts, Toggle density, Open Settings), then window controls.
- Removed from chrome: language toggle, theme toggle, density toggle, "+" new window, profile chip,
  tok/s, context ring, model chip, maximise-pane button (pane maximise stays on Ctrl+Alt+M and in ⋯).

### 4.2 Sidebar (248 px default, 200–360 resizable, collapsible to 0 with Ctrl+B)

Top to bottom:
1. **New session** row (✎, `Ctrl N` hint on hover) with a split chevron: New session, New session in a
   worktree… (was "New managed session"), New window.
2. **Search** row (opens the command center in Sessions scope).
3. **Views**: Code, Mission Control (badge = waiting count), Workflows, Automations, Chat. Hidden when
   unavailable. Active view: `--wb-selected` background + `--wb-text`; others `--wb-muted`.
4. **Project switcher**: current workspace name with ▾ (recent workspaces, Open folder…, Reveal in
   Explorer). The path is a tooltip, never a second line.
5. **Sessions**: pinned "Needs you" group (only when non-empty; approvals, questions, failures; badge
   count), then date groups Today / Yesterday / Previous 7 days / Older (group headers 11 px meta, not
   uppercase). Row = status glyph (running spinner-dot, waiting ●accent, unread •, failed ▲) + title
   (one line, ellipsis) + relative time in meta that turns into a `⋯` menu button on hover/focus
   (Rename, Pin, Archive, Open in new window). Archived sessions: a filter item in the Sessions header
   menu, not a permanent link.
6. **Footer**: Settings (⚙, `Ctrl ,`) and Customize (puzzle: plugins, skills, MCP, rules) — two quiet
   rows, plus a connection dot with the model provider status in the tooltip.

### 4.3 Conversation

- Reading column centred, `max-width: var(--wb-transcript-width)` (+ 48 px gutters), pref-controlled.
- **User message**: right-aligned bubble, `--wb-raised`, radius 12 (4 on the top-right corner), max 85 %
  of the column, body size. Hover shows Copy · Edit · Fork under it in meta.
- **Assistant message**: no avatar, no card, plain prose at body size; headings 16/600; code blocks
  e0 with `--wb-code-bg`, radius 8, a header row (language · Copy). Hover actions (Copy, Fork, Retry) sit
  at the end of the message.
- **Tool activity**: consecutive tool calls collapse into one row: `▸ Worked for 1m 12s · 30 reads ·
  10 searches · 1 edit · tests ✓` (pref `interface.toolDetail`: collapsed = only the "Worked for" row;
  summary = that row with counts (default); detailed = rows expanded). Expanded rows are 28 px lines with
  a 14 px icon, the command/path in mono, and the result on demand. Edits show `+3 −1` with a link that
  opens the diff in the inspector.
- **Running state**: a quiet "Thinking…"/"Running tests…" line with a 3-dot pulse at the end of the
  column (no spinner avatars). Reasoning stays collapsed behind "Thought for 12s ▸".
- **Turn navigator**: a thin rail of dots on the right edge of the transcript for long sessions
  (≥ 6 turns), hover shows the prompt; replaces the "Overview" inspector tab as the default jump tool.
- **Timestamps**: pref `interface.timestamps` (hover default).
- **Empty session**: centred: logo mark (32 px), "今天想做什么？ / What should we work on?", the workspace
  name in meta, and three suggestion rows (pref `interface.welcomeSuggestions`). No big cards.

### 4.4 Composer

- One card: radius 16, `--wb-raised`, hairline border, e1; focus raises the border to
  `--wb-strong-border` (no glow). Max width = reading column.
- Docked cards (approval, plan, question, outside approval, operator) sit directly above the card with
  the same width — unchanged behaviour, restyled to the card language.
- Inside: queued messages, attachments, quotes and reference chips (only when present), the textarea
  (body size, placeholder "描述任务，@ 引用文件，/ 使用命令" / "Describe a task, @ to reference, / for
  commands"), then one action row:
  - left: `+` menu (Attach image or PDF, Add document preview, Reference a file (@), Commands (/),
    Next-step suggestions on/off — moved from the bulb), then the **permission mode** pill (icon + label,
    unchanged menu, `.wb-permission-trigger` kept), pref `interface.composer.permission`;
  - right: **model · effort** pill (one control; existing ModelReasoningControl restyled), pref
    `interface.composer.model`; **context ring** 18 px (hover: tokens used / limit / remaining / rate;
    click: Session details), pref `interface.composer.context`; optional tok/s (pref, off by default);
    then send (32 px circle, accent) / stop / steer.
- Removed: the 8 run-context chips (now the environment popover; pref `interface.runContext` restores
  a single-line strip for people who want it), the worktree warning sentence (a breadcrumb badge with
  a tooltip and a "Start a worktree session" action), the folder chip (breadcrumb), the shield icon,
  the documents icon (into `+`), the composer meta line, and the token telemetry footer (its content
  moves to the context-ring popover and Session details).

### 4.5 Inspector

- Closed by default for new profiles. Opens via the title-bar toggle, shortcuts, the changes counter,
  links in the transcript, or automatically when a turn produces changes/a browser check (pref
  `interface.inspectorAutoOpen`).
- Tab strip shows only open panes; a `+` launcher (menu, grouped, searchable) opens the rest:
  - **Review**: Changes, Files, Code review, Rewind
  - **Run**: Terminal, Browser, Browser checks, Documents
  - **Session**: Details, Artifacts, Side chat, Worktrees, Publish, Archives
  - **Agent**: Operator, Project environment, Index
- Rules, Skills, Ecosystem (MCP) and Web tools are configuration: their home moves to **Customize** /
  **Settings** (§5, §6). The launcher keeps entries for them under "Configure" that open that page
  (so existing shortcuts and tests have a path), not an inspector tab.
- "Overview" is removed as a tab (the turn navigator replaces it); its content (prompt list) is in
  Session details.
- Pane chrome: 36 px tab strip, tabs are text-only (icon optional), active tab = `--wb-text` with a
  2 px accent underline; split/maximise/close in a `⋯` per group, not five icon buttons.

### 4.6 Pages (Mission Control, Workflows, Automations, Customize)

Shared page template: 32 px top padding, max-width 1080 px, page title (`--wb-text-xl`) + one-line
description in meta + primary action on the right; sections titled with `--wb-text-lg`; lists as
rows (no boxed cards unless the object is a card by nature, e.g. a mission); empty states = one
sentence + one primary button. Counters ("0 running · 0 waiting · 0 queued") appear only when non-zero.

### 4.7 Chat surface

Chat must render inside the same shell (title bar, sidebar, composer, transcript styles). The legacy
`aside.sidebar` / `surface-switch` / `MessageCard` styling is retired or restyled to the same components.
Code-only controls (permission, worktree, inspector) are hidden in Chat.

### 4.8 Dialogs, menus, palette, toasts

- Menus: radius 8, e2, 4 px padding, rows 30 px (density-scaled), 16 px icon slot, shortcut right
  aligned in meta, separators as 1 px with 4 px margin. Keyboard: arrows, Home/End, type-ahead, Esc.
- Command center: 640 px wide, top third of the window, radius 12, e3, input 48 px, rows 40 px, scope
  chips as a quiet segmented control, footer key hints 11 px.
- Dialogs: radius 12, e3, max-width 520 (forms) / 720 (content), title 16/600, body 13, actions right
  aligned (secondary then primary).
- Toasts: bottom centre above the composer, radius 8, e2, auto-dismiss 4 s, one action max.

## 5. Settings center

Full-window overlay (not a narrow modal): 220 px nav + content column max 720 px, title bar stays.
`Ctrl ,` opens it; Esc closes. A search box at the top of the nav filters every setting by label,
description and keywords (both languages) and shows matches grouped by page; Enter jumps and highlights.

Row anatomy: label (13/600) + description (12 meta) on the left, control on the right (switch, select,
segmented, slider with value, colour swatches, shortcut recorder). Rows are grouped under 16 px
section titles with spacing, separated by hairlines inside one group surface.

Pages (each page's existing content is moved, not duplicated):
1. **General** — Language; Send with Enter / Ctrl+Enter; Default workspace + Change; Open a new window;
   Notifications (3 toggles); Restore last session on launch.
2. **Appearance** — Theme gallery (built-in + plugin themes, live preview tiles), Follow system theme
   (+ light/dark pick), Accent (theme default + 8 swatches + custom hex with contrast warning),
   Interface font (System default + text field with live sample), Interface size (12–16), Code font,
   Code size, Line height, Density, Reading width, Motion (System/Reduce/Full). A "Custom theme" builder
   (base, accent, contrast → generated palette, saved as a user plugin theme, exportable JSON) is a
   stretch goal of this round.
3. **Layout** — Layout presets (Focus: sidebar collapsed, no inspector, minimal composer; Standard;
   Pro: inspector auto-open, run-context strip, token rate) applied via `setPreferences`; Composer
   controls (permission, model, context ring, tok/s); Title-bar breadcrumb; Run-context strip; Open the
   inspector automatically; Tool activity detail; Timestamps; Empty-session suggestions; Inspector side;
   Reset layout.
4. **Models** — the current "Models & access" page (providers, connect, custom APIs), default model and
   effort, and the response profiles (the current "Performance" page) as "Response profile".
5. **Agent** — default permission mode, permission rules (WorkbenchPermissionRules), safety
   (WorkbenchSafetySettings), context policy (current "Context" page), web tools
   (WorkbenchWebToolsSettings), next-step suggestions.
6. **Keyboard** — every shortcut from `workbenchKeymap.ts` with search; click a shortcut to record a new
   chord; conflicts are shown and must be resolved; Reset per row and Reset all; overrides persist in
   `keyboard.overrides` and the window key handler, command-center hints and the cheat sheet all read the
   effective map.
7. **Plugins** — the plugin manager (§6), also reachable from Customize.
8. **About** — version, user guide (opens the guide), diagnostics (copy), open logs folder, reset all
   preferences, licences, the author's B 站 channel line.

## 6. Plugins and Customize

### 6.1 Customize (sidebar footer → main-area page)
Tabs: **Plugins** (installed / available built-ins, details), **Skills** (WorkbenchSkillLibraryPanel),
**MCP** (EcosystemPanel), **Rules** (WorkbenchRulesPanel), **Commands** (slash commands from Pi prompt
templates and plugins). This is where configuration that used to be inspector tabs now lives.

### 6.2 Manifest `beichen-plugin.json` (schemaVersion 1, strict)
Required: `schemaVersion` (1), `id` (`^[a-z0-9][a-z0-9-]{1,63}$`, `beichen-` prefix reserved for
built-ins), `version` (semver), `name`, `description`. Optional: `author {name,url?}`, `homepage`
(https), `icon` (relative png/svg), `hostVersion` (semver range, checked against the app version),
`capabilities` (required when anything executable is contributed), `contributes`:
- `themes`: `[{id, label, mode: light|dark, tokens: {"--wb-…": css colour}}]` — token allow-list =
  the palette roles in §3.3 plus status and syntax colours; values must be `#hex`, `rgb()/hsl()/oklch()`
  without `url(`.
- `commands`: `[{id, title, description?, argumentHint?, file: "commands/x.md"}]` → slash command
  `/<pluginId>:<id>` in the slash menu and the command center; the file body is the prompt.
- `promptTemplates`: `string[]` folders → passed to Pi with `--prompt-template`.
- `skills`: `string[]` folders → passed to Pi with `--skill`.
- `keybindings`: `[{command, key}]` → merged under user overrides (user wins).
- `settings`: `[{key, type, title, description?, default, enum?}]` → rendered on the plugin's details
  page; values stored by the host.
- `extensions`: `[{id, entry}]` (Pi TypeScript extensions) → executable; passed with `--extension`.
- `mcpServers`: `[{id, command, args?, env?}]` → executable; registered through the existing MCP gateway.
All paths are relative, resolved with realpath, must stay inside the plugin folder, no symlinks/
junctions out, size limits per file. Unknown keys are errors with a JSON pointer.

### 6.3 Locations and state
- Built-in: `resources/plugins/<id>/` (shipped read-only; at least: `beichen-themes-classic` with two
  extra themes, `beichen-git-helpers` with review/commit-message commands, `beichen-writing` with a
  docs skill). Built-ins are enabled by default except executable ones.
- User: `<userData>/plugins/<id>/` (install = validated copy). State in `<userData>/plugins/state.json`
  `{enabled: {id: bool}, approvals: {id: {manifestSha256, capabilities}}, settings: {...}, restricted}`.
- Project: `<workspace>/.beichen/plugins/<id>/` — declarative contributions only, and only when the
  workspace is trusted (the existing project-trust model); executable contributions from project plugins
  are refused in this round.
- Never write to the real profile in tests: every desktop/unit test uses a temp `--user-data-dir`.

### 6.4 Trust
Declarative = no approval. Executable = disclosure dialog listing every extension/MCP server with its
entry/command and each capability in plain words; default button Cancel; approval stores the manifest
SHA-256 + capabilities; any change of manifest or entry files disables it with "Changed since approval —
review again". Restricted mode (Settings › Plugins) turns every executable contribution off. Enabling or
disabling an executable plugin restarts the window's Pi process the same way a model change does
(between turns only).

### 6.5 Plugin manager UI
List rows: icon (24 px), name, version, scope badge (Built-in / User / Project), one-line description,
contribution badges (Theme, Commands, Skills, Keys, Settings, Extension, MCP), status, enable switch.
Details: description, author/homepage, "What it adds" inventory with file paths, permissions in plain
words, settings form, problems with pointers, actions (Enable/Disable, Open folder, Reload, Uninstall
for user plugins). Header actions: Install from folder…, Open plugins folder, Reload all, Restricted
mode switch. Errors never block other plugins.

## 7. Engineering rules for the round

- Work only in your worktree; never touch `C:\Users\35439\Documents\ChatGPT\pi优化`, the real profile
  `%APPDATA%\beichen-pi-desktop`, `C:\Users\35439\.codex` or `C:\Users\35439\Desktop\.codex`. No pushes,
  no real providers, no local models.
- Keep behaviour: every feature that exists today must still be reachable (often one level deeper).
  Accessibility names, keyboard paths, Stop ordering, approval docking, `--no-approve`, sandbox and
  permission semantics are unchanged.
- Entry bundle budget stays ≤ 500 kB (tools/bundle-budget.mjs). Settings pages, Customize, plugin
  manager, theme gallery art and the environment popover are lazy chunks.
- `npm run check` must pass (typecheck, all unit tests, build). Update desktop tests that assert old
  layout/selectors to assert the new design (do not delete coverage); run the affected desktop tests with
  `node tools/run-desktop-tests.cjs <name …>` (needs `npm run build` first) and report the result.
- Contrast: every text/background pair ≥ 4.5:1 in both default themes (workbench-visual test asserts it);
  keep the visual test producing screenshots for every major surface, including the new Settings pages,
  Customize and the plugin manager.
- Commit on your branch with clear messages ending with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

---

## 8. Amendments after the critic's phase-1 review (binding)

The critic's report (68 items) is in the session scratchpad as `critic-r4-phase1.md`. The integration
lead adopted these changes to the sections above:

1. **Agents IA.** The sidebar views are Code · Agents (代理任务) · Chat. Agents is one page with tabs
   Missions · Workflows · Automations, and each tab's empty state explains the concept in one sentence.
   The sidebar "Needs you" group is the single inbox.
2. **Theme ids.** `paper` is the new clean light default ("Paper / 纸白"). `cream` stays Creamy Cozy, an art
   theme. A legacy stored `cream` migrates to `paper`. "Minimal Codex" is renamed "Obsidian" (id `codex`).
   Art themes appear in their own gallery group.
3. **Contrast and type.** Input borders ≥ 3:1 and meta ≥ 4.5:1 on canvas, raised, hover and selected,
   checked in all seven themes and for plugin themes at load. A forced-colors section is required.
   Sizes are integers, minimum 12 px, body 14 px, and the context ring shows no numerals.
4. **Window chrome.** Native caption buttons and Snap Layouts via `titleBarOverlay`. The window size,
   position and maximised state are restored. A native Cut/Copy/Paste/spelling context menu follows the
   interface language. The meteor flight never runs on first launch and is triggered by double-click.
5. **States.** Boot screen with a timeout, Retry, logs and diagnostics. A docked connection card when the
   agent stops. Failed turns offer Retry and Change model. Skeletons follow a 150 ms rule.
   Breakpoints at 1280 (inspector overlays) and 1100 (sidebar icons). Find in conversation (Ctrl+F).
6. **First run.** Language and theme from the OS, connect a model, then choose a folder or start without
   a project in a scratch folder under userData. Documents is never the default workspace.
7. **Copy.** No vendor names (Codex/ChatGPT) and no "Pi" in primary UI. Response profiles are renamed
   by effect (Balanced, Thorough, Quiet, …) with no FREE badge. Engineering labels are removed. One
   glossary: 会话/Session, 任务/Task (inside Agents), 计划任务/Schedule, lowercase "worktree" for the
   git feature, "Unstaged" in diffs. The third-party relay preset moves to a collapsed
   "Community presets" list with a disclosure.
8. **Keyboard.** Structured chord storage recorded by `code`. Protected keys (Esc, Enter, Ctrl+C/V/X/Z/A,
   Alt+F4, F6) cannot be remapped. The Esc precedence is popup → recorder → maximised pane → stop (only
   with the composer focused and no popup). Added bindings include Ctrl+, Ctrl+B Ctrl+F Ctrl+W Ctrl+Tab
   Ctrl+1–9 Ctrl+Shift+D Ctrl+Shift+B Ctrl+Shift+I F2 and zoom.
9. **Customisation.** Contrast, inspector side, follow-up behaviour (steer or queue) and prevent sleep
   are added. The theme builder (base, accent, contrast in OKLCH, export/import JSON) is required. The
   accent is clamped to a safe value. Inspector auto-open defaults to off.
10. **Plugins.** They live in Customize; Settings links there. "Rules" in Customize is renamed
    "Instructions". Theme tokens are contrast-validated, with status and approval tokens protected and
    values limited to colour literals. Plugin keybindings may bind only their own commands to free,
    non-protected chords. Skills with non-Markdown files count as executable. Command and skill text
    is shown before enabling, and commands insert into the composer without sending. Approval hashes the
    whole plugin tree. Sensitive settings use safeStorage. Update, downgrade and uninstall follow
    explicit rules. Disclosures say "Runs outside the sandbox with your user rights". Ids are unique
    across scopes.
11. **Budget.** The entry budget is funded by deleting the legacy Chat shell and moving copy tables out of
    `App.tsx`. Source maps are not packaged.
