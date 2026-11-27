"use strict";

const WORLD = "beichen-browser-action-observer";
const BINDING = "beichenRecordAction";

function installRecorder(origin, binding) {
  if (window.top !== window.self || globalThis.location.origin !== origin || globalThis.beichenRecorderInstalled) return;
  globalThis.beichenRecorderInstalled = true;
  const send = (action) => {
    if (typeof globalThis[binding] === "function") globalThis[binding](JSON.stringify(action));
  };
  const restricted = (node) => node.closest("[data-beichen-private], input[type=password], input[type=file], [contenteditable]") ||
    /password|passwd|secret|token|api.?key|login|user.?name|credential|one.time|cc-|email/i.test([
      node.getAttribute("name"), node.id, node.getAttribute("autocomplete"), node.getAttribute("type"),
    ].filter(Boolean).join(" "));
  const selectorFor = (node) => {
    if (!(node instanceof Element)) return null;
    const id = node.id;
    if (id && id.length <= 80 && /^[\p{L}\d_.-]+$/u.test(id) && document.querySelectorAll("#" + CSS.escape(id)).length === 1) {
      return "#" + CSS.escape(id);
    }
    const parts = [];
    let current = node;
    for (let count = 0; current && count < 8; count += 1) {
      const tag = current.tagName.toLowerCase();
      if (!/^[a-z][a-z\d-]*$/.test(tag)) return null;
      if (current === document.documentElement) return "html > " + parts.join(" > ");
      let position = 1;
      let sibling = current.previousElementSibling;
      while (sibling) {
        if (sibling.tagName === current.tagName) position += 1;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(tag + ":nth-of-type(" + position + ")");
      const child = current;
      current = child.parentElement;
    }
    return null;
  };
  document.addEventListener("click", (event) => {
    if (!event.isTrusted || !(event.target instanceof Element) || restricted(event.target)) return;
    const control = event.target.closest("button, a, input, textarea, select, [role=button]") || event.target;
    if (restricted(control)) return;
    const selector = selectorFor(control);
    if (selector) send({ type: "click", selector });
  }, true);
  document.addEventListener("input", (event) => {
    if (!event.isTrusted || (!(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement))
      || restricted(event.target) || (event.target instanceof HTMLInputElement && !["text", "search", "url", "tel"].includes(event.target.type))) return;
    const selector = selectorFor(event.target);
    if (selector && event.target.value.length <= 240) send({ type: "input", selector, text: event.target.value });
  }, true);
  let scrollTimer;
  globalThis.addEventListener("scroll", (event) => {
    if (!event.isTrusted || event.target !== document) return;
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => send({ type: "scroll", x: Math.round(scrollX), y: Math.round(scrollY) }), 140);
  }, { passive: true });
}

function findActionTarget(selector, type) {
  let element;
  try {
    element = document.querySelector(selector);
  } catch {
    return null;
  }
  if (!(element instanceof HTMLElement) || element.closest("[data-beichen-private], input[type=password], input[type=file], [contenteditable]") ||
    /password|passwd|secret|token|api.?key|login|user.?name|credential|one.time|cc-|email/i.test([
      element.getAttribute("name"), element.id, element.getAttribute("autocomplete"), element.getAttribute("type"),
    ].filter(Boolean).join(" "))) return null;
  if (type === "input") {
    if (element instanceof HTMLInputElement && !["text", "search", "url", "tel"].includes(element.type)) return null;
    if (!(element instanceof HTMLInputElement) && !(element instanceof HTMLTextAreaElement)) return null;
    if (element.disabled || element.readOnly) return null;
  }
  element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const box = element.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  if (box.width <= 0 || box.height <= 0 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
  const top = document.elementFromPoint(x, y);
  if (top !== element && !element.contains(top)) return null;
  if (type === "input") {
    element.focus();
    element.select();
    if (document.activeElement !== element) return null;
  }
  return { x, y };
}

function recorderScript(origin) {
  return "(" + installRecorder.toString() + ")(" + JSON.stringify(origin) + "," + JSON.stringify(BINDING) + ")";
}

module.exports = { WORLD, BINDING, recorderScript, findActionTarget };
