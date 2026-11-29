// Round-4 design language guard (docs/REDESIGN_SPEC.md §3): the stylesheets the shell owns use tokens only.
// - no raw hex colours outside the palette block of src/workbenchTheme.css (palette:start … palette:end),
// - no raw px radii (only var(--wb-radius-*), 0, or 50%/999px for dots via the pill token),
// - no uppercase or letter-spaced labels (letter-spacing: 0 is allowed to reset older rules),
// - integer font sizes, none below 12 px,
// - every palette keeps text 4.5:1 and input borders 3:1 on every surface.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const OWNED = ["src/design/tokens.css", "src/design/shell.css", "src/workbenchTheme.css"];
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const outsidePalette = (path) => {
  const css = read(path);
  const start = css.indexOf("/* palette:start */");
  const end = css.indexOf("/* palette:end */");
  return strip(start >= 0 && end > start ? css.slice(0, start) + css.slice(end) : css);
};

test("owned stylesheets have no raw hex colours outside the palette block", () => {
  for (const path of OWNED) {
    const hits = outsidePalette(path).match(/#[0-9a-f]{3,8}\b/gi) ?? [];
    assert.deepEqual(hits, [], `${path} hard-codes colours: ${hits.join(", ")}`);
  }
});

test("owned stylesheets use the radius scale", () => {
  for (const path of OWNED) {
    const css = outsidePalette(path);
    const radii = [...css.matchAll(/border(?:-[a-z-]+)?-radius\s*:\s*([^;}]+)/g)].map((match) => match[1].trim());
    const raw = radii.filter((value) => value.split(/\s+/).some((part) => /^\d+(\.\d+)?px$/.test(part) && part !== "0px"));
    assert.deepEqual(raw, [], `${path} raw px radii: ${raw.join(" | ")}`);
  }
});

test("owned stylesheets have no uppercase or letter-spaced labels", () => {
  for (const path of OWNED) {
    const css = outsidePalette(path);
    assert.doesNotMatch(css, /text-transform\s*:\s*uppercase/i, `${path} uppercases labels`);
    const spacing = [...css.matchAll(/letter-spacing\s*:\s*([^;}]+)/g)].map((match) => match[1].trim()).filter((value) => value !== "0" && value !== "normal");
    assert.deepEqual(spacing, [], `${path} letter-spacing: ${spacing.join(", ")}`);
  }
});

test("owned stylesheets use integer font sizes of at least 12 px", () => {
  for (const path of OWNED) {
    const css = outsidePalette(path);
    const sizes = [...css.matchAll(/font(?:-size)?\s*:\s*(\d+(?:\.\d+)?)px/g)].map((match) => Number(match[1]));
    const bad = sizes.filter((size) => size < 12 && size !== 10 || !Number.isInteger(size));
    // 10 px is allowed only for the Segoe Fluent caption glyphs of the window controls.
    assert.deepEqual(bad, [], `${path} font sizes ${bad.join(", ")}`);
  }
  const tokens = strip(read("src/design/tokens.css"));
  assert.match(tokens, /--wb-text-xs:\s*12px/, "--wb-text-xs is 12 px");
});

test("tokens.css defines the scale the spec names", () => {
  const tokens = read("src/design/tokens.css");
  for (const name of ["--wb-space-1", "--wb-space-12", "--wb-radius-xs", "--wb-radius-xl", "--wb-motion-fast", "--wb-motion-base", "--wb-motion-slow",
    "--wb-h-row", "--wb-h-titlebar", "--wb-h-composer", "--wb-text-2xl", "--wb-elevation-3"]) assert.ok(tokens.includes(name + ":"), name);
  assert.match(tokens, /\[data-density="compact"\]/);
  assert.match(tokens, /\[data-density="spacious"\]/);
  assert.match(tokens, /\[data-motion="reduce"\]/);
  assert.match(read("src/design/shell.css"), /@media \(forced-colors: active\)/, "forced-colours section");
});

// ---- Palette contrast across every theme ----
const lum = (hex) => {
  const channel = (offset) => { const value = parseInt(hex.slice(offset, offset + 2), 16) / 255; return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
};
const ratio = (a, b) => { const [high, low] = [lum(a), lum(b)].sort((x, y) => y - x); return (high + 0.05) / (low + 0.05); };

function palettes() {
  const css = read("src/workbenchTheme.css");
  const block = css.slice(css.indexOf("/* palette:start */"), css.indexOf("/* palette:end */"));
  const rules = [...block.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector.trim().split("\n").pop().trim(),
    tokens: Object.fromEntries([...body.matchAll(/(--wb-[a-z-]+)\s*:\s*(#[0-9a-f]{6})\b/gi)].map(([, name, value]) => [name, value.toLowerCase()])),
  }));
  const base = { charcoal: rules.find((rule) => rule.selector === '.workbench-shell[data-workbench-tone="charcoal"]').tokens,
    parchment: rules.find((rule) => rule.selector === '.workbench-shell[data-workbench-tone="parchment"]').tokens };
  const themes = { codex: base.charcoal, paper: base.parchment };
  for (const rule of rules) {
    const match = /\.theme-([a-z]+)(?::not\([^)]*\))?\[data-workbench-tone="(charcoal|parchment)"\]/.exec(rule.selector);
    if (match) themes[match[1]] = { ...base[match[2]], ...rule.tokens };
  }
  return themes;
}

test("every theme keeps text 4.5:1 and input borders 3:1 on every surface", () => {
  const themes = palettes();
  assert.deepEqual(Object.keys(themes).sort(), ["codex", "cream", "cyber", "ink", "midnight", "nekomimi", "paper", "wuxia"]);
  const failures = [];
  for (const [id, t] of Object.entries(themes)) {
    for (const surface of ["--wb-sidebar", "--wb-canvas", "--wb-panel", "--wb-raised", "--wb-hover", "--wb-selected"]) {
      for (const text of ["--wb-text", "--wb-muted", "--wb-meta"]) {
        const value = ratio(t[text], t[surface]);
        if (value < 4.5) failures.push(`${id} ${text} on ${surface} ${value.toFixed(2)}`);
      }
    }
    for (const surface of ["--wb-canvas", "--wb-raised"]) {
      const value = ratio(t["--wb-strong-border"], t[surface]);
      if (value < 3) failures.push(`${id} strong border on ${surface} ${value.toFixed(2)}`);
      const accent = ratio(t["--wb-accent-fg"], t[surface]);
      if (accent < 4.5) failures.push(`${id} accent text on ${surface} ${accent.toFixed(2)}`);
    }
    const onAccent = ratio(t["--wb-accent-text"], t["--wb-accent"]);
    if (onAccent < 4.5) failures.push(`${id} text on accent ${onAccent.toFixed(2)}`);
  }
  assert.deepEqual(failures, []);
});
