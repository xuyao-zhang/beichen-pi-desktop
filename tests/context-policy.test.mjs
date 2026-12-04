import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { estimateMessageTokens, estimateTextTokens, getContextBudget, isLocalModelEndpoint } from "../resources/pi-extensions/context-budget.ts";
import contextModes, { transformContextForMode } from "../resources/pi-extensions/context-modes.ts";
import { compactToolEvidence, RECALL_TOOL, recallToolPage } from "../resources/pi-extensions/tool-evidence-context.ts";

function user(content, timestamp = 1) {
  return { role: "user", content, timestamp };
}

function toolPair(toolName, id, args, output, { isError = false } = {}) {
  return [
    {
      role: "assistant",
      stopReason: "toolUse",
      content: [
        { type: "thinking", thinking: "reasoning", thinkingSignature: `signature-${id}` },
        { type: "toolCall", name: toolName, id, arguments: args, thoughtSignature: `call-${id}` },
      ],
    },
    {
      role: "toolResult",
      toolCallId: id,
      toolName,
      content: typeof output === "string" ? [{ type: "text", text: output }] : output,
      isError,
      timestamp: 2,
      details: { raw: true },
    },
  ];
}

const completion = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Finished." }] };
const filler = "Generated telemetry row without a match.\n".repeat(350);
const localModel = { baseUrl: "http://127.0.0.1:8080/v1", contextWindow: 128_000, maxTokens: 16_384 };

test("automatic policy recognises local literal endpoints and reserves model output room", () => {
  for (const url of [
    "http://localhost:11434/v1", "https://localhost./api", "http://127.2.3.4/v1", "http://10.1.2.3",
    "http://172.31.0.2", "http://192.168.1.2", "https://[::1]/", "http://[fd01:1234::abcd]", "http://[::ffff:192.168.1.2]",
  ]) assert.ok(isLocalModelEndpoint(url), url);

  for (const url of [
    "file://localhost/models", "http://localhost.example.com", "http://localhost@host.example", "http://172.32.0.2",
    "http://100.64.0.3", "http://[::ffff:8.8.8.8]", "https://api.example/v1", "http://192.168.1.2.example", "invalid",
  ]) assert.equal(isLocalModelEndpoint(url), false, url);

  assert.deepEqual(getContextBudget(undefined, undefined, localModel), { contextWindow: 128_000, targetTokens: 65_536 });
  assert.deepEqual(getContextBudget("auto", "99999999", localModel), { contextWindow: 128_000, targetTokens: 107_520 });
  assert.equal(getContextBudget("on", "200000", { ...localModel, contextWindow: 8_192, maxTokens: 2_048 }).targetTokens, 4_096);
  assert.equal(getContextBudget("off", "12000", localModel), undefined);
  assert.equal(getContextBudget("auto", "12000", { ...localModel, baseUrl: "https://example.com" }), undefined);
  assert.equal(getContextBudget("on", "12000", { ...localModel, baseUrl: "https://example.com" }).targetTokens, 12_000);
  assert.equal(getContextBudget("on", "3.5", localModel).targetTokens, 65_536);
  assert.equal(getContextBudget("on", "1000", { ...localModel, contextWindow: 0 }), undefined);
});

test("completed low-value results yield before relevant, active and project-instruction evidence", () => {
  const oldNoise = toolPair("ls", "old", { path: "tmp" }, filler);
  const important = toolPair("powershell", "important", { command: "npm test workerQueue" }, filler + "TEST FAILED workerQueue");
  const instructions = toolPair("read", "rules", { path: "C:\\workspace\\AGENTS.override.md" }, filler + "project rules");
  const active = toolPair("read", "active", { path: "src/workerQueue.ts" }, filler);
  const messages = [user("previous constraints"), ...oldNoise, ...important, ...instructions, completion, user("Continue workerQueue"), ...active];
  const original = structuredClone(messages);
  const fixedTokens = 700;
  const total = messages.reduce((sum, message) => sum + estimateMessageTokens(message), fixedTokens);
  const target = total - 1_600;

  const result = compactToolEvidence(messages, fixedTokens, target, (message) => message.toolCallId);
  assert.equal(result.estimatedBefore, total);
  assert.ok(result.estimatedAfter <= target);
  assert.equal(result.compactedResults, 1);
  assert.match(result.messages[2].content[0].text, /entry_id "old"/);
  for (const index of [0, 1, 3, 4, 5, 6, 7, 8, 9, 10]) assert.equal(result.messages[index], messages[index]);
  assert.deepEqual(messages, original);
  assert.deepEqual(compactToolEvidence(messages, fixedTokens, target, (message) => message.toolCallId), result);
});

