"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { readState, writeJsonAtomic } = require("../config/atomic-json.cjs");
const { LOCAL_COLD_LOAD_TIMEOUT_MS, isLocalTarget, isLoopbackTarget } = require("../local-compute/local-compat.cjs");
const { getActivePrivacyGate } = require("../local-compute/privacy-gate.cjs");

const PURPOSES = Object.freeze(["main", "side_chat", "title", "compaction", "fast_query"]);
const PURPOSE_SET = new Set(PURPOSES);
const PURPOSE_ALIASES = Object.freeze({ title_gen: "title" });
const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_LOCAL_TIMEOUT_MS = LOCAL_COLD_LOAD_TIMEOUT_MS;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_FALLBACKS = 8;

const RETRYABLE_CODES = new Set([
  "ETIMEDOUT",
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENOTFOUND",
  "EPIPE",
  "ABORT_ERR",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const RETRYABLE_MESSAGE = /(?:rate[\s_-]?limit|too many requests|overloaded|timed?\s*out|timeout|service unavailable|bad gateway|gateway timeout|internal server error|\b(?:429|500|502|503|504|520|522|524)\b|side_chat_(?:model_unavailable|boot_timeout|boot_failed|worker_unavailable|request_timeout|open_failed|prompt_failed|worker_exited))/i;

function normalizePurpose(raw) {
  if (raw === undefined || raw === null || raw === "") return "main";
  const key = String(raw).trim().toLowerCase();
  const mapped = PURPOSE_ALIASES[key] ?? key;
  if (!PURPOSE_SET.has(mapped)) throw new Error(`Invalid model router purpose: ${raw}`);
  return mapped;
}

function cleanId(value, maxLen) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen || /[\x00-\x1f]/.test(trimmed)) return "";
  return trimmed;
}

function normalizeTarget(raw, { preserveEndpoint = false } = {}) {
  if (!raw || typeof raw !== "object") return null;
  const provider = cleanId(raw.provider, 128);
  const modelId = cleanId(raw.modelId, 240);
  if (!provider || !modelId) return null;
  const target = { provider, modelId };
  if (typeof raw.thinkingLevel === "string" && THINKING_LEVELS.has(raw.thinkingLevel)) {
    target.thinkingLevel = raw.thinkingLevel;
  }
  if (preserveEndpoint) {
    if (typeof raw.api === "string" && raw.api.trim()) target.api = raw.api.trim();
    if (typeof raw.baseUrl === "string" && raw.baseUrl.trim()) target.baseUrl = raw.baseUrl.trim();
  }
  return target;
}

function targetKey(target) {
  return `${target.provider}\0${target.modelId}`;
}

function clampTimeout(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(num)));
}

function normalizeConfig(raw) {
  const enabled = Boolean(raw?.enabled);
  const routes = {};
  if (raw?.routes && typeof raw.routes === "object" && !Array.isArray(raw.routes)) {
    for (const [key, value] of Object.entries(raw.routes)) {
      const mapped = PURPOSE_ALIASES[key] ?? key;
      if (!PURPOSE_SET.has(mapped)) continue;
      if (value === null) {
        routes[mapped] = null;
        continue;
      }
      const target = normalizeTarget(value);
      if (target) routes[mapped] = target;
    }
  }
  const fallbacks = [];
  const seen = new Set();
  if (Array.isArray(raw?.fallbacks)) {
    for (const item of raw.fallbacks) {
      if (fallbacks.length >= MAX_FALLBACKS) break;
      const target = normalizeTarget(item);
      if (!target) continue;
      const key = targetKey(target);
      if (seen.has(key)) continue;
      seen.add(key);
      fallbacks.push(target);
    }
  }
  return {
    enabled,
    routes,
    fallbacks,
    timeoutMs: clampTimeout(raw?.timeoutMs),
  };
}

