"use strict";

const http = require("node:http");
const { performance } = require("node:perf_hooks");
const { buildLocalCompatDefaults, isLoopbackUrl } = require("./local-compat.cjs");

const DEFAULT_CONNECT_TIMEOUT_MS = 300;
const DEFAULT_READ_TIMEOUT_MS = 1_200;
const MAX_RESPONSE_BYTES = 512 * 1024;

const DEFAULT_RADAR_ENDPOINTS = Object.freeze({
  ollama: "http://127.0.0.1:11434",
  lmstudio: "http://127.0.0.1:1234",
  llamacpp: "http://127.0.0.1:8080",
  vllm: "http://127.0.0.1:8000",
  sglang: "http://127.0.0.1:30000",
});

function inferReasoning(modelId) {
  const id = String(modelId || "").toLowerCase();
  return /(?:qwen3|deepseek-r1|deepseek-reasoner|\br1\b|qwq|o1|o3|think|reasoning|cogito)/i.test(id);
}

function inferThinkingFormat(modelId) {
  const id = String(modelId || "").toLowerCase();
  if (/qwen3|qwq/i.test(id)) return "qwen";
  if (/deepseek/i.test(id)) return "deepseek";
  return "auto";
}

function assertLoopbackEndpoint(baseUrl) {
  if (!isLoopbackUrl(baseUrl)) {
    throw new Error(`Radar strictly allows loopback endpoints only; refused: ${String(baseUrl)}`);
  }
}

/**
 * Zero-dependency loopback HTTP JSON probe with strict connect (300ms) and read (1200ms) caps.
 */
function loopbackJsonRequest(urlString, { method = "GET", body, connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS, readTimeoutMs = DEFAULT_READ_TIMEOUT_MS } = {}) {
  assertLoopbackEndpoint(urlString);
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const payload = body === undefined ? null : JSON.stringify(body);
    let settled = false;
    let connected = false;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      clearTimeout(readTimer);
      if (err) reject(err);
      else resolve(value);
    };

    const req = http.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: {
          Accept: "application/json",
          ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        connected = true;
        clearTimeout(connectTimer);
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          finish(new Error(`HTTP ${res.statusCode || 0}`));
          return;
        }
        const chunks = [];
        let bytes = 0;
        res.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes > MAX_RESPONSE_BYTES) {
            req.destroy();
            finish(new Error("response_too_large"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          try {
            const text = Buffer.concat(chunks).toString("utf8");
            finish(null, text ? JSON.parse(text) : {});
          } catch (error) {
            finish(error);
          }
        });
        res.on("error", (err) => finish(err));
      },
    );

    req.on("socket", (socket) => {
      socket.on("connect", () => {
        connected = true;
        clearTimeout(connectTimer);
      });
    });

    const connectTimer = setTimeout(() => {
      if (!connected) {
        req.destroy();
        finish(new Error("connect_timeout"));
      }
    }, connectTimeoutMs);
    connectTimer.unref?.();

    const readTimer = setTimeout(() => {
      req.destroy();
      finish(new Error("read_timeout"));
    }, readTimeoutMs);
    readTimer.unref?.();

    req.on("error", (err) => finish(err));
    if (payload) req.write(payload);
    req.end();
  });
}

function extractNumCtxFromParameters(parametersText) {
  if (typeof parametersText !== "string") return undefined;
  const match = /\bnum_ctx\s+(\d+)/i.exec(parametersText);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed >= 512 ? parsed : undefined;
}

function extractMaxContextFromModelInfo(modelInfo) {
  if (!modelInfo || typeof modelInfo !== "object") return undefined;
  for (const [key, value] of Object.entries(modelInfo)) {
    if (key.endsWith(".context_length") || key === "context_length") {
      const n = Number(value);
      if (Number.isSafeInteger(n) && n >= 512) return n;
    }
  }
  return undefined;
}

