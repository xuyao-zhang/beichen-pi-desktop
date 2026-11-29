import { accentTokens, contrastRatio, type CustomTheme } from "./preferences.ts";
import { isThemeColor } from "./preferenceSchema.ts";

/**
 * The theme builder: a base colour, an accent and a contrast level become a full light or dark palette in OKLCH,
 * with every text/surface pair at 4.5:1 or more and input borders at 3:1 or more. Pure functions, so the unit
 * tests check the guarantees for any input.
 */

export interface Oklch { l: number; c: number; h: number }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((part) => part + part).join("") : value.slice(0, 6);
  return [0, 2, 4].map((offset) => parseInt(full.slice(offset, offset + 2), 16) / 255) as [number, number, number];
}

const toLinear = (value: number) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const fromLinear = (value: number) => value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;

export function hexToOklch(hex: string): Oklch {
  const [r, g, b] = hexToRgb(hex).map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const c = Math.hypot(A, B);
  return { l: L, c, h: c < 1e-4 ? 0 : (Math.atan2(B, A) * 180 / Math.PI + 360) % 360 };
}

function oklchToLinear({ l: L, c, h }: Oklch): [number, number, number] {
  const A = c * Math.cos(h * Math.PI / 180);
  const B = c * Math.sin(h * Math.PI / 180);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

/** OKLCH to #rrggbb, reducing chroma until the colour fits in sRGB (so the hue and lightness are kept). */
export function oklchToHex(colour: Oklch): string {
  let c = colour.c;
  let rgb = oklchToLinear({ ...colour, c });
  while (c > 0 && rgb.some((value) => value < -0.0005 || value > 1.0005)) {
    c = Math.max(0, c - 0.002);
    rgb = oklchToLinear({ ...colour, c });
  }
  return "#" + rgb.map((value) => Math.round(clamp(fromLinear(clamp(value, 0, 1)), 0, 1) * 255).toString(16).padStart(2, "0")).join("");
}

const shade = (base: Oklch, l: number, c = base.c) => oklchToHex({ l: clamp(l, 0, 1), c, h: base.h });

/** The lightness, moving from the background towards `toward` (0 or 1), at which `colour` reads at `target` on every surface. */
function reach(base: Oklch, chroma: number, surfaces: readonly string[], target: number, toward: 0 | 1, start: number) {
  const step = toward === 1 ? 0.005 : -0.005;
  for (let l = start; toward === 1 ? l <= 1 : l >= 0; l += step) {
    const hex = shade(base, l, chroma);
    if (surfaces.every((surface) => contrastRatio(hex, surface) >= target)) return hex;
  }
  return toward === 1 ? "#ffffff" : "#000000";
}

/**
 * An accent that works on this canvas: its lightness is moved (away from the canvas) until it reads at 3:1 against
 * the canvas (focus rings, selection marks) and the text on it reads at 4.5:1. Returns the input when it already does.
 */
export function safeAccent(accent: string, canvas: string, dark: boolean): string {
  const ok = (hex: string) => contrastRatio(hex, canvas) >= 3 && contrastRatio(hex, accentTokens(hex, dark)["--wb-accent-text"]) >= 4.5;
  if (ok(accent)) return accent.toLowerCase();
  const colour = hexToOklch(accent);
  for (let delta = 0.01; delta <= 1; delta += 0.01) {
    // Away from the canvas first (lighter on dark, darker on light), then the other way.
    for (const direction of dark ? [1, -1] : [-1, 1]) {
      const hex = shade(colour, colour.l + direction * delta);
      if (ok(hex)) return hex;
    }
  }
  return dark ? "#d97757" : "#b4532f";
}

export interface BuilderInput { base: string; accent: string; contrast: number; mode?: "light" | "dark" }

/** Text roles and the surfaces each must read on. */
export const TEXT_ROLES = ["--wb-text", "--wb-muted", "--wb-meta"] as const;
export const SURFACE_ROLES = ["--wb-sidebar", "--wb-canvas", "--wb-panel", "--wb-raised", "--wb-hover", "--wb-selected"] as const;

/** A full palette for the builder input. `contrast` 0–100 raises the targets for secondary text and borders. */
export function generatePalette({ base, accent, contrast, mode }: BuilderInput): { mode: "light" | "dark"; tokens: Record<string, string> } {
  const seed = hexToOklch(base);
  const dark = mode ? mode === "dark" : seed.l < 0.6;
  const level = clamp(contrast, 0, 100) / 100;
  const chroma = Math.min(seed.c, 0.035);
  const canvasL = dark ? clamp(seed.l, 0.16, 0.3) : clamp(seed.l, 0.95, 0.99);
  const steps = dark
    ? { sidebar: -0.015, panel: 0.01, raised: 0.035, hover: 0.05, selected: 0.075, border: 0.06, borderHover: 0.12 }
    : { sidebar: -0.018, panel: -0.01, raised: 0.03, hover: -0.03, selected: -0.06, border: -0.07, borderHover: -0.13 };
  const neutral = { ...seed, c: chroma };
  const surfaces = {
    "--wb-sidebar": shade(neutral, canvasL + steps.sidebar),
    "--wb-canvas": shade(neutral, canvasL),
    "--wb-panel": shade(neutral, canvasL + steps.panel),
    "--wb-raised": shade(neutral, canvasL + steps.raised, dark ? chroma : chroma * 0.4),
    "--wb-hover": shade(neutral, canvasL + steps.hover),
    "--wb-selected": shade(neutral, canvasL + steps.selected),
  };
  const all = Object.values(surfaces);
  const toward = dark ? 1 : 0;
  const darkest = dark ? canvasL : canvasL + steps.selected;
  const text = reach(neutral, Math.min(chroma, 0.01), all, 10.5 + 3 * level, toward, dark ? 0.8 : 0.35);
  const muted = reach(neutral, chroma, all, 6 + 2 * level, toward, darkest);
  const meta = reach(neutral, chroma, all, 4.6 + 1.6 * level, toward, darkest);
  const strongBorder = reach(neutral, chroma, [surfaces["--wb-canvas"], surfaces["--wb-raised"], surfaces["--wb-panel"]], 3.05 + 1.2 * level, toward, darkest);
  const picked = safeAccent(accent, surfaces["--wb-canvas"], dark);
  const accentSet = accentTokens(picked, dark);
  const accentColour = hexToOklch(picked);
  // The accent used as text (links, a selected label) must read at 4.5:1 on every surface.
  const accentFg = reach(accentColour, accentColour.c, all, 4.6, toward, accentColour.l);
  return {
    mode: dark ? "dark" : "light",
    tokens: {
      ...surfaces,
      "--wb-border": shade(neutral, canvasL + steps.border),
      "--wb-border-hover": shade(neutral, canvasL + steps.borderHover),
      "--wb-strong-border": strongBorder,
      "--wb-text": text,
      "--wb-muted": muted,
      "--wb-meta": meta,
      ...accentSet,
      "--wb-accent-fg": accentFg,
      "--wb-link": accentFg,
      "--wb-focus": accentSet["--wb-accent-hover"],
    },
  };
}

/** Every text/surface pair and input border in a palette, with the failures (empty when it meets WCAG). */
export function auditPalette(tokens: Record<string, string>) {
  const failures: string[] = [];
  const hex = (name: string) => tokens[name];
  for (const textRole of TEXT_ROLES) {
    for (const surface of SURFACE_ROLES) {
      if (!hex(textRole) || !hex(surface)) continue;
      const ratio = contrastRatio(hex(textRole), hex(surface));
      if (ratio < 4.5) failures.push(`${textRole} on ${surface} ${ratio.toFixed(2)}`);
    }
  }
  for (const surface of ["--wb-canvas", "--wb-raised"]) {
    if (hex("--wb-strong-border") && hex(surface) && contrastRatio(hex("--wb-strong-border"), hex(surface)) < 3) failures.push(`--wb-strong-border on ${surface}`);
  }
  if (hex("--wb-accent") && hex("--wb-accent-text") && contrastRatio(hex("--wb-accent"), hex("--wb-accent-text")) < 4.5) failures.push("--wb-accent-text on --wb-accent");
  return failures;
}

const slug = (label: string) => label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "theme";

export function customThemeId(label: string, existing: readonly { id: string }[]): `custom:${string}` {
  const root = slug(label);
  let id: `custom:${string}` = `custom:${root}`;
  for (let n = 2; existing.some((theme) => theme.id === id); n++) id = `custom:${root}-${n}`;
  return id;
}

/** The theme as a beichen-plugin.json snippet ("contributes.themes"), pasteable into a plugin manifest. */
export function exportTheme(theme: CustomTheme) {
  const id = theme.id.slice("custom:".length);
  return JSON.stringify({ contributes: { themes: [{ id, label: theme.label, mode: theme.mode, tokens: theme.tokens }] } }, null, 2);
}

const ALLOWED_TOKENS = new Set([...SURFACE_ROLES, ...TEXT_ROLES, "--wb-border", "--wb-border-hover", "--wb-strong-border", "--wb-accent",
  "--wb-accent-hover", "--wb-accent-text", "--wb-accent-ink", "--wb-accent-fg", "--wb-link", "--wb-focus", "--wb-accent-soft", "--wb-bubble"]);

/**
 * A theme from pasted JSON: a plugin snippet, a theme object or an exported one. Unknown tokens, values that are
 * not colours and palettes that miss 4.5:1 are refused with a reason.
 */
export function importTheme(text: string, existing: readonly { id: string }[]): { theme: CustomTheme } | { error: "json" | "shape" | "token" | "contrast"; detail?: string } {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { error: "json" }; }
  const record = value as { contributes?: { themes?: unknown[] }; label?: unknown; mode?: unknown; tokens?: unknown };
  const entry = (Array.isArray(record?.contributes?.themes) ? record.contributes.themes[0] : record) as
    { label?: unknown; id?: unknown; mode?: unknown; tokens?: unknown } | undefined;
  if (!entry || typeof entry !== "object" || (entry.mode !== "light" && entry.mode !== "dark") || !entry.tokens || typeof entry.tokens !== "object"
    || Array.isArray(entry.tokens)) return { error: "shape" };
  const tokens: Record<string, string> = {};
  for (const [name, colour] of Object.entries(entry.tokens as Record<string, unknown>)) {
    if (!ALLOWED_TOKENS.has(name) || !isThemeColor(colour) || !/^#[0-9a-f]{6}$/i.test(String(colour))) return { error: "token", detail: name };
    tokens[name] = String(colour).toLowerCase();
  }
  for (const required of ["--wb-canvas", "--wb-text", "--wb-accent"]) if (!tokens[required]) return { error: "token", detail: required };
  const failures = auditPalette(tokens);
  if (failures.length) return { error: "contrast", detail: failures[0] };
  const named = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 60) : "";
  const label = named(entry.label) || named(entry.id) || "Imported";
  return { theme: { id: customThemeId(label, existing), label, mode: entry.mode, tokens } };
}
