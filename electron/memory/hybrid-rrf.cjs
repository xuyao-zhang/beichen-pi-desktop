"use strict";

/**
 * Offline Hybrid BM25 + Local Loopback Ollama Embedding / Zero-Dep TF-IDF RRF (k=60) Memory Search.
 *
 * Security & offline invariants:
 * - Zero external npm dependencies.
 * - Optional Ollama `/api/embeddings` calls are strictly loopback-only (127.0.0.1 / localhost / ::1)
 *   with a hard <= 800 ms timeout; any failure or non-loopback URL silently falls back to the
 *   zero-dependency bilingual character/word/symbol TF-IDF cosine ranker.
 */

const RRF_K = 60;
const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
const DEFAULT_EMBED_MODEL = "nomic-embed-text";
const DEFAULT_EMBED_TIMEOUT_MS = 800;
const MAX_EMBED_TIMEOUT_MS = 800;
const MAX_CACHE_ENTRIES = 512;

const embeddingCache = new Map();

function isLoopbackUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
    if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) {
      return host.split(".").every((part) => Number(part) >= 0 && Number(part) <= 255);
    }
    return false;
  } catch {
    return false;
  }
}

function cacheGet(key) {
  if (!embeddingCache.has(key)) return undefined;
  const value = embeddingCache.get(key);
  embeddingCache.delete(key);
  embeddingCache.set(key, value);
  return value;
}

function cacheSet(key, vector) {
  if (embeddingCache.has(key)) embeddingCache.delete(key);
  embeddingCache.set(key, vector);
  if (embeddingCache.size > MAX_CACHE_ENTRIES) {
    const oldest = embeddingCache.keys().next().value;
    if (oldest !== undefined) embeddingCache.delete(oldest);
  }
}

function clearEmbeddingCache() {
  embeddingCache.clear();
}