test("a large first-turn tool result uses a deeper extract while keeping its call, image and non-plain content", () => {
  const log = "CLI START\n" + filler + "src/workerQueue.ts:31 ERROR queueLockInvariant failed\n" + filler + "CLI DONE 🧭";
  const [assistant, result] = toolPair("powershell", "call-1", { command: "npm test queueLockInvariant" }, [
    { type: "text", text: log },
    { type: "image", data: "image-content", mimeType: "image/png" },
    { type: "extension-payload", contents: { version: 1 } },
    { type: "text", text: "signed unchanged with provider metadata", textSignature: "tool-sig" },
  ], { isError: true });
  const messages = [user("Fix queueLockInvariant and preserve these exact requirements."), assistant, result];
  const original = structuredClone(messages);
  const compacted = compactToolEvidence(messages, 300, 2_600, () => "entry1");
  const output = compacted.messages[2];
  const excerpt = output.content[0].text;

  assert.ok(compacted.estimatedAfter <= 2_600);
  assert.ok(estimateTextTokens(excerpt) <= 768);
  assert.match(excerpt, /entry_id "entry1" and block 0/);
  assert.match(excerpt, /CLI START/);
  assert.match(excerpt, /src\/workerQueue\.ts:31 ERROR queueLockInvariant failed/);
  assert.match(excerpt, /CLI DONE 🧭/);
  assert.equal(compacted.messages[0], messages[0]);
  assert.equal(compacted.messages[1], assistant);
  assert.deepEqual(output.content.slice(1), result.content.slice(1));
  assert.deepEqual({ ...output, content: result.content }, result);
  assert.deepEqual(messages, original);
});

test("missing recovery and immutable context fail open", () => {
  const instruction = toolPair("read", "rules", { path: ".github/copilot-instructions.md" }, filler);
  const unknownTool = toolPair("custom-repo-instructions", "custom", {}, filler);
  const active = toolPair("read", "active", { path: "src/module.ts" }, filler);
  const newestUser = user("Immutable user instructions. ".repeat(500));
  const messages = [newestUser, ...instruction, ...unknownTool, ...active];

  for (const findOriginal of [undefined, () => undefined]) {
    const result = compactToolEvidence(messages, 1_000, 1_024, findOriginal);
    assert.equal(result.messages, messages);
    assert.equal(result.estimatedBefore, result.estimatedAfter);
    assert.ok(result.estimatedAfter > 1_024);
  }
  const result = compactToolEvidence(messages, 1_000, 1_024, () => "valid");
  assert.equal(result.compactedResults, 1);
  assert.equal(result.messages[0], newestUser);
  assert.equal(result.messages[2], instruction[1]);
  assert.equal(result.messages[4], unknownTool[1]);
  assert.ok(result.estimatedAfter > 1_024);
});

test("huge mixed-script lines have bounded previews and exact UTF-16 paging", () => {
  const chunk = "测试🧭output_".repeat(200_000);
  const text = "LOG START\n" + chunk + "\nTRACEBACK visible after generated data\nOUTPUT END 🧭";
  const messages = [user("Traceback and ending"), ...toolPair("read", "big", { path: "logs/output.log" }, text)];
  const view = compactToolEvidence(messages, 300, 4_000, () => "big_result");
  const excerpt = view.messages[2].content[0].text;
  assert.ok(view.estimatedAfter <= 4_000);
  assert.ok(excerpt.length < 6_144);
  assert.match(excerpt, /LOG START/);
  assert.match(excerpt, /TRACEBACK visible after generated data/);
  assert.match(excerpt, /OUTPUT END 🧭/);
  assert.equal(Buffer.from(excerpt, "utf8").toString("utf8"), excerpt);

  const stored = "a🧭\r\n保留原文";
  const page = recallToolPage(stored, 0, 2);
  assert.deepEqual(page, { text: "a", nextOffset: 1 });
  assert.deepEqual(recallToolPage(stored, page.nextOffset), { text: stored.slice(1), nextOffset: null });
  assert.equal(recallToolPage(stored, 2), undefined);
  assert.equal(recallToolPage(stored, 0, 4_097), undefined);
});

