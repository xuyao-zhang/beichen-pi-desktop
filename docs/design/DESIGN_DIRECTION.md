# 北辰 Pi — Polaris design direction (round 4, aesthetics director)

Status: visual target for E1 (shell & tokens), E2 (settings & customisation) and E3 (plugins & Customize).
It refines `docs/REDESIGN_SPEC.md` (binding IA) with exact values. Where this file and the spec disagree on a
*value*, this file wins; the IA is unchanged. Disagreements with the spec are listed in §9.

Companion files in this folder:
`palettes.mjs` (single source of every colour), `contrast.mjs` (WCAG check, prints §1.4), `tokens.css`
(generated, paste-ready for `src/workbenchTheme.css` + `src/design/tokens.css`), `mockups/*.html|png`.

The one-sentence brief: **a quiet, warm-graphite room where only the work and one clay accent speak.**
Everything that is not the conversation is drawn one step darker/lighter than the canvas, never boxed,
never coloured. If a reviewer can name a decoration, remove it.

---

## 0. Ten rules every executor applies before anything else

1. **Three surfaces per screen, not more**: sidebar (darkest in dark / greyest in light), canvas, raised.
   Hover and selected are tints, not new boxes. No borders inside the sidebar or around rows.
2. **One hairline**: 1 px `--wb-border` only between columns (sidebar | main | inspector), around the
   composer, menus, popovers, dialogs, code blocks, settings groups. Never around messages, rows, chips.
3. **Accent = focus ring, selection mark (the 2 px bar on selected rows), primary button, send.** Not icons, not headings, not badges,
   not the context ring, not links in chrome (links in prose use `--wb-link`).
4. **Three text sizes per surface, integers only**: 12 (meta) / 13 (UI) / 14 (prose) in the conversation;
   16 and 20 only as titles on pages and Settings; 28 only in the empty state. **Nothing below 12 px**, not
   even keycaps or counters; `--wb-text-xs` = `--wb-text-sm` = 12 px (see §4).
5. **Weights 400 and 600.** 600 = titles, names, the label column in Settings, the user's own session
   title. Body, rows, menus = 400. 500 only in segmented controls.
6. **Everything on the 4 px grid**: heights 24/28/32/36/40/44/48, paddings 4/8/12/16/20/24/32.
   Icon 16 inside a 28 or 32 box is centred (6 or 8 px inset); icons never get odd offsets.
7. **Left edges align**: sidebar icons at x = 20 (8 px sidebar padding + 12 px row padding),
   labels at x = 46 (icon 16 + gap 10). Prose, "Worked for" chevron text, code blocks and the composer's
   text all start on the same x inside the reading column.
8. **No ALL CAPS, no letter-spacing, no italics in chrome, no emoji, no gradients, no glow, no blur.**
9. **State is shown once**: model in the composer pill only, project in the breadcrumb only, context in the
   ring only. If a fact appears twice on one screen, delete the second.
10. **Motion is opacity + transform only, ≤ 240 ms**, and nothing moves while the agent streams except the
    running indicator.

---

## 1. Colour

Decisions from the integration lead folded in (2026-11-28): light default id is **`paper`** ("纸白 / Paper"); `cream` stays the
Creamy Cozy art theme; "Minimal Codex" is renamed **Obsidian** (id `codex` kept internally); sidebar views are
**Code · Agents · Chat**; "Needs you" is the single inbox; native caption buttons via `titleBarOverlay`.

### 1.1 Obsidian (dark default, id `codex`) and Paper (light default, id `paper`)

Calmer and less brown than today: hue ≈ 75–90° (warm grey, not tan), chroma ≈ 0.003–0.006 OKLCH in
the neutrals. One clay accent, slightly deeper in Paper so white text on it passes.

| Role | Obsidian | Paper | Use |
|---|---|---|---|
| `--wb-sidebar` | `#161615` | `#f3f2ee` | sidebar column incl. its part of the title bar |
| `--wb-canvas` | `#1c1c1b` | `#faf9f7` | main column, title bar over main |
| `--wb-panel` | `#1f1f1e` | `#f6f5f2` | inspector, settings nav, page side panels |
| `--wb-raised` | `#262625` | `#ffffff` | composer, menus, popovers, dialogs, settings groups, cards |
| `--wb-bubble` (new) | `#2a2a28` | `#efede8` | user message bubble (raised is invisible on Paper) |
| `--wb-hover` | `#2c2c2a` | `#edebe6` | hover fill of rows/buttons |
| `--wb-selected` | `#333230` | `#e3dfd6` | active view, selected row (+ 2 px accent inset bar, §3.3), active segment |
| `--wb-border` | `#2e2d2b` | `#e5e2db` | the one hairline (decorative, ~1.24:1) |
| `--wb-border-hover` (new) | `#42413e` | `#d3cfc6` | composer/card border on hover & focus-within |
| `--wb-strong-border` | `#77736c` | `#8c8880` | form inputs, switch-off outline, checkbox — **≥ 3:1** |
| `--wb-text` | `#ecebe7` | `#1f1e1c` | primary text, active icon |
| `--wb-muted` | `#bfbcb5` | `#4b4843` | secondary text, default icon colour |
| `--wb-meta` | `#a19d96` | `#5f5c56` | timestamps, descriptions, placeholders, group headers |
| `--wb-accent` | `#d97757` | `#b4532f` | primary button, send, slider fill, selected-row bar |
| `--wb-accent-hover` (new) | `#e0866a` | `#a04727` | hover of the above |
| `--wb-accent-text` | `#1c1c1b` | `#ffffff` | text/icon on accent (alias `--wb-accent-ink`) |
| `--wb-accent-fg` (new) | `#e8957a` | `#9c4626` | accent used *as text* (selected tab label if wanted, "Undo" in a toast) |
| `--wb-accent-soft` (new) | `#d977571f` | `#b4532f17` | selection tint behind selected theme tile/swatch only |
| `--wb-focus` | `#e0866a` | `#b4532f` | 2 px focus outline |
| `--wb-good` | `#8fbf86` | `#3b6936` | tests passed, connected, `+` in diffs |
| `--wb-wait` | `#dcae63` | `#83591a` | needs approval, unsafe mode, waiting |
| `--wb-fail` | `#f08c7d` | `#b03a2e` | failed, `−` in diffs, destructive text |
| `--wb-info` | `#8db3e2` | `#2f5f99` | neutral notices (rare) |
| `--wb-code-bg` | `#171716` | `#f4f2ee` | code blocks, terminal, diff body |
| `--wb-code-header` (new) | `#1f1f1e` | `#eeebe5` | code-block header row |
| `--wb-code-text` | `#e3e1db` | `#2a2825` | code |
| `--wb-inline-code-bg` | `#2c2c2a` | `#efece6` | inline code (no border) |
| `--wb-inline-code-text` | `#efd2c4` | `#8a3c22` | inline code |
| `--wb-link` | `#e8957a` | `#9c4626` | links in prose; underline at 40 % alpha, solid on hover |
| `--wb-selection` | `#d9775740` | `#b4532f33` | `::selection` |
| `--wb-scroll-thumb` / `-hover` | `#ffffff26` / `#ffffff40` | `#00000024` / `#0000003d` | 8 px overlay scrollbars, thumb radius 4, 2 px inset |
| `--wb-overlay` | `#0a0a0a99` | `#1f1e1c47` | dialog / settings scrim (settings is opaque, see §3.20) |
| `--wb-tooltip-bg` / `-text` (new) | `#3b3a37` / `#f3f2ee` | `#2b2a27` / `#f6f5f2` | tooltips are inverted-dark in both themes |
| `--wb-diff-add-bg` / `-del-bg` | `#8fbf861a` / `#f08c7d1a` | `#3b693614` / `#b03a2e12` | diff line tint; 2 px marker in `--wb-good` / `--wb-fail` |
| `--wb-close-hover` | `#c42b1c` (+ white glyph) | same | Windows close button only |

Syntax (both ≥ 4.5:1 on `--wb-code-bg`; comment is not italic in diffs, italic allowed in prose code):

| Token | Obsidian | Paper |
|---|---|---|
| `--wb-syn-keyword` | `#e39a7f` | `#a3462a` |
| `--wb-syn-string` | `#a8c48f` | `#4b6b33` |
| `--wb-syn-number` | `#dcb36f` | `#86581a` |
| `--wb-syn-comment` | `#8f8b84` | `#6d6a63` |
| `--wb-syn-function` | `#93b6e0` | `#305f97` |
| `--wb-syn-type` | `#86c0b4` | `#2a6a64` |
| `--wb-syn-constant` | `#d3a0c4` | `#8a3f73` |
| `--wb-syn-punct` (new) | `#bfbcb5` | `#55524c` |

