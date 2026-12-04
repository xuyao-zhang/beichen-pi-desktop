"use strict";

// Strict parser & validator for `beichen://` deep links.
//
// Supported routes (allowlist only):
//   beichen://session/<sessionId>
//   beichen://settings
//   beichen://settings/<tab>
//   beichen://plugin/<pluginId>
//
// Everything else (unknown hosts, traversal, encoded traversal, control characters,
// shell metacharacters, userinfo, ports, extra path segments, oversized URLs) is rejected.

const MAX_DEEP_LINK_LENGTH = 512;
const SCHEME = "beichen:";
const CONTROL_OR_WHITESPACE = /[\u0000-\u0020\u007f-\u009f]/;
const FORBIDDEN_RAW_CHARS = /[\\`"'<>|;&$*?{}[\]]/;
const ENCODED_TRAVERSAL = /%(?:2e|2f|5c|00|0a|0d)/i;

const SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
const ALLOWED_SETTINGS_TABS = new Set([
  "general",
  "appearance",
  "layout",
  "models",
  "agent",
  "keyboard",
  "plugins",
  "about",
  "safety",
  "context",
  "web",
  "guide",
  "performance",
  "shortcuts",
  "routing",
  "notifications",
  "environments",
]);

/**
 * Validates and parses a raw `beichen://` deep link URL.
 * Returns a normalized `BeichenDeepLink` object on success, or `null` if invalid.
 *
 * @param {unknown} rawUrl
 * @returns {{ kind: "session", sessionId: string, raw: string }
 *   | { kind: "settings", tab?: string, raw: string }
 *   | { kind: "plugin", pluginId: string, raw: string }
 *   | null}
 */
function parseBeichenDeepLink(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  if (rawUrl.length === 0 || rawUrl.length > MAX_DEEP_LINK_LENGTH) return null;
  if (CONTROL_OR_WHITESPACE.test(rawUrl)) return null;
  if (FORBIDDEN_RAW_CHARS.test(rawUrl)) return null;
  if (ENCODED_TRAVERSAL.test(rawUrl)) return null;
  if (!/^beichen:\/\//i.test(rawUrl)) return null;
  if (rawUrl.includes("..")) return null;

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.protocol.toLowerCase() !== SCHEME) return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  if (parsed.search || parsed.hash) return null;

  const host = parsed.hostname.toLowerCase();
  const rawSegments = parsed.pathname.split("/").filter((seg) => seg.length > 0);
  if (rawSegments.length > 1) return null;

  let segment;
  if (rawSegments.length === 1) {
    try {
      segment = decodeURIComponent(rawSegments[0]);
    } catch {
      return null;
    }
    if (
      !segment ||
      segment === "." ||
      segment === ".." ||
      segment.includes("..") ||
      segment.includes("/") ||
      segment.includes("\\") ||
      CONTROL_OR_WHITESPACE.test(segment) ||
      FORBIDDEN_RAW_CHARS.test(segment)
    ) {
      return null;
    }
  }

  if (host === "session") {
    if (!segment || !SESSION_ID.test(segment)) return null;
    return { kind: "session", sessionId: segment, raw: rawUrl };
  }

  if (host === "settings") {
    if (!segment) return { kind: "settings", raw: rawUrl };
    const tab = segment.toLowerCase();
    if (!ALLOWED_SETTINGS_TABS.has(tab)) return null;
    return { kind: "settings", tab, raw: rawUrl };
  }

  if (host === "plugin") {
    if (!segment || !PLUGIN_ID.test(segment)) return null;
    return { kind: "plugin", pluginId: segment, raw: rawUrl };
  }

  return null;
}

/**
 * Extracts the first `beichen://` deep link argument from a process argv array,
 * returning the parsed link or null.
 *
 * @param {unknown} argv
 */
function findDeepLinkInArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const item of argv.slice(0, 64)) {
    if (typeof item !== "string" || !/^beichen:\/\//i.test(item)) continue;
    const parsed = parseBeichenDeepLink(item);
    if (parsed) return parsed;
  }
  return null;
}

/**
 * Registers the `beichen://` protocol client safely when Electron's `app` supports it.
 * Never throws in tests or unpackaged dev runs.
 */
function registerProtocolClient(app) {
  if (!app || typeof app.setAsDefaultProtocolClient !== "function") return false;
  try {
    if (app.isPackaged) {
      return Boolean(app.setAsDefaultProtocolClient("beichen"));
    }
    if (process.defaultApp && process.argv.length >= 2) {
      return Boolean(app.setAsDefaultProtocolClient("beichen", process.execPath, [process.argv[1]]));
    }
    return Boolean(app.setAsDefaultProtocolClient("beichen"));
  } catch {
    return false;
  }
}

module.exports = {
  MAX_DEEP_LINK_LENGTH,
  ALLOWED_SETTINGS_TABS,
  parseBeichenDeepLink,
  findDeepLinkInArgv,
  registerProtocolClient,
};