async function probeOllama(baseUrl, opts) {
  const started = performance.now();
  const root = baseUrl.replace(/\/+$/, "");
  const [tagsRes, psRes] = await Promise.allSettled([
    loopbackJsonRequest(`${root}/api/tags`, opts),
    loopbackJsonRequest(`${root}/api/ps`, opts),
  ]);
  if (tagsRes.status !== "fulfilled" && psRes.status !== "fulfilled") return [];

  const tags = Array.isArray(tagsRes.value?.models) ? tagsRes.value.models : [];
  const runningList = Array.isArray(psRes.value?.models) ? psRes.value.models : [];
  const runningByName = new Map();
  for (const item of runningList) {
    const key = String(item?.name || item?.model || "").trim();
    if (key) runningByName.set(key, item);
  }

  const names = new Set([
    ...runningByName.keys(),
    ...tags.map((m) => String(m?.name || m?.model || "").trim()).filter(Boolean),
  ]);

  const candidates = [];
  const showNames = [...names].slice(0, 6);
  const showMap = new Map();
  await Promise.allSettled(
    showNames.map(async (name) => {
      try {
        const info = await loopbackJsonRequest(`${root}/api/show`, { ...opts, method: "POST", body: { name } });
        if (info && typeof info === "object") showMap.set(name, info);
      } catch {
        // /api/show is best-effort enrichment
      }
    }),
  );

  const probeMs = Math.max(1, Math.round(performance.now() - started));
  for (const name of names) {
    const tag = tags.find((m) => (m?.name || m?.model) === name);
    const running = runningByName.get(name);
    const show = showMap.get(name);

    const sizeBytes = Number(running?.size ?? tag?.size ?? 0) || undefined;
    const sizeVramBytes = running && Number.isFinite(Number(running.size_vram)) ? Number(running.size_vram) : undefined;
    const cpuSpillover = Boolean(running && sizeBytes && sizeVramBytes !== undefined && sizeVramBytes < sizeBytes);

    const configuredNumCtx = extractNumCtxFromParameters(show?.parameters);
    const runningCtx = Number(running?.context_length);
    const maxContextWindow = extractMaxContextFromModelInfo(show?.model_info);
    // Ollama silently defaults to 4096 if num_ctx / context_length isn't raised!
    const contextWindow = Number.isSafeInteger(runningCtx) && runningCtx >= 512
      ? runningCtx
      : configuredNumCtx ?? 4096;
    const silentTruncationRisk = contextWindow <= 4096 || Boolean(maxContextWindow && contextWindow < maxContextWindow && contextWindow <= 8192);

    const quantization = tag?.details?.quantization_level || show?.details?.quantization_level || undefined;
    const reasoning = inferReasoning(name);
    const thinkingFormat = inferThinkingFormat(name);
    const v1Url = `${root}/v1`;

    candidates.push({
      id: `ollama:${name}`,
      engine: "ollama",
      engineLabel: "Ollama",
      baseUrl: v1Url,
      api: "openai-completions",
      modelId: name,
      modelName: name,
      loaded: Boolean(running),
      contextWindow,
      ...(maxContextWindow ? { maxContextWindow } : {}),
      ...(quantization ? { quantization } : {}),
      ...(sizeBytes ? { sizeBytes } : {}),
      ...(sizeVramBytes !== undefined ? { sizeVramBytes } : {}),
      cpuSpillover,
      silentTruncationRisk,
      reasoning,
      thinkingFormat,
      compat: buildLocalCompatDefaults({ baseUrl: v1Url, engine: "ollama", modelId: name, reasoning, thinkingFormat }),
      probeMs,
    });
  }

  return candidates;
}

async function probeLmStudio(baseUrl, opts) {
  const started = performance.now();
  const root = baseUrl.replace(/\/+$/, "");
  let models = [];
  try {
    const v0 = await loopbackJsonRequest(`${root}/api/v0/models`, opts);
    if (Array.isArray(v0?.data)) models = v0.data;
    else if (Array.isArray(v0)) models = v0;
  } catch {
    try {
      const v1 = await loopbackJsonRequest(`${root}/v1/models`, opts);
      if (Array.isArray(v1?.data)) models = v1.data;
    } catch {
      return [];
    }
  }
  const probeMs = Math.max(1, Math.round(performance.now() - started));
  const v1Url = `${root}/v1`;

  return models
    .filter((m) => m && typeof m.id === "string" && m.id.trim() && m.type !== "embeddings")
    .map((m) => {
      const modelId = m.id.trim();
      const loadedCtx = Number(m.loaded_context_length);
      const maxCtx = Number(m.max_context_length);
      const contextWindow = Number.isSafeInteger(loadedCtx) && loadedCtx >= 512
        ? loadedCtx
        : Number.isSafeInteger(maxCtx) && maxCtx >= 512
          ? maxCtx
          : 8192;
      const reasoning = inferReasoning(modelId);
      const thinkingFormat = inferThinkingFormat(modelId);
      return {
        id: `lmstudio:${modelId}`,
        engine: "lmstudio",
        engineLabel: "LM Studio",
        baseUrl: v1Url,
        api: "openai-completions",
        modelId,
        modelName: modelId,
        loaded: m.state === "loaded",
        contextWindow,
        ...(Number.isSafeInteger(maxCtx) && maxCtx >= 512 ? { maxContextWindow: maxCtx } : {}),
        ...(typeof m.quantization === "string" && m.quantization ? { quantization: m.quantization } : {}),
        cpuSpillover: false,
        silentTruncationRisk: contextWindow <= 4096,
        reasoning,
        thinkingFormat,
        compat: buildLocalCompatDefaults({ baseUrl: v1Url, engine: "lmstudio", modelId, reasoning, thinkingFormat }),
        probeMs,
      };
    });
}

