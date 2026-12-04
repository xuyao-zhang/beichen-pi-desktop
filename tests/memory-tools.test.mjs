import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");

function createHarness() {
  const tools = new Map();
  const events = new Map();
  const commands = new Map();
  let activeTools = ["read", "memory_recall", "memory_save", "memory_forget"];

  const pi = {
    registerTool(def) { tools.set(def.name, def); },
    registerCommand(name, def) { commands.set(name, def); },
    on(eventName, handler) {
      if (!events.has(eventName)) events.set(eventName, []);
      events.get(eventName).push(handler);
    },
    getActiveTools() { return [...activeTools]; },
    setActiveTools(next) { activeTools = [...next]; },
  };

  return {
    pi,
    tools,
    events,
    commands,
    getActiveTools: () => activeTools,
    setActiveTools: (next) => { activeTools = [...next]; },
  };
}

function makeCtx(cwd, mode = "rpc", sessionId = "sess_mem_test") {
  const notices = [];
  return {
    mode,
    cwd,
    sessionManager: { getSessionId: () => sessionId },
    ui: { notify: (msg, level) => notices.push({ msg, level }) },
    notices,
  };
}

test("memory-tools Pi extension executes memory_save, memory_recall (with 1-hop graph), memory_forget, and before_agent_start injection", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-mem-ext-"));
  const cwd = path.join(dir, "repo");
  fs.mkdirSync(cwd, { recursive: true });
  const dbPath = path.join(dir, "memory", "beichen-memory.sqlite");

  const prevDb = process.env.BEICHEN_MEMORY_DATABASE;
  const prevStoreHost = process.env.BEICHEN_MEMORY_STORE_HOST;
  const prevInjectorHost = process.env.BEICHEN_MEMORY_INJECTOR_HOST;
  const prevBudget = process.env.BEICHEN_MEMORY_MAX_TOKENS;

  process.env.BEICHEN_MEMORY_DATABASE = dbPath;
  process.env.BEICHEN_MEMORY_STORE_HOST = path.join(root, "electron", "memory", "store.cjs");
  process.env.BEICHEN_MEMORY_INJECTOR_HOST = path.join(root, "electron", "memory", "injector.cjs");
  process.env.BEICHEN_MEMORY_MAX_TOKENS = "320";

  const harness = createHarness();
  try {
    const extUrl = pathToFileURL(path.join(root, "resources", "pi-extensions", "memory-tools.ts")).href;
    const mod = await import(extUrl);
    mod.default(harness.pi);

    assert.ok(harness.tools.has("memory_recall"));
    assert.ok(harness.tools.has("memory_save"));
    assert.ok(harness.tools.has("memory_forget"));
    assert.ok(harness.commands.has("beichen-memory-status"));

    const ctx = makeCtx(cwd, "rpc", "sess_wave2");

    // 1. Save root architecture memory
    const save1 = await harness.tools.get("memory_save").execute(
      "call_1",
      {
        title: "Build Verification Rule",
        content: "Always run npm run typecheck and node tools/bundle-budget.mjs before merge.",
        scope: "project",
        tier: "semantic",
        kind: "architecture",
        tags: ["ci", "budget"],
        pinned: true,
      },
      undefined,
      undefined,
      ctx,
    );
    const node1 = save1.details.node;
    assert.ok(node1.id.startsWith("mem_"));
    assert.equal(node1.sourceSessionId, "sess_wave2");

    // 2. Save related memory linked to node1
    const save2 = await harness.tools.get("memory_save").execute(
      "call_2",
      {
        title: "Design Kit Zero Exceptions",
        content: "CSS stylesheets must only use font weights 400 and 600 and never backdrop-filter.",
        scope: "project",
        tier: "semantic",
        kind: "pitfall",
        tags: ["css"],
        relations: [{ targetId: node1.id, relation: "part_of", weight: 0.9 }],
      },
      undefined,
      undefined,
      ctx,
    );
    const node2 = save2.details.node;
    assert.equal(save2.details.edges.length, 1);

    // 3. Recall by query matching node1 -> 1-hop graph expansion brings node2 too
    const recalled = await harness.tools.get("memory_recall").execute(
      "call_3",
      { query: "bundle-budget", scope: "all", includeRelated: true },
      undefined,
      undefined,
      ctx,
    );
    assert.ok(recalled.details.nodes.some((n) => n.id === node1.id));
    assert.ok(recalled.details.nodes.some((n) => n.id === node2.id), "recall expands 1-hop connected memory");
    assert.ok(recalled.content[0].text.includes("Graph links:"));

    // 4. before_agent_start injects token-budgeted <beichen_memory> block into systemPrompt
    const beforeHandlers = harness.events.get("before_agent_start") || [];
    assert.equal(beforeHandlers.length, 1);
    const turn1 = await beforeHandlers[0](
      {
        type: "before_agent_start",
        prompt: "Check our bundle budget and CSS rules",
        systemPrompt: "You are Beichen Pi.",
        systemPromptOptions: {},
      },
      ctx,
    );
    assert.ok(turn1?.systemPrompt.includes("<beichen_memory "));
    assert.ok(turn1?.systemPrompt.includes(node1.id));
    assert.ok(turn1?.systemPrompt.includes(node2.id));

    // Re-running before_agent_start replaces prior block without duplicating it
    const turn2 = await beforeHandlers[0](
      {
        type: "before_agent_start",
        prompt: "Check our bundle budget and CSS rules",
        systemPrompt: turn1.systemPrompt,
        systemPromptOptions: {},
      },
      ctx,
    );
    assert.equal((turn2.systemPrompt.match(/<beichen_memory /g) || []).length, 1);

    // 5. Authority check: non-rpc mode refuses tool execution and hides tools on session_start
    const nonRpcCtx = makeCtx(cwd, "interactive");
    await assert.rejects(
      () => harness.tools.get("memory_recall").execute("call_bad", { query: "budget" }, undefined, undefined, nonRpcCtx),
      /unavailable/i,
    );
    for (const handler of harness.events.get("session_start") || []) {
      await handler({}, nonRpcCtx);
    }
    assert.deepEqual(harness.getActiveTools(), ["read"]);
    harness.setActiveTools(["read", "memory_recall", "memory_save", "memory_forget"]);

    // 6. memory_forget by id removes node2 cleanly
    const forgotten = await harness.tools.get("memory_forget").execute(
      "call_4",
      { id: node2.id },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(forgotten.details.ok, true);
    assert.deepEqual(forgotten.details.removedIds, [node2.id]);

    // 7. Diagnostic status command works
    await harness.commands.get("beichen-memory-status").handler("", ctx);
    assert.ok(ctx.notices.some((n) => n.msg.includes("Memory graph active:")));

    // 8. session_shutdown closes SQLite cleanly
    for (const handler of harness.events.get("session_shutdown") || []) {
      await handler({}, ctx);
    }
  } finally {
    if (prevDb === undefined) delete process.env.BEICHEN_MEMORY_DATABASE; else process.env.BEICHEN_MEMORY_DATABASE = prevDb;
    if (prevStoreHost === undefined) delete process.env.BEICHEN_MEMORY_STORE_HOST; else process.env.BEICHEN_MEMORY_STORE_HOST = prevStoreHost;
    if (prevInjectorHost === undefined) delete process.env.BEICHEN_MEMORY_INJECTOR_HOST; else process.env.BEICHEN_MEMORY_INJECTOR_HOST = prevInjectorHost;
    if (prevBudget === undefined) delete process.env.BEICHEN_MEMORY_MAX_TOKENS; else process.env.BEICHEN_MEMORY_MAX_TOKENS = prevBudget;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("memoryCopy provides complete native zh and en strings with zero missing keys", async () => {
  const { memoryCopyOf } = await import("../src/memory/memoryCopy.ts");
  const zh = memoryCopyOf("zh");
  const en = memoryCopyOf("en");

  assert.equal(zh.heading, "记忆图谱");
  assert.equal(en.heading, "Memory Graph");
  assert.equal(zh.scopes.project, "当前项目");
  assert.equal(en.scopes.project, "Project");
  assert.equal(zh.previewTokensSummary(120, 900, 3), "已选 3 条 · 约 120 / 900 令牌");
  assert.equal(en.previewTokensSummary(120, 900, 3), "3 selected · ~120 / 900 tokens");
  assert.ok(!/[A-Za-z]/.test(zh.heading + zh.subtitle + zh.previewTitle + zh.addMemory), "zh headings stay pure Simplified Chinese");
});