function isValidVector(vec) {
  return Array.isArray(vec) && vec.length >= 4 && vec.every((n) => typeof n === "number" && Number.isFinite(n));
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA <= 0 || normB <= 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Multi-granularity bilingual + code-symbol tokenizer for zero-dependency TF-IDF fallback:
 * - Splits camelCase, snake_case, kebab-case, dot-paths into whole + sub-tokens
 * - Emits character 3-grams for Latin/symbol tokens (handles fuzzy/stem/symbol queries)
 * - Emits CJK unigrams, bigrams, and trigrams for Chinese recall
 */
function tokenizeHybrid(text) {
  if (typeof text !== "string" || !text.trim()) return [];
  const terms = [];

  // Preserve camelCase boundaries before lowercasing
  const camelSplit = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  const lower = camelSplit.toLowerCase();

  // Latin / alphanumeric / code symbols
  const latinRuns = lower.match(/[a-z0-9][a-z0-9_./:-]{0,63}/g) || [];
  for (const raw of latinRuns) {
    const token = raw.replace(/^[._:/-]+|[._:/-]+$/g, "");
    if (!token) continue;
    terms.push(token);

    if (/[_./:-]/.test(token)) {
      for (const part of token.split(/[_./:-]+/)) {
        if (part.length >= 2) terms.push(part);
      }
    }

    // Character 3-grams catch partial identifier/stem/typo matches (e.g. "quant" <-> "quantization")
    const compact = token.replace(/[^a-z0-9]/g, "");
    if (compact.length >= 4 && compact.length <= 32) {
      for (let i = 0; i <= compact.length - 3; i++) {
        terms.push(`g3:${compact.slice(i, i + 3)}`);
      }
    }
  }

  // CJK unigrams + bigrams + trigrams
  const cjkRuns = text.match(/[\u3400-\u9fff\uf900-\ufaff]+/g) || [];
  for (const run of cjkRuns) {
    const chars = Array.from(run);
    for (let i = 0; i < chars.length; i++) {
      terms.push(`c1:${chars[i]}`);
      if (i + 1 < chars.length) {
        terms.push(`c2:${chars[i]}${chars[i + 1]}`);
      }
      if (i + 2 < chars.length) {
        terms.push(`c3:${chars[i]}${chars[i + 1]}${chars[i + 2]}`);
      }
    }
  }

  return terms;
}

function buildWeightedTermFreq(node) {
  const tf = new Map();
  const add = (text, weight) => {
    for (const term of tokenizeHybrid(text)) {
      tf.set(term, (tf.get(term) || 0) + weight);
    }
  };
  add(node?.title || "", 2.0);
  if (Array.isArray(node?.tags) && node.tags.length) add(node.tags.join(" "), 1.8);
  add(node?.content || "", 1.0);
  return tf;
}

/**
 * Zero-dependency TF-IDF cosine similarity ranker over candidate memory nodes.
 */
function tfidfCosineSearch(query, candidates) {
  const queryTerms = tokenizeHybrid(query);
  if (!queryTerms.length || !Array.isArray(candidates) || !candidates.length) return [];

  const docTfs = candidates.map((node) => ({ node, tf: buildWeightedTermFreq(node) }));
  const df = new Map();
  for (const { tf } of docTfs) {
    for (const term of tf.keys()) {
      df.set(term, (df.get(term) || 0) + 1);
    }
  }

  const N = docTfs.length;
  const idf = (term) => Math.log((N + 1) / ((df.get(term) || 0) + 1)) + 1;

  const queryTf = new Map();
  for (const term of queryTerms) {
    queryTf.set(term, (queryTf.get(term) || 0) + 1);
  }

  const queryVec = new Map();
  let queryNormSq = 0;
  for (const [term, count] of queryTf.entries()) {
    // Sublinear TF * IDF, slight extra weight on exact words & CJK bigrams over char 3-grams
    const typeBoost = term.startsWith("g3:") ? 0.55 : (term.startsWith("c1:") ? 0.65 : 1.0);
    const w = (1 + Math.log(count)) * idf(term) * typeBoost;
    queryVec.set(term, w);
    queryNormSq += w * w;
  }
  const queryNorm = Math.sqrt(queryNormSq);
  if (queryNorm <= 0) return [];

  const scored = [];
  for (const { node, tf } of docTfs) {
    let dot = 0;
    let docNormSq = 0;
    for (const [term, count] of tf.entries()) {
      const typeBoost = term.startsWith("g3:") ? 0.55 : (term.startsWith("c1:") ? 0.65 : 1.0);
      const w = (1 + Math.log(count)) * idf(term) * typeBoost;
      docNormSq += w * w;
      const qw = queryVec.get(term);
      if (qw !== undefined) dot += qw * w;
    }
    if (dot <= 0 || docNormSq <= 0) continue;
    const score = dot / (queryNorm * Math.sqrt(docNormSq));
    if (score > 0.01) {
      scored.push({ id: node.id, node, score: Number(score.toFixed(6)) });
    }
  }

  scored.sort((a, b) => (b.score - a.score) || ((b.node.confidence || 0) - (a.node.confidence || 0)));
  return scored;
}

async function fetchOllamaEmbedding(text, {
  ollamaUrl = DEFAULT_OLLAMA_URL,
  model = DEFAULT_EMBED_MODEL,
  timeoutMs = DEFAULT_EMBED_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!isLoopbackUrl(ollamaUrl)) return null;
  if (typeof fetchImpl !== "function") return null;

  const clampedTimeout = Math.max(50, Math.min(MAX_EMBED_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_EMBED_TIMEOUT_MS));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), clampedTimeout);
  if (typeof timer.unref === "function") timer.unref();

  try {
    const endpoint = `${ollamaUrl.replace(/\/+$/, "")}/api/embeddings`;
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: String(text || "").slice(0, 4000) }),
      signal: controller.signal,
    });
    if (!response || !response.ok) return null;
    const data = await response.json();
    const vec = Array.isArray(data?.embedding)
      ? data.embedding
      : (Array.isArray(data?.embeddings?.[0]) ? data.embeddings[0] : null);
    return isValidVector(vec) ? vec : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function ollamaCosineSearch(query, candidates, options = {}) {
  const {
    ollamaUrl = process.env.BEICHEN_OLLAMA_URL || DEFAULT_OLLAMA_URL,
    embedModel = process.env.BEICHEN_OLLAMA_EMBED_MODEL || DEFAULT_EMBED_MODEL,
    timeoutMs = DEFAULT_EMBED_TIMEOUT_MS,
    fetchImpl = globalThis.fetch,
    embedFn = null,
  } = options;

  if (!embedFn && !isLoopbackUrl(ollamaUrl)) return null;

  const deadline = Date.now() + Math.max(50, Math.min(MAX_EMBED_TIMEOUT_MS, Number(timeoutMs) || DEFAULT_EMBED_TIMEOUT_MS));
  const embedText = async (text) => {
    const remaining = deadline - Date.now();
    if (remaining <= 20) return null;
    if (typeof embedFn === "function") {
      try {
        const vec = await Promise.race([
          Promise.resolve(embedFn(text)),
          new Promise((resolve) => {
            const t = setTimeout(() => resolve(null), remaining);
            if (typeof t.unref === "function") t.unref();
          }),
        ]);
        return isValidVector(vec) ? vec : null;
      } catch {
        return null;
      }
    }
    return fetchOllamaEmbedding(text, { ollamaUrl, model: embedModel, timeoutMs: remaining, fetchImpl });
  };

  const queryVec = await embedText(query);
  if (!queryVec) return null;

  // Cap per-query candidate embeddings so total latency stays well within the 800ms budget.
  const pool = candidates.slice(0, 48);
  const scored = [];
  for (const node of pool) {
    const cacheKey = `${embedModel}:${node.id}:${node.updatedAt || 0}`;
    let docVec = embedFn ? undefined : cacheGet(cacheKey);
    if (!docVec) {
      const docText = `${node.title || ""}\n${(node.tags || []).join(" ")}\n${node.content || ""}`.trim();
      docVec = await embedText(docText);
      if (!docVec) {
        // If Ollama timed out or disconnected mid-batch, fall back cleanly to TF-IDF.
        return null;
      }
      if (!embedFn) cacheSet(cacheKey, docVec);
    }
    const sim = cosineSimilarity(queryVec, docVec);
    if (sim > 0.05) {
      scored.push({ id: node.id, node, score: Number(sim.toFixed(6)) });
    }
  }

  scored.sort((a, b) => (b.score - a.score) || ((b.node.confidence || 0) - (a.node.confidence || 0)));
  return scored;
}