test("legacy modes preserve signed tool cycles interrupted by steering", () => {
  const active = toolPair("powershell", "active", { command: "npm test" }, "FAIL expected");
  const messages = [user("Begin"), ...active, user("Steer while tools are running")];
  for (const mode of ["quantum", "ghost"]) assert.equal(transformContextForMode(mode, messages), messages);
});

function extensionFixture(sessionManager) {
  const handlers = new Map();
  const tools = new Map();
  let activeTools = ["powershell"];
  const ctx = { model: localModel, mode: "rpc", sessionManager, getSystemPrompt: () => "private system marker. " + "x".repeat(3_000) };
  const pi = {
    on: (name, handler) => handlers.set(name, handler),
    registerTool: (tool) => tools.set(tool.name, tool),
    getAllTools: () => [...tools.values()],
    getActiveTools: () => activeTools,
    setActiveTools: (current) => { activeTools = current; },
  };
  contextModes(pi);
  return { ctx, pi, tools, emit: (name, event = {}) => handlers.get(name)?.(event, ctx) };
}

function patchEnv(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
}

test("the request remains unchanged when persisted tool-result identity is ambiguous", (t) => {
  patchEnv(t, { BEICHEN_CONTEXT_POLICY: "on", BEICHEN_CONTEXT_MODE: "standard", BEICHEN_CONTEXT_TARGET_TOKENS: "1024" });
  const reports = [];
  t.mock.method(process.stderr, "write", (line) => { reports.push(String(line)); return true; });
  const manager = SessionManager.inMemory();
  const pair = toolPair("powershell", "repeat", { command: "npm test" }, filler);
  for (const message of [user("Inspect"), ...pair, ...pair]) manager.appendMessage(message);
  const fixture = extensionFixture(manager);
  fixture.emit("session_start");
  fixture.emit("agent_start");
  assert.equal(fixture.emit("context", { messages: manager.buildSessionContext().messages }), undefined);
  const report = JSON.parse(reports[0].slice("BEICHEN_CONTEXT_REPORT ".length));
  assert.equal(report.compactedResults, 0);
  assert.equal(report.overBudget, true);
  assert.equal(report.estimatedAfter, report.estimatedBefore);
});

test("turning adaptive policy off keeps legacy Ghost and leaves recall disabled", (t) => {
  patchEnv(t, { BEICHEN_CONTEXT_POLICY: "off", BEICHEN_CONTEXT_MODE: "ghost" });
  const fixture = extensionFixture(SessionManager.inMemory());
  fixture.emit("session_start");
  fixture.emit("agent_start");
  assert.equal(fixture.tools.has(RECALL_TOOL), false);
  const pair = toolPair("powershell", "previous", { command: "npm test" }, filler);
  const messages = [user("Begin"), ...pair, completion, user("Continue")];
  const { messages: transformed } = fixture.emit("context", { messages });
  assert.deepEqual(transformed[1].content, [pair[0].content[1]]);
  assert.equal(transformed[2], messages[2]);
});

