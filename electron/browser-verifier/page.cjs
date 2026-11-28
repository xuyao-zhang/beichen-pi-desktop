"use strict";

const { MAX_CONTROLS, PRIVATE_FIELD, safeDiagnosticText } = require("./policy.cjs");
const WORLD = 419;

// This fixed function runs in a private isolated world. Command data is never script.
function browserPageOperation(input, privatePattern, maximumControls) {
  const { action, origin, snapshot, index, text } = input;
  if (window.top !== window.self || location.origin !== origin) return { issue: "page_unavailable" };
  const privateField = new RegExp(privatePattern, "i");
  const privateSelector = "[data-beichen-private], input[type=password], input[type=file], input[type=email], [contenteditable]";
  const controls = "button, a[href], input, textarea, select, h1, h2, h3, h4, h5, h6, p, output, " +
    "[role=button], [role=checkbox], [role=status], [role=alert], [data-testid], [aria-live]";
  const normalized = (value) => String(value ?? "").replace(/\s+/gu, " ").trim();
  const short = (value) => normalized(String(value ?? "").slice(0, 400)).slice(0, 120);
  const sensitiveText = (value) => /(?:\b(?:bearer|basic)\s+[^\s,;]+|\b(?:password|secret|api[_-]?key|token|authorization|cookie)\s*[:=]\s*[^\s,;]+|\b(?:sk|ghp|xox[baprs])[-_][a-z\d_-]{8,}\b|\beyJ[a-z\d_-]{10,}\.[a-z\d_.-]{10,})/i.test(value);

  const textOf = (element, limit = 240, nodes = 110) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let value = "";
    for (let visited = 0; visited < nodes && value.length < limit; visited++) {
      const node = walker.nextNode();
      if (!node) break;
      const parent = node.parentElement;
      if (!parent || parent.closest("script, style, noscript, template, select, option, [hidden], [aria-hidden=true], " + privateSelector) ||
        (typeof parent.checkVisibility === "function" && !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) continue;
      value += node.data.slice(0, limit - value.length);
    }
    return normalized(value);
  };
  const shown = (element) => {
    if (!(element instanceof HTMLElement) || !element.isConnected) return false;
    if (typeof element.checkVisibility === "function" && !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return style.visibility === "visible" && style.opacity !== "0" && box.width > 0 && box.height > 0;
  };
  const privateElement = (element) => {
    if (!(element instanceof HTMLElement) || element.closest(privateSelector)) return true;
    const attributes = ["name", "id", "type", "autocomplete", "placeholder", "aria-label"]
      .map((key) => (element.getAttribute(key) ?? "").slice(0, 120)).join(" ");
    if (privateField.test(attributes) || sensitiveText(attributes)) return true;
    const form = element.closest("form");
    return Boolean(form?.querySelector("input[type=password], input[autocomplete=current-password], input[autocomplete=new-password]"));
  };
  const labelOf = (element) => {
    const named = short(element.getAttribute("aria-label"));
    const associated = element.labels?.[0] ? short(textOf(element.labels[0])) : "";
    return named || associated || short(textOf(element)) || short(element.getAttribute("placeholder")) ||
      short(element.getAttribute("name")) || short(element.getAttribute("id"));
  };
  const roleOf = (element) => {
    if (element instanceof HTMLAnchorElement) {
      try {
        const link = new URL(element.href);
        return link.origin === origin && !link.username && !link.password && !element.hasAttribute("download") &&
          (!element.target || element.target === "_self") ? "link" : null;
      } catch { return null; }
    }
    if (element instanceof HTMLSelectElement) return element.multiple ? null : "select";
    if (element instanceof HTMLTextAreaElement) return "input";
    if (element instanceof HTMLInputElement) {
      if (["text", "search", "url"].includes(element.type)) return "input";
      return ["checkbox", "radio", "button", "submit", "reset"].includes(element.type) ? "button" : null;
    }
    if (element instanceof HTMLButtonElement || ["button", "checkbox"].includes(element.getAttribute("role"))) return "button";
    if (/^H[1-6]$/.test(element.tagName)) return "heading";
    if (element instanceof HTMLOutputElement || ["status", "alert"].includes(element.getAttribute("role")) ||
      element.hasAttribute("aria-live")) return "status";
    return "text";
  };
  const enabled = (element) => !element.matches(":disabled") && !element.closest("[aria-disabled=true], [inert]");
  const withinViewport = (element) => {
    const box = element.getBoundingClientRect();
    return box.left < innerWidth && box.right > 0 && box.top < innerHeight && box.bottom > 0;
  };
  const optionLabel = (option) => short(option.label);
  const optionsOf = (element) => Array.prototype.slice.call(element.options, 0, 30);

  if (action === "snapshot") {
    const targets = new Map();
    const descriptions = [];
    let visited = 0;
    let truncated = false;
    const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++visited > 8000 || targets.size >= maximumControls) { truncated = true; break; }
      if (!node.matches(controls) || privateElement(node) || !shown(node) || node.closest("[aria-hidden=true]")) continue;
      const role = roleOf(node);
      const label = labelOf(node);
      if (!role || !label || sensitiveText(label)) continue;
      const id = targets.size + 1;
      const options = role === "select" ? optionsOf(node)
        .filter((option) => !option.disabled && !option.closest("optgroup[disabled]")).map(optionLabel)
        .filter((value) => value && !sensitiveText(value) && !privateField.test(value)) : undefined;
      targets.set(id, { element: node, role, label });
      descriptions.push({ index: id, role, label, ...(options ? { options } : {}) });
    }
    globalThis.beichenVerifierTargets = { snapshot, targets };
    return { path: location.pathname, truncated, descriptions, width: innerWidth, height: innerHeight };
  }

  if (action === "capture-ready") {
    let inspected = 0;
    const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++inspected > 12_000) return { issue: "capture_limit" };
      if (!node.matches("input, textarea, iframe, frame, [data-beichen-private], [contenteditable]")) continue;
      if (shown(node) && withinViewport(node) && (node.matches("iframe, frame") || privateElement(node))) {
        return { issue: "private_page" };
      }
    }
    if (sensitiveText(textOf(document.body ?? document.documentElement, 5000))) return { issue: "private_page" };
    return { ready: true };
  }

  if (action === "active") {
    const active = document.activeElement;
    return active === document.body || active === document.documentElement ||
      (active instanceof HTMLElement && enabled(active) && !privateElement(active) && !active.matches("iframe, frame"))
      ? { ready: true } : { issue: "target_unavailable" };
  }
  if (action === "metrics") return { width: innerWidth, height: innerHeight };
  if (action === "page-text") {
    const current = textOf(document.body ?? document.documentElement, 20000, 4000);
    return { matched: !sensitiveText(current) && current.includes(text) };
  }

  const table = globalThis.beichenVerifierTargets;
  const stored = table?.snapshot === snapshot ? table.targets.get(index) : undefined;
  const element = stored?.element;
  if (!element || privateElement(element) || !shown(element) || roleOf(element) !== stored.role) {
    return { issue: "target_unavailable" };
  }
  if (action === "visible") return { matched: true };
  if (action === "text") {
    const current = textOf(element, 2500);
    return { matched: !sensitiveText(current) && current.includes(text) };
  }
  if (!enabled(element)) return { issue: "target_unavailable" };
  if (action === "click") {
    if (!["button", "link", "input", "select"].includes(stored.role) || labelOf(element) !== stored.label) {
      return { issue: "target_unavailable" };
    }
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const box = element.getBoundingClientRect();
    const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2;
    const y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || hit.closest(privateSelector) || (hit !== element && !element.contains(hit))) return { issue: "target_unavailable" };
    return { x, y };
  }
  if (action === "focus") {
    element.focus({ preventScroll: true });
    return document.activeElement === element && !privateElement(element) ? { ready: true } : { issue: "target_unavailable" };
  }
  if (action === "fill") {
    if (stored.role !== "input" || element.readOnly || (element.maxLength >= 0 && text.length > element.maxLength)) {
      return { issue: "target_unavailable" };
    }
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    element.focus({ preventScroll: true });
    if (document.activeElement !== element || privateElement(element)) return { issue: "target_unavailable" };
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const write = Object.getOwnPropertyDescriptor(prototype, "value").set;
    const previous = element.value;
    write.call(element, text);
    if (element.value !== text) { write.call(element, previous); return { issue: "input_rejected" }; }
    element.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return element.value === text ? { ready: true } : { issue: "input_rejected" };
  }
  if (action === "select") {
    if (stored.role !== "select" || stored.label !== labelOf(element)) return { issue: "target_unavailable" };
    const matching = optionsOf(element).filter((option) =>
      !option.disabled && !option.closest("optgroup[disabled]") && optionLabel(option) === text && !privateField.test(text));
    if (matching.length !== 1) return { issue: "option_unavailable" };
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex").set.call(element, matching[0].index);
    element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return element.selectedIndex === matching[0].index ? { ready: true } : { issue: "input_rejected" };
  }
  return { issue: "invalid_action" };
}

