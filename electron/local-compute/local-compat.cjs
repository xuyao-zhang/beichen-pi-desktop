"use strict";

const LOCAL_COLD_LOAD_TIMEOUT_MS = 60_000;
const DEFAULT_LOCAL_CONTEXT_WINDOW = 16_384;
const DEFAULT_CLOUD_CONTEXT_WINDOW = 128_000;

const LOCAL_PROVIDER_HINTS = new Set([
  "ollama",
  "lmstudio",
  "lm-studio",
  "llamacpp",
  "llama.cpp",
  "llama-server",
  "vllm",
  "sglang",
  "local",
]);

function parseHostname(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  } catch {
    return "";
  }
}

/** Strict loopback-only check (127.0.0.0/8, localhost, ::1). Used by Radar and Air-Gap Lock. */
function isLoopbackUrl(rawUrl) {
  const host = parseHostname(rawUrl);
  if (!host) return false;
  if (host === "localhost" || host === "::1" || host === "127.0.0.1") return true;
  if (host.endsWith(".localhost")) return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
}

/** Private LAN RFC1918 / ULA check (in addition to loopback). */
function isLocalModelUrl(rawUrl) {
  if (isLoopbackUrl(rawUrl)) return true;
  const host = parseHostname(rawUrl);
  if (!host) return false;
  if (host.endsWith(".local")) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (/^f[cd][0-9a-f]{2}:/i.test(host)) return true;
  if (/^::ffff:(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)) return true;
  return false;
}

function isLocalProviderId(provider) {
  if (typeof provider !== "string" || !provider.trim()) return false;
  const lower = provider.trim().toLowerCase();
  if (LOCAL_PROVIDER_HINTS.has(lower)) return true;
  for (const hint of LOCAL_PROVIDER_HINTS) {
    if (lower.startsWith(`${hint}-`) || lower.startsWith(`${hint}_`) || lower.includes(`-${hint}`)) return true;
  }
  return false;
}

function isLocalTarget(target) {
  if (!target || typeof target !== "object") return false;
  if (typeof target.baseUrl === "string" && target.baseUrl.trim()) {
    return isLocalModelUrl(target.baseUrl);
  }
  return isLocalProviderId(target.provider);
}

function isLoopbackTarget(target) {
  if (!target || typeof target !== "object") return false;
  if (typeof target.baseUrl === "string" && target.baseUrl.trim()) {
    return isLoopbackUrl(target.baseUrl);
  }
  return isLocalProviderId(target.provider);
}

function detectEngineFromUrl(baseUrl) {
  if (typeof baseUrl !== "string" || !baseUrl.trim()) return "unknown";
  try {
    const parsed = new URL(baseUrl.trim());
    const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    if (port === 11434) return "ollama";
    if (port === 1234) return "lmstudio";
    if (port === 8080) return "llamacpp";
    if (port === 8000) return "vllm";
    if (port === 30000) return "sglang";
    return isLocalModelUrl(baseUrl) ? "local-openai" : "cloud";
  } catch {
    return "unknown";
  }
}

/**
 * Optimal OpenAI-compatible `compat` defaults for local inference engines
 * (Ollama, LM Studio, llama.cpp, vLLM, SGLang).
 */
function buildLocalCompatDefaults(entry = {}) {
  const api = entry.api || "openai-completions";
  if (!["openai-completions", "openai-responses"].includes(api)) return {};
  const isLocal = isLocalModelUrl(entry.baseUrl) || isLocalProviderId(entry.providerId || entry.engine);
  if (!isLocal) return {};

  const engine = entry.engine || detectEngineFromUrl(entry.baseUrl);
  const compat = {
    supportsDeveloperRole: Boolean(entry.supportsDeveloperRole),
    maxTokensField: "max_tokens",
    supportsStore: false,
    supportsStrictMode: false,
  };

  // Optional chat_template_kwargs (e.g., Qwen3 thinking toggle on llama.cpp / vLLM / SGLang)
  if (entry.chatTemplateKwargs && typeof entry.chatTemplateKwargs === "object" && !Array.isArray(entry.chatTemplateKwargs)) {
    compat.chatTemplateKwargs = { ...entry.chatTemplateKwargs };
  } else if (entry.thinkingFormat === "qwen" || /qwen3/i.test(String(entry.modelId || ""))) {
    compat.chatTemplateKwargs = { enable_thinking: Boolean(entry.reasoning) };
  }

  // llama-server KV prompt slot caching defaults
  if (engine === "llamacpp") {
    compat.cachePrompt = true;
    compat.idSlot = Number.isInteger(entry.idSlot) && entry.idSlot >= 0 ? entry.idSlot : 0;
  }

  return compat;
}

module.exports = {
  LOCAL_COLD_LOAD_TIMEOUT_MS,
  DEFAULT_LOCAL_CONTEXT_WINDOW,
  DEFAULT_CLOUD_CONTEXT_WINDOW,
  isLoopbackUrl,
  isLocalModelUrl,
  isLocalProviderId,
  isLocalTarget,
  isLoopbackTarget,
  detectEngineFromUrl,
  buildLocalCompatDefaults,
};
