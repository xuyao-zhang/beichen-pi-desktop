# Design system: the control kit

Every button, switch, keycap, tab, segmented control, badge, menu row, settings row and selection mark in 北辰 Pi is one of the classes below. They live in one file, `src/design/controls.css`, imported once on the first-paint path (`src/main.tsx`, after `shell.css`). The spec is §3 of `DESIGN_DIRECTION.md`.

The rule: **a stylesheet may position a control (margin, flex or grid placement, `justify-self`) but never restyles it.** If a control needs a look the kit does not have, add it to the kit, in `controls.css`, for every page at once. `tests/design-kit.test.mjs` enforces the mechanical half of this:

- switch-track and keycap rules (`.wb-switch*`, `.wb-keycap`, `kbd`) may appear only in `controls.css`;
- no stylesheet uses a `font-weight` other than 400 or 600, a `backdrop-filter`, a `letter-spacing` other than 0, or a font size under 12 px.

An exception goes into the `EXCEPTIONS` list in that test, with the rule it covers and the reason. The list is empty today. Keep it that way.

Tokens only: colours come from `--wb-*` (`src/workbenchTheme.css`), scale from `src/design/tokens.css`. No raw hex values in components. Type is never below 12 px, weights are 400 and 600, letter-spacing is 0. One accent colour; switches and tabs are neutral. The sections below say what the tokens are, how the page is laid out, and how copy is written.

## Tokens

Two files, loaded in this order by `src/main.tsx`: `src/workbenchTheme.css` holds the palettes, and `src/design/tokens.css` holds everything that does not depend on the theme. A component reads tokens; it never reads a hex value.

**Palette (per theme).** Every theme fills the same roles: surfaces `--wb-sidebar`, `--wb-canvas`, `--wb-panel`, `--wb-raised`, `--wb-hover`, `--wb-selected`; lines `--wb-border` and `--wb-strong-border` (form controls and anything that must be seen at 3:1); text `--wb-text`, `--wb-muted`, `--wb-meta`; one accent (`--wb-accent`, `--wb-accent-hover`, `--wb-accent-text` for text on it, `--wb-accent-fg` for accent-colored text, `--wb-accent-soft`); status `--wb-good`, `--wb-wait`, `--wb-fail`, `--wb-info`; diff, code and syntax colors (`--wb-diff-*`, `--wb-code-*`, `--wb-syn-*`); `--wb-focus`, `--wb-selection`, `--wb-scroll-thumb`, `--wb-overlay`. Obsidian (`data-workbench-tone="charcoal"`) and Paper (`parchment`) are the two neutral palettes; the art themes override them under `.theme-<id>`. The person's accent and plugin themes arrive as inline custom properties on `.app-shell` and win. Text on every surface keeps 4.5:1 or better (`tests/visual-tokens.test.mjs`, the visual desktop test, and the plugin validator for plugin themes).

**Scale (`tokens.css`, set on `.app-shell`).**

| Group | Tokens |
| --- | --- |
| Type | `--wb-font-ui`, `--wb-font-mono`; sizes `--wb-text-xs` 12, `--wb-text-sm` 12, `--wb-text-md` 13 (the interface size), `--wb-text-body` 14 (conversation), `--wb-text-lg` 16, `--wb-text-xl` 20, `--wb-text-2xl` 28, `--wb-text-code` 13, `--wb-text-diff` 12. The base sizes follow the Appearance settings (interface 12-16, code 11-16), and the derived ones keep an integer pixel and never fall under 12. |
| Weight | `--wb-weight-regular` 400 and `--wb-weight-strong` 600. (`--wb-weight-medium` 500 exists but nothing uses it; do not.) |
| Space | A 4 px grid: `--wb-space-1` 2, `-2` 4, `-3` 6, `-4` 8, `-5` 12, `-6` 16, `-7` 20, `-8` 24, `-9` 32, `-10` 40, `-11` 48, `-12` 64. |
| Control height | `--wb-h-row` 32, `--wb-h-button` 30, `--wb-h-icon` 28, `--wb-h-titlebar` 44, `--wb-h-composer` 96, `--wb-h-menu-row` 30, `--wb-h-tabstrip` 36. Compact density (`data-density="compact"`) and spacious density change all of them together. |
| Icon | `--wb-icon` 16, `--wb-icon-sm` 14, `--wb-icon-lg` 20. |
| Radius | `--wb-radius-xs` 4, `-sm` 6, `-md` 8, `-lg` 12, `-xl` 16, `-pill`. |
| Elevation | `--wb-elevation-0` none, `-1`, `-2` (menus), `-3` (dialogs). No glass, blur or glow. |
| Motion | `--wb-motion-fast` 120 ms, `-base` 180 ms, `-slow` 240 ms, `--wb-ease-enter`, `--wb-ease-exit`; all 0 ms when `data-motion="reduce"`. |
| Focus | A 2 px `--wb-focus` ring with a 2 px offset on every `:focus-visible`. Inputs use the same ring inset; there are no glow halos. |

