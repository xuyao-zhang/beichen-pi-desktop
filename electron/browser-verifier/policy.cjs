"use strict";

const { ID_PATTERN, parseLoopbackUrl, previewViewport, sanitizeStep, safeDiagnosticText } = require("../browser/browser-policy.cjs");

const MAX_ACTIONS = 64;
const MAX_CAPTURES = 6;
const MAX_CONTROLS = 56;
const MAX_WAIT_MS = 3000;
const RUN_MS = 120_000;
const TARGET = /^[a-f0-9]{12}\.[1-9][0-9]?$/;
const KEYS = Object.freeze({
  Enter: [13, "Enter"], Escape: [27, "Escape"], Tab: [9, "Tab"], Space: [32, "Space"], Backspace: [8, "Backspace"],
  ArrowUp: [38, "ArrowUp"], ArrowDown: [40, "ArrowDown"], ArrowLeft: [37, "ArrowLeft"], ArrowRight: [39, "ArrowRight"],
  Home: [36, "Home"], End: [35, "End"],
});
const DEFAULT_VIEWPORT = Object.freeze({ width: 800, height: 540, mobile: false });
const PRIVATE_FIELD = /password|passwd|secret|token|api.?key|credential|one.time|cc[-_]|credit.?card|login|username|user.?name|email|e.mail|pin.code/i;
const AUTH_URL = /(?:https?|wss?):\/\/[^/\s@]+@/i;

function inputObject(value, fields) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !fields.includes(key))) {
    throw new Error("invalid_action");
  }
  return value;
}

function target(value) {
  if (typeof value !== "string" || !TARGET.test(value)) throw new Error("invalid_target");
  return value;
}

function artifactId(value) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) throw new Error("invalid_artifact");
  return value;
}

function route(value, origin) {
  if (typeof value !== "string" || value.length > 640 || /[\\\x00-\x20\x7f]/.test(value) ||
      !value.startsWith("/") || value.startsWith("//") || /%(?:00|0a|0d|5c)/i.test(value)) throw new Error("invalid_path");
  const url = parseLoopbackUrl(new URL(value, origin).href);
  if (url.origin !== origin || url.search || url.hash || /[?#]/.test(value)) throw new Error("invalid_path");
  return url.pathname;
}

function originRequest(value) {
  const url = parseLoopbackUrl(value);
  if (url.search || url.hash) throw new Error("invalid_path");
  return { origin: url.origin, path: route(url.pathname, url.origin), href: url.href };
}

function safeText(value, limit, allowEmpty = false) {
  if (typeof value !== "string" || value.length > limit || (!allowEmpty && !value.trim()) || !value.isWellFormed() ||
      AUTH_URL.test(value) || !sanitizeStep({ type: "input", selector: "#verification-input", text: value }, "")) {
    throw new Error("unsafe_input");
  }
  return value;
}

function viewport(value) {
  inputObject(value, ["type", "width", "height", "mobile"]);
  if (value.mobile !== undefined && typeof value.mobile !== "boolean") throw new Error("invalid_viewport");
  try { return { ...previewViewport(value), mobile: value.mobile === true }; }
  catch { throw new Error("invalid_viewport"); }
}

function condition(value, origin, allowScreenshot) {
  switch (value?.kind) {
    case "path":
      inputObject(value, ["kind", "path"]);
      return { kind: value.kind, path: route(value.path, origin) };
    case "visible":
      inputObject(value, ["kind", "target"]);
      return { kind: value.kind, target: target(value.target) };
    case "text":
      inputObject(value, ["kind", "target", "includes"]);
      return { kind: value.kind, target: target(value.target), includes: safeText(value.includes, 120) };
    case "page-text":
      // r3-missions: visible page text anywhere (private fields and hidden text excluded).
      inputObject(value, ["kind", "includes"]);
      return { kind: value.kind, includes: safeText(value.includes, 120) };
    case "screenshot":
      if (!allowScreenshot) break;
      inputObject(value, ["kind", "baselineId"]);
      return { kind: value.kind, baselineId: artifactId(value.baselineId) };
  }
  throw new Error("invalid_condition");
}

function verifyAction(value, origin) {
  const type = value?.type;
  switch (type) {
    case "navigate":
      inputObject(value, ["type", "path"]);
      return { type, path: route(value.path, origin) };
    case "snapshot":
    case "screenshot":
      inputObject(value, ["type"]);
      return { type };
    case "click":
      inputObject(value, ["type", "target"]);
      return { type, target: target(value.target) };
    case "fill":
      inputObject(value, ["type", "target", "text"]);
      return { type, target: target(value.target), text: safeText(value.text, 240, true) };
    case "select":
      inputObject(value, ["type", "target", "label"]);
      return { type, target: target(value.target), label: safeText(value.label, 120) };
    case "key":
      inputObject(value, ["type", "key", "target"]);
      if (typeof value.key !== "string" || !Object.hasOwn(KEYS, value.key)) throw new Error("invalid_key");
      return { type, key: value.key, ...(value.target !== undefined ? { target: target(value.target) } : {}) };
    case "viewport":
      return { type, ...viewport(value) };
    case "wait": {
      inputObject(value, ["type", "condition", "timeoutMs"]);
      const timeoutMs = value.timeoutMs ?? 1500;
      if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > MAX_WAIT_MS) throw new Error("invalid_wait");
      return { type, condition: condition(value.condition, origin, false), timeoutMs };
    }
    case "assert":
      inputObject(value, ["type", "condition"]);
      return { type, condition: condition(value.condition, origin, true) };
    default:
      throw new Error("invalid_action");
  }
}

function publicStep(action, control) {
  const { type } = action;
  if (type === "fill" || type === "select") return { type, target: control, inputRequired: true };
  if (type === "click") return { type, target: control };
  if (type === "key") return { type, key: action.key, ...(control ? { target: control } : {}) };
  if (type === "assert" || type === "wait") {
    const check = action.condition;
    return { type, condition: check.kind === "text" ? { kind: "text", target: control, inputRequired: true } :
      check.kind === "page-text" ? { kind: "page-text", inputRequired: true } :
      check.kind === "visible" ? { kind: "visible", target: control } : check,
    ...(type === "wait" ? { timeoutMs: action.timeoutMs } : {}) };
  }
  return action;
}

module.exports = { DEFAULT_VIEWPORT, MAX_ACTIONS, MAX_CAPTURES, MAX_CONTROLS, RUN_MS, KEYS, PRIVATE_FIELD,
  artifactId, inputObject, originRequest, route, verifyAction, viewport, safeDiagnosticText, publicStep };