### 1.1a Type scale (replaces spec §3.1 values)

| Token | Value | Use |
|---|---|---|
| `--wb-text-xs` | 12 px | keycaps, counters, timestamps (was 11) |
| `--wb-text-sm` | 12 px | meta lines, descriptions |
| `--wb-font-size-ui` | 13 px (pref 12–16) | UI |
| `--wb-font-size-body` | ui + 1 = 14 px | prose, composer, bubbles (was 14.5) |
| `--wb-line-height-body` | 1.7 (≈ 24 px at 14) | prose (pref 1.5 / 1.7 / 1.85) |
| `--wb-text-lg` | 16 px | section titles |
| `--wb-text-xl` | 20 px | page titles |
| `--wb-text-2xl` | 28 px | empty-state headline |
| `--wb-font-size-code` | 13 px; diffs 12 px | code |

When the UI-size preference changes, every derived size is rounded to an integer (`round(up, calc(...), 1px)`).

### 1.2 Elevation

| Level | Obsidian | Paper | Used by |
|---|---|---|---|
| e0 | none | none | panes, rows, code blocks, settings groups |
| e1 `--wb-shadow-1` | `0 1px 2px #0000004d` | `0 1px 2px #1f1e1c0f` | composer, docked cards, active segment, slider thumb |
| e2 `--wb-shadow-2` | `0 4px 12px #00000059, inset 0 1px 0 #ffffff0a` | `0 4px 12px #1f1e1c14, 0 0 0 1px #1f1e1c08` | menus, popovers, tooltips, toasts |
| e3 `--wb-shadow-3` | `0 16px 40px #00000080, inset 0 1px 0 #ffffff0a` | `0 16px 40px #1f1e1c24` | dialogs, command center |

### 1.3 How colours are used (quick reference)

- Icons: `--wb-muted` at rest, `--wb-text` on hover/active. Never accent. Status icons use status colours.
- Text hierarchy per row: one `--wb-text` element, everything else `--wb-meta`. `--wb-muted` is for
  secondary *content* (inactive nav labels, prose blockquotes, tool verbs), not decoration.
- Disabled: text `--wb-meta` with `opacity: .55` on the whole control (disabled text is exempt from 4.5:1),
  no hover fill, `cursor: default`.
- Status tints: `color-mix(in srgb, var(--wb-wait) 14%, transparent)` behind `--wb-wait` text for badges
  (Obsidian), 12 % in Paper. Same recipe for good/fail. That is the only use of tinted fills.

### 1.4 WCAG contrast (generated by `node contrast.mjs`)

Every text role passes 4.5:1 on every surface it can sit on, including hover and selected; input borders
and focus pass 3:1. Re-run the script after any change; `tests/design-tokens.test.mjs` should embed the same
pairs.

#### Obsidian (`codex`) — text on surface (all must be >= 4.5)

| fg \ bg | sidebar #161615 | canvas #1c1c1b | panel #1f1f1e | raised #262625 | hover #2c2c2a | selected #333230 |
|---|---:|---:|---:|---:|---:|---:|
| text #ecebe7 | 15.18 | 14.30 | 13.83 | 12.70 | 11.73 | 10.74 |
| muted #bfbcb5 | 9.55 | 9.00 | 8.70 | 7.99 | 7.38 | 6.75 |
| meta #a19d96 | 6.71 | 6.32 | 6.11 | 5.61 | 5.18 | 4.74 |
| accent-fg #e8957a | 7.77 | 7.32 | 7.08 | 6.50 | 6.00 | 5.50 |
| link #e8957a | 7.77 | 7.32 | 7.08 | 6.50 | 6.00 | 5.50 |
| good #8fbf86 | 8.59 | 8.09 | 7.83 | 7.19 | 6.64 | 6.08 |
| wait #dcae63 | 8.86 | 8.35 | 8.07 | 7.41 | 6.85 | 6.27 |
| fail #f08c7d | 7.55 | 7.11 | 6.88 | 6.31 | 5.83 | 5.34 |
| info #8db3e2 | 8.35 | 7.86 | 7.60 | 6.98 | 6.45 | 5.90 |

| pair | ratio | min |
|---|---:|---:|
| accent-text on accent (primary button) | 5.46 | 4.5 |
| accent-text on accent-hover | 6.32 | 4.5 |
| code-text on code-bg | 13.72 | 4.5 |
| inline-code-text on inline-code-bg | 9.79 | 4.5 |
| meta on code-bg | 6.65 | 4.5 |
| meta on code-header | 6.11 | 4.5 |
| syn-keyword on code-bg | 7.86 | 4.5 |
| syn-string on code-bg | 9.36 | 4.5 |
| syn-number on code-bg | 9.16 | 4.5 |
| syn-comment on code-bg | 5.29 | 4.5 |
| syn-function on code-bg | 8.55 | 4.5 |
| syn-type on code-bg | 8.72 | 4.5 |
| syn-constant on code-bg | 8.20 | 4.5 |
| syn-punct on code-bg | 9.46 | 4.5 |
| strong-border vs canvas (input border 3:1) | 3.62 | 3 |
| strong-border vs raised | 3.21 | 3 |
| strong-border vs panel | 3.50 | 3 |
| focus ring vs canvas (3:1) | 6.32 | 3 |
| focus ring vs raised | 5.62 | 3 |
| accent vs raised (send button shape 3:1) | 4.85 | 3 |
| border vs canvas (decorative hairline, no minimum) | 1.24 | — |

#### Paper (`paper`) — text on surface (all must be >= 4.5)

| fg \ bg | sidebar #f3f2ee | canvas #faf9f7 | panel #f6f5f2 | raised #ffffff | hover #edebe6 | selected #e3dfd6 |
|---|---:|---:|---:|---:|---:|---:|
| text #1f1e1c | 14.87 | 15.83 | 15.28 | 16.66 | 13.98 | 12.53 |
| muted #4b4843 | 8.13 | 8.65 | 8.35 | 9.10 | 7.64 | 6.84 |
| meta #5f5c56 | 5.95 | 6.33 | 6.11 | 6.66 | 5.59 | 5.01 |
| accent-fg #9c4626 | 5.65 | 6.02 | 5.81 | 6.33 | 5.31 | 4.76 |
| link #9c4626 | 5.65 | 6.02 | 5.81 | 6.33 | 5.31 | 4.76 |
| good #3b6936 | 5.75 | 6.12 | 5.91 | 6.44 | 5.41 | 4.84 |
| wait #83591a | 5.50 | 5.85 | 5.65 | 6.16 | 5.17 | 4.63 |
| fail #b03a2e | 5.37 | 5.72 | 5.52 | 6.02 | 5.05 | 4.52 |
| info #2f5f99 | 5.83 | 6.20 | 5.99 | 6.53 | 5.48 | 4.91 |

| pair | ratio | min |
|---|---:|---:|
| accent-text on accent (primary button) | 4.98 | 4.5 |
| accent-text on accent-hover | 6.13 | 4.5 |
| code-text on code-bg | 13.15 | 4.5 |
| inline-code-text on inline-code-bg | 6.48 | 4.5 |
| meta on code-bg | 5.96 | 4.5 |
| meta on code-header | 5.60 | 4.5 |
| syn-keyword on code-bg | 5.42 | 4.5 |
| syn-string on code-bg | 5.44 | 4.5 |
| syn-number on code-bg | 5.48 | 4.5 |
| syn-comment on code-bg | 4.83 | 4.5 |
| syn-function on code-bg | 5.85 | 4.5 |
| syn-type on code-bg | 5.62 | 4.5 |
| syn-constant on code-bg | 6.18 | 4.5 |
| syn-punct on code-bg | 6.96 | 4.5 |
| strong-border vs canvas (input border 3:1) | 3.36 | 3 |
| strong-border vs raised | 3.53 | 3 |
| strong-border vs panel | 3.24 | 3 |
| focus ring vs canvas (3:1) | 4.73 | 3 |
| focus ring vs raised | 4.98 | 3 |
| accent vs raised (send button shape 3:1) | 4.98 | 3 |
| border vs canvas (decorative hairline, no minimum) | 1.23 | — |

#### Art themes — lowest ratio of each foreground across sidebar/canvas/panel/raised/hover/selected