async function probeLlamaCpp(baseUrl, opts) {
  const started = performance.now();
  const root = baseUrl.replace(/\/+$/, "");
  const [propsRes, slotsRes, modelsRes] = await Promise.allSettled([
    loopbackJsonRequest(`${root}/props`, opts),
    loopbackJsonRequest(`${root}/slots`, opts),
    loopbackJsonRequest(`${root}/v1/models`, opts),
  ]);
  if (propsRes.status !== "fulfilled" && slotsRes.status !== "fulfilled" && modelsRes.status !== "fulfilled") {
    return [];
  }

  const props = propsRes.status === "fulfilled" ? propsRes.value : null;
  const slots = slotsRes.status === "fulfilled" && Array.isArray(slotsRes.value) ? slotsRes.value : [];
  const v1Models = modelsRes.status === "fulfilled" && Array.isArray(modelsRes.value?.data) ? modelsRes.value.data : [];

  const slotCtx = Number(slots[0]?.n_ctx);
  const propsCtx = Number(props?.default_generation_settings?.n_ctx ?? props?.n_ctx);
  const contextWindow = Number.isSafeInteger(slotCtx) && slotCtx >= 512
    ? slotCtx
    : Number.isSafeInteger(propsCtx) && propsCtx >= 512
      ? propsCtx
      : 8192;
  const totalSlots = Number(props?.total_slots) || slots.length || 1;
  const rawModel = v1Models[0]?.id || props?.model_alias || (typeof props?.model_path === "string" ? props.model_path.split(/[\\/]/).pop() : "") || "llama-server";
  const modelId = String(rawModel).trim();
  const reasoning = inferReasoning(modelId);
  const thinkingFormat = inferThinkingFormat(modelId);
  const v1Url = `${root}/v1`;
  const probeMs = Math.max(1, Math.round(performance.now() - started));

  return [{
    id: `llamacpp:${modelId}`,
    engine: "llamacpp",
    engineLabel: "llama.cpp",
    baseUrl: v1Url,
    api: "openai-completions",
    modelId,
    modelName: modelId,
    loaded: true,
    contextWindow,
    totalSlots,
    cpuSpillover: false,
    silentTruncationRisk: contextWindow <= 4096,
    reasoning,
    thinkingFormat,
    compat: buildLocalCompatDefaults({ baseUrl: v1Url, engine: "llamacpp", modelId, reasoning, thinkingFormat, idSlot: 0 }),
    probeMs,
  }];
}

async function probeOpenAiEngine(engine, engineLabel, baseUrl, opts, infoPath) {
  const started = performance.now();
  const root = baseUrl.replace(/\/+$/, "");
  const [modelsRes, infoRes] = await Promise.allSettled([
    loopbackJsonRequest(`${root}/v1/models`, opts),
    infoPath ? loopbackJsonRequest(`${root}${infoPath}`, opts) : Promise.resolve(null),
  ]);
  if (modelsRes.status !== "fulfilled") return [];
  const list = Array.isArray(modelsRes.value?.data) ? modelsRes.value.data : [];
  if (!list.length) return [];

  const info = infoRes.status === "fulfilled" ? infoRes.value : null;
  const probeMs = Math.max(1, Math.round(performance.now() - started));
  const v1Url = `${root}/v1`;

  return list
    .filter((m) => m && typeof m.id === "string" && m.id.trim())
    .map((m) => {
      const modelId = m.id.trim();
      const rawCtx = Number(m.max_model_len ?? m.context_length ?? info?.context_length ?? info?.max_total_num_tokens);
      const contextWindow = Number.isSafeInteger(rawCtx) && rawCtx >= 512 ? rawCtx : 32768;
      const reasoning = inferReasoning(modelId);
      const thinkingFormat = inferThinkingFormat(modelId);
      return {
        id: `${engine}:${modelId}`,
        engine,
        engineLabel,
        baseUrl: v1Url,
        api: "openai-completions",
        modelId,
        modelName: modelId,
        loaded: true,
        contextWindow,
        cpuSpillover: false,
        silentTruncationRisk: contextWindow <= 4096,
        reasoning,
        thinkingFormat,
        compat: buildLocalCompatDefaults({ baseUrl: v1Url, engine, modelId, reasoning, thinkingFormat }),
        probeMs,
      };
    });
}

