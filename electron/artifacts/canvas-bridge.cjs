"use strict";

const fsp = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { inspectWorkspacePath } = require("../workspace/workspace-paths.cjs");
const { identifier, integer, object, text } = require("./schema.cjs");

const ACTION_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const MCP_UI_URI = /^ui:\/\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,127})(\/[a-zA-Z0-9._~/-]{1,384})?$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_ACTION_PAYLOAD_BYTES = 16 * 1024;
const MAX_ACTION_DEPTH = 6;
const MAX_MCP_UI_BYTES = 256 * 1024;

const CANVAS_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;";
const CANVAS_BRIDGE_CHANNEL = "beichen-canvas-v1";
const NONCE_RE = /^[0-9a-f]{32}$/;
const CANVAS_ID_RE = /^[a-zA-Z0-9._:-]{1,160}$/;
const TOKEN_NAME_RE = /^--wb-[a-z0-9-]{1,48}$/;
const FORBIDDEN_CSS_RE = /[;{}<>\\/\r\n\0]|url\s*\(|expression\s*\(|@import|javascript:/i;
const SAFE_COLOR_OR_LENGTH_RE =
  /^(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?)\(\s*[0-9.,%\s/+-]+\)|color-mix\(\s*in\s+[a-z0-9-]+(?:\s*,\s*[^;{}<>\\()]+)+\)|-?\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw)?|transparent|currentColor|none|inherit|normal)$/i;
const SAFE_FONT_STACK_RE = /^[a-zA-Z0-9\s,"'-]+$/;

function sanitizeThemeTokens(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const clean = {};
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== "string" || !TOKEN_NAME_RE.test(name)) continue;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 200 || FORBIDDEN_CSS_RE.test(trimmed)) continue;
    if (name.includes("font") ? SAFE_FONT_STACK_RE.test(trimmed) : SAFE_COLOR_OR_LENGTH_RE.test(trimmed)) {
      clean[name] = trimmed;
    }
  }
  return clean;
}

function stripDangerousHeadTags(html) {
  return String(html)
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*content-security-policy\b[^>]*>/gi, "")
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh\b[^>]*>/gi, "")
    .replace(/<base\b[^>]*>/gi, "");
}