| theme | text | muted | meta | accent-fg | on-accent | strong-border vs canvas / raised |
|---|---:|---:|---:|---:|---:|---:|
| ink | 10.94 | 5.88 | 4.86 | 5.06 | 6.43 | 3.54 / 3.82 |
| wuxia | 11.20 | 7.02 | 5.13 | 7.20 | 7.91 | 3.50 / 3.20 |
| nekomimi | 11.56 | 5.90 | 4.54 | 4.85 | 5.21 | 3.32 / 3.49 |
| midnight | 11.53 | 7.30 | 5.38 | 7.45 | 8.82 | 3.84 / 3.43 |
| cream | 11.00 | 5.86 | 4.78 | 4.68 | 5.42 | 3.39 / 3.60 |
| cyber | 12.88 | 8.05 | 5.80 | 7.29 | 7.24 | 3.49 / 3.25 |

---

## 2. Art themes re-based on the roles

The five art themes become *palettes + one art layer*. The layout, components and sizes are identical to
Obsidian/Paper; only role values and the art differ. Status, syntax and code roles inherit from the base.

**Art layer rule (all themes).** One element `.wb-art` at the shell level, `position: absolute`, under every
surface, `pointer-events: none`, `z-index: 0`, image `object-fit: cover`. It is drawn at the stated opacity
**only in two places**: (a) behind the sidebar column, (b) in the canvas *outside* the reading column — a
mask fades it to 0 across the 96 px before the reading column's edge, so no transcript line ever sits on art.
The empty session (no transcript yet) may show the art at the "empty" opacity behind the headline, because
the headline sits on a 28 px text that keeps ≥ 4.5:1 against the art's extreme pixel (check with the
visual test by sampling the 5th/95th percentile luminance of the art under the headline box).
Composer, menus, bubbles, cards, settings and inspector are opaque surfaces — art never shows through them.
Settings overlay and dialogs hide the art (opacity 0, 180 ms).

```css
.wb-art { position:absolute; inset:0; z-index:0; pointer-events:none; background: var(--wb-art) var(--wb-art-pos) / cover no-repeat;
  opacity: var(--wb-art-canvas); -webkit-mask-image: linear-gradient(90deg, #000 0, #000 calc(50% - var(--wb-transcript-width)/2 - 96px),
  transparent calc(50% - var(--wb-transcript-width)/2), transparent calc(50% + var(--wb-transcript-width)/2), #000 calc(50% + var(--wb-transcript-width)/2 + 96px)); }
.app-shell[data-art="off"] .wb-art, .app-shell[data-motion="reduce"] .wb-art { transition: none; }
```

| Theme | Base / mode | Sidebar · Canvas · Panel · Raised | Hover · Selected · Border · Strong | Text · Muted · Meta | Accent · on-accent · accent-fg | Art & placement |
|---|---|---|---|---|---|---|
| 水墨 Ink (`ink`) | Paper, light | `#ece7dd` `#f4f0e8` `#efeae1` `#fbf9f4` | `#e6e0d5` `#ddd6c9` `#ddd6ca` `#857e72` | `#26221d` `#524c43` `#5f584e` | `#a8382a` (seal red) `#fff` `#9a3326` | `ink-wash-bg.png`; sidebar 0.10, canvas gutters 0.22, empty 0.28; position right bottom |
| 武林 Wuxia (`wuxia`) | Obsidian, dark | `#0e0f0f` `#131414` `#161717` `#1c1d1d` | `#232423` `#2a2b2a` `#252626` `#6c6c67` | `#e8e4da` `#bab6ac` `#9f9b92` | `#c9a46a` (bronze) `#131414` `#d4b47f` | `theme-wuxia.png`; sidebar 0.08, canvas 0.20, empty 0.32; position right center |
| 猫娘 Nekomimi (`nekomimi`) | Paper, light | `#f6eff1` `#fcf8f9` `#f9f3f5` `#ffffff` | `#f1e7eb` `#eadbe1` `#ebdfe4` `#95858c` | `#2b2226` `#5b4e54` `#6c5f65` | `#b4466c` (rose) `#fff` `#9f3a5e` | `theme-nekomimi.png`; sidebar 0.08, canvas 0.18, empty 0.26; right bottom |
| 星夜 Midnight (`midnight`) | Obsidian, dark | `#08111f` `#0b1526` `#0e192c` `#132036` | `#18273f` `#1e2f4a` `#1b2a42` `#5f7495` | `#e6eefb` `#b2c0d5` `#95a5bd` | `#8fb4ff` (starlight) `#0b1526` `#a3c1ff` | `theme-midnight-glass.png`; sidebar 0.12, canvas 0.30, empty 0.40; center |
| 奶油 Creamy Cozy (`cream`) | Paper, light | `#f4efe6` `#faf6ef` `#f6f1e9` `#fffdf9` | `#efe8dc` `#e7dfd0` `#e8e0d2` `#8d8576` | `#2e2822` `#5a5148` `#685e54` | `#9a5a2e` (caramel) `#fff` `#8e5229` | `theme-cream.png`; sidebar 0.08, canvas gutters 0.20, empty 0.26; right bottom |
| 赛博 Cyber (`cyber`) | Obsidian, dark | `#0b0910` `#0f0d15` `#13101a` `#19151f` | `#201b28` `#282131` `#241e2d` `#6e6481` | `#ece8f4` `#bfb7ce` `#a39ab5` | `#b388ff` (violet) `#0f0d15` `#c3a1ff` | no image: `radial-gradient(600px 400px at 85% 10%, #b388ff1f, transparent)` on canvas only; no glow on text or buttons |

Retire for all art themes: frosted glass (`backdrop-filter`), glows, text shadows, gradient buttons, coloured
borders, themed fonts. Art only ever sits behind a surface of ≥ 92 % effective opacity *or* in the masked gutters;
the visual test samples screenshot pixels under text runs. In `forced-colors: active` the art layer is hidden.

Theme gallery names (zh / en): 曜石 Obsidian, 纸白 Paper, 奶油 Creamy Cozy, 水墨 Ink, 武林 Wuxia, 猫娘 Nekomimi, 星夜 Midnight, 赛博 Cyber.

---

## 3. Components (comfortable density unless noted; compact / spacious in brackets)

Notation: `h` height, `p` padding (block inline), `r` radius, type as size/weight, colours as token names
without the `--wb-` prefix.

### 3.1 Title bar
- h 44 [40 / 48]; `-webkit-app-region: drag`. Two segments that continue the columns below: over the
  sidebar bg `sidebar`; over main bg `canvas`. **No bottom border.** When the transcript is scrolled > 0,
  a 1 px `border` line fades in under the main segment (120 ms) — it is a scroll cue, not chrome.
- Sidebar segment: p 0 8; sidebar-toggle icon button 28 (icon `PanelLeft` 16 muted) at x 8; brand mark
  at x 44: logo 18 px + gap 8 + "北辰 Pi" 13/600 text. The meteor star (12 px, `accent-fg`) sits 6 px after
  the name, visible at 60 % opacity, 100 % on hover; click = easter egg.
- Main segment: p 0 12 0 16. Session title 13/600 text, max-width 40 %, ellipsis; caret `ChevronDown` 14
  meta, 4 px gap; the pair is a 28 px button (r 6, p 0 8, hover `hover`). Then 12 px gap and the breadcrumb
  12/400 meta: `beichen-pi › main · 本地` — `›` and `·` in meta at 70 % opacity, 6 px side margins. Whole
  breadcrumb is a 24 px button (r 6, p 0 6, hover `hover` + text). Inline rename: input 28 h, r 6,
  border strong-border, same type, Enter saves, Esc cancels.
- **Warning badge** (after breadcrumb, gap 6): h 20, r 4, p 0 6, 12/600, icon `TriangleAlert` 12, gap 4,
  colour `wait`, bg wait tint 14 %. Label ≤ 4 Han / 2 words: 网络已开放 / Network on; 无沙箱 / No sandbox;
  完全放行 / Bypass; 未隔离 / Not isolated (worktree). Tooltip = one sentence + action.
- Right cluster (gap 4): command center icon button 28 (`Search` 16) + `Ctrl K` keycap when window
  > 1100 px (keycap style §3.22, 8 px gap); changes counter (only when non-zero): h 24, r 6, p 0 8,
  12/400 mono tabular, `+12` good, `−3` fail, 6 px gap, hover `hover`; inspector toggle 28 (`PanelRight`);
  overflow `⋯` 28. Then 8 px gap and the 138 px caption-button reserve.
- Window controls are **native** (`titleBarStyle: "hidden"`, `titleBarOverlay: { height: 44, color, symbolColor }`):
  reserve 138 px (3 × 46) at the right of the title bar; `color` = the surface under it (`canvas`, or `panel`
  when the inspector is open), `symbolColor` = `--wb-muted`; update both on theme change. Snap Layouts and the
  red close hover come from Windows. Inactive window: our title-bar text at 60 % opacity.