## Type rules

12 px is the minimum, in every language. Two weights only, 400 and 600; letter-spacing is 0. A row's title is 13/600 and its meta line 12/400 `--wb-meta`. The page title (`h1`) is `--wb-text-xl`; the empty-state heading is 28/600. Conversation text is `--wb-text-body` (one step above the interface size) at `--wb-line-height-body`, and its width follows the Reading width setting (640, 760, 960 px or full).

## Layout grid

- **Frame.** A 44 px title bar spans the window (40 and 48 px in compact and spacious density). Below it: the sidebar (default 248 px, 184-400 px), the main column, and the inspector (default 360 px, 224-960 px) on the end side or the start side. Widths and the open state are saved per workspace (`src/workbenchState.ts`); the drag handles are real separators and are keyboard operable.
- **Main column.** The conversation is a centered column of at most the reading width, with the composer at the same width below it. Pages (Settings, Agents, Customize) are a page header plus a body; they carry no session context, so no breadcrumb, worktree badge or inspector toggle appears for them.
- **Spacing.** Gaps and padding come from the 4 px space tokens: 8 px inside a control group, 12-16 px between related blocks, 24 px or more between sections. A form row is 48 px, 56 px with a description.
- **Narrow windows.** The minimum window is 980 by 660 px. Below 1100 px wide some hints (such as the keycaps in the title bar) are hidden; nothing may clip or overlap the composer. The visual desktop test checks 1024 by 700 and 2560 by 1440.

## Copy rules

- Sentence case: "Code review", not "Code Review". `tests/sentence-case.test.mjs` checks the shell, pane and plugin copy.
- Plain words. Never a raw id (`task-1`, `request_decision`), UUID, SID, JSON pointer, "AppContainer", "telemetry" or "exited with code N" in the interface; say the concept, or put the detail in a disclosure that starts collapsed.
- One glossary. The view is "Agents" (智能体); one unit of work is a "mission" (任务) with "tasks" (子任务) inside it; the isolated checkout is a "worktree" (工作树); the settings page is "Permissions & safety" (权限与安全).
- Not being in a worktree is normal, never a warning. Its status sits quietly in the environment popover.
- Windows conventions: "Ctrl" keycaps, never the Command symbol; the shortcut spelling is "Ctrl", "Shift", "Alt", "Enter", "Esc", "Tab".
- Each language is written natively and shown alone; never both at once. English uses US spelling ("color", "summarize", "canceled"). Every string exists in both languages, and the tests that read the copy files check parity.
- Safety wording is defined once, in `src/safetyCopy.ts`, and every surface reads it; do not paraphrase it.

## Classes

### Buttons

| Class | Use |
|---|---|
| `.wb-btn` | A text button. Secondary by default: filled `--wb-hover`, 1 px `--wb-border`, 13/400. 28 px tall; 32 px inside settings, dialogs and the first-run page, or with `.wb-btn--lg`. |
| `.wb-btn--primary` | The one main action of a surface: `--wb-accent` fill, 13/600. One per dialog, card or step. |
| `.wb-btn--secondary` | Same as the default; name it when you want the call site to say what it means. |
| `.wb-btn--ghost` | Quiet action next to a primary: no fill, no border, muted text. |
| `.wb-btn--danger` | A destructive action that is not yet confirmed: ghost with `--wb-fail` text. |
| `.wb-btn--danger-solid` | The confirm step of a destructive action, in a dialog only: `--wb-fail` fill. |
| `.wb-btn--sm`, `.wb-btn--lg` | Force 28 px or 32 px. |
| `.wb-icon-btn` | An icon-only button: 28 px square (`--wb-h-icon`, so compact and spacious density apply), 16 px icon, muted until hover. Always has an `aria-label`. `aria-pressed="true"` and `aria-expanded="true"` show the pressed look. |

