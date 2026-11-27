"use strict";

const { isIP, BlockList } = require("node:net");
const MAX_URL = 1600;
const MAX_ORIGINS = 20;
const FETCH_BODY = 480 * 1024;
const SEARCH_BODY = 320 * 1024;
const MAX_TEXT_BYTES = 17 * 1024;
const SEARCH_MAX = 8;
const LOOPBACK = new Set(["127.0.0.1", "::1"]);
const REDIRECTABLE = new Set([301, 302, 303, 307, 308]);
const FORBIDDEN_HOST = /(?:^|\.)(?:local|localhost|internal|localdomain|test|invalid|onion)$/i;
const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const PATH_ENCODING = /%(?:00|09|0a|0d|2f|3b|5c|25)/i;
const PRIVATE_PARAMETER = /^(?:[._-]*)(?:access(?:[._-]?token|[._-]?key)?|api[._-]?key|authorization|auth(?:[._-]?token)?|cookie|credential|key|pass(?:word|phrase)?|refresh[._-]?token|secret|session(?:id|[._-]?id)?|sig(?:nature)?|token|x-amz-.*)$/i;
const TRACKER = /^(?:utm_.*|gclid|fbclid|msclkid|igshid|mc_cid|mc_eid)$/i;
const SECRET_TEXT = /(?:\b(?:bearer|basic)\s+[^\s,;]+|\b(?:password|passwd|passphrase|secret|api[_ -]?key|(?:(?:access|refresh)[_ -]?)?token|authorization|cookie)\s*[:=]\s*[^\s,;]+|\b(?:sk|ghp|xox[baprs])[-_][a-z\d_-]{8,}\b|\beyJ[a-z\d_-]{10,}\.[a-z\d_.-]{10,})/gi;

class WebIssue extends Error {
  constructor(issue, status) {
    super(issue);
    this.issue = issue;
    if (Number.isInteger(status) && status >= 100 && status <= 599) this.status = status;
  }
}

function fail(issue, status) { throw new WebIssue(issue, status); }

function object(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) fail("invalid_input");
}

const denied4 = new BlockList();
for (const [address, width] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
]) denied4.addSubnet(address, width, "ipv4");
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");
const denied6 = new BlockList();
for (const [address, width] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) denied6.addSubnet(address, width, "ipv6");

function hostname(url) { return url.hostname.replace(/^\[|\]$/g, ""); }

function isPublicAddress(address) {
  if (typeof address !== "string" || address.includes("%")) return false;
  const family = isIP(address);
  if (family === 4) return !denied4.check(address, "ipv4");
  return family === 6 && global6.check(address, "ipv6") && !denied6.check(address, "ipv6");
}

function decodedPath(value) {
  if (!value.startsWith("/") || value.startsWith("//") || PATH_ENCODING.test(value)) fail("path_denied");
  let decoded;
  try { decoded = decodeURIComponent(value); } catch { fail("path_denied"); }
  if (/[\x00-\x1f\x7f\\;]/.test(decoded) || decoded.includes("//") || decoded.split("/").some((part) => part === "." || part === "..")) {
    fail("path_denied");
  }
  return decoded;
}

function privateQuery(url) {
  return [...url.searchParams].some(([name, value]) => PRIVATE_PARAMETER.test(name) || value.replace(SECRET_TEXT, "") !== value);
}