### 3.2 Environment popover (from breadcrumb)
- w 340, r 8 (corrected from 12), p 12, bg raised, border, e2, anchored 4 px under the breadcrumb, left-aligned.
- Header 13/600 "运行环境 / Environment", 8 px below. Key/value rows h 28: label 12 meta w 88,
  value 13 text (unsafe values in `wait` with the 12 px warning icon). Rows: 环境 本地 · AppContainer;
  沙箱 已启用; 网络 已阻止; 工作树 未隔离（直接修改当前目录）; 角色 执行者.
- 1 px `border` separator with 8 px margin, then action rows h 30, r 6, icon 16 muted + 13 text:
  切换工作区… · 在工作树中新建会话 · 打开 设置 › 智能体. Esc / outside click closes; focus returns to breadcrumb.

### 3.3 Sidebar
- w 248 (200–360), bg sidebar, border-right 1 px border, p 8 0 8 (rows have 8 px side margins → content box 232).
- **Row primitive** (all sidebar rows): h 32 [28/36], r 6, p 0 12, gap 10, icon 16 muted, label 13/400.
  Hover bg `hover`, label text. Active: bg `selected`, label + icon text, plus a **2 px accent bar** inset at
  the row's left edge (x = 0 of the row, 8 px tall-inset top/bottom, r 1) — Paper selected vs sidebar is only
  ~1.2:1, so the bar carries the state; same in every theme for consistency. Focus-visible: 2 px focus outline
  inset −2 px (rows are flush, an outside ring would clip).
- **New session** (first row): icon `SquarePen`, label "新建会话" in **text** colour (the only text-coloured
  idle row). Right side: on hover `Ctrl N` keycap; the split chevron is a separate 24 × 24 button (r 4,
  `ChevronDown` 14) that appears on row hover/focus at the right edge; menu: 新建会话 · 在工作树中新建会话… · 新窗口.
- **Search** row: icon `Search`, label "搜索" muted, `Ctrl K` keycap on hover.
- 8 px gap. **Views**: 编码 Code (`SquareTerminal`), 代理任务 Agents (`Bot`; one page with tabs 任务 Missions /
  工作流 Workflows / 自动化 Automations), 对话 Chat (`MessageCircle`). Badge (Agents waiting count):
  right-aligned, h 18, min-w 18, r 9 (it is a counter — round is correct), p 0 5, 12/600 tabular, bg wait
  tint, text `wait`. No badge when 0.
- 16 px gap. **Project switcher**: h 28, p 0 12, label 12/600 **muted** (project name, not uppercase),
  `ChevronDown` 12 meta 4 px after; right edge on hover: `ListFilter` 14 (Sessions menu: 显示已归档,
  分组方式) and `Plus` 14 (new session in this project). Path only in tooltip.
- **Session groups**: header h 28, p 12 12 4 (first group 4 top), 12/400 meta: 需要处理 · 今天 · 昨天 ·
  过去 7 天 · 更早. "需要处理 / Needs you" is **the single inbox** for the whole app: session approvals,
  questions and failures *and* agent-task decisions (mission/workflow/automation items show with a `Bot` 12
  glyph and their task name). Count after the label in `wait` 12/600. The Agents page has no inbox of its own.
- **Session row**: h 32, p 0 8 0 12; status slot 16 × 16 (glyph centred) then gap 8, title 13/400 text,
  one line ellipsis; right: relative time 12 meta tabular (`3 分钟`, `昨天`, `11/24`). On hover/focus the time is
  replaced by a 24 × 24 `⋯` button (r 4). Rows without a status show an empty slot so titles align.
  Status glyphs (all 16 px box): running = 6 px dot `muted` with 1.2 s opacity pulse (.35↔1); waiting = 7 px
  dot `wait`; unread = 6 px dot `text`; failed = `TriangleAlert` 12 `fail`; pinned = `Pin` 12 meta (only if
  no other status). Selected row = `selected` bg.
- **Footer**: no border; 8 px top padding; rows: 设置 (`Settings`, `Ctrl ,` on hover, connection dot 6 px
  `good`/`wait`/`fail` right-aligned, tooltip "已连接 · OpenAI · gpt-5"), 自定义 (`Puzzle`).
- Collapse (Ctrl+B): width → 0 over 240 ms (transform on an inner wrapper, the column snaps), title-bar
  brand moves to main segment left.

### 3.4 Conversation column
- Scroll container = whole main area; content column `max-width: var(--wb-transcript-width)` (default 760;
  pref 640 / 760 / 900) + 48 px gutters each side; padding-top 24, padding-bottom = composer height + 24.
- Turn spacing: 32 px between a user bubble and the previous assistant block; 16 px between user bubble and
  the assistant reply that follows; 12 px between blocks inside one reply (prose ↔ tool row ↔ code).

### 3.5 User bubble
- Right-aligned, max-width 85 %, bg `bubble`, r 12 with top-right 4, p 10 14, body 14/1.7 text, no
  border, no shadow. Attachments above the text inside the bubble as 56 px thumbnails (r 6).
- Hover (or focus within): action row under the bubble, right-aligned, h 24, gap 2: icon buttons 24 (`Copy`,
  `Pencil`, `GitFork`) in meta, + timestamp 12 meta when pref = hover. Opacity 0 → 1, 120 ms.

### 3.6 Assistant prose
- No avatar, no card, no name. Body 14/1.7 (≈ 24 px line) text; paragraph gap 12 (`margin: 0 0 12px`).
- Headings: h1 18/600 (m 24 0 8), h2 16/600 (m 20 0 8), h3 14/600 (m 16 0 4); line-height 1.4; no rules under.
- Lists: padding-left 22, item gap 4, markers `meta`; nested lists 4 px top margin; task-list checkboxes 14 px.
- Tables: wrapper r 8, border 1 px border, overflow auto; 13/400; th 12/600 muted, bg `panel` (Obsidian) /
  `sidebar` (Paper), h 32, p 0 12; td h 32, p 6 12, hairline between rows only; numbers tabular, right-aligned.
- Blockquote: border-left 2 px strong-border at 60 % (`color-mix`), p 0 0 0 14, text muted.
- Inline code: mono 13 px (integer, not 0.9em), p 1 5, r 4, bg inline-code-bg, colour inline-code-text, no border.
- Links: `link`, underline 1 px at 40 % alpha, offset 3 px; hover underline solid. File paths in prose render as
  inline code that opens the file on click (cursor pointer, underline on hover).
- `hr`: 1 px border, m 24 0.
- Hover actions at the end of the message (Copy · Fork · Retry): same as the bubble action row, left-aligned.

### 3.7 Code block
- m 12 0; r 8; border 1 px border; bg code-bg; overflow hidden.
- Header h 32, p 0 8 0 12, bg code-header, border-bottom 1 px border: language 12 meta lowercase
  (`typescript`, `powershell`), right: copy button h 24, r 4, p 0 6, icon `Copy` 14 + "复制" 12, meta → text on
  hover; after click icon becomes `Check` good for 1.5 s.
- Body p 12 16, mono 13/20 (`--wb-font-size-code`), code-text, `tab-size: 2`, horizontal scroll (no wrap), max-height
  480 px then a 32 px fade to code-bg and a "展开全部 (128 行)" text button 12 meta.
- Ligatures on in prose code, off in diffs/terminal (`font-variant-ligatures: none`).

### 3.8 Tool activity — "Worked for" row
- Collapsed: a 32 px button spanning the column, p 0 8, margin-inline −28px 0 (chevron 14 + gap 6 + padding 8
  overhang into the gutter), r 6. `ChevronRight` 14 meta, gap 6, then
  "已工作 1 分 12 秒" 13/400 muted, then the summary in meta 13: ` · 读取 30 个文件 · 搜索 10 次 · 编辑 1 处 · `
  and a final status: "测试通过" with `Check` 12 good (or "1 项失败" fail). Hover bg hover, all text → muted/text.
  Note: the chevron overhangs into the gutter so that **the words** align with the prose edge.
- Expanded: chevron rotates 90° (120 ms). Below, a list with a 1 px `border` guide line at x = 7 (under the
  chevron), rows h 28 [24/32], p 0 8 0 22: icon 14 meta (`FileText` read, `Search` search, `SquareTerminal`
  command, `FilePen` edit, `Globe` web), gap 8, verb 13 muted ("读取", "运行"), gap 6, target mono 12 text
  (ellipsis in the middle for paths), right: result 12 meta tabular (`0.8 秒`, `42 通过`, diff `+3 −1` in
  good/fail). Row hover `hover`; click expands output below the row: code-bg box r 6, p 8 12, mono 12/18,
  max-height 240 scroll, "复制输出" text button.
- Failed step: icon and result in `fail`; the group auto-expands that step only.
- Edits: result `+3 −1` is a link button (hover underline) that opens the diff in the inspector.

