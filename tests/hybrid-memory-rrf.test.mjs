import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const { MemoryStore } = require("../electron/memory/store.cjs");
const { installMemoryDomain } = require("../electron/memory/desktop.cjs");
const {
  RRF_K,
  clearEmbeddingCache,
  hybridSearch,
  isLoopbackUrl,
  rrfFuse,
} = require("../electron/memory/hybrid-rrf.cjs");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listenLocal(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("rrfFuse computes exact k=60 Reciprocal Rank Fusion and isLoopbackUrl enforces strict loopback-only security", () => {
  assert.equal(RRF_K, 60);
  const fused = rrfFuse([
    [{ id: "docA" }, { id: "docB" }, { id: "docC" }],
    [{ id: "docB" }, { id: "docD" }, { id: "docA" }],
  ]);
  // docA: 1/61 + 1/63, docB: 1/62 + 1/61 => docB has slightly higher RRF than docA, both beat single-list docC/docD
  assert.equal(fused[0].id, "docB");
  assert.equal(fused[1].id, "docA");
  const expectedDocB = Number((1 / 62 + 1 / 61).toFixed(6));
  assert.equal(fused[0].rrfScore, expectedDocB);
  assert.deepEqual(fused[0].ranks, [2, 1]);

  // Strict loopback-only enforcement
  assert.equal(isLoopbackUrl("http://127.0.0.1:11434"), true);
  assert.equal(isLoopbackUrl("http://localhost:11434"), true);
  assert.equal(isLoopbackUrl("http://[::1]:11434"), true);
  assert.equal(isLoopbackUrl("https://api.openai.com/v1"), false);
  assert.equal(isLoopbackUrl("http://192.168.1.25:11434"), false);
  assert.equal(isLoopbackUrl("http://user:pass@127.0.0.1:11434"), false);
  assert.equal(isLoopbackUrl("file:///etc/hosts"), false);
});

test("hybridSearch zero-dep TF-IDF RRF fallback beats BM25-only recall on mixed zh/en & code-symbol queries when Ollama is offline", async () => {
  const dir = makeTempDir("beichen-rrf-tfidf-");
  const dbPath = path.join(dir, "memory.sqlite");
  const cwd = path.join(dir, "repo");
  fs.mkdirSync(cwd, { recursive: true });

  let store;
  try {
    store = new MemoryStore(dbPath);
    const kvMem = store.save({
      scope: "project",
      cwd,
      kind: "architecture",
      title: "Ollama KV Quantization Guard",
      content: "Enable q8_0 KV-cache quantization when GPU VRAM approaches 85% to prevent silent num_ctx truncation and RAM spill.",
      tags: ["ollama", "vram", "q8_0"],
    });
    const xrayMem = store.save({
      scope: "project",
      cwd,
      kind: "architecture",
      title: "上下文透视 ContextXRayPopover 组件",
      content: "使用非破坏性指令账本管理 Zone 0 静态前缀与可逆掩码折叠，绝不修改原始 JSONL 历史。",
      tags: ["context-xray", "masking"],
    });
    store.save({
      scope: "project",
      cwd,
      kind: "fact",
      title: "Sidebar Width Default",
      content: "Default sidebar width is 248px in tokens.css.",
      tags: ["layout"],
    });

    // Query with mid-identifier camelCase sub-token ("popover") + unindexed stem ("non-destruct")
    // where FTS5 prefix match + contiguous LIKE return 0, while TF-IDF camelCase + 3-gram RRF recovers xrayMem #1!
    const bm25Only = store.search({ cwd, query: "popover nondestruct", scope: "all" });
    assert.equal(bm25Only.length, 0, "BM25+LIKE alone misses mid-identifier camelCase query 'popover nondestruct'");

    const hybridHits = await hybridSearch({
      store,
      cwd,
      query: "popover nondestruct",
      scope: "all",
      disableOllama: true,
    });
    assert.ok(hybridHits.length >= 1, "hybrid TF-IDF RRF recovers ContextXRayPopover memory");
    assert.equal(hybridHits[0].id, xrayMem.id);
    assert.equal(hybridHits[0].retrievalMode, "bm25+tfidf");
    assert.ok(hybridHits[0].rrfScore > 0);

    // Query with partial stem "quantiz" + symbol "q8_0" -> TF-IDF char 3-grams + BM25 rank kvMem #1
    const quantHits = await hybridSearch({
      store,
      cwd,
      query: "quantiz vram q8_0",
      scope: "all",
      ollamaUrl: "https://non-loopback.example.com", // non-loopback rejected fail-closed -> TF-IDF fallback
    });
    assert.equal(quantHits[0].id, kvMem.id);
    assert.equal(quantHits[0].retrievalMode, "bm25+tfidf");
  } finally {
    try { store?.close(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("hybridSearch combines BM25 + loopback Ollama /api/embeddings cosine similarity via RRF (k=60)", async () => {
  const dir = makeTempDir("beichen-rrf-ollama-");
  const dbPath = path.join(dir, "memory.sqlite");
  const cwd = path.join(dir, "repo");
  fs.mkdirSync(cwd, { recursive: true });
  clearEmbeddingCache();

  let embedCalls = 0;
  const mock = await listenLocal((req, res) => {
    if (req.method === "POST" && req.url === "/api/embeddings") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        embedCalls++;
        const parsed = JSON.parse(body || "{}");
        const prompt = String(parsed.prompt || "").toLowerCase();
        // Deterministic semantic vectors: GPU/VRAM/memory-spill cluster vs UI theme cluster
        const vec = /gpu|vram|显卡|spill|overflow|oom/.test(prompt)
          ? [0.95, 0.25, 0.05, 0.01]
          : (/theme|palette|颜色|color/.test(prompt)
            ? [0.05, 0.1, 0.96, 0.2]
            : [0.2, 0.2, 0.2, 0.9]);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ embedding: vec }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  let store;
  try {
    store = new MemoryStore(dbPath);
    const vramDoc = store.save({
      scope: "project",
      cwd,
      kind: "pitfall",
      title: "RTX VRAM Overflow Mitigation",
      content: "When GPU VRAM fills up, switch KV cache to q8_0 to stop system RAM spill.",
      tags: ["gpu"],
    });
    store.save({
      scope: "project",
      cwd,
      kind: "preference",
      title: "Warm Obsidian Palette",
      content: "Theme palette uses warm charcoal and terracotta accents.",
      tags: ["theme"],
    });

    // Pure Chinese semantic query with ZERO English lexical overlap with vramDoc!
    const hits = await hybridSearch({
      store,
      cwd,
      query: "显卡不够用怎么办",
      scope: "all",
      ollamaUrl: mock.url,
      timeoutMs: 800,
    });

    assert.ok(embedCalls >= 3, "invoked loopback Ollama /api/embeddings");
    assert.equal(hits[0].id, vramDoc.id, "Ollama embedding cosine similarity surfaces semantically matching VRAM doc #1");
    assert.equal(hits[0].retrievalMode, "bm25+ollama");
    assert.ok(hits[0].semanticScore > 0.9);
    assert.ok(hits[0].rrfScore > 0);
  } finally {
    try { store?.close(); } catch { /* ignore */ }
    await closeServer(mock.server);
    clearEmbeddingCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("hybridSearch enforces strict <= 800ms Ollama timeout and falls back seamlessly to TF-IDF, wired through installMemoryDomain", async () => {
  const dir = makeTempDir("beichen-rrf-timeout-");
  const cwd = path.join(dir, "repo");
  fs.mkdirSync(cwd, { recursive: true });
  clearEmbeddingCache();

  // Slow hanging server (> 2s) to verify <= 800ms abort & clean fallback
  const slowTimers = [];
  const slow = await listenLocal((_req, res) => {
    const timer = setTimeout(() => {
      try {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ embedding: [1, 0, 0, 0] }));
      } catch { /* socket already aborted */ }
    }, 2_500);
    if (typeof timer.unref === "function") timer.unref();
    slowTimers.push(timer);
  });

  const handlers = new Map();
  const ipcMain = {
    handle(ch, fn) { handlers.set(ch, fn); },
    removeHandler(ch) { handlers.delete(ch); },
  };

  try {
    const domain = installMemoryDomain({
      ipcMain,
      userData: dir,
      recordForEvent: () => ({ config: { cwd } }),
      windows: new Map(),
      workspaceToolsEnabled: () => false,
      unpackedPath: (p) => p,
      rootDir: root,
    });

    const saved = domain.store.save({
      scope: "project",
      cwd,
      kind: "decision",
      title: "SQLite WAL Concurrency",
      content: "Always set busy_timeout on SQLite WAL connections.",
      tags: ["sqlite"],
    });

    const started = Date.now();
    const hits = await domain.hybridSearch({
      cwd,
      query: "SQLite busy_timeout",
      scope: "all",
      ollamaUrl: slow.url,
      timeoutMs: 250,
    });
    const elapsed = Date.now() - started;

    assert.ok(elapsed < 1_200, `aborted slow Ollama quickly (took ${elapsed}ms)`);
    assert.equal(hits[0].id, saved.id);
    assert.equal(hits[0].retrievalMode, "bm25+tfidf", "cleanly fell back to zero-dep TF-IDF on timeout");

    domain.dispose();
  } finally {
    for (const timer of slowTimers) clearTimeout(timer);
    await closeServer(slow.server);
    clearEmbeddingCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