function rawUrl(value) {
  if (typeof value !== "string" || value.length > MAX_URL || /[\x00-\x20\x7f\\]/.test(value)) fail("invalid_input");
  const parts = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(value);
  if (!parts) fail("invalid_input");
  decodedPath(parts[2] || "/");
  let url;
  try { url = new URL(value); } catch { fail("invalid_input"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.length > MAX_URL) fail("invalid_input");
  const host = hostname(url);
  const literal = isIP(host);
  // Reject ambiguous short/hexadecimal IPv4 spellings and unsafe literal addresses.
  if (literal === 4 && parts[1].split(":")[0] !== host) fail("address_denied");
  if (literal && !LOOPBACK.has(host) && !isPublicAddress(host)) fail("address_denied");
  if (!literal && (!DOMAIN.test(host) || FORBIDDEN_HOST.test(host))) fail("address_denied");
  if (!LOOPBACK.has(host) && url.protocol !== "https:") fail("origin_denied");
  if (privateQuery(url)) fail("invalid_input");
  url.hash = "";
  return url;
}

function normalizeGrant(input) {
  object(input, ["origin", "pathPrefix", "allowLoopback"]);
  const url = rawUrl(input.origin);
  if (url.pathname !== "/" || url.search || input.origin.includes("#")) fail("invalid_input");
  if (input.allowLoopback !== undefined && typeof input.allowLoopback !== "boolean") fail("invalid_input");
  const loopback = input.allowLoopback === true && LOOPBACK.has(hostname(url));
  if (LOOPBACK.has(hostname(url)) && !loopback) fail("origin_denied");
  const prefix = input.pathPrefix ?? "/";
  if (typeof prefix !== "string" || prefix.length > 380 || /[?#]/.test(prefix)) fail("invalid_input");
  return { origin: url.origin, pathPrefix: decodedPath(prefix).replace(/\/+$/, "") || "/", loopback };
}

function normalizePolicy(value) {
  if (value === undefined || value === null) return { fetch: [] };
  object(value, ["fetch", "search"]);
  const grants = value.fetch ?? [];
  if (!Array.isArray(grants) || grants.length > MAX_ORIGINS) fail("invalid_input");
  const fetch = grants.map(normalizeGrant);
  if (!value.search) return { fetch };
  const provider = value.search;
  object(provider, ["provider", "endpoint", "allowLoopback", "credentialId"]);
  if (provider.provider !== "searxng" || (provider.allowLoopback !== undefined && typeof provider.allowLoopback !== "boolean")) fail("invalid_input");
  const endpoint = rawUrl(provider.endpoint);
  if (endpoint.search || provider.endpoint.includes("#")) fail("invalid_input");
  const loopback = provider.allowLoopback === true && LOOPBACK.has(hostname(endpoint));
  if (LOOPBACK.has(hostname(endpoint)) && !loopback) fail("origin_denied");
  if (provider.credentialId !== undefined && (typeof provider.credentialId !== "string" || !/^[a-z0-9][a-z0-9._-]{0,95}$/i.test(provider.credentialId))) {
    fail("invalid_input");
  }
  return { fetch, search: { provider: "searxng", endpoint: endpoint.href, origin: endpoint.origin, loopback,
    ...(provider.credentialId ? { credentialId: provider.credentialId } : {}) } };
}

function matchesGrant(url, grant) {
  if (grant.origin !== url.origin) return false;
  const path = decodedPath(url.pathname);
  return grant.pathPrefix === "/" || path === grant.pathPrefix || path.startsWith(grant.pathPrefix + "/");
}

function fetchGrant(url, grants) {
  const matching = grants.find((grant) => matchesGrant(url, grant));
  if (!matching) fail(grants.some((grant) => grant.origin === url.origin) ? "path_denied" : "origin_denied");
  return matching;
}

function readRedirect(location, prior, grant) {
  if (typeof location !== "string" || !location || location.length > MAX_URL || /[\x00-\x20\x7f\\]/.test(location)) fail("redirect_denied");
  try {
    if (!/^https?:\/\//i.test(location)) {
      if (location.startsWith("//") || /^[^/?#]+:/.test(location)) fail("redirect_denied");
      const rawPath = location.split(/[?#]/)[0];
      if (rawPath) decodedPath(rawPath.startsWith("/") ? rawPath : "/" + rawPath);
    }
    const redirected = rawUrl(/^https?:\/\//i.test(location) ? location : new URL(location, prior).href);
    if (!matchesGrant(redirected, grant) || redirected.href === prior.href) fail("redirect_denied");
    return redirected;
  } catch { fail("redirect_denied"); }
}

function fetchInput(value) {
  object(value, ["url", "maxCharacters"]);
  const maxCharacters = value.maxCharacters ?? 12_000;
  if (!Number.isSafeInteger(maxCharacters) || maxCharacters < 128 || maxCharacters > 20_000) fail("invalid_input");
  return { url: rawUrl(value.url), maxCharacters };
}

function searchInput(value) {
  object(value, ["query", "limit", "language"]);
  const query = typeof value.query === "string" ? value.query.trim() : "";
  if (!query || !query.isWellFormed() || Buffer.byteLength(query) > 700 || /[\x00-\x1f\x7f]/.test(query) ||
    query.replace(SECRET_TEXT, "") !== query) fail("invalid_input");
  const limit = value.limit ?? 6;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > SEARCH_MAX) fail("invalid_input");
  if (value.language !== undefined && (typeof value.language !== "string" || !/^(?:all|[a-z]{2,3}(?:-[A-Z]{2})?)$/.test(value.language))) {
    fail("invalid_input");
  }
  return { query, limit, language: value.language };
}

function accessHeader(value) {
  if (typeof value !== "string" || value.length > 1024 || !/^(?:Bearer [!-~]{8,}|Basic [a-z\d+/=]{8,})$/i.test(value)) fail("credential_unavailable");
  if (/^basic /i.test(value)) {
    const credential = Buffer.from(value.slice(value.indexOf(" ") + 1), "base64").toString("utf8");
    const separator = credential.indexOf(":");
    if (separator < 1 || credential.length - separator <= 3 || /[\x00-\x1f\x7f]/.test(credential)) fail("credential_unavailable");
  }
  return value;
}

function textEvidence(value, privateHeader) {
  let text = String(value ?? "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").replace(SECRET_TEXT, "[redacted]");
  if (privateHeader) {
    const secret = privateHeader.slice(privateHeader.indexOf(" ") + 1);
    const parts = [privateHeader, secret];
    if (/^basic /i.test(privateHeader)) {
      const decoded = Buffer.from(secret, "base64").toString("utf8");
      const separation = decoded.indexOf(":");
      parts.push(decoded, decoded.slice(separation + 1));
      if (separation >= 3) parts.push(decoded.slice(0, separation));
    }
    for (const candidate of new Set(parts.flatMap((part) => [part, encodeURIComponent(part)]))) {
      text = text.replaceAll(candidate, "[redacted]");
    }
  }
  return text;
}

function sourceUrl(url) {
  const stable = new URL(url.href);
  for (const name of [...stable.searchParams.keys()]) if (TRACKER.test(name) || PRIVATE_PARAMETER.test(name)) stable.searchParams.delete(name);
  stable.hash = "";
  return stable.href;
}

function referenceUrl(value, base, privateHeader) {
  if (typeof value !== "string" || value.length > MAX_URL || /[\x00-\x20\x7f\\]/.test(value) || /^\/\//.test(value) ||
    (privateHeader && textEvidence(value, privateHeader) !== value)) return undefined;
  try {
    const url = base ? new URL(value, base) : new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.length > MAX_URL ||
      privateQuery(url)) return undefined;
    const host = hostname(url);
    if (isIP(host) ? !(isPublicAddress(host) || (LOOPBACK.has(host) && base?.origin === url.origin)) :
      (!DOMAIN.test(host) || FORBIDDEN_HOST.test(host))) return undefined;
    return sourceUrl(url);
  } catch { return undefined; }
}

module.exports = { WebIssue, fail, object, FETCH_BODY, SEARCH_BODY, MAX_TEXT_BYTES, LOOPBACK, REDIRECTABLE,
  hostname, isPublicAddress, normalizePolicy, matchesGrant, fetchGrant, fetchInput, searchInput, readRedirect,
  accessHeader, textEvidence, sourceUrl, referenceUrl };