### 3.9 Running indicator & reasoning
- Running: last line of the column, h 28: three 4 px dots `meta` gap 4 (opacity .25 → 1, 1.2 s, 160 ms
  stagger), 8 px gap, label 13 muted ("正在思考…", "正在运行测试…"), then elapsed 12 meta tabular ("12 秒").
  Reduced motion: dots static at 60 %, label unchanged.
- Reasoning disclosure: 28 px button like 3.8 with `ChevronRight` 14 + "思考了 12 秒" 13 meta. Expanded: 13/1.6
  muted, guide line at x = 7, p 4 0 4 22, max-height 320 scroll. While thinking streams: "正在思考" + dots.

### 3.10 Turn navigator rail
- Only when ≥ 6 user turns. Fixed to the right edge of the main column, 12 px left of the scrollbar,
  vertically centred, max-height 50 %. Each turn = 12 × 2 px bar r 1 (bars read better than dots at this
  density), gap 6, colour `strong-border` at 50 %; turns in viewport = `muted`; hovered = `text` and widens to 16 px.
- Hover a bar: tooltip on the left with the prompt's first line (max 280 px, ellipsis) + time. Click scrolls to
  the turn (smooth 240 ms, instant with reduced motion).

### 3.11 Empty session
- Column w 640, vertically at 36 % of the main height. Logo mark 32 px (monochrome `text` at 90 %), 16 px gap,
  headline 28/600 text "今天想做什么？" / "What should we work on?", 8 px gap, meta line 13 meta:
  `beichen-pi · main` (clickable → environment popover). 24 px gap, composer (min-h 120 here).
- Suggestions under the composer, 12 px gap: three rows h 36, r 8, p 0 12, icon 16 meta + 13 muted text,
  hover bg hover + text. No cards, no borders. Hidden when pref off.

### 3.12 Composer
- Card: max-width = reading column, bg raised, border 1 px border, r 16, e1. Hover → `border-hover`;
  focus-within → `border-hover` + e1 (no accent, no glow). In Paper the e1 shadow is what separates white from canvas.
- Layout (comfortable): p 12 12 8 16. Chips/attachments row (only when present): 8 px bottom gap, chips h 28 r 6
  bg hover p 0 8 12 muted with remove `X` 12. Textarea: body 14/1.7 text, min 2 lines (≈ 46 px), max 40 % of
  window height, placeholder meta "描述任务，@ 引用文件，/ 使用命令". 4 px gap. Action row h 32:
  - `+` icon button 32, r 8, `Plus` 16 muted. Menu §3.17 with: 添加图片或 PDF · 添加文档预览 · 引用文件 @ ·
    命令 / · (separator) · 下一步建议 ✓.
  - Permission pill: h 28, r 8, p 0 8, gap 6, icon 14 (`ShieldCheck` default, `Zap` auto, `TriangleAlert`
    bypass), label 13 muted, `ChevronDown` 12 meta. Hover bg hover. Bypass label + icon in `wait`.
  - (flex spacer)
  - Model · effort pill: same anatomy, label "GPT-5 · 高" — model 13 text, `·` meta, effort 13 muted.
  - Context ring: 18 px SVG in a 28 px hit box, track 2 px `selected`, value 2 px `muted`; ≥ 80 % `wait`,
    ≥ 95 % `fail`. No number inside. Hover popover (w 260): "上下文 · 已用 37 %" 13/600, bar, rows
    已用 / 上限 / 剩余 / 速率 12 meta-label + 12 text tabular, link "会话详情".
  - Send: 32 circle (r 999), bg accent, `ArrowUp` 16 accent-text (stroke 2). Empty input: bg `selected`,
    icon meta, not clickable. Running + empty: Stop = 32 circle bg `text`, 10 px rounded square (r 2) in
    `canvas`. Running + text: Stop moves left (outline circle: border strong-border, square in text) and the
    primary becomes Steer: accent circle with `CornerDownLeft` 16, tooltip "立即发送（当前步骤后生效）".
- Queued messages appear above the textarea as rows h 28, 12 muted, "排队中" label + `X`.

### 3.13 Docked approval card (and plan / question cards)
- Same width as composer, 8 px above it, bg raised, border 1 px `color-mix(in srgb, var(--wb-wait) 45%,
  var(--wb-border))`, r 12, e1, p 12 16. No thick left bar.
- Row 1: `ShieldAlert` 16 wait, gap 8, title 13/600 text "允许运行此命令？", then 12 meta "自动模式 · 需要确认"
  right-aligned.
- Row 2 (8 px gap): command box bg code-bg, r 6, p 8 12, mono 12/18 code-text; second line `cwd` in meta.
- Row 3 (12 px gap): left 12 meta key hints "Enter 允许 · Esc 拒绝"; right buttons h 30, gap 8:
  "拒绝并说明" ghost, "拒绝" secondary, "允许一次" primary. Optional split on primary: "始终允许 npm test".
- Enters with 180 ms translateY(8 → 0) + opacity. Question cards: same frame, border `border-hover`, icon
  `MessageCircleQuestion` muted. Plan cards: border `border-hover`, title "计划" and the plan as prose 13.

### 3.13a Connection-lost card and failed turn
- **Connection lost** (docked above the composer, same frame as §3.13 but border `color-mix(fail 40%, border)`):
  `WifiOff`/`CircleAlert` 16 fail, title 13/600 "与模型的连接已断开", 12 meta line "正在重试（第 2 次，5 秒后）·
  上一条消息已保留"; right: "立即重试" secondary 30 + `⋯` (查看日志 · 切换模型…). While retrying the title stays,
  the meta line counts down; on success the card leaves (120 ms fade) and a toast "已重新连接" appears.
  The composer stays usable — text typed now is queued.
- **Failed turn inline** (end of the assistant block that failed): a 32 px row, no box: `CircleAlert` 14 fail,
  13 text "这一轮没有完成：模型返回 429（请求过多）。", then buttons inline after 12 px: "重试" secondary 26,
  "换个模型重试" ghost 26, "详情" ghost 26 (opens the raw error in a popover, mono 12). Partial output above
  stays visible; tool rows that ran keep their state.

### 3.14 Inspector
- w 400 (320–640), bg panel, border-left 1 px border. Tab strip h 36, p 0 8, border-bottom 1 px border.
- Tabs: text-only 13/400, p 0 10, h 36, meta; hover text; active text + 2 px accent underline inset 10 px
  from both sides, flush with the strip's bottom border. Tab close `X` 12 appears on hover inside the tab.
- Right of tabs: `Plus` 24 (launcher), `⋯` 24 (split / maximise / move to left / close group), `X` 24.
- Launcher menu (w 280): search input h 32 at top ("打开面板…"), then groups 审阅 · 运行 · 会话 · 智能体 ·
  配置 with headers 12 meta and rows §3.17 with shortcut hints.
- **Changes pane**: summary row h 40, p 0 12: "3 个文件 " 13 text + `+12 −3` mono 12 good/fail; right:
  "全部暂存" ghost button 26 + `⋯`. File rows h 28, p 0 12: status letter 12/600 mono (M wait, A good, D fail)
  w 16, path mono 12 — dir in meta, filename in text — and `+n −n` right. Selected file row bg selected.
  Diff below: hunk header h 24 bg code-header 12 mono meta `@@ -12,6 +12,9 @@`; lines h 18 mono 12/18;
  two gutters w 36 each 12 meta right-aligned p 0 8; added line bg diff-add-bg with 2 px left marker good,
  removed bg diff-del-bg + marker fail; context in code-text.

### 3.15 Pages — title bar holds no title on pages (the page header owns it; never show it twice)

### 3.15b Pages (Agents — tabs Missions / Workflows / Automations — and Customize)
- Page column max 1080, p 32 48. The Agents page: header "代理任务", tab strip like §3.24 (任务 · 工作流 ·
  自动化, counts only when non-zero). Header: title 20/600 text, description 13 meta (4 px below), primary
  action right (button h 30 primary), secondary actions as ghost buttons left of it.
- Section title 16/600, 32 px above, 12 px below. Counters only if non-zero as 12 meta after the title.
- List rows: h 52 (two-line) or 40 (one-line), p 0 12, r 8, hover bg hover, hairline-free. Two-line: title
  13/600 text + 12 meta line ("运行中 · 3 分钟前 · beichen-pi"). Status at left in a 16 px slot (same glyphs as
  §3.3). Actions on hover at right (icon buttons 28). Mission cards (objects that are cards by nature): bg raised,
  border, r 12, p 16, no shadow.
- Empty state: centred in the list area, 20 px icon meta, 13 muted sentence, primary button h 30.