function buildCanvasDocument({ html, canvasId, nonce, themeTokens }) {
  const safeTokens = sanitizeThemeTokens(themeTokens);
  const cleaned = stripDangerousHeadTags(html);
  const declarations = Object.entries(safeTokens)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");
  const themeCss = `:root {\n${declarations}\n}\nhtml, body {\n  box-sizing: border-box;\n  color: var(--wb-text, #ededf2);\n  background: var(--wb-panel, #17171c);\n  font-family: var(--wb-font-ui, system-ui, sans-serif);\n  font-size: var(--wb-size, 13px);\n}`;
  const bridgeScript = `(function(){
  var CHANNEL = ${JSON.stringify(CANVAS_BRIDGE_CHANNEL)};
  var CANVAS_ID = ${JSON.stringify(canvasId)};
  var NONCE = ${JSON.stringify(nonce)};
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

function createCanvasProtocolRegistry({ maxEntries = 64 } = {}) {
  const cache = new Map();
  function put(key, html) {
    if (typeof html !== "string" || !html) return;
    if (cache.has(key)) cache.delete(key);
    cache.set(key, html);
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
  }
  function handleRequest(request) {
    if (!request || (request.method && request.method !== "GET")) {
      return new Response("Method Not Allowed", { status: 405, headers: { "Content-Type": "text/plain" } });
    }
    let parsed;
    try {
      parsed = new URL(request.url);
    } catch {
      return new Response("Bad Request", { status: 400, headers: { "Content-Type": "text/plain" } });
    }
    if (parsed.protocol !== "beichen-canvas:") {
      return new Response("Forbidden", { status: 403, headers: { "Content-Type": "text/plain" } });
    }
    const canvasId = parsed.searchParams.get("cid") ?? "";
    const nonce = parsed.searchParams.get("nonce") ?? "";
    if (!CANVAS_ID_RE.test(canvasId) || !NONCE_RE.test(nonce)) {
      return new Response("Invalid canvas token", { status: 400, headers: { "Content-Type": "text/plain" } });
    }
    let themeTokens = {};
    const themeParam = parsed.searchParams.get("theme");
    if (themeParam && themeParam.length <= 4096) {
      try {
        themeTokens = sanitizeThemeTokens(JSON.parse(Buffer.from(themeParam, "base64url").toString("utf8")));
      } catch {
        themeTokens = {};
      }
    }
    let html;
    let segments;
    try {
      segments = parsed.pathname.split("/").filter(Boolean).map((s) => decodeURIComponent(s));
    } catch {
      return new Response("Malformed canvas path", { status: 400, headers: { "Content-Type": "text/plain" } });
    }
    if (segments[0] === "artifact" && segments.length === 3) {
      html = cache.get(`artifact:${segments[1]}:${segments[2]}`);
    } else if (segments[0] === "mcp" && segments.length === 2) {
      const uri = parsed.searchParams.get("uri") ?? "";
      html = cache.get(`mcp:${segments[1]}:${uri}`);
    }
    if (!html) {
      return new Response("Canvas artifact not found", { status: 404, headers: { "Content-Type": "text/plain" } });
    }
    const doc = buildCanvasDocument({ html, canvasId, nonce, themeTokens });
    return new Response(doc, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": CANVAS_CSP,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  }
  return {
    cacheArtifact(artifact) {
      if (artifact?.kind === "canvas" && typeof artifact.content?.html === "string") {
        put(`artifact:${artifact.id}:${artifact.revision}`, artifact.content.html);
      }
    },
    cacheMcpUi(serverId, uri, html) {
      if (typeof serverId === "string" && typeof uri === "string" && typeof html === "string") {
        put(`mcp:${serverId}:${uri}`, html);
      }
    },
    handleRequest,
    clear() { cache.clear(); },
  };
}

function sanitizeJsonValue(value, depth = 0) {
  if (depth > MAX_ACTION_DEPTH) throw new Error("Canvas action payload is too deeply nested");
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Canvas action payload contains non-finite number");
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 200) throw new Error("Canvas action payload array is too large");
    return value.map((item) => sanitizeJsonValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = Object.create(null);
    const entries = Object.entries(value);
    if (entries.length > 100) throw new Error("Canvas action payload has too many keys");
    for (const [key, item] of entries) {
      if (FORBIDDEN_KEYS.has(key)) throw new Error("Canvas action payload contains forbidden key");
      out[key] = sanitizeJsonValue(item, depth + 1);
    }
    return { ...out };
  }
  throw new Error("Canvas action payload contains unsupported value");
}

function validateCanvasActionInput(input) {
  object(input, ["artifactId", "revision", "actionId", "payload"], "canvas action");
  const artifactId = identifier(input.artifactId, "artifact ID");
  const revision = integer(input.revision, 1, Number.MAX_SAFE_INTEGER, "revision");
  if (typeof input.actionId !== "string" || !ACTION_ID.test(input.actionId)) {
    throw new Error("Invalid canvas action ID");
  }
  let payload;
  if (input.payload !== undefined) {
    if (!input.payload || typeof input.payload !== "object" || Array.isArray(input.payload)) {
      throw new Error("Canvas action payload must be a plain object");
    }
    payload = sanitizeJsonValue(input.payload, 0);
    if (Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_ACTION_PAYLOAD_BYTES) {
      throw new Error("Canvas action payload exceeds 16 KB limit");
    }
  }
  return { artifactId, revision, actionId: input.actionId, ...(payload !== undefined ? { payload } : {}) };
}

function createCanvasActionBridge({ maxHistory = 100 } = {}) {
  const history = [];
  return {
    recordAction(authority, artifact, rawInput) {
      const action = validateCanvasActionInput(rawInput);
      if (artifact.kind !== "canvas") {
        return { ok: false, delivered: false, error: "Artifact is not an interactive canvas" };
      }
      if (artifact.revision !== action.revision) {
        return { ok: false, delivered: false, error: "Canvas revision has changed" };
      }
      const allowed = artifact.content?.allowedActions;
      if (Array.isArray(allowed) && !allowed.includes(action.actionId)) {
        return { ok: false, delivered: false, error: `Action '${action.actionId}' is not in allowedActions` };
      }
      history.push({
        id: randomUUID(),
        sessionId: authority.sessionId,
        artifactId: action.artifactId,
        revision: action.revision,
        actionId: action.actionId,
        payload: action.payload,
        at: Date.now(),
      });
      if (history.length > maxHistory) history.splice(0, history.length - maxHistory);
      return { ok: true, delivered: true };
    },
    listActions(artifactId) {
      return artifactId ? history.filter((item) => item.artifactId === artifactId) : [...history];
    },
  };
}

function builtinMcpUiResource(serverId, uri) {
  if (serverId !== "beichen-studio" && serverId !== "builtin") return null;
  if (uri === "ui://beichen-studio/inspector" || uri === "ui://beichen-studio/diagnostics") {
    const html = [
      "<!doctype html>",
      "<html><head><style>",
      "body { margin: 0; padding: 14px; font: 13px/1.5 var(--wb-font-ui, sans-serif); color: var(--wb-text, #ededf2); background: var(--wb-panel, #17171c); }",
      ".card { border: 1px solid var(--wb-border, #3e3e48); border-radius: 6px; padding: 12px; background: var(--wb-raised, #202026); }",
      ".title { font-weight: 600; margin: 0 0 6px; }",
      ".meta { color: var(--wb-meta, #9b9ba8); font-size: 12px; margin: 0 0 10px; }",
      "button { padding: 6px 10px; border: 1px solid var(--wb-accent, #c97a4b); border-radius: 5px; background: var(--wb-panel, #17171c); color: var(--wb-text, #ededf2); cursor: pointer; }",
      "</style></head><body>",
      "<div class=\"card\">",
      "<p class=\"title\">MCP UI Resource Ready</p>",
      `<p class="meta">${uri}</p>`,
      "<button id=\"ping-btn\" type=\"button\">Ping Host</button>",
      "<p id=\"status\" class=\"meta\"></p>",
      "</div>",
      "<script>",
      "document.getElementById('ping-btn').addEventListener('click', function () {",
      "  if (window.beichenCanvas) window.beichenCanvas.sendAction('mcp-ping', { uri: " + JSON.stringify(uri) + " });",
      "  document.getElementById('status').textContent = 'Sent mcp-ping';",
      "});",
      "</script></body></html>",
    ].join("\n");
    return { uri, mimeType: "text/html", text: html };
  }
  return null;
}

function mimeTypeForExtension(ext) {
  const lower = ext.toLowerCase();
  if (lower === ".html" || lower === ".htm") return "text/html";
  if (lower === ".svg") return "image/svg+xml";
  if (lower === ".json") return "application/json";
  return "text/plain";
}

async function readMcpUiResource(authority, input, options = {}) {
  object(input, ["serverId", "uri"], "MCP UI resource request");
  const serverId = identifier(input.serverId, "MCP server ID");
  const uri = text(input.uri, 512, "MCP UI URI").trim();
  const match = MCP_UI_URI.exec(uri);
  if (!match || uri.includes("..")) throw new Error("Invalid MCP ui:// resource URI");

  if (typeof options.readMcpResource === "function") {
    const provided = await options.readMcpResource(authority, { serverId, uri });
    if (!provided || typeof provided.text !== "string" || Buffer.byteLength(provided.text, "utf8") > MAX_MCP_UI_BYTES) {
      throw new Error("Invalid MCP UI resource payload");
    }
    return {
      uri: typeof provided.uri === "string" ? provided.uri : uri,
      mimeType: typeof provided.mimeType === "string" ? provided.mimeType : "text/html",
      text: provided.text,
    };
  }

  // Workspace-contained MCP UI files under .beichen/mcp-ui/<serverId>/<subpath>
  if (authority?.root && path.isAbsolute(authority.root)) {
    const subPath = (match[2] ?? "/index.html").replace(/^\/+/, "");
    const segments = subPath.split("/").filter(Boolean);
    if (segments.length && !segments.some((part) => part === "." || part === ".." || part.includes("\\"))) {
      const candidates = [path.posix.join(".beichen", "mcp-ui", serverId, ...segments)];
      if (!path.posix.extname(segments[segments.length - 1])) {
        candidates.push(path.posix.join(".beichen", "mcp-ui", serverId, ...segments) + ".html");
      }
      for (const relativeCandidate of candidates) {
        const inspected = await inspectWorkspacePath(authority.root, relativeCandidate);
        if (inspected?.info?.isFile?.() && inspected.info.size <= MAX_MCP_UI_BYTES) {
          const content = await fsp.readFile(inspected.absolute, "utf8");
          return {
            uri,
            mimeType: mimeTypeForExtension(path.extname(inspected.absolute)),
            text: content,
          };
        }
      }
    }
  }

  const builtin = builtinMcpUiResource(serverId, uri);
  if (builtin) return builtin;

  throw new Error(`MCP UI resource unavailable: ${uri}`);
}

function buildVerificationCapturePublication(input) {
  object(input, ["title", "pngDataUrl", "domSummary", "url", "checks"], "verification capture");
  const title = text(input.title, 512, "verification title");
  const domSummary = text(input.domSummary, 24_576, "verification DOM summary");
  const rawChecks = Array.isArray(input.checks) ? input.checks : [];
  const normalizedAssertions = rawChecks.map((check) => {
    object(check, ["name", "passed", "detail"], "verification check");
    if (typeof check.passed !== "boolean") throw new Error("Invalid artifact verification check status");
    return {
      name: text(check.name, 512, "verification check name"),
      passed: check.passed,
      ...(check.detail !== undefined && check.detail !== "" ? { detail: text(check.detail, 4_096, "verification check detail") } : {}),
    };
  });
  const checks = normalizedAssertions.length
    ? normalizedAssertions.map((entry, index) => ({
        id: `check-${index + 1}`,
        label: entry.name,
        state: entry.passed ? "passed" : "failed",
        ...(entry.detail ? { evidence: entry.detail } : {}),
      }))
    : [{
        id: "dom-capture",
        label: title,
        state: "passed",
        evidence: domSummary.slice(0, 2_048),
      }];
  const allPassed = checks.every((check) => check.state === "passed");
  const now = Date.now();
  return {
    kind: "verification",
    title,
    content: {
      overview: domSummary,
      checks,
      recordingIds: [],
      ...(input.url ? { url: input.url } : {}),
      domSummary,
      steps: [{
        id: "step-1",
        title,
        timestamp: now,
        status: allPassed ? "passed" : "failed",
        ...(input.url ? { url: input.url } : {}),
        domSummary,
        ...(input.pngDataUrl ? { screenshotDataUrl: input.pngDataUrl } : {}),
        ...(normalizedAssertions.length ? { assertions: normalizedAssertions } : {}),
      }],
    },
  };
}

module.exports = {
  ACTION_ID,
  CANVAS_CSP,
  MCP_UI_URI,
  sanitizeThemeTokens,
  stripDangerousHeadTags,
  buildCanvasDocument,
  createCanvasProtocolRegistry,
  validateCanvasActionInput,
  createCanvasActionBridge,
  readMcpUiResource,
  buildVerificationCapturePublication,
};
