"use strict";

const MAX_STEPS = 120;
const MAX_DIAGNOSTICS = 120;
const MAX_URL_LENGTH = 2048;
const MAX_INPUT_LENGTH = 240;
const MAX_SELECTOR_LENGTH = 320;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);
const ID_PATTERN = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const URL_IN_TEXT = /(?:https?|wss?):\/\/[^\s<>"']+/gi;
const SECRET_IN_TEXT = /(?:\b(?:bearer|basic)\s+[^\s,;]+|\b(?:password|passwd|secret|api[_ -]?key|(?:(?:access|refresh)[_ -]?)?token|authorization|cookie)\s*[:=]\s*[^\s,;]+|\b(?:sk|ghp|xox[baprs])[-_][a-z\d_-]{8,}\b|\beyJ[a-z\d_-]{10,}\.[a-z\d_.-]{10,})/gi;

function parseLoopbackUrl(value) {
  if (typeof value !== "string" || value.length > MAX_URL_LENGTH || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("Enter an explicit HTTP or HTTPS loopback address.");
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Enter an explicit HTTP or HTTPS loopback address.");
  }
  if (!["http:", "https:"].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname) || url.username || url.password) {
    throw new Error("Browser preview accepts only credential-free HTTP or HTTPS loopback addresses.");
  }
  return url;
}

function isApprovedNavigation(value, origin) {
  try {
    return parseLoopbackUrl(value).origin === origin;
  } catch {
    return false;
  }
}

function isApprovedRequest(value, origin) {
  if (isApprovedNavigation(value, origin)) return true;
  try {
    const url = new URL(value);
    if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password) return false;
    url.protocol = url.protocol === "ws:" ? "http:" : "https:";
    return isApprovedNavigation(url.href, origin);
  } catch {
    return false;
  }
}

function diagnosticUrl(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return url.protocol;
    return (url.origin + url.pathname).slice(0, 450);
  } catch {
    return "";
  }
}

function safeDiagnosticText(value, limit = 420) {
  return String(value ?? "").slice(0, 4096)
    .replace(URL_IN_TEXT, (url) => diagnosticUrl(url))
    .replace(SECRET_IN_TEXT, "[redacted]")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .slice(0, limit);
}

// r3-missions: which observations count as page errors. The browser's own
// favicon probe is noise; a request Beichen blocked outside the approved origin
// is a sandbox effect, recorded but not a page failure; a failed resource load
// is counted once, from the request itself, not again from its console echo.
function isFaviconProbe(value) {
  try { return new URL(value).pathname.toLowerCase() === "/favicon.ico"; }
  catch { return false; }
}

function countedConsoleError(message, sourceId, origin) {
  const text = String(message ?? "");
  if (/ERR_BLOCKED_BY_CLIENT/i.test(text) || /^Failed to load resource:/i.test(text) || isFaviconProbe(sourceId)) return false;
  const urls = text.match(URL_IN_TEXT) ?? [];
  return !urls.some((url) => !isApprovedRequest(url.replace(/['"),.;]+$/, ""), origin) || isFaviconProbe(url));
}

function countedNetworkFailure(url, status) {
  return !(isFaviconProbe(url) && (status === 404 || status === undefined));
}

function safeInputValue(value) {
  if (typeof value !== "string" || value.length > MAX_INPUT_LENGTH || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return null;
  if (value.replace(SECRET_IN_TEXT, "") !== value || /^(?:\d[ -]?){13,19}$/.test(value.trim())) return null;
  return value;
}

function previewViewport(value) {
  if (!value || !Number.isInteger(value.width) || !Number.isInteger(value.height)
    || value.width < 240 || value.width > 1440 || value.height < 180 || value.height > 1000) {
    throw new Error("Choose a preview viewport within 240–1440 by 180–1000 pixels.");
  }
  return { width: value.width, height: value.height };
}

function sanitizeStep(raw, origin) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.type === "navigate" && typeof raw.path === "string" && raw.path.startsWith("/") && !raw.path.startsWith("//")) {
    try {
      const url = parseLoopbackUrl(new URL(raw.path, origin).href);
      if (url.origin === origin && !url.search && !url.hash) return { type: "navigate", path: url.pathname };
    } catch {
      return null;
    }
  }
  if (raw.type === "viewport") {
    try {
      return { type: "viewport", ...previewViewport(raw) };
    } catch {
      return null;
    }
  }
  if (raw.type === "screenshot" && typeof raw.artifactId === "string" && ID_PATTERN.test(raw.artifactId)) {
    return { type: "screenshot", artifactId: raw.artifactId };
  }
  if ((raw.type === "click" || raw.type === "input") && typeof raw.selector === "string" && raw.selector.length
    && raw.selector.length <= MAX_SELECTOR_LENGTH && !/[\u0000-\u001f\u007f]/.test(raw.selector)) {
    if (raw.type === "click") return { type: "click", selector: raw.selector };
    const text = safeInputValue(raw.text);
    if (text !== null) return { type: "input", selector: raw.selector, text };
  }
  if (raw.type === "scroll" && [raw.x, raw.y].every((value) => Number.isInteger(value) && value >= 0 && value <= 200000)) {
    return { type: "scroll", x: raw.x, y: raw.y };
  }
  return null;
}

module.exports = {
  ID_PATTERN, MAX_STEPS, MAX_DIAGNOSTICS, parseLoopbackUrl, isApprovedNavigation, isApprovedRequest,
  diagnosticUrl, safeDiagnosticText, previewViewport, sanitizeStep, isFaviconProbe, countedConsoleError, countedNetworkFailure,
};
