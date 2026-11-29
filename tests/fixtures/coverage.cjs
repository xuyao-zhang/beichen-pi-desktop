"use strict";

// Page-side checks shared by the screen-coverage desktop tests (round 7). Each function is serialized with
// String(fn) and runs inside the renderer, so it is self-contained. They answer one question for a screen:
// is anything plainly broken (clipped or overflowing text, content outside the window, an engineering word,
// the other language leaking in)?

/**
 * Looks inside `scopeSelector` (the whole page when empty) and returns the problems it can prove.
 *   clipped  - boxes that cut their text off without an ellipsis;
 *   outside  - visible boxes that leave the window;
 *   words    - engineering words a person must never read;
 *   leaked   - the other language: three or more lower-case English words in a row (a sentence, not a brand name) on a Chinese screen, or Chinese text on an English one.
 */
function screenAudit(scopeSelector, locale) {
  const scope = (scopeSelector ? document.querySelector(scopeSelector) : document.body) || document.body;
  const visible = (node) => {
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const style = getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) !== 0;
  };
  const label = (node) => (node.tagName.toLowerCase() + (node.className && typeof node.className === "string" ? "." + node.className.trim().split(/\s+/).slice(0, 2).join(".") : "") +
    ":" + (node.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40));
  const clipped = [];
  const outside = [];
  const words = [];
  const leaked = [];
  const forbidden = /\b(undefined|NaN|null|unknown|Codex|AppContainer|telemetry|planner-model|publish_artifact|request_decision|exited with code|update feed)\b|\[object |\btask-\d+\b|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  for (const node of scope.querySelectorAll("*")) {
    if (!visible(node)) continue;
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    if (rect.right > innerWidth + 1 || rect.left < -1) {
      // A node inside a scroll container may leave the window on purpose; only report the container's own overflow.
      let scrolled = false;
      for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        const overflow = getComputedStyle(parent).overflowX;
        if (/(auto|scroll|hidden|clip)/.test(overflow) && parent.scrollWidth > parent.clientWidth) { scrolled = true; break; }
      }
      if (!scrolled && !node.closest("[hidden], [aria-hidden=true], .wb-visually-hidden, svg")) outside.push(label(node));
    }
    const ownText = [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim());
    if (ownText && /(hidden|clip)/.test(style.overflowX) && style.textOverflow !== "ellipsis" && node.clientWidth > 8 && node.scrollWidth > node.clientWidth + 1 &&
      !node.closest(".wb-visually-hidden")) clipped.push(label(node) + ` (${node.scrollWidth}>${node.clientWidth})`);
  }
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const value = text.textContent.trim();
    const parent = text.parentElement;
    if (!value || !parent || !visible(parent) || parent.closest("script, style, code, pre, kbd, .wb-visually-hidden, [data-keep-language], .wb-session-open, .message-content, .shell-title-text, .shell-titlebar h1")) continue;
    if (/quick brown fox/.test(value)) continue; // the font specimen is the same in every language
    if (forbidden.test(value)) words.push(value.slice(0, 80));
    if (locale === "zh" && /\b[a-z]{3,}(?: [a-z]{2,}){2,}\b/.test(value)) leaked.push(value.slice(0, 80));
    if (locale === "en" && /[一-鿿]/.test(value) && !/北辰/.test(value) && !/^(中文|简体中文)$/.test(value)) leaked.push(value.slice(0, 80));
  }
  return { clipped: clipped.slice(0, 12), outside: [...new Set(outside)].slice(0, 12), words: [...new Set(words)].slice(0, 12), leaked: [...new Set(leaked)].slice(0, 12),
    pageScroll: document.documentElement.scrollWidth > innerWidth + 1 };
}

const wait = `const waitFor = async (test, label, timeout = 8000) => {
  const started = performance.now();
  for (;;) { const value = test(); if (value) return value; if (performance.now() - started > timeout) throw new Error("timed out: " + label);
    await new Promise((resolve) => setTimeout(resolve, 40)); }
};
const visible = (node) => Boolean(node && node.getClientRects().length);
const byText = (selector, pattern) => [...document.querySelectorAll(selector)].find((node) => visible(node) && pattern.test(node.textContent.trim()));`;

/** Clicks the first visible node matching `selector` whose text matches `pattern` (a RegExp source). */
const clickText = (selector, pattern) => `(async () => { ${wait}
  const node = await waitFor(() => byText(${JSON.stringify(selector)}, new RegExp(${JSON.stringify(pattern)})), ${JSON.stringify(selector + " " + pattern)});
  node.click(); return true; })()`;

/** Sets a React-controlled field's value. */
const typeInto = (selector, value) => `(() => { const field = document.querySelector(${JSON.stringify(selector)}); if (!field) return false;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, ${JSON.stringify(value)});
  field.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`;

/** True when the node at the centre of `selector` is the node (or inside it): a real hit test, not a class check. */
const hits = (selector) => `(() => { const target = document.querySelector(${JSON.stringify(selector)}); if (!target) return false;
  const rect = target.getBoundingClientRect(); const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return Boolean(hit) && (hit === target || target.contains(hit) || hit.closest(${JSON.stringify(selector)}) === target); })()`;

module.exports = { screenAudit, wait, clickText, typeInto, hits };