async function evaluate(run, request) {
  const code = "(" + browserPageOperation.toString() + ")(" + JSON.stringify({ origin: run.origin, ...request }) +
    "," + JSON.stringify(PRIVATE_FIELD.source) + "," + MAX_CONTROLS + ")";
  if (run.closed || run.webContents.isDestroyed()) throw new Error("page_unavailable");
  const result = await run.evaluateFixed(code, WORLD);
  if (!result || typeof result !== "object") throw new Error("page_unavailable");
  return result;
}

function publicControls(value, snapshot) {
  if (!Array.isArray(value)) throw new Error("page_unavailable");
  const controls = [];
  let bytes = 0;
  for (const item of value.slice(0, MAX_CONTROLS)) {
    if (!Number.isInteger(item?.index) || item.index < 1 || item.index > MAX_CONTROLS ||
      !["button", "link", "input", "select", "heading", "status", "text"].includes(item.role)) continue;
    const control = { target: snapshot + "." + item.index, role: item.role, label: safeDiagnosticText(item.label, 120),
      ...(Array.isArray(item.options) ? { options: item.options.slice(0, 30).map((option) => safeDiagnosticText(option, 120)) } : {}) };
    bytes += Buffer.byteLength(JSON.stringify(control)) + 1;
    if (bytes > 14 * 1024) return { controls, truncated: true };
    controls.push(control);
  }
  return { controls, truncated: value.length > MAX_CONTROLS };
}

module.exports = { evaluate, publicControls };