/**
 * Reciprocal Rank Fusion (Cormack et al., SIGIR 2009) with k = 60.
 * Combines arbitrary ranked lists of `{ id, score? }` into one unified ranking.
 */
function rrfFuse(rankings, { k = RRF_K, weights = [] } = {}) {
  const safeK = Number.isFinite(k) && k > 0 ? k : RRF_K;
  const scores = new Map();
  const ranksById = new Map();

  for (let listIdx = 0; listIdx < rankings.length; listIdx++) {
    const list = rankings[listIdx] || [];
    const weight = typeof weights[listIdx] === "number" && Number.isFinite(weights[listIdx]) ? weights[listIdx] : 1.0;
    for (let rank = 0; rank < list.length; rank++) {
      const item = list[rank];
      const id = typeof item === "string" ? item : item?.id;
      if (!id) continue;
      const contribution = weight / (safeK + rank + 1);
      scores.set(id, (scores.get(id) || 0) + contribution);
      if (!ranksById.has(id)) ranksById.set(id, new Array(rankings.length).fill(null));
      const ranks = ranksById.get(id);
      if (ranks[listIdx] === null) ranks[listIdx] = rank + 1;
    }
  }

  return Array.from(scores.entries())
    .map(([id, score]) => ({
      id,
      rrfScore: Number(score.toFixed(6)),
      ranks: ranksById.get(id),
    }))
    .sort((a, b) => b.rrfScore - a.rrfScore);
}

/**
 * Hybrid memory search wired into `electron/memory/desktop.cjs`:
 * 1. Runs SQLite FTS5 BM25 search via `store.search(...)`
 * 2. Runs optional loopback Ollama `/api/embeddings` cosine search (<= 800 ms)
 *    OR falls back automatically to zero-dep bilingual TF-IDF cosine search
 * 3. Fuses both rankings with Reciprocal Rank Fusion (k = 60)
 */
