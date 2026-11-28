"use strict";

// Page-side audits for the visual-system desktop tests. Each function is
// serialized with String(fn) and executed inside the production renderer, so
// it must be self-contained (helpers are re-declared inside each audit).

/** Measure WCAG contrast of every visible text run against its composited background. */
function contrastAudit(scopeSelector) {
  const probe = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  const cache = new Map();
  const parse = (value) => {
    if (!value) return null;
    if (cache.has(value)) return cache.get(value);
    let color = null;
    const rgb = /^rgba?\(([^)]+)\)$/.exec(value);
    const srgb = /^color\(srgb ([^)]+)\)$/.exec(value);
    if (value === "transparent") color = { r: 0, g: 0, b: 0, a: 0 };
    else if (rgb) {
      const parts = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      color = { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    } else if (srgb) {
      const parts = srgb[1].split(/[\s/]+/).filter(Boolean).map(Number);
      color = { r: parts[0] * 255, g: parts[1] * 255, b: parts[2] * 255, a: parts.length > 3 ? parts[3] : 1 };
    } else {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = value;
      probe.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
      color = { r, g, b, a: a / 255 };
    }
    cache.set(value, color);
    return color;
  };
  const over = (top, bottom) => {
    const a = top.a + bottom.a * (1 - top.a);
    if (!a) return { r: 0, g: 0, b: 0, a: 0 };
    const mix = (key) => (top[key] * top.a + bottom[key] * bottom.a * (1 - top.a)) / a;
    return { r: mix("r"), g: mix("g"), b: mix("b"), a };
  };
  const channel = (value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (color) => 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
  const ratio = (one, two) => {
    const [high, low] = [luminance(one), luminance(two)].sort((a, b) => b - a);
    return (high + 0.05) / (low + 0.05);
  };
  const hex = (color) => "#" + [color.r, color.g, color.b].map((value) => Math.round(value).toString(16).padStart(2, "0")).join("");
  const backgroundOf = (element) => {
    const layers = [];
    let imaged = false;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      const color = parse(style.backgroundColor);
      if (style.backgroundImage && style.backgroundImage !== "none" && !/gradient/.test(style.backgroundImage)) imaged = true;
      if (color && color.a > 0) layers.push(color);
      if (color && color.a >= 1) break;
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    for (const layer of layers.reverse()) base = over(layer, base);
    return { color: base, imaged };
  };
  const scope = document.querySelector(scopeSelector) || document.body;
  const rows = [];
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const element = text.parentElement;
    if (!element || seen.has(element) || !text.textContent.trim()) continue;
    seen.add(element);
    if (element.closest("[aria-hidden=true], [hidden], script, style, noscript, option, svg")) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1 || rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) continue;
    const style = getComputedStyle(element);
    if (style.visibility !== "visible") continue;
    // A clipping ancestor that hides the run (collapsed rows, scrolled-out viewports) means it is not visible text.
    let clipped = false;
    for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
      const box = node.getBoundingClientRect();
      const overflow = getComputedStyle(node).overflow;
      if (overflow !== "visible" && (rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right)) { clipped = true; break; }
    }
    if (clipped) continue;
    let opacity = 1;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
    if (opacity < 0.05) continue;
    const disabled = Boolean(element.closest(":disabled, [aria-disabled=true]"));
    const foreground = parse(style.color);
    if (!foreground) continue;
    const { color: background, imaged } = backgroundOf(element);
    const composited = over({ ...foreground, a: foreground.a * opacity }, background);
    const size = parseFloat(style.fontSize);
    const weight = Number(style.fontWeight) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const value = ratio(composited, background);
    const body = Boolean(element.closest(".message-content, .wb-sidechat-message, .wb-sidechat-answer"));
    rows.push({ text: text.textContent.trim().slice(0, 48), tag: element.tagName.toLowerCase(), cls: String(element.className).slice(0, 60),
      color: hex(composited), background: hex(background), ratio: Number(value.toFixed(2)), size, weight, large, disabled, imaged, body,
      required: disabled ? 0 : large ? 3 : 4.5 });
  }
  const measured = rows.filter((row) => !row.imaged && row.required);
  const failures = measured.filter((row) => row.ratio < row.required);
  const min = (list) => list.length ? Math.min(...list.map((row) => row.ratio)) : null;
  return {
    checked: rows.length, measured: measured.length, failures, minimum: min(measured),
    bodyRuns: measured.filter((row) => row.body).length, bodyMinimum: min(measured.filter((row) => row.body)),
    skippedImaged: rows.filter((row) => row.imaged).length, skippedDisabled: rows.filter((row) => row.disabled).length,
  };
}

