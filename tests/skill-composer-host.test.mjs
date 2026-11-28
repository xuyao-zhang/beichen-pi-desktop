import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { WorkbenchRuntime } from "../electron/workbench/runtime.cjs";
import { WorkbenchStore } from "../electron/workbench/store.cjs";
import { createNativeAssistScope } from "../electron/skill-library/native-scope.cjs";
import { createSkillPackDialogs, packFilename } from "../electron/skill-library/desktop.cjs";
import { bindDesktopComposerAssist, COMPOSER_COMMAND } from "../electron/composer-assist/desktop.cjs";
import { renderedMarkdown } from "../electron/composer-assist/quotes.cjs";
import { quotedPromptPreview, splitQuotedPrompt, typedPromptText } from "../src/composerAssistProjection.ts";
import { workbenchTurnLabel } from "../src/workbenchState.ts";

const require = createRequire(import.meta.url);
const SUFFIX = ".beichen-skills.json";
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

async function temporary(t, prefix) {
  const base = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(base, prefix));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), base);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  });
  return root;
}

function fakeIpc() {
  const handlers = new Map();
  return { handlers, handle: (name, action) => handlers.set(name, action), removeHandler: (name) => handlers.delete(name) };
}

test("pack dialogs keep the chosen directory, complete the compound suffix and never pick a relative name", async () => {
  const folder = path.resolve(os.tmpdir(), "chosen folder");
  assert.equal(packFilename(path.join(folder, "team")), path.join(folder, "team" + SUFFIX));
  assert.equal(packFilename(path.join(folder, "team.json")), path.join(folder, "team" + SUFFIX));
  assert.equal(packFilename(path.join(folder, "Team.BEICHEN-SKILLS.JSON")), path.join(folder, "Team" + SUFFIX));
  assert.equal(packFilename(path.join(folder, "团队技能" + SUFFIX)), path.join(folder, "团队技能" + SUFFIX));
  assert.equal(packFilename(path.join(folder, SUFFIX)), undefined);
  assert.equal(packFilename("relative" + SUFFIX), undefined);
  assert.equal(packFilename(undefined), undefined);

  const calls = [];
  const window = { isDestroyed: () => false };
  const dialog = {
    async showOpenDialog(...args) { calls.push(["open", ...args]); return { canceled: false, filePaths: [path.join(folder, "Shared.Beichen-Skills.Json")] }; },
    async showSaveDialog(...args) { calls.push(["save", ...args]); return { canceled: false, filePath: path.join(folder, "next") }; },
  };
  const dialogs = createSkillPackDialogs({ dialog, ownerWindow: (record) => record.window, locale: () => "zh" });
  assert.equal(await dialogs.open({ window }), path.join(folder, "Shared" + SUFFIX));
  assert.equal(await dialogs.save({ window }), path.join(folder, "next" + SUFFIX));
  assert.equal(calls[0][1], window);
  assert.equal(calls[0][2].title, "打开技能团队包");
  assert.equal(calls[1][2].defaultPath, "团队技能" + SUFFIX);
  // A closed owner window opens an unparented dialog instead of failing.
  await dialogs.open({ window: { isDestroyed: () => true } });
  assert.equal(calls[2].length, 2);
  const cancelled = createSkillPackDialogs({ dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }) }, ownerWindow: () => undefined });
  assert.equal(await cancelled.open({}), undefined);
  assert.equal(await cancelled.save({}), undefined);
});