test("Pi hooks preserve transcript, validate recall schema, and report only counters across a rebind", async (t) => {
  patchEnv(t, { BEICHEN_CONTEXT_POLICY: "auto", BEICHEN_CONTEXT_MODE: "ghost", BEICHEN_CONTEXT_TARGET_TOKENS: "3600" });
  const reports = [];
  t.mock.method(process.stderr, "write", (line) => { reports.push(String(line)); return true; });

  const manager = SessionManager.inMemory();
  const root = user("private user marker");
  const oldReasoning = { ...completion, content: [{ type: "thinking", thinking: "private old thought" }, ...completion.content] };
  const resultPair = toolPair("powershell", "done", { command: "npm test" }, "VERBATIM 🧭\r\n" + filler);
  const currentUser = user("Continue private worker", 3);
  const baseId = manager.appendMessage(root);
  manager.appendMessage(resultPair[0]);
  const resultId = manager.appendMessage(resultPair[1]);
  manager.appendMessage(oldReasoning);
  const keepId = manager.appendMessage(currentUser);
  const messages = manager.buildSessionContext().messages;
  const transcript = structuredClone(manager.getEntries());
  const fixture = extensionFixture(manager);
  fixture.emit("session_start");
  assert.deepEqual(fixture.pi.getActiveTools(), ["powershell", RECALL_TOOL]);
  fixture.emit("agent_start");
  const transformed = fixture.emit("context", { messages });
  assert.match(transformed.messages[2].content[0].text, new RegExp(resultId));
  assert.deepEqual(transformed.messages[3].content, completion.content);
  assert.deepEqual(manager.getEntries(), transcript);
  assert.equal(messages[2].content[0].text, resultPair[1].content[0].text);

  const recall = fixture.tools.get(RECALL_TOOL);
  const piRequire = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent"));
  const validationPath = piRequire.resolve.paths("@earendil-works/pi-ai")
    .map((modules) => path.join(modules, "@earendil-works", "pi-ai", "dist", "utils", "validation.js"))
    .find(existsSync);
  assert.ok(validationPath, "Pi 0.84.4 argument validator is installed");
  const { validateToolArguments } = await import(pathToFileURL(validationPath));
  const raw = { entry_id: resultId, block: 0, offset: 0, limit: 12 };
  const args = validateToolArguments(recall, { name: RECALL_TOOL, arguments: raw });
  assert.deepEqual(args, raw);
  assert.throws(() => validateToolArguments(recall, { name: RECALL_TOOL, arguments: { ...raw, limit: 5_000 } }), /limit/);

  async function execute(toolArgs) {
    return recall.execute("recall-call", toolArgs, undefined, undefined, fixture.ctx);
  }
  const page = await execute(args);
  assert.equal(page.content[1].text, resultPair[1].content[0].text.slice(0, 12));
  manager.appendCompaction("Pi's existing compaction summary.", keepId, 5_000);
  assert.ok(manager.buildSessionContext().messages.every((message) => message.role !== "toolResult"));
  assert.deepEqual(await execute(args), page);
  manager.branch(baseId);
  assert.ok(manager.getEntry(resultId));
  await assert.rejects(execute(args), /unavailable on this session branch/);

  fixture.ctx.model = { ...localModel, baseUrl: "https://example.com" };
  fixture.emit("model_select");
  assert.deepEqual(fixture.pi.getActiveTools(), ["powershell"]);
  await assert.rejects(execute(args), /unavailable in this context/);
  fixture.emit("agent_start");
  fixture.emit("context", { messages });
  assert.equal(reports.length, 1);

  const rebound = extensionFixture(manager);
  rebound.emit("session_start");
  rebound.emit("agent_start");
  rebound.emit("context", { messages: [currentUser] });
  const parsed = reports.map((line) => {
    assert.match(line, /^BEICHEN_CONTEXT_REPORT \{.*\}\n$/);
    assert.doesNotMatch(line, /private|VERBATIM|signature/);
    return JSON.parse(line.slice("BEICHEN_CONTEXT_REPORT ".length));
  });
  assert.deepEqual(Object.keys(parsed[0]), [
    "v", "run", "estimatedBefore", "estimatedAfter", "targetTokens", "contextWindow",
    "compactedResults", "omittedThinkingBlocks", "overBudget",
    "zone0Tokens", "zone1Tokens", "zone2Tokens", "prefixStableTokens",
    "prefixStabilityPct", "prefixBrokenAt", "uncachedDeltaTokens",
  ]);
  assert.equal(parsed[0].v, 2);
  assert.ok(parsed[0].run > 0);
  assert.ok(parsed[0].estimatedBefore > parsed[0].estimatedAfter);
  assert.ok(parsed[0].estimatedBefore > 5_000);
  assert.equal(parsed[0].targetTokens, 3_600);
  assert.equal(parsed[0].contextWindow, localModel.contextWindow);
  assert.equal(parsed[0].compactedResults, 1);
  assert.equal(parsed[0].omittedThinkingBlocks, 2);
  assert.equal(parsed[0].overBudget, false);
  assert.equal(parsed[1].run, parsed[0].run + 2);
  assert.equal(parsed[1].estimatedBefore, parsed[1].estimatedAfter);
});