/** Computed design tokens of the workbench shell, resolved to rgb() through a probe element. */
function tokenAudit() {
  const shell = document.querySelector(".workbench-shell");
  if (!shell) return null;
  const probe = document.createElement("i");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  shell.append(probe);
  const resolve = (name) => {
    probe.style.color = "var(" + name + ")";
    return getComputedStyle(probe).color;
  };
  const names = ["canvas", "panel", "raised", "hover", "text", "meta", "border", "strong-border", "accent", "accent-ink", "good", "wait",
    "fail", "info", "selection", "scroll-thumb", "overlay", "code-bg", "code-text", "link", "syn-keyword", "syn-string", "syn-number",
    "syn-comment", "syn-function", "syn-type", "syn-constant"];
  const tokens = Object.fromEntries(names.map((name) => [name, resolve("--wb-" + name)]));
  probe.remove();
  const style = getComputedStyle(shell);
  return {
    tone: shell.dataset.workbenchTone, density: shell.dataset.workbenchDensity, tokens,
    scrollbarColor: style.scrollbarColor, motion: style.getPropertyValue("--wb-motion").trim(),
    ease: style.getPropertyValue("--wb-ease").trim(), duration: style.getPropertyValue("--wb-duration").trim(),
    bodyBackground: getComputedStyle(document.body).backgroundColor, shellBackground: style.backgroundColor,
  };
}

/** Every chromatic colour painted by visible chrome (code and syntax excluded), for the single-accent census. */
function chromaAudit(scopeSelector) {
  const scope = document.querySelector(scopeSelector) || document.body;
  const used = new Map();
  const parse = (value) => {
    const rgb = /^rgba?\(([^)]+)\)$/.exec(value || "");
    const srgb = /^color\(srgb ([^)]+)\)$/.exec(value || "");
    if (rgb) { const p = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; }
    if (srgb) { const p = srgb[1].split(/[\s/]+/).filter(Boolean).map(Number); return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 }; }
    return null;
  };
  for (const element of scope.querySelectorAll("*")) {
    if (element.closest("pre, code, .wb-diff-scroll, .xterm, img, canvas, [hidden], .wb-syn-keyword, .wb-syn-string, .wb-syn-number, .wb-syn-function, .wb-syn-type, .wb-syn-constant")) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1 || rect.bottom < 0 || rect.top > innerHeight) continue;
    const style = getComputedStyle(element);
    if (style.visibility !== "visible") continue;
    const candidates = [["color", style.color], ["background", style.backgroundColor]];
    if (parseFloat(style.borderTopWidth) > 0) candidates.push(["border", style.borderTopColor]);
    if (parseFloat(style.borderLeftWidth) > 0) candidates.push(["border", style.borderLeftColor]);
    if (parseFloat(style.borderBottomWidth) > 0) candidates.push(["border", style.borderBottomColor]);
    if (element instanceof SVGElement) candidates.push(["stroke", style.stroke], ["fill", style.fill]);
    for (const [property, value] of candidates) {
      const color = parse(value);
      if (!color || color.a < 0.2) continue;
      const max = Math.max(color.r, color.g, color.b) / 255, min = Math.min(color.r, color.g, color.b) / 255;
      if (max - min < 0.16) continue;
      const key = [Math.round(color.r), Math.round(color.g), Math.round(color.b)].join(",");
      const entry = used.get(key) || { rgb: key, alpha: Number(color.a.toFixed(2)), count: 0, samples: [] };
      entry.count++;
      if (entry.samples.length < 3) entry.samples.push(property + ":" + (element.className?.baseVal ?? element.className ?? element.tagName).toString().slice(0, 40));
      used.set(key, entry);
    }
  }
  return [...used.values()];
}