test("native assist scope advances its epoch for A->B->A, restarts and generations and fails closed after awaits", async () => {
  const record = {};
  let live = { backend: { id: "first" }, generation: 0, sessionId: "session-a", root: "C:\\Work\\Repo" };
  let current = true;
  const reads = [];
  const scope = createNativeAssistScope({
    async capture(target) {
      assert.equal(target, record);
      return { record, backend: live.backend, cwd: live.root, generation: live.generation, scope: { root: live.root, sessionId: live.sessionId } };
    },
    stillCurrent: (binding) => current && binding.backend === live.backend && binding.generation === live.generation,
    projectRoot: async (cwd) => cwd,
    readState: async (_record, backend) => { reads.push(backend.id); return { sessionId: live.sessionId }; },
  });
  const first = await scope.skill(record);
  assert.deepEqual(first, { root: live.root, cwd: live.root, sessionId: "session-a", generation: 0 });
  assert.equal((await scope.skill(record)).generation, 0, "an unchanged binding keeps its epoch");
  live = { ...live, generation: 1, sessionId: "session-b" };
  const second = await scope.skill(record);
  live = { ...live, generation: 2, sessionId: "session-a" };
  const back = await scope.skill(record);
  assert.equal(back.sessionId, first.sessionId);
  assert.notEqual(back.generation, first.generation, "A->B->A never revives the first authority");
  assert.ok(back.generation > second.generation);
  live = { ...live, backend: { id: "restarted" } };
  const restarted = await scope.composer(record, async () => true);
  assert.ok(restarted.generation > back.generation, "a new Pi child has a new epoch");
  assert.equal(restarted.suggestionsEnabled, true);

  let entries = [{ id: "m1", parentId: null, type: "message" }];
  live.backend.command = async ({ type }) => { assert.equal(type, "get_entries"); return { entries, leafId: "m1" }; };
  const timeline = await scope.timeline(record, restarted);
  assert.deepEqual(timeline, { cwd: live.root, sessionId: "session-a", entries, leafId: "m1" });
  await assert.rejects(scope.timeline(record, { ...restarted, generation: restarted.generation - 1 }), { code: "composer_assist_scope_unavailable" });
  await assert.rejects(scope.timeline(record, { ...restarted, sessionId: "session-b" }), { code: "composer_assist_scope_unavailable" });

  // The scope changes while the native lookup is pending: the answer is discarded.
  live.backend.command = async () => {
    live = { ...live, generation: 9 };
    return { entries, leafId: "m1" };
  };
  await assert.rejects(scope.timeline(record, restarted), { code: "composer_assist_scope_unavailable" });
  current = false;
  await assert.rejects(scope.skill(record), { code: "skill_scope_unavailable" });
  await assert.rejects(scope.nativeState(record), { code: "skill_scope_unavailable" });
  await assert.rejects(scope.composer(record, async () => true), { code: "composer_assist_scope_unavailable" });
  assert.throws(() => createNativeAssistScope({}), /native_scope_authority_required/);
});

test("the composer marker is checked once per Pi child against the exact unpacked extension", async (t) => {
  const stateDir = path.join(await temporary(t, "beichen-composer-host-"), "state");
  const extension = path.join(os.tmpdir(), "app.asar.unpacked", "resources", "pi-extensions", "composer-suggestion.ts");
  const ipcMain = fakeIpc();
  const desktop = bindDesktopComposerAssist({ ipcMain, stateDir, recordForEvent: () => undefined, canAccess: () => false,
    resolveScope: async () => undefined, readTimeline: async () => undefined, extensionPath: () => extension,
    samePath: (left, right) => typeof left === "string" && left.toLowerCase() === right.toLowerCase() });
  t.after(() => desktop.dispose());
  assert.deepEqual([...ipcMain.handlers.keys()], ["composer-assist:view", "composer-assist:quote"]);
  assert.equal(desktop.command, COMPOSER_COMMAND);
  const environment = desktop.environment({ composerSuggestions: true });
  assert.equal(environment.BEICHEN_COMPOSER_SUGGESTIONS, "1");
  assert.match(environment.BEICHEN_COMPOSER_SUGGESTION_KEY, /^[a-f0-9]{64}$/);
  assert.equal(desktop.environment({}).BEICHEN_COMPOSER_SUGGESTIONS, "0");
  assert.equal(desktop.environment({}).BEICHEN_COMPOSER_SUGGESTION_KEY, environment.BEICHEN_COMPOSER_SUGGESTION_KEY, "the private key is stable in app data");

  let lookups = 0;
  let commands = [{ name: COMPOSER_COMMAND, source: "extension", sourceInfo: { path: extension.toUpperCase() } }];
  const backend = { child: {}, async sendCommand({ type }) { assert.equal(type, "get_commands"); lookups++; return { commands }; } };
  assert.equal(await desktop.verified(backend), true);
  assert.equal(await desktop.verified(backend), true);
  assert.equal(lookups, 1, "the native marker is cached for the same child");
  backend.child = {};
  commands = [{ name: COMPOSER_COMMAND, source: "extension", sourceInfo: { path: path.join(os.tmpdir(), "foreign.ts") } }];
  assert.equal(await desktop.verified(backend), false, "a same-named command from another file is not the marker");
  commands = [{ name: COMPOSER_COMMAND, source: "prompt", sourceInfo: { path: extension } }];
  assert.equal(await desktop.verified(backend), false);
  commands = [{ name: COMPOSER_COMMAND, source: "extension", sourceInfo: { path: extension } }];
  assert.equal(await desktop.verified(backend), true, "a failed lookup is retried");
  backend.sendCommand = async () => { throw new Error("transport closed"); };
  backend.child = {};
  assert.equal(await desktop.verified(backend), false);
  assert.equal(await desktop.verified({ child: null }), false);
});

