// WCAG 2.x contrast for every text/surface pair of the Polaris palettes. `node contrast.mjs` prints Markdown tables.
import { palettes, artThemes } from './palettes.mjs';
const hex = (h) => { h = h.replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); };
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const L = (h) => { const [r, g, b] = hex(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const cr = (a, b) => { const [x, y] = [L(a), L(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const names = { codex: 'Obsidian (`codex`)', paper: 'Paper (`paper`)' };
let fails = 0; const out = [];
for (const [id, p] of Object.entries(palettes)) {
  const v = (k) => p['--wb-' + k];
  const surf = ['sidebar', 'canvas', 'panel', 'raised', 'hover', 'selected'];
  const fg = ['text', 'muted', 'meta', 'accent-fg', 'link', 'good', 'wait', 'fail', 'info'];
  out.push(`\n#### ${names[id]} — text on surface (all must be >= 4.5)\n`);
  out.push('| fg \\ bg | ' + surf.map((s) => `${s} ${v(s)}`).join(' | ') + ' |');
  out.push('|---|' + surf.map(() => '---:').join('|') + '|');
  for (const f of fg) {
    out.push(`| ${f} ${v(f)} | ` + surf.map((s) => { const r = cr(v(f), v(s)); if (r < 4.5) fails++; return (r < 4.5 ? '**FAIL** ' : '') + r.toFixed(2); }).join(' | ') + ' |');
  }
  const extra = [
    ['accent-text on accent (primary button)', 'accent-text', 'accent', 4.5], ['accent-text on accent-hover', 'accent-text', 'accent-hover', 4.5],
    ['code-text on code-bg', 'code-text', 'code-bg', 4.5], ['inline-code-text on inline-code-bg', 'inline-code-text', 'inline-code-bg', 4.5],
    ['meta on code-bg', 'meta', 'code-bg', 4.5], ['meta on code-header', 'meta', 'code-header', 4.5],
    ...['keyword', 'string', 'number', 'comment', 'function', 'type', 'constant', 'punct'].map((s) => [`syn-${s} on code-bg`, 'syn-' + s, 'code-bg', 4.5]),
    ['strong-border vs canvas (input border 3:1)', 'strong-border', 'canvas', 3], ['strong-border vs raised', 'strong-border', 'raised', 3],
    ['strong-border vs panel', 'strong-border', 'panel', 3], ['focus ring vs canvas (3:1)', 'focus', 'canvas', 3], ['focus ring vs raised', 'focus', 'raised', 3],
    ['accent vs raised (send button shape 3:1)', 'accent', 'raised', 3], ['border vs canvas (decorative hairline, no minimum)', 'border', 'canvas', 0],
  ];
  out.push('\n| pair | ratio | min |'); out.push('|---|---:|---:|');
  for (const [n, a, b, min] of extra) { const r = cr(v(a), v(b)); if (r < min) fails++; out.push(`| ${n} | ${r < min ? '**FAIL** ' : ''}${r.toFixed(2)} | ${min || '—'} |`); }
}
out.push('\n#### Art themes — lowest ratio of each foreground across sidebar/canvas/panel/raised/hover/selected\n');
out.push('| theme | text | muted | meta | accent-fg | on-accent | strong-border vs canvas / raised |');
out.push('|---|---:|---:|---:|---:|---:|---:|');
for (const [id, t] of Object.entries(artThemes)) {
  const v = (k) => t['--wb-' + k];
  const surf = ['sidebar', 'canvas', 'panel', 'raised', 'hover', 'selected'];
  const min = (f) => { const r = Math.min(...surf.map((s) => cr(v(f), v(s)))); if (r < 4.5) fails++; return (r < 4.5 ? '**FAIL** ' : '') + r.toFixed(2); };
  const oa = cr(v('accent-text'), v('accent')); if (oa < 4.5) fails++;
  const b1 = cr(v('strong-border'), v('canvas')), b2 = cr(v('strong-border'), v('raised')); if (Math.min(b1, b2) < 3) fails++;
  out.push(`| ${id} | ${min('text')} | ${min('muted')} | ${min('meta')} | ${min('accent-fg')} | ${(oa < 4.5 ? '**FAIL** ' : '') + oa.toFixed(2)} | ${b1.toFixed(2)} / ${b2.toFixed(2)} |`);
}
console.log(out.join('\n'));
console.error('fails:', fails);