function isLocalEndpoint(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  const lower = value.trim().toLowerCase();
  if (["ollama", "lmstudio", "lm-studio", "vllm", "llama.cpp", "llamacpp", "local"].includes(lower)) return true;
  try {
    const host = new URL(lower).hostname.replace(/\.$/, "");
    return host === "localhost" || host === "[::1]" || host === "::1"
      || /^127\.\d+\.\d+\.\d+$/.test(host)
      || /^10\.\d+\.\d+\.\d+$/.test(host)
      || /^192\.168\.\d+\.\d+$/.test(host)
      || /^172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host);
  } catch {
    return false;
  }
}

function isRetryableRouteError(error) {
  if (!error) return false;
  const status = Number(error.status ?? error.statusCode ?? error.response?.status);
  if (Number.isFinite(status) && (status === 429 || (status >= 500 && status < 600))) return true;
  if (typeof error.code === "string" && RETRYABLE_CODES.has(error.code)) return true;
  if (error.name === "AbortError" || error.name === "TimeoutError") return true;
  const message = typeof error === "string" ? error : String(error.message ?? "");
  return RETRYABLE_MESSAGE.test(message);
}

function cloneConfig(config) {
  return {
    enabled: config.enabled,
    routes: Object.fromEntries(
      Object.entries(config.routes).map(([k, v]) => [k, v ? { ...v } : null]),
    ),
    fallbacks: config.fallbacks.map((item) => ({ ...item })),
    timeoutMs: config.timeoutMs,
  };
}