/**
 * Scan all 5 local inference engines concurrently over strict loopback only.
 */
async function scanLocalRadar({
  endpoints = DEFAULT_RADAR_ENDPOINTS,
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  readTimeoutMs = DEFAULT_READ_TIMEOUT_MS,
} = {}) {
  const opts = { connectTimeoutMs, readTimeoutMs };
  const merged = { ...DEFAULT_RADAR_ENDPOINTS, ...(endpoints || {}) };

  // Enforce loopback-only policy on every configured endpoint before issuing any probe.
  for (const [engine, url] of Object.entries(merged)) {
    if (url) assertLoopbackEndpoint(url);
  }

  const tasks = [];
  if (merged.ollama) tasks.push(probeOllama(merged.ollama, opts));
  if (merged.lmstudio) tasks.push(probeLmStudio(merged.lmstudio, opts));
  if (merged.llamacpp) tasks.push(probeLlamaCpp(merged.llamacpp, opts));
  if (merged.vllm) tasks.push(probeOpenAiEngine("vllm", "vLLM", merged.vllm, opts));
  if (merged.sglang) tasks.push(probeOpenAiEngine("sglang", "SGLang", merged.sglang, opts, "/get_model_info"));

  const settled = await Promise.allSettled(tasks);
  const candidates = [];
  for (const res of settled) {
    if (res.status === "fulfilled" && Array.isArray(res.value)) {
      candidates.push(...res.value);
    }
  }

  // Loaded models first, then larger real n_ctx, then engine/name order.
  candidates.sort((a, b) =>
    Number(b.loaded) - Number(a.loaded)
    || (b.contextWindow - a.contextWindow)
    || a.engine.localeCompare(b.engine)
    || a.modelId.localeCompare(b.modelId),
  );
  return candidates;
}

/** Convert a radar candidate into a ready-to-save CustomApiInput with real n_ctx & local compat. */
function candidateToCustomApiInput(candidate) {
  if (!candidate || typeof candidate !== "object") throw new Error("Invalid radar candidate");
  const baseUrl = String(candidate.baseUrl || "").trim();
  assertLoopbackEndpoint(baseUrl);
  const modelId = String(candidate.modelId || "").trim();
  if (!modelId) throw new Error("Radar candidate missing modelId");
  const contextWindow = Number.isSafeInteger(Number(candidate.contextWindow)) && Number(candidate.contextWindow) >= 1024
    ? Number(candidate.contextWindow)
    : 8192;
  const maxTokens = Math.max(512, Math.min(8192, Math.floor(contextWindow / 4)));
  const engineLabel = String(candidate.engineLabel || candidate.engine || "Local").trim();
  const name = `${engineLabel} · ${modelId}`.slice(0, 80);

  return {
    name,
    baseUrl,
    api: "openai-completions",
    modelId,
    modelName: String(candidate.modelName || modelId).slice(0, 120),
    contextWindow,
    maxTokens,
    reasoning: Boolean(candidate.reasoning),
    imageInput: Boolean(candidate.imageInput),
    extendedThinking: Boolean(candidate.reasoning),
    thinkingFormat: candidate.thinkingFormat || inferThinkingFormat(modelId),
    supportsDeveloperRole: false,
    authHeader: false,
    useApiKey: false,
    apiKey: "",
    ...(candidate.compat?.chatTemplateKwargs ? { chatTemplateKwargs: candidate.compat.chatTemplateKwargs } : {}),
  };
}

module.exports = {
  DEFAULT_RADAR_ENDPOINTS,
  DEFAULT_CONNECT_TIMEOUT_MS,
  DEFAULT_READ_TIMEOUT_MS,
  scanLocalRadar,
  candidateToCustomApiInput,
  assertLoopbackEndpoint,
  loopbackJsonRequest,
};
