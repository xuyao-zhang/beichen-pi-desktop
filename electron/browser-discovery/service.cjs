"use strict";

const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const { authorizeScope } = require("../artifacts/store.cjs");
const { pathsEqual } = require("../runtime-utils.cjs");
const { workspaceDeclarations } = require("./declarations.cjs");

const MAX_CANDIDATES = 8;
const MAX_OWNED = 4;
const HEAD_TIMEOUT = 700;
const DISCOVERY_TIMEOUT = 4_000;
const LITERAL_HOSTS = new Set(["127.0.0.1", "[::1]"]);

function ownedOrigin(value) {
  try {
    if (typeof value !== "string" || value.length > 100) return undefined;
    const url = new URL(value);
    if (url.origin !== value || url.port === "0" || !LITERAL_HOSTS.has(url.hostname) ||
      !["http:", "https:"].includes(url.protocol)) return undefined;
    return url;
  } catch { return undefined; }
}

function scopedListener(entry, scope) {
  return entry && typeof entry.root === "string" && path.isAbsolute(entry.root) && pathsEqual(entry.root, scope.root) &&
    entry.sessionId === scope.sessionId && (entry.taskId ?? "") === (scope.taskId ?? "") &&
    Number.isSafeInteger(entry.pid) && entry.pid > 0 && Number.isSafeInteger(entry.startedAt) && entry.startedAt > 0;
}

async function whileCurrent(action, signal) {
  signal.throwIfAborted();
  let onAbort;
  try {
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    signal.throwIfAborted();
    return await Promise.race([Promise.resolve().then(action), aborted]);
  } finally { signal.removeEventListener("abort", onAbort); }
}

function headStatus(url, signal) {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(HEAD_TIMEOUT)]);
  const secure = url.protocol === "https:";
  const owner = secure ? https : http;
  const isV6 = url.hostname === "[::1]";
  return new Promise((resolve) => {
    const request = owner.request({
      protocol: url.protocol, hostname: isV6 ? "::1" : "127.0.0.1", family: isV6 ? 6 : 4,
      port: Number(url.port) || (secure ? 443 : 80), method: "HEAD", path: "/", agent: false,
      signal: requestSignal, maxHeaderSize: 8192,
      headers: { Accept: "text/html, application/xhtml+xml;q=0.9, */*;q=0.1", Connection: "close" },
    }, (response) => {
      response.on("error", () => {});
      response.destroy();
      resolve(response.statusCode >= 200 && response.statusCode <= 599 ? response.statusCode : undefined);
    });
    request.on("error", () => resolve(undefined));
    request.on("upgrade", (_response, socket) => { socket.destroy(); resolve(undefined); });
    request.end();
  });
}

function createDevServerDiscovery({ listOwnedListeners = () => [], assertOwnedListener = () => false } = {}) {
  if (typeof listOwnedListeners !== "function" || typeof assertOwnedListener !== "function") {
    throw new Error("dev_discovery_unavailable");
  }
  return {
    async discover(input, { signal: parent, scopeCurrent } = {}) {
      if (typeof scopeCurrent !== "function") throw new Error("dev_discovery_scope_unavailable");
      const controller = new AbortController();
      const timeout = AbortSignal.timeout(DISCOVERY_TIMEOUT);
      const signal = AbortSignal.any([controller.signal, timeout, ...(parent ? [parent] : [])]);
      const bind = async () => {
        if (await whileCurrent(scopeCurrent, signal) === true) return;
        const error = new Error("dev_discovery_scope_unavailable");
        controller.abort(error);
        throw error;
      };
      await bind();
      const { root, sessionId, taskId } = await whileCurrent(() => authorizeScope(input), signal);
      const scope = Object.freeze({ root, sessionId, ...(taskId ? { taskId } : {}) });
      const declared = await whileCurrent(() => workspaceDeclarations(root), signal);
      await bind();
      const records = await whileCurrent(() => listOwnedListeners(scope), signal);
      await bind();

      const candidates = new Map();
      const attempts = [];
      const visited = new Set();
      for (const entry of Array.isArray(records) ? records.slice(0, 32) : []) {
        if (!scopedListener(entry, scope)) continue;
        const url = ownedOrigin(entry.origin);
        if (!url || visited.has(url.origin)) continue;
        visited.add(url.origin);
        const identity = Object.freeze({ ...scope, origin: url.origin, pid: entry.pid, startedAt: entry.startedAt });
        attempts.push({ url, identity });
        if (attempts.length >= MAX_OWNED) break;
      }
      const confirmed = await Promise.all(attempts.map(async ({ url, identity }) => {
        if (await whileCurrent(() => assertOwnedListener(identity), signal) !== true) return undefined;
        await bind();
        const statusCode = await headStatus(url, signal);
        await bind();
        if (await whileCurrent(() => assertOwnedListener(identity), signal) !== true) return undefined;
        const view = { origin: url.origin, url: url.href, source: "owned" };
        return statusCode === undefined ? { ...view, state: "unreachable" } : { ...view, state: "responded", statusCode };
      }));
      for (const candidate of [...confirmed, ...declared]) {
        if (candidate && !candidates.has(candidate.origin)) candidates.set(candidate.origin, candidate);
      }
      await bind();
      return [...candidates.values()].slice(0, MAX_CANDIDATES);
    },
  };
}

module.exports = { createDevServerDiscovery };