function createModelRouter({ filePath, onChanged, resolveMetadata, getPrivacyGate } = {}) {
  const resolveGate = () => (typeof getPrivacyGate === "function" ? getPrivacyGate() : getActivePrivacyGate());
  let config = normalizeConfig({});
  if (filePath) {
    try {
      const read = readState(filePath);
      if (read?.value && typeof read.value === "object") config = normalizeConfig(read.value);
    } catch {
      config = normalizeConfig({});
    }
  }

  function enrich(target) {
    if (!target) return null;
    const copy = { ...target };
    if (typeof resolveMetadata === "function" && (!copy.api || !copy.baseUrl)) {
      try {
        const meta = resolveMetadata(copy);
        if (meta && typeof meta === "object") {
          if (!copy.api && typeof meta.api === "string" && meta.api) copy.api = meta.api;
          if (!copy.baseUrl && typeof meta.baseUrl === "string" && meta.baseUrl) copy.baseUrl = meta.baseUrl;
        }
      } catch {
        // Metadata enrichment is strictly best-effort.
      }
    }
    return copy;
  }

  function getConfig() {
    return cloneConfig(config);
  }

  function saveConfig(next) {
    const normalized = normalizeConfig(next);
    if (filePath) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
      writeJsonAtomic(filePath, normalized, { backup: false });
    }
    config = normalized;
    try { onChanged?.(cloneConfig(config)); } catch { /* Listener errors never break persistence. */ }
    return cloneConfig(config);
  }

  function resolveRoute(purposeOrInput, fallback) {
    const input = purposeOrInput && typeof purposeOrInput === "object"
      ? purposeOrInput
      : { purpose: purposeOrInput, primary: fallback };
    const purpose = normalizePurpose(input.purpose);
    const primary = normalizeTarget(input.primary, { preserveEndpoint: true });
    const gate = resolveGate();
    const airGapped = Boolean(gate && typeof gate.isAirGapped === "function" && gate.isAirGapped());
    const filterByPrivacy = (candidates) => {
      const present = candidates.filter(Boolean);
      if (!airGapped) return present;
      if (typeof gate.filterRouteCandidates === "function") {
        return gate.filterRouteCandidates(present);
      }
      return present.filter((candidate) => isLoopbackTarget(candidate));
    };
    const allowedByPrivacy = (candidate) => Boolean(candidate) && filterByPrivacy([candidate]).length > 0;

    const buildChain = (chosen, includePrimaryAtEnd) => {
      const seen = new Set();
      if (chosen) seen.add(targetKey(chosen));
      const candidates = [];
      if (config.enabled) {
        for (const item of config.fallbacks) {
          const key = targetKey(item);
          if (seen.has(key)) continue;
          seen.add(key);
          candidates.push(enrich(item));
        }
      }
      if (includePrimaryAtEnd && primary && !seen.has(targetKey(primary))) {
        seen.add(targetKey(primary));
        candidates.push(enrich(primary));
      }
      return filterByPrivacy(candidates);
    };

    if (config.enabled) {
      const ruleTarget = config.routes[purpose];
      if (ruleTarget) {
        const target = enrich(ruleTarget);
        if (allowedByPrivacy(target)) {
          return {
            purpose,
            target,
            fallbacks: buildChain(target, true),
            source: "rule",
          };
        }
      }
    }

    if (primary) {
      const target = enrich(primary);
      if (allowedByPrivacy(target)) {
        return {
          purpose,
          target,
          fallbacks: buildChain(target, false),
          source: "primary",
        };
      }
    }

    if (config.enabled && config.fallbacks.length > 0) {
      const allowedFallbacks = filterByPrivacy(config.fallbacks.map((item) => enrich(item)));
      if (allowedFallbacks.length > 0) {
        const [first, ...rest] = allowedFallbacks;
        return {
          purpose,
          target: first,
          fallbacks: rest,
          source: "fallback",
        };
      }
    }

    return { purpose, target: null, fallbacks: [], source: "primary", ...(airGapped ? { blockedByAirGap: true } : {}) };
  }

  function effectiveAttemptTimeout(candidate, explicitTimeoutMs) {
    if (explicitTimeoutMs !== undefined) return clampTimeout(explicitTimeoutMs);
    // Local loopback models (32B/70B cold-load / long prefill) need at least 60s instead of 12s.
    if (isLocalTarget(candidate)) return Math.max(config.timeoutMs, DEFAULT_LOCAL_TIMEOUT_MS);
    return config.timeoutMs;
  }

  async function executeWithFallback({ purpose, primary, timeoutMs, isRetryable = isRetryableRouteError }, runner) {
    if (typeof runner !== "function") throw new Error("executeWithFallback requires a runner function");
    const route = resolveRoute({ purpose, primary });
    const candidates = [route.target, ...route.fallbacks].filter(Boolean);
    if (!candidates.length) {
      if (route.blockedByAirGap) {
        const err = new Error("Air-Gapped privacy mode blocks non-loopback model requests and cloud fallback.");
        err.code = "airgap_cloud_model_blocked";
        throw err;
      }
      throw new Error("No model route candidate available");
    }
    const attempts = [];

    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index];
      const source = index === 0 ? route.source : "fallback";
      const effectiveTimeout = effectiveAttemptTimeout(candidate, timeoutMs);
      const controller = new AbortController();
      let timer;
      try {
        const runPromise = Promise.resolve().then(() =>
          runner(candidate, { attempt: index + 1, index, total: candidates.length, signal: controller.signal, timeoutMs: effectiveTimeout, source }),
        );
        const value = effectiveTimeout > 0
          ? await Promise.race([
              runPromise,
              new Promise((_, reject) => {
                timer = setTimeout(() => {
                  const err = new Error(`Model route attempt timed out after ${effectiveTimeout}ms`);
                  err.code = "ETIMEDOUT";
                  controller.abort(err);
                  reject(err);
                }, effectiveTimeout);
                timer.unref?.();
              }),
            ])
          : await runPromise;
        clearTimeout(timer);
        attempts.push({ target: candidate, source, ok: true });
        return { value, target: candidate, source, attempts };
      } catch (error) {
        clearTimeout(timer);
        attempts.push({ target: candidate, source, ok: false, error: error instanceof Error ? error.message : String(error) });
        const hasMore = index + 1 < candidates.length;
        if (!hasMore || !isRetryable(error)) {
          if (error && typeof error === "object") error.attempts = attempts;
          throw error;
        }
      }
    }
    throw new Error("Model route exhausted all candidates");
  }

  return {
    getConfig,
    saveConfig,
    resolveRoute,
    executeWithFallback,
    dispose() {},
  };
}

module.exports = {
  PURPOSES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_LOCAL_TIMEOUT_MS,
  normalizePurpose,
  normalizeTarget,
  normalizeConfig,
  isLocalEndpoint,
  isRetryableRouteError,
  createModelRouter,
};