The approval card footer is the one documented size exception: its buttons are 30 px (`--wb-h-button`, which follows density) because the card's footer is 30 px by spec.

Disabled is 40 % opacity. Focus-visible is the token ring (2 px `--wb-focus`, offset 2). A button with an icon puts the icon first inside the button; the kit gives it 16 px and a 6 px gap.

### Switch

`Switch` (`src/settings/controls/Switch.tsx`) is the only switch. Props: `checked`, `onChange(checked)`, `disabled?`, `label?` (only when it is not inside a `SettingRow`, which names it). It renders `button.wb-switch[role=switch][aria-checked]` with a `.wb-switch-thumb`. Off is an outline track and a muted thumb. On is a `--wb-text` track and a canvas thumb that carries a check, so the state never rests on colour alone. Never write another switch.

### Keycaps

`Keycaps` (`src/design/Keycaps.tsx`) draws a shortcut. Props: `chord` (a string such as `"Ctrl+K"`, `"Ctrl K"`, `"Esc"`, respelled to the shared names), or `keys` (the list the keymap gives, for example `chordKeys(chord, mac)`; used as is), `className?` (placement only), `hidden?` (decorative hint next to a label). Output: `span.wb-keycap-group` (4 px gap, no "+" drawn) holding `kbd.wb-keycap` (20 px tall, 12/400, radius 4, `--wb-border`).

One spelling everywhere: "Ctrl", "Shift", "Alt", "Enter", "Esc", "Tab", "↑", "↓". `keycapName` and `keycapNames` expose the respelling of a chord string. `KeyHints` (`src/design/KeyHints.tsx`) turns a copy string such as `"↑↓ Select · ↵ Open · Esc Close"` into keycaps followed by their action, for footers. A run of chords ("Ctrl K" then "Ctrl S") is a `.wb-keycap-sequence`. Used by the title bar, sidebar, command center, menus (the shortcut on the right of a row), approval card, shortcut sheet, Keyboard settings and Customize.

### Tabs

`.wb-tabs` (the strip, with a 1 px bottom border) and `.wb-tab` (a button, 13/400, 13/600 when selected). The selected tab, marked by `aria-selected="true"`, `data-active="true"` or `.is-selected`, gets a 2 px `--wb-text` bar. Tabs are neutral, never accent. A count goes in a `<small>` inside the tab. Used by the Agents page, Customize, the Changes pane, the inspector's dock tabs and the mission artifact dialog.

### Segmented control

`.wb-segmented` (28 px, radius 6, `--wb-hover` track) holding `.wb-segment` buttons. The selected segment (`aria-checked`, `aria-pressed`, `aria-selected` or `.is-selected`) is raised (`--wb-raised`). `Segmented` (`src/settings/controls/Segmented.tsx`) is the radio-group component for Settings; panels that switch a view use the classes directly with `aria-pressed`.

### Badge

`.wb-badge` (20 px, radius 4, 12/400), neutral by default. Tints: `.wb-badge--wait`, `.wb-badge--error`, `.wb-badge--success`. A leading 12 px icon is allowed. Used for counts (sidebar), scope and contribution labels (plugins), the network state, and a title-bar warning.

### Menu

`.wb-menu` (the panel: `--wb-raised`, 1 px border, radius 8, elevation 2) holding `.wb-menu-item` rows (30 px, `--wb-h-menu-row`): a `.wb-menu-icon` 16 px slot that stays empty when there is no icon, a `.wb-menu-label` (with an optional `<small>` detail), and a `Keycaps` group on the right. `aria-checked="true"` rows show the check in the icon slot. `.wb-menu-separator`, `.wb-menu-heading`, `.is-danger`. `ShellMenuList` (`src/shell/ShellMenuList.tsx`) is the component; the inspector menu and the plugin menu use the same classes.

### Row

`.wb-row` is the anatomy of a settings or list row, 48 px, or 56 px when it has a description: `.wb-row-text` holding `.wb-row-title` (13/600) and `.wb-row-meta` (12/400 `--wb-meta`), and `.wb-row-control` on the right. `SettingRow` and the plugin settings use it.