### 3.16 Buttons & inputs (shared)
- Heights 30 [26/34], r 6, p 0 12, 13/400 (primary 13/600), icon 16 gap 6.
- Primary: bg accent, text accent-text; hover accent-hover; pressed `translateY(0.5px)`; disabled bg selected text meta.
- Secondary: bg `hover`, text; hover bg `selected`. Ghost: transparent, text muted → text, hover bg hover.
  Danger: ghost with text `fail`; confirm-danger in dialogs: bg fail, text canvas.
- Icon button: 28 [26/32] square, r 6, icon 16 muted → text on hover, bg hover.
- Text input / select: h 30, r 6, bg canvas (in raised groups) or raised (on canvas), border 1 px strong-border,
  p 0 10, 13 text, placeholder meta. Focus: border colour → `focus` (no halo, no glow); keyboard `:focus-visible` adds the
  standard 2 px outline, offset 2. Error: border fail + 12 fail
  message below. Search fields (sidebar search, settings search, launcher): filled bg hover, no border, icon 14 meta.

### 3.17 Menus
- min-w 200, max-w 320, bg raised, border 1 px border, r 8, e2, p 4. Rows h 30 [28/32], r 4, p 0 8,
  icon slot 16 (+ 8 gap) muted, label 13 text, shortcut 12 meta right (UI font, not mono; `Ctrl+Shift+D`),
  submenu `ChevronRight` 12 meta. Hover / keyboard-active bg hover. Checked items: `Check` 14 text in the icon
  slot. Destructive label + icon `fail`. Section label 12 meta p 6 8 2. Separator 1 px border, m 4 −4.
- Opens 4 px from the anchor; enter 120 ms opacity + translateY(−4 → 0) (scale .98 → 1 from anchor origin);
  exit 80 ms opacity.

### 3.18 Popovers & tooltips
- Popover: bg raised, border, r 8, e2, p 12, w 260–360. Title 13/600, body 13 muted.
- Tooltip: bg tooltip-bg, text tooltip-text, 12/400, p 4 8, r 6, e2, max-w 280, 6 px from anchor. Shortcut
  inside: keycaps in `tooltip-text` 70 %. Delay 500 ms; 0 ms while moving across adjacent tooltipped controls
  (300 ms grace). Fade 120 ms.

### 3.19 Command center
- w 640, top 14 vh, **opaque** bg raised, border, r 12, e3, overflow hidden, over a **full-window scrim**
  `--wb-overlay` (z-index above every pane including the composer and the title bar except the native caption
  buttons). Nothing from the transcript may show through.
- Input row h 48, p 0 16, `Search` 16 meta, gap 12, input 14 text, placeholder meta "搜索会话、命令和文件".
  Scope segmented control under it: h 36 row, p 0 12, chips h 24 r 6 p 0 8 12/500 meta; active bg selected text.
  Border-bottom 1 px border.
- Results max-h 400, p 4. Group header h 28 p 0 12 12 meta. Rows h 40, r 8, p 0 12, icon 16 muted, gap 12,
  title 13 text, subtitle 12 meta inline after 8 px (ellipsis), right: shortcut keycaps or relative time. Active row
  bg selected; `↵` keycap appears on the active row.
- Footer h 32, p 0 12, border-top 1 px border, 12 meta key hints: "↑↓ 选择  ↵ 打开  Tab 切换范围  Esc 关闭" with
  keycaps.

### 3.20 Dialogs & toasts
- Dialog: full-window scrim `overlay` (same layer as the command center), opaque bg raised, border, r 12, e3, w 520 (forms) / 720 (content), p 20 24. Title 16/600,
  12 px gap, body 13/1.6 muted, 20 px gap, actions right-aligned h 30 gap 8 (secondary then primary).
  Close `X` 28 top-right at 12/12. Enter 180 ms opacity + scale .98 → 1.
- Toast: bottom-centre, 16 px above the composer, h 40, p 0 8 0 14, bg raised, border, r 8, e2, gap 12:
  status icon 16 (good / fail / info), 13 text, one action ghost 26 in `accent-fg` 13/600, close `X` 24.
  Auto-dismiss 4 s (paused on hover/focus). Enter translateY(8 → 0) 180 ms. Stack max 3, 8 px gap.

### 3.21 Settings overlay
- Covers sidebar + main + inspector **below the title bar** with an opaque layer (no scrim needed): nav column
  w 220 bg panel, border-right 1 px border; content bg canvas. Title bar main segment shows "设置" 13/600 in
  place of the session title (breadcrumb hidden), and a close `X` button 28 at the content's top-right (16/16).
- Nav p 12 8: search field (filled) h 32, r 6, 12 px bottom gap; items rows h 32 r 6 p 0 12, icon 16, label 13;
  active bg selected + text. Pages: 通用 · 外观 · 布局 · 模型 · 智能体 · 键盘 · 关于, then a separator and a link row "插件与扩展 ↗"
  (`Puzzle`, `ArrowUpRight` 12 meta) that closes Settings and opens Customize › 插件.
  Search results replace the item list: grouped by page (12 meta header), rows h 40 with label 13 text +
  page/section 12 meta; Enter jumps, target row flashes `accent-soft` bg 1.2 s.
- Content: scroll area, column max 720, p 32 48 64. Page title 20/600, 24 px gap. Section title 16/600, 32 px above
  (0 for the first), 12 px below; optional section description 13 meta.
- Group: bg raised, border 1 px border, r 8; rows min-h 56, p 12 16, separated by 1 px border inset 16 px from
  the left; row = label 13/600 text + description 12/1.5 meta (max-w 440) left, control right, 16 px gap.
  Rows without description: min-h 48. Full-width rows (theme gallery, keyboard list) use p 16.
- **Switch**: 36 × 20, r 999, off: bg transparent, border 1 px strong-border, thumb 14 `switch-thumb-off`;
  on: bg **`text`** (neutral, not accent — a plugin list shows six switches and six clay pills would break the
  one-accent rule), no border, thumb 16 `switch-thumb` (canvas colour). Thumb travel 120 ms ease-move. Focus ring 2 px offset 2.
- **Segmented**: h 28, bg hover, p 2, r 6; segments r 4, p 0 12, 12/500 muted; active bg raised, text, e1.
- **Slider**: track h 4 r 2 bg selected, fill accent; thumb 16 circle bg raised, border 1 px strong-border, e1;
  value box right, w 52, 12 mono tabular text ("13 px"). Ticks for discrete values: 2 × 6 px meta at 40 %.