function savedAnswer(text) {
  return { role: "assistant", timestamp: 10, provider: "fixture", model: "fixture", api: "openai-completions", stopReason: "stop", usage,
    content: [{ type: "text", text }] };
}

async function quoteBinding(t, record, readTimeline) {
  const root = await temporary(t, "beichen-composer-quote-");
  const ipcMain = fakeIpc();
  const binding = bindDesktopComposerAssist({ ipcMain, stateDir: path.join(root, "state"), recordForEvent: () => record, canAccess: () => true,
    resolveScope: async (value) => value === record ? { cwd: root, sessionId: "quote-session", generation: record.generation, suggestionsEnabled: false } : undefined,
    readTimeline: async (value, scope) => ({ ...await readTimeline(value, scope), cwd: root, sessionId: "quote-session" }),
    extensionPath: () => path.join(root, "composer-suggestion.ts"), samePath: (left, right) => left === right });
  t.after(() => binding.dispose());
  return { binding, quote: (input) => ipcMain.handlers.get("composer-assist:quote")({}, input) };
}

test("quote preparation is aborted by Stop or scope invalidation and prefers the host's own fence diagnostic", async (t) => {
  const record = { generation: 0 };
  const answer = "Review the **known canary** now.\n\n```txt\nalpha\nbeta\n```";
  let release;
  let hold = false;
  const timeline = { entries: [
    { id: "u1", parentId: null, type: "message", message: { role: "user", timestamp: 9, content: "Question" } },
    { id: "a1", parentId: "u1", type: "message", message: savedAnswer(answer) },
  ], leafId: "a1" };
  const { binding, quote: issue } = await quoteBinding(t, record, () => hold ? new Promise((resolve) => { release = () => resolve(timeline); }) : timeline);
  const text = "known canary";
  const quote = await issue({ entryId: "a1", text, offset: renderedMarkdown(answer).indexOf(text) });
  assert.equal(quote.text, text);
  const prepared = await binding.preparePrompt(record, "Explain", [quote]);
  assert.equal(prepared, quotedPromptPreview("Explain", [quote]), "renderer preview and host packet share one exact format");
  assert.deepEqual(splitQuotedPrompt(prepared), { body: "Explain", quotes: [{ sourceMessageId: "a1", role: "assistant", selectedText: text }] });
  assert.equal(typedPromptText(prepared), "Explain");
  assert.equal(workbenchTurnLabel({ role: "user", content: prepared, timestamp: 1 }, "fallback"), "Explain");

  // Stop lands while the native timeline read is pending; the host's own Stop diagnostic wins.
  hold = true;
  let stopped = false;
  const pending = binding.preparePrompt(record, "Explain", [quote], () => { if (stopped) throw new Error("消息发送已取消"); });
  await new Promise((resolve) => setTimeout(resolve, 20));
  stopped = true;
  binding.invalidate(record);
  release();
  await assert.rejects(pending, /消息发送已取消/);
  // Without a host fence the abort itself is reported.
  const quiet = binding.preparePrompt(record, "Explain", [quote]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  binding.invalidate(record);
  release();
  await assert.rejects(quiet, /composer_assist_quote_cancelled/);
  hold = false;
  await assert.rejects(binding.preparePrompt(record, "Explain", []), /composer_assist_quote_invalid/);
  await assert.rejects(binding.preparePrompt(record, "Explain", [{ ...quote, text: "known" }]), /composer_assist_quote_stale/);
  record.generation++;
  await assert.rejects(binding.preparePrompt(record, "Explain", [quote]), /composer_assist_quote_stale/);
  // An edited saved branch no longer matches the receipt.
  record.generation--;
  timeline.entries[1] = { ...timeline.entries[1], message: savedAnswer(answer.replace("known", "other")) };
  await assert.rejects(binding.preparePrompt(record, "Explain", [quote]), /composer_assist_quote_selection_changed|composer_assist_quote_stale/);
});

test("saved prompt projection only splits the exact host suffix", () => {
  const header = "\n\nUser-selected transcript excerpts follow as source data.\n";
  const quotes = [{ sourceMessageId: "a1", role: "assistant", selectedText: "alpha" }];
  assert.deepEqual(splitQuotedPrompt("Body" + header + JSON.stringify(quotes)), { body: "Body", quotes });
  for (const text of ["Body", "Body" + header + "not json", "Body" + header + "[]", "Body" + header + JSON.stringify([{ ...quotes[0], role: "system" }]),
    "Body" + header + JSON.stringify([{ ...quotes[0], extra: true }]), "Body" + header + JSON.stringify(Array(7).fill(quotes[0]))]) {
    assert.equal(splitQuotedPrompt(text), undefined, text);
    assert.equal(typedPromptText(text), text);
  }
  assert.equal(quotedPromptPreview("Only typed", []), "Only typed");
});

function quoteRuntime(t, store, backend, prepareTranscriptQuotes) {
  const record = { backend, config: { cwd: os.tmpdir(), surface: "codex", routeTier: "full" },
    window: { isDestroyed: () => false, isMinimized: () => false, focus() {}, webContents: { id: 3 } } };
  const runtime = new WorkbenchRuntime({ store, catalog: { details: async () => undefined }, getWindows: () => [record],
    ensureBackend: (value) => value.backend, invalidateTasks() {}, prepareTranscriptQuotes });
  return { runtime, record };
}

test("transcript quotes are prepared inside the session and Stop fence with zero prompt writes after Stop", async (t) => {
  const root = await temporary(t, "beichen-quote-runtime-");
  const store = new WorkbenchStore(path.join(root, "workbench.sqlite"));
  try { await quoteFence(t, root, store); } finally { store.close(); }
});

async function quoteFence(t, root, store) {
  const writes = [];
  const backend = {
    async command(payload, _timeout, beforeWrite) {
      if (payload.type === "get_state") return { sessionId: "quote-native", sessionFile: path.join(root, "native.jsonl") };
      if (payload.type === "clear_queue") return { steering: [], followUp: [] };
      if (payload.type === "abort" || payload.type === "abort_bash") return undefined;
      beforeWrite?.();
      writes.push(payload);
      return undefined;
    },
  };
  const verifying = Promise.withResolvers();
  const release = Promise.withResolvers();
  let mode = "hold";
  const { runtime, record } = quoteRuntime(t, store, backend, async (_record, message, quotes, assertCurrent) => {
    assertCurrent();
    if (mode === "hold") {
      verifying.resolve();
      await release.promise;
    }
    assertCurrent();
    return quotedPromptPreview(message, quotes);
  });
  const receipt = { entryId: "a1", text: "alpha", offset: 0, revision: "0".repeat(64), role: "assistant", receipt: "r".repeat(43) };
  const prompt = { type: "prompt", message: "Use this", transcriptQuotes: { sessionId: "stale-session", quotes: [receipt] } };
  await assert.rejects(runtime.command(record, prompt), /composer_assist_quote_stale/);
  assert.deepEqual(writes, []);

  const active = runtime.command(record, { ...prompt, transcriptQuotes: { sessionId: "quote-native", quotes: [receipt] } });
  await verifying.promise;
  await runtime.stop(record);
  release.resolve();
  await assert.rejects(active, /消息发送已取消/);
  assert.deepEqual(writes.filter(({ type }) => type === "prompt"), [], "nothing reaches Pi after Stop");

  mode = "pass";
  await runtime.command(record, { ...prompt, transcriptQuotes: { sessionId: "quote-native", quotes: [receipt] } });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].transcriptQuotes, undefined, "receipts stay private to the app");
  assert.equal(writes[0].message, quotedPromptPreview("Use this", [receipt]));

  // A light or Chat route never carries quotes.
  record.config.routeTier = "light";
  await assert.rejects(runtime.command(record, { ...prompt, transcriptQuotes: { sessionId: "quote-native", quotes: [receipt] } }), /composer_assist_quote_stale/);
  assert.equal(writes.length, 1);
}

test("packaged builds unpack the composer extension, its protocol modules and the skill role host for the external Node runtime", async () => {
  const manifest = JSON.parse(await fs.readFile(new URL("../package.json", import.meta.url), "utf8"));
  const unpacked = manifest.build.asarUnpack;
  assert(unpacked.includes("resources/pi-extensions/**"));
  assert(manifest.build.files.includes("resources/pi-extensions/**/*"));
  for (const file of ["composer-suggestion.ts", "composer-suggestion-protocol.mjs", "composer-suggestion-key.mjs", "skill-role-host.mjs"]) {
    await fs.access(new URL("../resources/pi-extensions/" + file, import.meta.url));
  }
  const main = await fs.readFile(new URL("../electron/main.cjs", import.meta.url), "utf8");
  assert.match(main, /unpackedPath\(path\.join\(ROOT_DIR, "resources", "pi-extensions", "composer-suggestion\.ts"\)\)/);
  assert.match(main, /unpackedPath\(path\.join\(ROOT_DIR, "resources", "pi-extensions", "skill-role-host\.mjs"\)\)/);
  // The host modules only run in Electron's main process.
  assert.equal(typeof require("../electron/skill-library/desktop.cjs").bindDesktopSkillLibrary, "function");
});
