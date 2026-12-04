/**
 * Security primitives for Tier-2 Sandboxed Interactive Canvas.
 *
 * Hard invariants:
 * 1. `<iframe sandbox="allow-scripts">` ONLY — NEVER `allow-same-origin`,
 *    `allow-top-navigation`, `allow-popups`, or `allow-forms`.
 * 2. Strict `default-src 'none'` CSP meta injected first into `srcdoc`, stripping
 *    any embedded `<meta http-equiv="Content-Security-Policy">` or `<base>`.
 * 3. Only regex-validated `--wb-*` CSS custom property names & values are injected.
 * 4. Strict `postMessage` validation: exact `event.source`, opaque `"null"` origin,
 *    bound `canvasId` + random `nonce`, whitelisted action types, 16 KB cap,
 *    and prototype-pollution key rejection.
 */

export const SANDBOX_ATTR = "allow-scripts" as const;

export const CANVAS_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;" as const;

export const CANVAS_BRIDGE_CHANNEL = "beichen-canvas-v1" as const;
export const MAX_BRIDGE_PAYLOAD_BYTES = 16 * 1024;
export const MAX_BRIDGE_DEPTH = 6;

const TOKEN_NAME_RE = /^--wb-[a-z0-9-]{1,48}$/;
const ACTION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const FORBIDDEN_CSS_RE = /[;{}<>\\/\r\n\0]|url\s*\(|expression\s*\(|@import|javascript:/i;
const SAFE_COLOR_OR_LENGTH_RE =
  /^(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?)\(\s*[0-9.,%\s/+-]+\)|color-mix\(\s*in\s+[a-z0-9-]+(?:\s*,\s*[^;{}<>\\()]+)+\)|-?\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw)?|transparent|currentColor|none|inherit|normal)$/i;
const SAFE_FONT_STACK_RE = /^[a-zA-Z0-9\s,"'-]+$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const THEME_TOKEN_NAMES = [
  "--wb-bg",
  "--wb-canvas",
  "--wb-panel",
  "--wb-raised",
  "--wb-surface",
  "--wb-border",
  "--wb-text",
  "--wb-meta",
  "--wb-accent",
  "--wb-accent-fg",
  "--wb-good",
  "--wb-wait",
  "--wb-fail",
  "--wb-font-ui",
  "--wb-font-mono",
  "--wb-size",
  "--wb-radius",
] as const;

export function isValidCssTokenName(name: string): boolean {
  return TOKEN_NAME_RE.test(name);
}

export function isValidCssTokenValue(name: string, value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || FORBIDDEN_CSS_RE.test(trimmed)) return false;
  if (name.includes("font")) {
    return SAFE_FONT_STACK_RE.test(trimmed);
  }
  return SAFE_COLOR_OR_LENGTH_RE.test(trimmed);
}

export function sanitizeThemeTokens(raw: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== "string") continue;
    if (!isValidCssTokenName(name)) continue;
    if (!isValidCssTokenValue(name, value)) continue;
    clean[name] = value.trim();
  }
  return clean;
}

export function readActiveThemeTokens(root?: Element | null): Record<string, string> {
  if (typeof window === "undefined" || typeof getComputedStyle !== "function") return {};
  const target = root ?? document.querySelector(".workbench-shell") ?? document.documentElement;
  if (!target) return {};
  const style = getComputedStyle(target);
  const raw: Record<string, string> = {};
  for (const name of THEME_TOKEN_NAMES) {
    const val = style.getPropertyValue(name).trim();
    if (val) raw[name] = val;
  }
  return sanitizeThemeTokens(raw);
}

export function stripDangerousHeadTags(html: string): string {
  return html
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*content-security-policy\b[^>]*>/gi, "")
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh\b[^>]*>/gi, "")
    .replace(/<base\b[^>]*>/gi, "");
}