- **Select**: like input, chevron 14 meta, menu §3.17.
- **Swatches**: 22 circles, gap 10; first = "跟随主题" (half theme accent / half neutral, diagonal); custom
  = 22 circle dashed 1 px strong-border with `Plus` 12, opens hex input + contrast note (12 wait: "对比度 3.8:1，
  文字可能难以阅读"). Selected: `box-shadow: 0 0 0 2px var(--wb-raised), 0 0 0 4px var(--wb-text)`.
- **Theme gallery**: grid 4 columns, gap 16 × 12 (tiles ≈ 160 wide inside the 720 column, 16 px group padding);
  tile = preview full-width × 96, r 8, border 1 px border, overflow hidden, rendering a miniature shell in that theme
  (sidebar strip 48 px, two bubble lines, composer pill); below: name 13/600 text + mode 12 meta ("深色" / "浅色 ·
  插画"), 8 px gap. Hover: border border-hover. Selected: `box-shadow: 0 0 0 2px var(--wb-accent)` outside the
  preview + `Check` 12 on a 18 px accent circle top-right of the preview.
- **Shortcut recorder** (Keyboard page): list rows h 40, p 0 16, label 13 text, right keycaps. Keycap: h 22,
  min-w 22, p 0 6, r 4, bg hover, border 1 px border, border-bottom 2 px border, 12 text UI font ("Ctrl", "K"),
  gap 4 between caps. Click → recording: keycaps replaced by a 22 px field "按下新组合键…" 12 meta with focus
  outline; conflicts: 12 fail line under the row "与“新建会话”冲突" + "替换" ghost + "取消" ghost. Reset per row:
  `RotateCcw` 14 icon button, visible only when overridden (overridden keycaps show a 6 px accent dot left).

### 3.22 Keycaps (everywhere)
- h 18 (20 in tooltips/palette footer), min-w 18, p 0 5, r 4, bg `hover` (on raised) / `selected` (on hover rows),
  12 meta, UI font, `Ctrl` spelled out (Windows), `+` not drawn between caps (caps sit 2 px apart).

### 3.23 Plugin manager (Customize › 插件; Settings only links here)
- Header: page title "插件", description "主题、命令、技能和扩展。内置插件随应用更新。", actions right:
  "从文件夹安装…" secondary, `⋯` (打开插件文件夹 · 全部重新加载). Below: one row "受限模式" +
  description "关闭所有会执行代码的插件内容（扩展与 MCP）。" + switch.
- Toolbar h 32: filter segmented (全部 · 已启用 · 内置 · 用户 · 项目) left, search field w 220 right.
- Layout: master list (w 440) + details (rest) inside the page column.
- List row: h 64, p 12, r 8, gap 12; icon 24 in a 32 tile (r 8, bg hover); line 1: name 13/600 text, version
  12 mono meta, scope badge; line 2: description 12 meta (one line ellipsis). Right: contribution badges (max 3 +
  "+2"), then the switch. Selected row bg selected; hover bg hover.
- Badges: h 20, r 4, p 0 6, 12/600 for Latin ("MCP"), 12/400 for Han ("主题", "命令", "技能", "快捷键", "设置");
  bg hover, text muted. **Executable** badges ("扩展", "MCP") add `Cpu` 10 icon and use wait tint + `wait` text.
  Scope badge ("内置" / "用户" / "项目") uses the same neutral style without icon.
- Status replaces the badges when relevant: "需重新审核" (wait, `TriangleAlert` 12), "有 2 个问题" (fail),
  "已停用 · 受限模式" (meta).
- Details: header icon 40 (tile 48 r 12), name 20/600, line 12 meta "1.2.0 · 北辰 · 主页 ↗"; right: switch +
  `⋯` (打开文件夹 · 重新加载 · 卸载 (fail, user plugins only)). Sections (16/600 titles, 24 px apart):
  说明 (14/1.7 text) · 提供的内容 (rows h 28: type icon 14 meta + name 13 text + path 12 mono meta right) ·
  权限 (rows h 32: icon 14 wait + plain sentence 13 text, e.g. "启动 1 个 MCP 服务器：node server.js") · 设置
  (settings rows §3.21) · 问题 (rows: `CircleAlert` 14 fail + message 13 + pointer 12 mono meta `/contributes/commands/0/file`).
- **Disclosure dialog** (enabling an executable plugin): w 520; title "启用“Git 助手”？"; body 13 muted
  "它会在你的电脑上运行代码：" then for each entry a box bg code-bg r 6 p 8 12: name 13/600 + command mono 12;
  then capabilities as rows with `Check` 14 meta + sentence. Footnote 12 meta "插件文件变化后会自动停用，需要重新确认。"
  Actions: "取消" secondary (default, focused) + "允许并启用" primary.

### 3.24 Customize page
- Page template §3.15: title "自定义", description "插件、技能、MCP 服务器、指令和命令。". Tab strip under the
  header: h 36, border-bottom 1 px border, tabs like the inspector (13, active text + 2 px accent underline),
  each with a count 12 meta: 插件 · 技能 · MCP · 指令 (Instructions, renamed from 规则 Rules) · 命令. Tab content
  starts 24 px below.

---

## 4. Chinese typography

- **UI stack** `"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", "Noto Sans SC",
  system-ui, sans-serif`. Drop Inter from the head of the stack (not installed on most Windows machines; when it
  is, its x-height clashes with YaHei UI and the UI changes per machine). Latin comes from Segoe UI Variable,
  Han falls through to Microsoft YaHei UI (both ship with Windows 11; verified in `C:\Windows\Fonts`).
- **Mono stack** `"Cascadia Code", "Cascadia Mono", "JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace`
  (Cascadia ships with Windows 11; JetBrains Mono is not installed by default).
- **Sizes**: nothing below 12 px (YaHei UI at 11 px loses strokes on 100 % displays); integer sizes only
  (fractional sizes blur YaHei hinting). 13 px UI, 14 px prose. Han headings use 600 (YaHei UI Bold is used — that is fine; never `font-weight: 700` explicitly).
- **Line height**: prose 1.7 (Chinese needs it; 1.5 is too tight for mixed paragraphs), UI rows 1.4 inside fixed
  heights, headings 1.35, code 20 px at 13 px.
- **Letter-spacing 0** for all Han text. No `letter-spacing` anywhere in chrome (removes `.04em` field labels).
  Latin titles ≥ 20 px may use −0.01em only when the string has no Han.
- **Mixed scripts in copy**: one half-width space between Han and Latin letters or digits ("在 main 分支", "12 个
  文件", "GPT-5 · 高") — the convention the codebase already follows; no space next to full-width punctuation;
  units after numbers get a space ("13 px", "12 秒"); percentages no space ("37%"). Do not rely on
  `text-autospace` (not consistent in Electron 44); write the spaces in the strings.
- **Punctuation**: full-width in Chinese sentences （，。：；？！“”（）), half-width inside code, paths, shortcuts and
  English. Ellipsis "…" (one character) for truncation and for menu items that open a dialog; Chinese prose uses
  "……" only in assistant output. Quotes around names: “Git 助手”. Never end labels, buttons, tooltips or menu
  items with 。; descriptions and toasts are full sentences and end with 。
- **Numbers**: tabular numerals in counters, times, diffs; durations as "1 分 12 秒" (zh) / "1m 12s" (en); dates
  relative within 7 days ("3 分钟前", "昨天"), then "11/24".
- **Truncation**: titles ellipsis at the end; paths ellipsis in the middle (`src/…/composer.tsx`).

### 4.1 Copy tone
- Speak like a calm senior colleague: short, sentence case, verbs first, no engineering internals in primary UI
  (RPC, telemetry, route, fixture, engine, boundary, "Pi process", "Pi OAuth"), no vendor names (Codex,
  ChatGPT, Claude) and no "Pi" outside the product name in the brand mark and About, no exclamation marks.
- Same noun everywhere: 会话 / session (not thread / 任务), 工作区 / workspace, 工作树 / worktree, 检查器 / inspector.
- Buttons say what happens ("允许一次", "在工作树中新建会话"), not "确定 / OK" when a verb exists.
- Errors: what happened + what to do, one sentence each. Never blame the user.

| # | Before (current string, source) | After zh | After en |
|---|---|---|---|
| 1 | "Complete token telemetry" / "Token 完整仪表" (App.tsx `tokenDashboard`) | 用量 | Usage |
| 2 | "Interface engine · Electron + Pi RPC · Local" / "界面引擎" (SettingsPanel, deferredCopy `uiEngine`) | 移到 关于：代理引擎 0.84.4 · 运行中 | Moved to About: Agent engine 0.84.4 · running |
| 3 | "CODEX" profile chip; "CODEX · Thinking OFF" meta line | （删除；模型药丸显示）GPT-5 · 关闭思考 | (removed; the pill shows) GPT-5 · No thinking |
| 4 | "New managed session" / "新建工作树会话" (workbenchCopy) | 在工作树中新建会话… | New session in a worktree… |
| 5 | "This session is not bound to a managed Git Worktree. Start a Worktree session or fork this session into a Worktree." (shellReasons) | 徽标“未隔离”，提示：改动会直接写入当前文件夹。需要隔离时，在工作树中新建会话。 | Badge "Not isolated", tooltip: Edits go straight to this folder. Start a worktree session to keep them separate. |
| 6 | "Work in project" placeholder (`workIn`) | 描述任务，@ 引用文件，/ 使用命令 | Describe a task, @ to reference, / for commands |
| 7 | "Open token telemetry" / "打开 Token 仪表" (`openUsage`) | 查看用量 | View usage |
| 8 | "Steer at the next tool boundary" / "在下一个工具边界插话纠偏" (`steer`) | 立即发送（当前步骤后生效） | Send now (applies after the current step) |
| 9 | "任务指挥舱" / "Mission Control" as a top-level view | 代理任务（含 任务 / 工作流 / 自动化 三个标签） | Agents (tabs Missions / Workflows / Automations) |
| 10 | "会话检视" / "Session inspector" (`inspector`) | 检查器 | Inspector |
| 11 | "Minimal Codex" / "极简 Codex", "克制、扁平，接近 Codex 桌面端" (theme names) | 曜石 · 默认深色 | Obsidian · Default dark |
| 12 | "Structural optimization" (`contextPolicy`); "完整 Codex 路由会整理已完成回合中的大型工具结果…" | 精简旧的工具输出 — 长会话中，较早回合的大段输出会被压缩，以节省上下文。 | Trim old tool output — In long sessions, large outputs from earlier turns are shortened to save context. |
| 13 | "Read 30 · Searched 10 · Tests 1 · Edits 1" (tool counts) | 已工作 1 分 12 秒 · 读取 30 个文件 · 搜索 10 次 · 编辑 1 处 · 测试通过 | Worked for 1m 12s · 30 reads · 10 searches · 1 edit · tests passed |
| 14 | "Changes apply instantly and persist across launches. Themes only affect visuals—not models, prompts, sessions, or performance modes." (`appearanceHelp`) | （删除——显而易见） | (removed — self-evident) |
| 15 | "Switch workspace" second line under the project name | （删除；项目名旁 ▾ 菜单：最近的工作区、打开文件夹…） | (removed; ▾ menu: Recent workspaces, Open folder…) |
| 16 | "New thread" / "Search threads" / "Threads" (App.tsx) vs "Session" elsewhere | 新建会话 / 搜索会话 / 会话 | New session / Search sessions / Sessions |
| 17 | "Performance lab" / "Performance" (settings tab) | 回复风格（设置 › 模型） | Response profile (Settings › Models) |
| 18 | "Context 0.37%" under the composer | （删除；悬停上下文环）上下文 · 已用 0.4% | (removed; ring hover) Context · 0.4% used |
| 19 | "Archived sessions" permanent link | 会话菜单：显示已归档 | Sessions menu: Show archived |

---

## 5. Motion & micro-interactions

| What | Property | Duration | Easing | Reduced motion |
|---|---|---|---|---|
| Row / button hover fill | background-color, color | 120 ms (`fast`) in, 80 ms out | linear | instant |
| Press | transform translateY(.5px) / scale(.98) for icon buttons | 80 ms | ease-exit | none |
| Focus ring | none (appears instantly) | 0 | — | — |
| Menu / select open | opacity 0→1, translateY(−4→0) | 120 ms | enter | opacity only, 0 ms |
| Menu close | opacity | 80 ms | exit | 0 |
| Tooltip | opacity | 120 ms after 500 ms delay | enter | opacity only |
| Popover (env, context ring) | opacity, translateY(−4→0) | 180 ms (`base`) | enter | 0 |
| Dialog / command center | opacity + scale(.98→1) | 180 ms in, 120 ms out | enter / exit | opacity 0 ms |
| Settings overlay | opacity + translateY(8→0) on content only | 180 ms | enter | 0 |
| Sidebar collapse / inspector open | transform translateX on inner wrapper, column width snaps at end | 240 ms (`slow`) | ease-move | 0 |
| Docked approval card | opacity + translateY(8→0) | 180 ms | enter | 0 |
| Toast | opacity + translateY(8→0); out opacity | 180 / 120 ms | enter / exit | 0 |
| Chevron of disclosures | rotate 0→90° | 120 ms | ease-move | 0 |
| Disclosure body | no height animation; content fades in 120 ms | 120 ms | enter | 0 |
| Running dots | opacity .25↔1 loop | 1.2 s, 160 ms stagger | ease-in-out | static 60 % |
| Running session dot (sidebar) | opacity .35↔1 loop | 1.2 s | ease-in-out | static |
| Switch thumb | transform translateX | 120 ms | ease-move | 0 |
| Segmented active pill | transform translateX between segments | 180 ms | ease-move | 0 |
| Theme switch | no transitions (existing `data-wb-theme-switching`) | 0 | — | — |
| New message appear | opacity 0→1, translateY(4→0) for user bubble only | 180 ms | enter | 0 |
| Streaming text | none (no fade per token, no caret blink) | — | — | — |
| Copy → Check | icon swap, Check stays 1.5 s | 0 | — | — |
| Scroll-to-turn | smooth scroll | 240 ms | ease-move | instant |
| Settings search jump | target row bg accent-soft fade out | 1200 ms | linear | static 600 ms then off |

`[data-motion="reduce"]` (System → follows `prefers-reduced-motion`) sets the three duration tokens to 0 and
disables loops; opacity-only fades remain at 0 ms (instant). Nothing ever bounces or overshoots.

---

## 6. Density

| Element | compact | comfortable (default) | spacious |
|---|---|---|---|
| Row (sidebar, menus-in-pages, settings nav) | 28 | 32 | 36 |
| Button / input | 26 | 30 | 34 |
| Icon button | 26 | 28 | 32 |
| Menu row | 28 | 30 | 32 |
| Title bar | 40 | 44 | 48 |
| Composer min | 88 | 96 | 104 |
| Tool step row | 24 | 28 | 32 |
| Settings row min | 48 | 56 | 64 |
| UI font (independent pref) | 13 | 13 | 13 |

Density changes heights and paddings only — never font sizes (font size is its own preference).

---

## 7. Layout numbers at 1440 × 900

- Title bar 44. Sidebar 248 (title-bar segment included). Main = 1192 (inspector closed) / 792 (inspector 400).
- With inspector open at 1440 the reading column shrinks to `min(760, main − 96)` = 696; composer follows.
- Composer bottom margin 16 above the window edge; the transcript scrolls under a 24 px fade
  (`linear-gradient(transparent, var(--wb-canvas))`) directly above the composer.

---

## 8. Checklist for "nothing left to criticise"

- [ ] At 100 % and 150 % scale, no 1 px misalignments: every left edge in the sidebar lands on 20 / 46.
- [ ] Only one accent-coloured element per viewport at rest (send or primary button), plus focus.
- [ ] No text under 12 px, no fractional font sizes.
- [ ] Every surface pair from §1.4 passes in all 7 themes (test).
- [ ] Hover every interactive thing: each has a hover fill or colour change and a pointer/arrow cursor
      matching Windows convention (default arrow on rows/buttons; pointer only on links).
- [ ] Keyboard: Tab order title bar → sidebar → transcript → composer → inspector; every focus ring visible.
- [ ] Empty states: one sentence, one button. No "No data", no lorem.
- [ ] Window at 960 × 640: sidebar auto-collapses below 1000 px main width with inspector open; nothing overlaps.

---

## 9. Where I think the spec is wrong (and the fix used here)

1. **Input border `#4a4844` / `#c9c4ba` fails its own 3:1 rule** (≈ 1.9:1 and 1.6:1). Fixed: `--wb-strong-border`
   `#77736c` / `#8c8880` (3.2–3.7:1). Because that is now visibly darker, the composer focus state uses a new
   `--wb-border-hover` (`#42413e` / `#d3cfc6`) instead of strong-border — a 3:1 ring around a 760 px composer
   would look like a form field, not a premium input.
2. **`--wb-meta #8f8b84` fails 4.5:1 on `--wb-selected` and hover in Obsidian** (≈ 3.9:1); spec meta `#6f6b64`
   fails on Paper selected (≈ 4.1:1). Fixed: `#a19d96` / `#5f5c56`. Paper selected vs sidebar was ~1.14:1:
   selected is now `#e3dfd6` **and** carries a 2 px accent bar.
3. **User bubble on `--wb-raised` is invisible in Paper** (white on `#faf9f6`). Added `--wb-bubble`.
4. **11 px and 14.5 px sizes** — 11 px is below the Windows minimum and fractional sizes blur YaHei. Resolved:
   integer sizes, 12 px floor, prose 14 px (§1.1a).
5. **`--wb-accent-text` is ambiguous** (spec uses it for text *on* accent; code also needs accent *as* text,
   which fails 4.5:1 on selected/hover at `#d97757`/`#b85a35`). Kept the spec meaning, aliased to the existing
   `--wb-accent-ink`, and added `--wb-accent-fg` for accent-coloured text.
6. **Paper accent `#b85a35` with white text is 4.6:1 — too close to the floor** and fails as text on hover/selected.
   Deepened to `#b4532f` (4.98:1).
7. **Radius 999 "only for status dots and the send button"** — switches, counter badges, swatches and the
   context ring are round by nature; allowed explicitly for those five.
8. **Theme id `cream` = Paper collided with Creamy Cozy** — resolved by the integration lead: Paper gets id
   `paper`, `cream` stays Creamy Cozy (re-based in §2). Migration: old `parchment` tone → `paper`.
9. **Fonts**: the current stack leads with Inter and JetBrains Mono, which are not installed on stock Windows 11,
   so the UI differs per machine. The spec's "Segoe UI Variable Text first / Cascadia Code first" is right —
   make sure the *defaults* in `preferences.ts` drop Inter/JetBrains from the head.
10. **Environment popover radius 12 vs "popovers radius 8"** (§4.8) — use 8 for every popover; 12 is for dialogs
    and the command center.
11. **Turn navigator "dots"** — at 6 px with 10 px gaps a 60-turn session needs 960 px. Use 12 × 2 bars with
    6 px gaps (Antigravity-style) and clamp to 50 % height with proportional spacing.

12. **Brand mark text.** The constraint "no Pi in primary UI copy" is applied to copy; the brand mark in the
    title bar still reads "北辰 Pi" because it is the product name (also the window title). If the lead wants
    "北辰" alone there, it is a one-word change and the mockups need no other edit.