### Selection mark

`.wb-selectable` marks a row in a vertical list or navigation. When selected (`aria-selected`, `aria-pressed`, `aria-current`, `data-selected="true"`, `.is-selected` or `.current`) it gets the `--wb-selected` background plus a 2 px accent bar on the leading edge, inset 8 px top and bottom. Used by sidebar rows, the session list, Settings navigation, the plugin list, the command center, workflow and checkpoint lists. Tabs use the underline; segmented controls use the raised segment. Never draw a selection with an outline box.

## What was migrated

Switches: the Settings switch (`settings.css`) and the Customize switch variables (`plugins.css`) became the one `.wb-switch`; `switchState.css` is gone.

Keycaps: the title bar, sidebar (`Ctrl N`, `Ctrl K`), command center and its hint footer, menu shortcuts, approval card, shortcut sheet, composer suggestion (`Tab`), Keyboard settings, plugin keybindings.

Buttons: `wb-button`, `outline-button`, `primary-button`, `pl-button`, `cz-button`, `wb-icon-button`, `pl-icon-button`, `shell-icon-button` became `.wb-btn` and `.wb-icon-btn`. The generic `panel button` rules of the Agents panels (missions, workflows, automations, ecosystem), approvals and plan card, modal actions, worktree and rewind dialogs, file editor, rules, skill library, project set and environment, git publish, code review, outside approval, lifecycle, operator and the other inspector panels were deleted, and their buttons carry `.wb-btn`.

Tabs: Agents, Customize, Changes (review tabs), dock tabs, mission artifacts. Segmented: command center scopes, plugin filter, diff scope and staged/unstaged, rules tabs, git publish views, Agents and ecosystem and automation tabs, mission filters. Badges: sidebar counts, plugin badges, command source, network state, title-bar warning. Menus: `ShellMenuList`, the inspector menu, the plugin menu. Rows: `SettingRow`, plugin settings and the restricted-mode row. Selection: sidebar, session rows, Settings navigation, plugin rows, command options, workflow list, project folders, file and checkpoint lists.

## Known exceptions

These are controls that are not buttons in the kit's sense and keep their own small stylesheet; each is a candidate for the next pass:

- the composer's send button, the model and mode pills, and the composer `+` (the composer owns them);
- hover-revealed inline actions in a diff hunk heading, tool-activity step buttons, steering-queue item actions and message actions (compact, appear on hover);
- chips (`.wb-run-chip`, reference chips, quote chips) and list-row buttons (history hits, worktree rows, session rows);
- the transient @ mention and slash suggestion popups tint the active option and do not draw the selection bar;
- the diff gutter's line-comment buttons and hunk headings (compact, tied to an 18 px diff row);
- the error boundary (`WorkbenchErrorBoundary`) draws with its own variables because it must render when the rest of the app has failed.

None of them define a switch track or a keycap, so the lint test does not need an exception for them.

## Fields (added in wave 3, phase 2)

The form pieces of a dialog live in `src/design/fields.css` (imported by `src/mission.css`, so they ship on the first-paint path with no extra chunk) and `src/design/MenuSelect.tsx`:

| Piece | Use |
|---|---|
| `.wb-field` | A label (12/400 meta) above one control, with an optional `<small>` help line. |
| `.wb-input`, `.wb-textarea` | 32 px text input and an auto-growing textarea (no resize grip). 1 px `--wb-strong-border`, radius 6, the token focus ring with offset -1, never a halo. |
| `MenuSelect` / `.wb-select` | The select: a field-looking button that opens the one menu (radio rows, the current one ticked). Never a native `<select>` in a dialog. |
| `.wb-card` | A group of fields: 1 px border, radius 8, 12 px padding; its `legend` is 13/600 in the text colour. |
| `.wb-disclosure` | A `<details>` with a 14 px chevron that turns 90 degrees and a 12/400 meta summary. |
| `.wb-form`, `.wb-form-header`, `.wb-form-body`, `.wb-form-footer` | A dialog: title and a close icon button, a scrolling body, a sticky footer with Cancel and the one primary button. |
| `.wb-check-row` | A checkbox or radio with its label, 28 px. |

The Agents page uses them with the kit row: each task is `.wb-row` (status glyph, title, one meta line, actions on the right) with a collapsed Details disclosure.