export function createCanvasNonce(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function serializeThemeCss(tokens: Record<string, string>): string {
  const declarations = Object.entries(tokens)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");
  return `:root {\n${declarations}\n}\nhtml, body {\n  box-sizing: border-box;\n  color: var(--wb-text, #ededf2);\n  background: var(--wb-panel, #17171c);\n  font-family: var(--wb-font-ui, system-ui, sans-serif);\n  font-size: var(--wb-size, 13px);\n}`;
}

function buildBridgeBootstrapScript(canvasId: string, nonce: string): string {
  const idLit = JSON.stringify(canvasId);
  const nonceLit = JSON.stringify(nonce);
  const chanLit = JSON.stringify(CANVAS_BRIDGE_CHANNEL);
  return `(function(){
  var CHANNEL = ${chanLit};
  var CANVAS_ID = ${idLit};
  var NONCE = ${nonceLit};
  var listeners = [];
  function post(type, extra) {
    var msg = Object.assign({ channel: CHANNEL, canvasId: CANVAS_ID, nonce: NONCE, type: type }, extra || {});
    try { window.parent.postMessage(msg, "*"); } catch (_) {}
  }
  window.addEventListener("message", function (event) {
    var data = event && event.data;
    if (!data || typeof data !== "object" || data.channel !== CHANNEL || data.canvasId !== CANVAS_ID || data.nonce !== NONCE) return;
    if (data.type === "theme-update" && data.tokens && typeof data.tokens === "object") {
      var root = document.documentElement;
      Object.keys(data.tokens).forEach(function (k) {
        if (/^--wb-[a-z0-9-]{1,48}$/.test(k) && typeof data.tokens[k] === "string") {
          root.style.setProperty(k, data.tokens[k]);
        }
      });
      return;
    }
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](data); } catch (_) {}
    }
  });
  Object.defineProperty(window, "beichenCanvas", {
    configurable: false,
    writable: false,
    value: Object.freeze({
      sendAction: function (actionId, payload) {
        post("action", { actionId: String(actionId || ""), payload: payload && typeof payload === "object" ? payload : {} });
      },
      resize: function (height) {
        post("resize", { height: Number(height) });
      },
      onHostMessage: function (cb) {
        if (typeof cb !== "function") return function () {};
        listeners.push(cb);
        return function () {
          var idx = listeners.indexOf(cb);
          if (idx >= 0) listeners.splice(idx, 1);
        };
      }
    })
  });
  window.addEventListener("DOMContentLoaded", function () { post("ready", {}); });
})();`;
}

export function buildSandboxedSrcdoc({
  html,
  canvasId,
  nonce,
  themeTokens,
}: {
  html: string;
  canvasId: string;
  nonce: string;
  themeTokens: Record<string, string>;
}): string {
  const safeTokens = sanitizeThemeTokens(themeTokens);
  const cleaned = stripDangerousHeadTags(html);
  const themeCss = serializeThemeCss(safeTokens);
  const bridgeScript = buildBridgeBootstrapScript(canvasId, nonce);
  const headInjection = [
    `<meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${CANVAS_CSP}">`,
    `<style data-beichen-theme="true">${themeCss}</style>`,
    `<script data-beichen-bridge="true">${bridgeScript}</script>`,
  ].join("\n");

  const headMatch = /<head\b[^>]*>/i.exec(cleaned);
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${cleaned.slice(0, insertAt)}\n${headInjection}\n${cleaned.slice(insertAt)}`;
  }
  const htmlMatch = /<html\b[^>]*>/i.exec(cleaned);
  if (htmlMatch) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return `${cleaned.slice(0, insertAt)}\n<head>\n${headInjection}\n</head>\n${cleaned.slice(insertAt)}`;
  }
  return `<!doctype html>\n<html>\n<head>\n${headInjection}\n</head>\n<body>\n${cleaned}\n</body>\n</html>`;
}

export type ValidatedCanvasMessage =
  | { kind: "ready" }
  | { kind: "resize"; height: number }
  | { kind: "action"; actionId: string; payload?: Record<string, unknown> };

function sanitizePayloadValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_BRIDGE_DEPTH) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    if (value.length > 200) return undefined;
    const arr: unknown[] = [];
    for (const item of value) {
      const next = sanitizePayloadValue(item, depth + 1);
      if (next === undefined) return undefined;
      arr.push(next);
    }
    return arr;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 100) return undefined;
    const obj: Record<string, unknown> = {};
    for (const [key, item] of entries) {
      if (FORBIDDEN_KEYS.has(key)) return undefined;
      const next = sanitizePayloadValue(item, depth + 1);
      if (next === undefined) return undefined;
      obj[key] = next;
    }
    return obj;
  }
  return undefined;
}

export function validateIncomingCanvasMessage(
  event: { source: unknown; origin: string; data: unknown },
  expected: {
    source: unknown;
    canvasId: string;
    nonce: string;
    allowedActions?: string[];
  },
): ValidatedCanvasMessage | null {
  if (!expected.source || event.source !== expected.source) return null;
  // Opaque sandboxed iframes (without allow-same-origin) ALWAYS have origin === "null".
  if (event.origin !== "null") return null;
  const raw = event.data;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const msg = raw as Record<string, unknown>;
  if (msg.channel !== CANVAS_BRIDGE_CHANNEL) return null;
  if (msg.canvasId !== expected.canvasId || msg.nonce !== expected.nonce) return null;

  let serialized = "";
  try {
    serialized = JSON.stringify(msg);
  } catch {
    return null;
  }
  if (new TextEncoder().encode(serialized).length > MAX_BRIDGE_PAYLOAD_BYTES) return null;

  if (msg.type === "ready") return { kind: "ready" };
  if (msg.type === "resize") {
    if (typeof msg.height !== "number" || !Number.isFinite(msg.height)) return null;
    return { kind: "resize", height: Math.round(Math.min(900, Math.max(200, msg.height))) };
  }
  if (msg.type === "action") {
    if (typeof msg.actionId !== "string" || !ACTION_ID_RE.test(msg.actionId)) return null;
    if (Array.isArray(expected.allowedActions) && !expected.allowedActions.includes(msg.actionId)) return null;
    let payload: Record<string, unknown> | undefined;
    if (msg.payload !== undefined) {
      if (!msg.payload || typeof msg.payload !== "object" || Array.isArray(msg.payload)) return null;
      const clean = sanitizePayloadValue(msg.payload, 0);
      if (!clean || typeof clean !== "object" || Array.isArray(clean)) return null;
      payload = clean as Record<string, unknown>;
    }
    return { kind: "action", actionId: msg.actionId, ...(payload !== undefined ? { payload } : {}) };
  }
  return null;
}
