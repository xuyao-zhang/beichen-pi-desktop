import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { terminalTheme } from "../src/terminalTheme.ts";

// Static guard for the Obsidian / Paper palettes (round 4; accent as text uses --wb-accent-fg). The desktop test
// (tests/workbench-visual-electron.cjs) measures the same rules from computed
// styles; this one keeps token edits honest without launching Electron.

const sources = ["../src/workbench.css", "../src/workbenchTheme.css"].map((file) => fs.readFileSync(new URL(file, import.meta.url), "utf8"));

function tokens(tone) {
  const values = {};
  const selector = `.workbench-shell[data-workbench-tone="${tone}"] {`;
  for (const css of sources) {
    for (let start = css.indexOf(selector); start >= 0; start = css.indexOf(selector, start + 1)) {
      const body = css.slice(start + selector.length, css.indexOf("}", start));
      for (const [, name, value] of body.matchAll(/--wb-([a-z0-9-]+):\s*(#[0-9a-f]{6}(?:[0-9a-f]{2})?)\b/giu)) values[name] = value.toLowerCase();
    }
  }
  return values;
}

const rgb = (hex) => [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
/** Flatten an 8-digit token over the surface it sits on. */
const over = (hex, base) => {
  if (hex.length === 7) return hex;
  const alpha = parseInt(hex.slice(7, 9), 16) / 255;
  return "#" + rgb(hex).map((value, index) => Math.round(value * alpha + rgb(base)[index] * (1 - alpha)).toString(16).padStart(2, "0")).join("");
};
const chroma = (hex) => (Math.max(...rgb(hex)) - Math.min(...rgb(hex))) / 255;
const channel = (value) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const luminance = (hex) => { const [r, g, b] = rgb(hex).map(channel); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (one, two) => { const [high, low] = [luminance(one), luminance(two)].sort((a, b) => b - a); return (high + 0.05) / (low + 0.05); };
function hsl(hex) {
  const [r, g, b] = rgb(hex).map((value) => value / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), light = (max + min) / 2, delta = max - min;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1));
  let hue = 0;
  if (delta) hue = max === r ? 60 * (((g - b) / delta) % 6) : max === g ? 60 * ((b - r) / delta + 2) : 60 * ((r - g) / delta + 4);
  return { hue: (hue + 360) % 360, saturation, light };
}

const TONES = ["charcoal", "parchment"];
const SURFACES = ["canvas", "panel", "raised", "hover"];

test("both palettes define every semantic token independently", () => {
  const required = [...SURFACES, "text", "meta", "border", "strong-border", "accent", "accent-text", "accent-fg", "good", "wait", "fail", "info",
    "selection", "scroll-thumb", "code-bg", "code-text", "link", "syn-keyword", "syn-string", "syn-number", "syn-comment",
    "syn-function", "syn-type", "syn-constant"];
  const [dark, light] = TONES.map(tokens);
  for (const name of required) {
    assert.match(dark[name] ?? "", /^#/, "charcoal --wb-" + name);
    assert.match(light[name] ?? "", /^#/, "parchment --wb-" + name);
    assert.notEqual(dark[name], light[name], "--wb-" + name + " is tuned per palette, not shared");
  }
});

test("text, metadata, status, links and the accent meet 4.5:1 on every surface", () => {
  for (const tone of TONES) {
    const palette = tokens(tone);
    for (const foreground of ["text", "muted", "meta", "accent-fg", "good", "wait", "fail", "info", "link"]) {
      for (const surface of SURFACES) {
        const ratio = contrast(palette[foreground], palette[surface]);
        assert(ratio >= 4.5, `${tone} ${foreground} on ${surface} is ${ratio.toFixed(2)}:1`);
      }
    }
    assert(contrast(palette["accent-text"], palette.accent) >= 4.5, tone + " primary button label");
    assert(contrast(palette.text, over(palette.selection, palette.canvas)) >= 4.5, tone + " selected text");
  }
});

test("syntax colours stay readable on the code surface in both palettes", () => {
  for (const tone of TONES) {
    const palette = tokens(tone);
    for (const name of ["code-text", "syn-keyword", "syn-string", "syn-number", "syn-comment", "syn-function", "syn-type", "syn-constant"]) {
      const ratio = contrast(palette[name], palette["code-bg"]);
      assert(ratio >= 4.5, `${tone} ${name} on code is ${ratio.toFixed(2)}:1`);
    }
    const kinds = ["syn-keyword", "syn-string", "syn-number", "syn-function", "syn-type", "syn-constant"].map((name) => palette[name]);
    assert.equal(new Set(kinds).size, kinds.length, tone + " token kinds remain distinguishable");
  }
});

test("surfaces are warm greys layered by lightness, with one low-saturation accent", () => {
  for (const tone of TONES) {
    const palette = tokens(tone);
    for (const surface of SURFACES) {
      const [r, , b] = rgb(palette[surface]);
      assert(r >= b, `${tone} ${surface} leans warm`);
      assert(chroma(palette[surface]) <= 0.1, `${tone} ${surface} stays grey (chroma ${chroma(palette[surface]).toFixed(3)})`);
    }
    const order = SURFACES.map((surface) => luminance(palette[surface]));
    if (tone === "charcoal") assert.deepEqual([...order].sort((a, b) => a - b), order, "dark layers rise in lightness");
    else assert(order[2] > order[0] && order[0] > order[1] && order[1] > order[3], "light layers recess from raised to hover");
    const accent = hsl(palette.accent);
    assert(accent.saturation <= 0.7, `${tone} accent saturation ${accent.saturation.toFixed(2)}`);
    assert(accent.hue >= 5 && accent.hue <= 30, tone + " clay accent hue");
  }
});

test("terminal ANSI colours, cursor and selection are readable in both palettes", () => {
  for (const tone of TONES) {
    const theme = terminalTheme(tone);
    for (const name of ["foreground", "red", "green", "yellow", "blue", "magenta", "cyan", "brightBlack", "cursor"]) {
      const ratio = contrast(theme[name], theme.background);
      assert(ratio >= 4.5, `${tone} terminal ${name} is ${ratio.toFixed(2)}:1`);
    }
    assert(contrast(theme.foreground, theme.selectionBackground) >= 4.5, tone + " terminal selection");
  }
});
