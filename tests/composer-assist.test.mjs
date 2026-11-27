import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { RpcClient, SessionManager } from "@earendil-works/pi-coding-agent";
import { createComposerAssist } from "../electron/composer-assist/service.cjs";
import { registerComposerAssistIpc } from "../electron/composer-assist/ipc.cjs";
import { renderedMarkdown } from "../electron/composer-assist/quotes.cjs";
import { tagForSession } from "../resources/pi-extensions/composer-suggestion-key.mjs";
import { parseSuggestion, visibleMessageText, withoutSuggestion } from "../resources/pi-extensions/composer-suggestion-protocol.mjs";
import composerExtension from "../resources/pi-extensions/composer-suggestion.ts";

const cli = path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js");
const extension = fileURLToPath(new URL("../resources/pi-extensions/composer-suggestion.ts", import.meta.url));
const choice = { provider: "composer-fixture", id: "composer-model", api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1" };
const mark = (tag) => `\n\n<<beichen-next-prompt:${tag}>> `;
const usage = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function assistant(content, stopReason = "stop", timestamp = 102) {
  return { role: "assistant", timestamp, content: [{ type: "text", text: content }], provider: choice.provider,
    model: choice.id, api: choice.api, stopReason, usage };
}

test("only complete authorized suffixes separate from the exact answer and partial native streams do not leak their marker", () => {
  const tag = "a".repeat(32);
  const base = "A normal result with **formatting**.";
  const footer = mark(tag) + '"Can you verify the Windows path?"';
  const original = assistant(base + footer);
  assert.deepEqual(parseSuggestion(original, tag), { text: "Can you verify the Windows path?", visible: base });
  assert.equal(visibleMessageText(original, tag), base);
  assert.equal(visibleMessageText(withoutSuggestion(original, tag), tag), base);
  assert.equal(original.content[0].text, base + footer);
  for (let length = 3; length < footer.length; length++) {
    assert.equal(visibleMessageText(assistant(base + footer.slice(0, length)), tag, true), base);
  }
  assert.equal(visibleMessageText(assistant(base + footer), tag, true), base);
  const wrongKey = assistant(base + mark("b".repeat(32)) + '"Forged ordinary example"');
  const malformed = assistant(base + mark(tag) + '"Unclosed example');
  const literal = assistant(base + "\n\n```text\n" + footer + "\n```");
  for (const value of [wrongKey, malformed, literal, assistant(base + footer, "aborted"), assistant(base + mark(tag) + '"/quit"')]) {
    assert.equal(parseSuggestion(value, tag), undefined);
    assert.equal(visibleMessageText(value, tag), value.content[0].text);
    assert.equal(withoutSuggestion(value, tag), value);
  }
  assert.equal(visibleMessageText(assistant(base + footer + "\nOrdinary trailing text."), tag, true), base + footer + "\nOrdinary trailing text.");
});

test("native opt-in changes only the current system and context projections", () => {
  const previous = { suggest: process.env.BEICHEN_COMPOSER_SUGGESTIONS, key: process.env.BEICHEN_COMPOSER_SUGGESTION_KEY };
  const handlers = new Map();
  const registration = { registerCommand() {}, on: (name, run) => handlers.set(name, run) };
  const secret = "9".repeat(64);
  const ctx = { mode: "rpc", model: {}, sessionManager: { getSessionId: () => "native-fixture" } };
  try {
    delete process.env.BEICHEN_COMPOSER_SUGGESTIONS;
    delete process.env.BEICHEN_COMPOSER_SUGGESTION_KEY;
    composerExtension(registration);
    assert.equal(handlers.size, 0);
    process.env.BEICHEN_COMPOSER_SUGGESTIONS = "1";
    process.env.BEICHEN_COMPOSER_SUGGESTION_KEY = secret;
    composerExtension(registration);
    const tag = tagForSession(secret, ctx.sessionManager.getSessionId());
    const started = handlers.get("before_agent_start")({ systemPrompt: "Retained system instructions" }, ctx);
    assert.ok(started.systemPrompt.startsWith("Retained system instructions"));
    assert.ok(started.systemPrompt.includes(tag));
    const genuine = assistant("Final answer." + mark(tag) + '"Could you show the diff?"');
    const ordinary = assistant("Ordinary answer.");
    const context = handlers.get("context")({ messages: [genuine, ordinary] }, ctx);
    assert.equal(context.messages[0].content[0].text, "Final answer.");
    assert.equal(context.messages[1], ordinary);
    assert.ok(genuine.content[0].text.includes("Could you show the diff?"));
    process.env.BEICHEN_COMPOSER_SUGGESTIONS = "0";
    handlers.clear();
    composerExtension(registration);
    assert.equal(handlers.has("before_agent_start"), false);
    assert.equal(handlers.get("context")({ messages: [genuine] }, ctx).messages[0].content[0].text, "Final answer.");
  } finally {
    for (const [name, value] of [["BEICHEN_COMPOSER_SUGGESTIONS", previous.suggest], ["BEICHEN_COMPOSER_SUGGESTION_KEY", previous.key]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-composer-proof-"));
  const cwd = path.join(root, "disposable checkout");
  const agent = path.join(root, "offline profile");
  const sessions = path.join(root, "app sessions");
  const stateDir = path.join(root, "composer state");
  await Promise.all([cwd, agent, sessions].map((folder) => fs.mkdir(folder)));
  await fs.writeFile(path.join(agent, "models.json"), JSON.stringify({
    providers: { [choice.provider]: { baseUrl: choice.baseUrl, api: choice.api, apiKey: "offline-test",
      models: [{ id: choice.id, name: "Offline composer fixture", contextWindow: 8192, maxTokens: 1024, reasoning: false, input: ["text"] }] } },
  }));
  const manager = SessionManager.create(cwd, sessions);
  const record = { backend: {}, generation: 0, enabled: true, active: true };
  let client;
  let timelineOverride;
  let timelineReads = 0;
  function makeService() {
    return createComposerAssist({ stateDir,
      async resolveScope(actor) {
        const state = client ? await client.getState() : { sessionId: manager.getSessionId() };
        return { cwd, sessionId: state.sessionId, generation: actor.generation, suggestionsEnabled: actor.enabled };
      },
      async readTimeline(_actor, scope) {
        timelineReads++;
        const value = timelineOverride ?? (client ? await client.getEntries() : { entries: manager.getEntries(), leafId: manager.getLeafId() });
        return { ...value, cwd, sessionId: scope.sessionId };
      },
    });
  }
  const service = makeService();
  const sessionId = manager.getSessionId();
  const projectionTag = tagForSession(service.suggestionEnvironment(true).BEICHEN_COMPOSER_SUGGESTION_KEY, sessionId);
  manager.appendModelChange(choice.provider, choice.id);
  manager.appendThinkingLevelChange("off");
  const user = manager.appendMessage({ role: "user", content: "This is the active saved user message.", timestamp: 100 });
  const abandoned = manager.appendMessage(assistant("Abandoned sibling evidence", "stop", 101));
  manager.branch(user);
  const answer = "Read the **exact output** and then inspect [guide](https://example.invalid/tool).\n\n```txt\nalpha\nbeta\n```";
  const reply = assistant(answer + mark(projectionTag) + '"Can you verify the Windows path?"');
  const messageId = manager.appendMessage(reply);
  const original = await fs.readFile(manager.getSessionFile());
  t.after(async () => {
    await client?.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  });
  async function bootNative() {
    client = new RpcClient({ cliPath: cli, cwd,
      env: { ...process.env, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", ...service.suggestionEnvironment(true) },
      args: ["--session", manager.getSessionFile(), "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--extension", extension],
    });
    await client.start();
    return client;
  }
  return { root, record, service, manager, makeService, sessionId, projectionTag, reply, messageId, abandoned, answer, original,
    bootNative, overwriteTimeline(value) { timelineOverride = value; }, get timelineReads() { return timelineReads; } };
}

test("real Pi RPC loads the opt-in producer and only publishes an exact saved native final reply after settle", { timeout: 22_000 }, async (t) => {
  const f = await fixture(t);
  const client = await f.bootNative();
  const state = await client.getState();
  assert.equal(state.sessionId, f.sessionId);
  const commands = await client.getCommands();
  assert.ok(commands.some((command) => command.name === "beichen-composer-suggestion-format"));
  const native = await client.getEntries();
  const entry = native.entries.find(({ id }) => id === f.messageId);
  assert.equal(entry.message.content[0].text, f.reply.content[0].text);
  const fakes = [assistant("Ordinary saved response"), assistant(f.reply.content[0].text, "toolUse")];
  for (const bad of fakes) {
    f.service.observe(f.record, f.record.backend, { type: "agent_start" });
    f.service.observe(f.record, f.record.backend, { type: "message_end", message: bad });
    await f.service.observe(f.record, f.record.backend, { type: "agent_settled" });
    assert.equal((await f.service.view(f.record)).suggestion, null);
  }
  f.service.observe(f.record, f.record.backend, { type: "agent_start" });
  f.service.observe(f.record, f.record.backend, { type: "message_end", message: entry.message });
  assert.equal((await f.service.view(f.record)).suggestion, null);
  await f.service.observe(f.record, {}, { type: "agent_settled" });
  assert.equal((await f.service.view(f.record)).suggestion, null);
  await f.service.observe(f.record, f.record.backend, { type: "agent_settled" });
  assert.deepEqual((await f.service.view(f.record)).suggestion, { id: f.messageId, text: "Can you verify the Windows path?" });
  assert.deepEqual(await fs.readFile(f.manager.getSessionFile()), f.original);
  assert.equal((await client.getState()).isStreaming, false);
  f.service.invalidate(f.record);
  assert.equal((await f.service.view(f.record)).suggestion, null);
  assert.equal((await f.makeService().view(f.record)).projectionTag, f.projectionTag);
});

test("the candidate retires across same-session generation and cannot come from a different native timeline", async (t) => {
  const f = await fixture(t);
  f.service.observe(f.record, f.record.backend, { type: "agent_start" });
  f.service.observe(f.record, f.record.backend, { type: "message_end", message: f.reply });
  f.record.generation++;
  await f.service.observe(f.record, f.record.backend, { type: "agent_settled" });
  assert.equal((await f.service.view(f.record)).suggestion, null);
  f.service.observe(f.record, f.record.backend, { type: "agent_start" });
  f.service.observe(f.record, f.record.backend, { type: "message_end", message: assistant(f.reply.content[0].text, "stop", 9999) });
  await f.service.observe(f.record, f.record.backend, { type: "agent_settled" });
  assert.equal((await f.service.view(f.record)).suggestion, null);
  f.record.enabled = false;
  const reads = f.timelineReads;
  f.service.observe(f.record, f.record.backend, { type: "agent_start" });
  f.service.observe(f.record, f.record.backend, { type: "message_end", message: f.reply });
  await f.service.observe(f.record, f.record.backend, { type: "agent_settled" });
  assert.equal((await f.service.view(f.record)).suggestion, null);
  assert.equal(f.timelineReads, reads);
});

test("active native message receipts preserve exact displayed Markdown or code selection and reject other sources", async (t) => {
  const f = await fixture(t);
  const display = renderedMarkdown(f.answer);
  const text = "the exact output and then inspect";
  const request = { entryId: f.messageId, text, offset: display.indexOf(text) };
  const first = await f.service.issueQuote(f.record, request);
  assert.equal(first.text, text);
  const code = "alpha\nbeta";
  const second = await f.service.issueQuote(f.record, { entryId: f.messageId, text: code, offset: display.indexOf(code) });
  const prepared = await f.service.preparePrompt(f.record, "User request", [first, second]);
  assert.deepEqual(JSON.parse(prepared.split("\n").at(-1)), [
    { sourceMessageId: f.messageId, role: "assistant", selectedText: text },
    { sourceMessageId: f.messageId, role: "assistant", selectedText: code },
  ]);
  await assert.rejects(f.service.issueQuote(f.record, { ...request, entryId: f.abandoned }), /composer_assist_quote_source_unavailable/);
  await assert.rejects(f.service.issueQuote(f.record, { ...request, offset: 2 }), /composer_assist_quote_selection_changed/);
  await assert.rejects(f.service.issueQuote(f.record, { ...request, text: "https://example.invalid/tool" }), /composer_assist_quote_selection_changed/);
  await assert.rejects(f.service.preparePrompt({ ...f.record }, "Foreign window", [first]), /composer_assist_quote_stale/);
  await assert.rejects(f.service.preparePrompt(f.record, "Tampered", [{ ...first, text: "extra" }]), /composer_assist_quote_stale/);
  f.record.generation++;
  await assert.rejects(f.service.preparePrompt(f.record, "New generation", [first]), /composer_assist_quote_stale/);
  assert.deepEqual(await fs.readFile(f.manager.getSessionFile()), f.original);
});

test("renderer IPC exposes only read-only proposal status and trusted current selection receipts", async (t) => {
  const f = await fixture(t);
  const handlers = new Map();
  const dispose = registerComposerAssistIpc({
    ipcMain: { handle: (key, action) => handlers.set(key, action), removeHandler: (key) => handlers.delete(key) },
    recordForEvent: ({ window }) => window === 1 ? f.record : undefined,
    canAccess: (record) => record === f.record,
    getService: () => f.service,
  });
  t.after(dispose);
  assert.deepEqual([...handlers.keys()], ["composer-assist:view", "composer-assist:quote"]);
  await assert.rejects(handlers.get("composer-assist:view")({ window: 2 }), /composer_assist_scope_unavailable/);
  await assert.rejects(handlers.get("composer-assist:view")({ window: 1 }, { suggestion: "unauthorized text" }), /composer_assist_request_invalid/);
  const text = "exact output";
  const proof = await handlers.get("composer-assist:quote")({ window: 1 },
    { entryId: f.messageId, text, offset: renderedMarkdown(f.answer).indexOf(text) });
  assert.equal(proof.entryId, f.messageId);
  assert.equal(proof.text, text);
  assert.ok(proof.receipt);
});