/** Font stacks and numeral styles from computed styles. */
function typographyAudit() {
  const pick = (selector) => [...document.querySelectorAll(selector)].find((node) => node.getClientRects().length);
  const read = (selector) => {
    const node = pick(selector);
    if (!node) return null;
    const style = getComputedStyle(node);
    return { selector, family: style.fontFamily, numeric: style.fontVariantNumeric, size: style.fontSize, text: node.textContent.trim().slice(0, 30) };
  };
  return {
    ui: [".wb-conversation .message-content p", ".wb-navigation .wb-session-row", ".wb-view-switch button", ".composer textarea", ".wb-inspector"].map(read),
    code: [".message-content pre", ".message-content .inline-code", ".wb-tool-step > summary code", ".wb-tool-detail"].map(read),
    numerals: [".wb-tool-counts strong", ".wb-tool-group time", ".token-dock-summary strong", ".context-ring > span", ".message-content td", ".wb-session-row time, .wb-session-row small"].map(read),
  };
}

/** Syntax token colours and their contrast against the row they are painted on. */
function syntaxAudit(scopeSelector) {
  const parse = (value) => {
    const rgb = /^rgba?\(([^)]+)\)$/.exec(value || "");
    if (rgb) {
      const p = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    }
    // color-mix() tokens compute to color(srgb r g b [/ a]) with 0-1 channels.
    const srgb = /^color\(srgb\s+([^)]+)\)$/.exec(value || "");
    if (!srgb) return null;
    const p = srgb[1].split(/[\s/]+/).filter(Boolean).map(Number);
    return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 };
  };
  const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const channel = (value) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  const ratio = (one, two) => { const [h, l] = [lum(one), lum(two)].sort((a, b) => b - a); return (h + 0.05) / (l + 0.05); };
  const backgroundOf = (element) => {
    const layers = [];
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color && color.a > 0) layers.push(color);
      if (color && color.a >= 1) break;
    }
    return layers.reverse().reduce((base, layer) => over(layer, base), { r: 255, g: 255, b: 255, a: 1 });
  };
  const scope = document.querySelector(scopeSelector);
  if (!scope) return null;
  const kinds = {};
  // Transcript code uses wb-syn-* classes; the diff renderer's tokenizer uses wb-tok-*.
  for (const node of scope.querySelectorAll("[class^='wb-syn-'], [class*=' wb-syn-'], [class^='wb-tok-'], [class*=' wb-tok-']")) {
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const kind = [...node.classList].find((name) => name.startsWith("wb-syn-") || name.startsWith("wb-tok-")).slice(7);
    const color = parse(getComputedStyle(node).color);
    if (!color) continue;
    const background = backgroundOf(node);
    const value = ratio(color, background);
    const entry = kinds[kind] || (kinds[kind] = { color: getComputedStyle(node).color, count: 0, minimum: Infinity, sample: node.textContent.slice(0, 20) });
    entry.count++;
    entry.minimum = Number(Math.min(entry.minimum, value).toFixed(2));
  }
  return kinds;
}

/** Resolve which stylesheet rules set a property on an element (debug helper). */
function whoSets(selector, property) {
  const element = document.querySelector(selector);
  if (!element) return null;
  const hits = [];
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    const visit = (list) => {
      for (const rule of list) {
        if (rule.cssRules && !rule.selectorText) visit(rule.cssRules);
        if (rule.selectorText && rule.style?.getPropertyValue(property) && element.matches(rule.selectorText)) {
          hits.push(rule.selectorText + " { " + property + ": " + rule.style.getPropertyValue(property) + " }");
        }
      }
    };
    visit(rules);
  }
  return { computed: getComputedStyle(element).getPropertyValue(property), hits };
}

module.exports = { contrastAudit, tokenAudit, chromaAudit, typographyAudit, syntaxAudit, whoSets };
