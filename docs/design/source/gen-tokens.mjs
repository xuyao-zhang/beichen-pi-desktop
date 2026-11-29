// Generates tokens.css (palettes + scale) from palettes.mjs and injects it into mockups/src/*.html -> mockups/*.html.
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { palettes, shadows, artThemes } from './palettes.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extra = {
  codex: { '--wb-bubble': '#2a2a28', '--wb-border-hover': '#42413e', '--wb-tooltip-bg': '#3b3a37', '--wb-tooltip-text': '#f3f2ee', '--wb-switch-thumb': '#1c1c1b', '--wb-switch-thumb-off': '#a19d96', '--wb-close-hover': '#c42b1c' },
  paper: { '--wb-bubble': '#efede8', '--wb-border-hover': '#d3cfc6', '--wb-tooltip-bg': '#2b2a27', '--wb-tooltip-text': '#f6f5f2', '--wb-switch-thumb': '#faf9f7', '--wb-switch-thumb-off': '#5f5c56', '--wb-close-hover': '#c42b1c' },
};
const block = (sel, obj) => `${sel} {\n${Object.entries(obj).filter(([k]) => k.startsWith('--')).map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}`;
const scale = `.app-shell {
  --wb-font-ui: "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", system-ui, sans-serif;
  --wb-font-mono: "Cascadia Code", "Cascadia Mono", "JetBrains Mono", Consolas, "Microsoft YaHei UI", monospace;
  --wb-font-size-ui: 13px;
  --wb-text-xs: 12px;
  --wb-text-sm: max(12px, calc(var(--wb-font-size-ui) - 1px));
  --wb-font-size-body: calc(var(--wb-font-size-ui) + 1px);
  --wb-text-lg: calc(var(--wb-font-size-ui) + 3px);
  --wb-text-xl: calc(var(--wb-font-size-ui) + 7px);
  --wb-text-2xl: calc(var(--wb-font-size-ui) + 15px);
  --wb-font-size-code: 13px;
  --wb-line-height-body: 1.7;
  --wb-space-1: 2px; --wb-space-2: 4px; --wb-space-3: 6px; --wb-space-4: 8px; --wb-space-5: 12px; --wb-space-6: 16px;
  --wb-space-7: 20px; --wb-space-8: 24px; --wb-space-9: 32px; --wb-space-10: 40px; --wb-space-11: 48px; --wb-space-12: 64px;
  --wb-radius-xs: 4px; --wb-radius-sm: 6px; --wb-radius-md: 8px; --wb-radius-lg: 12px; --wb-radius-xl: 16px; --wb-radius-full: 999px;
  --wb-row: 32px; --wb-button: 30px; --wb-icon-button: 28px; --wb-titlebar: 44px; --wb-composer-min: 96px; --wb-menu-row: 30px;
  --wb-sidebar-width: 248px; --wb-inspector-width: 400px; --wb-transcript-width: 760px;
  --wb-motion-fast: 120ms; --wb-motion-base: 180ms; --wb-motion-slow: 240ms;
  --wb-ease-enter: cubic-bezier(.2, 0, 0, 1); --wb-ease-exit: cubic-bezier(.4, 0, 1, 1); --wb-ease-move: cubic-bezier(.4, 0, .2, 1);
}
.app-shell[data-density="compact"] { --wb-row: 28px; --wb-button: 26px; --wb-icon-button: 26px; --wb-titlebar: 40px; --wb-composer-min: 88px; --wb-menu-row: 28px; }
.app-shell[data-density="spacious"] { --wb-row: 36px; --wb-button: 34px; --wb-icon-button: 32px; --wb-titlebar: 48px; --wb-composer-min: 104px; --wb-menu-row: 32px; }
.app-shell[data-motion="reduce"] { --wb-motion-fast: 0ms; --wb-motion-base: 0ms; --wb-motion-slow: 0ms; }`;

let css = scale + '\n\n';
for (const id of Object.keys(palettes)) {
  css += `/* ${id === 'codex' ? 'Obsidian — dark default' : 'Paper — light default'} */\n`;
  css += block(`:is(.app-shell, .mini)[data-theme="${id}"]`, { ...palettes[id], ...extra[id], ...shadows[id] }) + '\n\n';
}
for (const [id, t] of Object.entries(artThemes)) {
  css += `/* ${id} — re-based on ${t.base}: base values first, the theme's roles override */\n`;
  css += block(`:is(.app-shell, .mini)[data-theme="${id}"]`, { ...palettes[t.base], ...extra[t.base], ...shadows[t.base],
    '--wb-bubble': t['--wb-hover'], '--wb-focus': t['--wb-accent'], '--wb-link': t['--wb-accent-fg'], ...t }) + '\n\n';
}
writeFileSync(join(here, 'tokens.css'), css);

const src = join(here, 'mockups', 'src');
mkdirSync(src, { recursive: true });
const shared = readFileSync(join(src, '_shared.css'), 'utf8');
const icons = readFileSync(join(src, '_icons.svg'), 'utf8');
const sidebar = readFileSync(join(src, '_sidebar.html'), 'utf8');
const thumbs = ['ink', 'wuxia', 'nekomimi', 'midnight', 'cream'].map((id) => `.mini[data-theme="${id}"] .art { background-image: url(data:image/jpeg;base64,${readFileSync(join(here, 'thumbs', id + '.jpg')).toString('base64')}); }`).join('\n');
for (const f of readdirSync(src).filter((n) => n.endsWith('.html') && !n.startsWith('_'))) {
  const html = readFileSync(join(src, f), 'utf8').replace('/*TOKENS*/', css + '\n' + shared + '\n' + thumbs).replace('<!--ICONS-->', icons).replace('<!--SIDEBAR-->', sidebar)
    .replace('<!--SIDEBAR:nosel-->', sidebar.replace('srow active', 'srow').replace('srow hover', 'srow'))
    .replace('<!--SIDEBAR:customize-->', sidebar.replace('srow active', 'srow').replace('srow hover', 'srow').replace('row active', 'row').replace('<div class="row"><svg class="i"><use href="#i-puzzle"', '<div class="row active"><svg class="i"><use href="#i-puzzle"'));
  writeFileSync(join(here, 'mockups', f), html);
  if (f === 'code-dark.html') {
    const overlay = readFileSync(join(src, '_cc-overlay.html'), 'utf8');
    writeFileSync(join(here, 'mockups', 'command-center.html'), html.replace('Code — Obsidian', 'Command center — Obsidian').replace(/<\/aside>\s*<\/div>\s*<\/body>/, '</aside>\n' + overlay + '</div>\n</body>'));
    writeFileSync(join(here, 'mockups', 'code-light.html'), html.replace('class="app-shell" data-theme="codex"', 'class="app-shell" data-theme="paper"').replace('Code — Obsidian', 'Code — Paper'));
  }
}
console.log('tokens.css written; mockups built');
