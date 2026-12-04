import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const { MemoryStore } = require("../electron/memory/store.cjs");
const { buildMemoryInjection, appendMemoryBlock, stripMemoryBlock, estimateTokens } = require("../electron/memory/injector.cjs");
const { extractDurableMemories, persistExtractedMemories } = require("../electron/memory/extractor.cjs");
const { installMemoryDomain } = require("../electron/memory/desktop.cjs");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("MemoryStore persists across restarts with strict project vs global scope isolation", () => {
  const dir = makeTempDir("beichen-mem-scope-");
  const dbPath = path.join(dir, "memory", "beichen-memory.sqlite");
  const projectA = path.join(dir, "project-alpha");
  const projectB = path.join(dir, "project-beta");
  fs.mkdirSync(projectA, { recursive: true });
  fs.mkdirSync(projectB, { recursive: true });

  try {
    const store1 = new MemoryStore(dbPath);
    const globalMem = store1.save({
      scope: "global",
      tier: "semantic",
      kind: "preference",
      title: "Response language",
      content: "Prefer concise Simplified Chinese explanations for architecture reviews.",
      tags: ["style", "zh"],
      pinned: true,
    });
    const projAMem = store1.save({
      scope: "project",
      cwd: projectA,
      tier: "semantic",
      kind: "architecture",
      title: "Alpha SQLite WAL",
      content: "Alpha stores all state in WAL mode SQLite with strict busy_timeout.",
      tags: ["sqlite", "alpha"],
    });
    const projBMem = store1.save({
      scope: "project",
      cwd: projectB,
      tier: "episodic",
      kind: "pitfall",
      title: "Beta Redis Pitfall",
      content: "Never reuse expired pubsub handles in Beta.",
      tags: ["beta"],
    });
    store1.close();

    // Reopen fresh instance to verify durability across restarts
    const store2 = new MemoryStore(dbPath);
    const listA = store2.list({ cwd: projectA, scope: "all" });
    const idsA = listA.nodes.map((n) => n.id);
    assert.ok(idsA.includes(globalMem.id), "project A sees global memory");
    assert.ok(idsA.includes(projAMem.id), "project A sees its own memory");
    assert.ok(!idsA.includes(projBMem.id), "project A must not see project B memory");
    assert.equal(listA.stats.projectCount, 1);
    assert.equal(listA.stats.globalCount, 1);
    assert.equal(listA.stats.pinnedCount, 1);

    const listB = store2.list({ cwd: projectB, scope: "project" });
    assert.deepEqual(listB.nodes.map((n) => n.id), [projBMem.id]);

    store2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("MemoryStore supports deduplicated upsert, Chinese/English FTS5 search, and 1-hop graph expansion", () => {
  const dir = makeTempDir("beichen-mem-fts-");
  const dbPath = path.join(dir, "beichen-memory.sqlite");
  const cwd = path.join(dir, "workspace");
  fs.mkdirSync(cwd, { recursive: true });

  try {
    const store = new MemoryStore(dbPath);

    // Save + upsert by normalized title
    const first = store.save({
      scope: "project",
      cwd,
      kind: "architecture",
      title: "  北辰 记忆图谱架构  ",
      content: "使用 Node 24 内置 node:sqlite FTS5 实现零依赖全文检索。",
      tags: ["sqlite"],
      pinned: true,
    });
    const updated = store.save({
      scope: "project",
      cwd,
      kind: "architecture",
      title: "北辰   记忆图谱架构",
      content: "使用 Node 24 内置 node:sqlite FTS5 与关联边表实现零依赖检索。",
      tags: ["fts5", "memory"],
    });
    assert.equal(updated.id, first.id, "upsert reuses existing memory id");
    assert.equal(updated.pinned, true, "upsert preserves pinned state when omitted");
    assert.ok(updated.tags.includes("sqlite") && updated.tags.includes("fts5"), "upsert merges tags");

    // Second connected node that does NOT contain Chinese query terms directly
    const linkedNode = store.save({
      scope: "project",
      cwd,
      kind: "pitfall",
      title: "Entry Bundle Ceiling",
      content: "Keep MemoryPanel lazy-loaded so the static renderer entry stays under 475 KB.",
      tags: ["vite", "bundle"],
    });

    const edge = store.link({ fromId: first.id, toId: linkedNode.id, relation: "depends_on", weight: 0.95 });
    assert.equal(edge.fromId, first.id);
    assert.equal(edge.toId, linkedNode.id);
    assert.equal(edge.relation, "depends_on");

    // Self-loop must throw
    assert.throws(() => store.link({ fromId: first.id, toId: first.id, relation: "relates_to" }));

    // Chinese FTS5 search matches first node AND pulls in 1-hop linkedNode!
    const zhHits = store.search({ query: "零依赖检索", cwd, scope: "all", includeRelated: true });
    assert.equal(zhHits[0].id, first.id, "Chinese FTS5 ranks direct match first");
    assert.ok(zhHits.some((n) => n.id === linkedNode.id && n.matchedVia === "graph"), "1-hop graph expansion includes connected node");

    // English prefix search + special FTS syntax characters never crash
    const enHits = store.search({ query: "lazy-loaded \"entry\" :* bundle", cwd, scope: "all" });
    assert.ok(enHits.some((n) => n.id === linkedNode.id), "English query with punctuation succeeds safely");

    // Removing source node cascades edges
    const removed = store.remove(first.id);
    assert.equal(removed.ok, true);
    assert.deepEqual(store.listEdgesForIds([first.id, linkedNode.id]), []);

    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildMemoryInjection prioritizes pinned + FTS + 1-hop graph and strictly obeys token budget", () => {
  const dir = makeTempDir("beichen-mem-inject-");
  const dbPath = path.join(dir, "beichen-memory.sqlite");
  const cwd = path.join(dir, "repo");
  fs.mkdirSync(cwd, { recursive: true });

  try {
    const store = new MemoryStore(dbPath);
    const pinned = store.save({
      scope: "project",
      cwd,
      kind: "decision",
      tier: "semantic",
      title: "Zero External Deps",
      content: "All Wave 2 features must run with zero new npm dependencies.",
      pinned: true,
      confidence: 0.98,
    });
    const seed = store.save({
      scope: "project",
      cwd,
      kind: "architecture",
      tier: "semantic",
      title: "Sandbox AppContainer",
      content: "Windows sandbox uses AppContainer and Job Objects to isolate commands.",
      tags: ["sandbox"],
      confidence: 0.9,
    });
    const neighbor = store.save({
      scope: "project",
      cwd,
      kind: "pitfall",
      tier: "episodic",
      title: "Git DACL Lock",
      content: "Always keep .git DACL locked during AppContainer execution.",
      tags: ["security"],
      confidence: 0.9,
    });
    store.link({ fromId: seed.id, toId: neighbor.id, relation: "depends_on", weight: 1.0 });

    // Add several bulky low-priority filler nodes
    for (let i = 0; i < 10; i++) {
      store.save({
        scope: "global",
        kind: "fact",
        tier: "working",
        title: `Bulk Filler Fact ${i}`,
        content: `Repetitive background note number ${i} `.repeat(25),
        confidence: 0.5,
      });
    }

    const budget = 260;
    const preview = buildMemoryInjection({
      store,
      cwd,
      query: "AppContainer sandbox",
      maxTokens: budget,
      trackRecall: true,
    });

    assert.ok(preview.text.startsWith("<beichen_memory "), "formats XML memory block");
    assert.ok(preview.text.endsWith("</beichen_memory>"));
    assert.ok(preview.tokens <= budget, `tokens (${preview.tokens}) must stay within budget (${budget})`);
    assert.equal(estimateTokens(preview.text), preview.tokens);
    assert.ok(preview.nodeIds.includes(pinned.id), "pinned memory included");
    assert.ok(preview.nodeIds.includes(seed.id), "FTS-matched memory included");
    assert.ok(preview.nodeIds.includes(neighbor.id), "1-hop graph neighbor included");
    assert.ok(preview.text.includes(`id:${pinned.id}`), "includes exact node ID provenance");

    // Appending twice replaces previous block cleanly without duplication
    const prompt1 = appendMemoryBlock("Base system prompt.", preview.text);
    const prompt2 = appendMemoryBlock(prompt1, preview.text);
    assert.equal(prompt1, prompt2, "appendMemoryBlock is idempotent");
    assert.equal(stripMemoryBlock(prompt2), "Base system prompt.");

    // Recall counter incremented for injected nodes
    const updatedSeed = store.getById(seed.id);
    assert.equal(updatedSeed.recallCount, 1);
    assert.ok(updatedSeed.lastRecalledAt > 0);

    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("extractDurableMemories extracts explicit directives conservatively without hallucination", () => {
  const dir = makeTempDir("beichen-mem-extract-");
  const cwd = path.join(dir, "repo");
  fs.mkdirSync(cwd, { recursive: true });
  const dbPath = path.join(dir, "beichen-memory.sqlite");

  try {
    const sample = [
      "What database should we use for local search?",
      "请记住：默认用中文回复并保持回答简洁。",
      "架构约定：本项目状态统一持久化在 SQLite WAL 模式中。",
      "Decision: Always run design-kit.test.mjs before committing UI changes.",
      "踩坑：不要在 Electron 渲染层引入 backdrop-filter。",
      "```ts",
      "// Remember: this is inside a code block and must be ignored.",
      "```",
    ].join("\n");

    const extracted = extractDurableMemories({ text: sample, cwd, sessionId: "sess_123" });
    assert.equal(extracted.length, 4, "extracts exactly 4 explicit durable memories");
    assert.equal(extracted[0].scope, "global");
    assert.equal(extracted[0].kind, "preference");
    assert.equal(extracted[1].scope, "project");
    assert.equal(extracted[1].kind, "architecture");
    assert.equal(extracted[2].kind, "decision");
    assert.equal(extracted[3].kind, "pitfall");
    assert.ok(!extracted.some((item) => item.content.includes("code block")), "ignores fenced code blocks");
    assert.ok(!extracted.some((item) => item.content.includes("What database")), "ignores questions");

    const store = new MemoryStore(dbPath);
    const saved = persistExtractedMemories(store, { text: sample, cwd, sessionId: "sess_123" });
    assert.equal(saved.length, 4);
    assert.equal(saved[0].sourceSessionId, "sess_123");
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("installMemoryDomain registers all IPC handlers, notifies windows, binds backend, and disposes cleanly", () => {
  const dir = makeTempDir("beichen-mem-desktop-");
  const cwd = path.join(dir, "project");
  fs.mkdirSync(cwd, { recursive: true });

  const handlers = new Map();
  const sentEvents = [];
  const ipcMain = {
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); },
  };
  const fakeRecord = {
    closed: false,
    config: { cwd, surface: "code", routeTier: "full" },
    window: {
      isDestroyed: () => false,
      webContents: { send: (channel) => sentEvents.push(channel) },
    },
  };
  const windows = new Map([[1, fakeRecord]]);

  try {
    const domain = installMemoryDomain({
      ipcMain,
      userData: dir,
      recordForEvent: () => fakeRecord,
      windows,
      workspaceToolsEnabled: (cfg) => cfg?.surface === "code",
      unpackedPath: (p) => p,
      rootDir: root,
    });

    for (const ch of [
      "memory:list", "memory:search", "memory:save", "memory:update",
      "memory:remove", "memory:link", "memory:inject-preview",
    ]) {
      assert.ok(handlers.has(ch), `handler registered: ${ch}`);
    }

    const fakeEvent = {};
    const node1 = handlers.get("memory:save")(fakeEvent, {
      title: "IPC Test Memory",
      content: "Persisted via desktop registrar.",
      scope: "project",
      kind: "fact",
      pinned: true,
    });
    const node2 = handlers.get("memory:save")(fakeEvent, {
      title: "Linked Memory",
      content: "Connected to IPC Test Memory.",
      scope: "project",
      kind: "entity",
    });
    const edge = handlers.get("memory:link")(fakeEvent, {
      fromId: node1.id,
      toId: node2.id,
      relation: "relates_to",
    });
    assert.equal(edge.fromId, node1.id);
    assert.equal(sentEvents.filter((e) => e === "memory:changed").length, 3);

    const listed = handlers.get("memory:list")(fakeEvent, { scope: "all" });
    assert.equal(listed.nodes.length, 2);
    assert.equal(listed.edges.length, 1);

    const preview = handlers.get("memory:inject-preview")(fakeEvent, { prompt: "IPC Test", tokenBudget: 500 });
    assert.ok(preview.nodeIds.includes(node1.id));
    assert.ok(preview.tokens > 0 && preview.tokens <= 500);

    const updated = handlers.get("memory:update")(fakeEvent, { id: node1.id, pinned: false });
    assert.equal(updated.pinned, false);

    const binding = domain.bindBackend(fakeRecord, { config: fakeRecord.config });
    assert.ok(binding, "bindBackend returns binding for workspace-enabled backend");
    assert.equal(binding.environment.BEICHEN_MEMORY_DATABASE, domain.dbPath);
    assert.deepEqual(binding.tools, ["memory_recall", "memory_save", "memory_forget"]);
    assert.equal(path.basename(binding.extensions[0]), "memory-tools.ts");

    // Non-workspace backend gets undefined
    assert.equal(domain.bindBackend(fakeRecord, { config: { surface: "chatgpt" } }), undefined);

    const removed = handlers.get("memory:remove")(fakeEvent, node2.id);
    assert.equal(removed.ok, true);

    domain.dispose();
    assert.equal(handlers.size, 0, "all IPC handlers cleaned up on dispose");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
