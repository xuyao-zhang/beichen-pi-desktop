"use strict";

// CSS colour literals a plugin theme may use (#hex, rgb(), hsl(), oklch()) parsed to sRGB, and the
// WCAG 2.x contrast ratio (the same formula as contrastRatio in src/settings/preferences.ts).

const NUMBER = "[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[-+]?\\d+)?";
const FORBIDDEN = /var\(|env\(|attr\(|url\(|image-set|expression|calc\(|javascript:|[\\;{}<>"'@!]|\/\*/i;

function hexColour(text) {
  const match = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text);
  if (!match) return undefined;
  let digits = match[1];
  if (digits.length <= 4) digits = [...digits].map((digit) => digit + digit).join("");
  const channel = (offset) => parseInt(digits.slice(offset, offset + 2), 16) / 255;
  return { r: channel(0), g: channel(2), b: channel(4), alpha: digits.length === 8 ? channel(6) : 1, linear: false };
}

// "a b c / d" or "a, b, c, d" into raw parts.
function parts(inner) {
  const text = inner.trim();
  const [main, alphaPart, extra] = text.split("/");
  if (extra !== undefined) return undefined;
  const values = main.includes(",") ? main.split(",").map((part) => part.trim()) : main.trim().split(/\s+/);
  let alpha = alphaPart?.trim();
  if (alpha === undefined && values.length === 4) alpha = values.pop();
  if (values.length !== 3 || values.some((part) => !part)) return undefined;
  return { values, alpha };
}

const numberOf = (text) => new RegExp(`^${NUMBER}$`, "i").test(text) ? Number(text) : undefined;
function percentOrNumber(text, scale) {
  if (text.endsWith("%")) { const value = numberOf(text.slice(0, -1)); return value === undefined ? undefined : value / 100; }
  const value = numberOf(text);
  return value === undefined ? undefined : value / scale;
}
function hue(text) {
  const match = /^(.*?)(deg|turn|rad|grad)?$/i.exec(text);
  const value = numberOf(match[1]);
  if (value === undefined) return undefined;
  const unit = (match[2] ?? "deg").toLowerCase();
  return unit === "turn" ? value * 360 : unit === "rad" ? value * 180 / Math.PI : unit === "grad" ? value * 0.9 : value;
}
function alphaOf(text) {
  if (text === undefined) return 1;
  const value = percentOrNumber(text, 1);
  return value === undefined ? undefined : Math.min(1, Math.max(0, value));
}
const clamp = (value) => Math.min(1, Math.max(0, value));

/** sRGB (gamma-encoded, or linear for oklch) plus alpha; undefined for anything that is not an allowed literal. */
function parseColour(value) {
  if (typeof value !== "string" || !value || value.length > 64 || FORBIDDEN.test(value)) return undefined;
  const text = value.trim();
  if (text.startsWith("#")) return hexColour(text);
  const match = /^(rgba?|hsla?|oklch)\(([^()]*)\)$/i.exec(text);
  if (!match) return undefined;
  const fn = match[1].toLowerCase();
  const split = parts(match[2]);
  if (!split) return undefined;
  const alpha = alphaOf(split.alpha);
  if (alpha === undefined) return undefined;
  const [a, b, c] = split.values;
  if (fn.startsWith("rgb")) {
    const channels = [a, b, c].map((part) => percentOrNumber(part, 255));
    if (channels.some((channel) => channel === undefined)) return undefined;
    return { r: clamp(channels[0]), g: clamp(channels[1]), b: clamp(channels[2]), alpha, linear: false };
  }
  if (fn.startsWith("hsl")) {
    const h = hue(a);
    const s = percentOrNumber(b, 100);
    const l = percentOrNumber(c, 100);
    if (h === undefined || s === undefined || l === undefined) return undefined;
    const sat = clamp(s);
    const light = clamp(l);
    const k = (n) => (n + h / 30) % 12;
    const amount = sat * Math.min(light, 1 - light);
    const f = (n) => light - amount * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return { r: f(0), g: f(8), b: f(4), alpha, linear: false };
  }
  const lightness = percentOrNumber(a, 1);
  const chroma = b.endsWith("%") ? percentOrNumber(b, 1) * 0.4 : numberOf(b);
  const angle = hue(c);
  if (lightness === undefined || chroma === undefined || angle === undefined) return undefined;
  const radians = angle * Math.PI / 180;
  const labA = chroma * Math.cos(radians);
  const labB = chroma * Math.sin(radians);
  const l = (lightness + 0.3963377774 * labA + 0.2158037573 * labB) ** 3;
  const m = (lightness - 0.1055613458 * labA - 0.0638541728 * labB) ** 3;
  const s = (lightness - 0.0894841775 * labA - 1.2914855480 * labB) ** 3;
  return {
    r: clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: clamp(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
    alpha, linear: true,
  };
}

function luminance(colour) {
  const linear = (value) => colour.linear ? value : value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(colour.r) + 0.7152 * linear(colour.g) + 0.0722 * linear(colour.b);
}

/** WCAG contrast of two opaque colours given as CSS literals. */
function contrast(left, right) {
  const a = typeof left === "string" ? parseColour(left) : left;
  const b = typeof right === "string" ? parseColour(right) : right;
  if (!a || !b) return 0;
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

module.exports = { parseColour, contrast, luminance };