async function hybridSearch(input = {}) {
  const {
    store,
    cwd = "",
    query = "",
    scope = "all",
    kind = "",
    tier = "",
    limit = 20,
    includeRelated = true,
    trackRecall = false,
    ollamaUrl = process.env.BEICHEN_OLLAMA_URL || DEFAULT_OLLAMA_URL,
    embedModel = process.env.BEICHEN_OLLAMA_EMBED_MODEL || DEFAULT_EMBED_MODEL,
    timeoutMs = DEFAULT_EMBED_TIMEOUT_MS,
    disableOllama = false,
    fetchImpl = globalThis.fetch,
    embedFn = null,
  } = input;

  if (!store || typeof store.search !== "function") {
    throw new Error("hybrid_search_store_required");
  }

  const trimmedQuery = typeof query === "string" ? query.trim() : "";
  const safeLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 20));
  if (!trimmedQuery) {
    return store.search({ cwd, query: "", scope, kind, tier, limit: safeLimit, includeRelated, trackRecall });
  }

  // 1. Lexical BM25 search via SQLite FTS5
  const bm25Results = store.search({
    cwd,
    query: trimmedQuery,
    scope,
    kind,
    tier,
    limit: Math.max(safeLimit * 3, 40),
    includeRelated,
    trackRecall: false,
  });

  // 2. Build full scope-filtered candidate pool so semantic search recovers items BM25 missed
  const nodeById = new Map();
  for (const node of bm25Results) nodeById.set(node.id, node);
  if (typeof store.list === "function") {
    const listed = store.list({ cwd, scope, kind, tier, query: "", limit: 250 });
    for (const node of listed?.nodes || []) {
      if (!nodeById.has(node.id)) nodeById.set(node.id, node);
    }
  }
  const candidates = Array.from(nodeById.values());
  if (!candidates.length) return [];

  // 3. Semantic ranker: loopback Ollama embeddings (<= 800 ms) -> automatic TF-IDF cosine fallback
  let semanticResults = null;
  let retrievalMode = "bm25+tfidf";
  if (!disableOllama) {
    semanticResults = await ollamaCosineSearch(trimmedQuery, candidates, {
      ollamaUrl,
      embedModel,
      timeoutMs,
      fetchImpl,
      embedFn,
    });
    if (semanticResults && semanticResults.length > 0) {
      retrievalMode = "bm25+ollama";
    }
  }

  if (!semanticResults) {
    semanticResults = tfidfCosineSearch(trimmedQuery, candidates);
    retrievalMode = "bm25+tfidf";
  }

  const semanticScoreById = new Map(semanticResults.map((item) => [item.id, item.score]));

  // 4. Reciprocal Rank Fusion (k = 60)
  const fused = rrfFuse([bm25Results, semanticResults], { k: RRF_K, weights: [1.0, 1.0] });
  const ranked = fused
    .map((entry) => {
      const node = nodeById.get(entry.id);
      if (!node) return null;
      const pinBoost = node.pinned ? 0.002 : 0;
      const confBoost = (Number(node.confidence) || 0.85) * 0.0005;
      return {
        ...node,
        rrfScore: Number((entry.rrfScore + pinBoost + confBoost).toFixed(6)),
        bm25Rank: entry.ranks[0],
        semanticRank: entry.ranks[1],
        semanticScore: semanticScoreById.get(entry.id) ?? 0,
        retrievalMode,
      };
    })
    .filter(Boolean)
    .sort((a, b) => (b.rrfScore - a.rrfScore) || ((b.semanticScore || 0) - (a.semanticScore || 0)) || ((b.updatedAt || 0) - (a.updatedAt || 0)))
    .slice(0, safeLimit);

  if (trackRecall && ranked.length > 0 && typeof store.recordRecall === "function") {
    store.recordRecall(ranked.map((n) => n.id));
  }

  return ranked;
}

module.exports = {
  RRF_K,
  DEFAULT_OLLAMA_URL,
  DEFAULT_EMBED_MODEL,
  DEFAULT_EMBED_TIMEOUT_MS,
  isLoopbackUrl,
  cosineSimilarity,
  tokenizeHybrid,
  tfidfCosineSearch,
  ollamaCosineSearch,
  rrfFuse,
  hybridSearch,
  clearEmbeddingCache,
};
