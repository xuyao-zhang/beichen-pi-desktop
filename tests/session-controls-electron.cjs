"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Desktop evidence for session, conversation and checkpoint controls.
//
// Runs the production main process and renderer (dist/) against the real Pi
// 0.84.4 RPC child. The only model endpoint is a loopback OpenAI-compatible
// fixture started here, which records every request. No other provider is
// configured, so the fixture count is the complete provider traffic.
//
//   BEICHEN_SESSION_CONTROLS_QA=<empty %TEMP%\beichen-session-controls-qa-*> \
//     electron tests/session-controls-electron.cjs [--require-RTX5080]
//   electron tests/session-controls-electron.cjs --reopen   (same directory, after the first phase)

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { createScriptedOpenAI, epoch } = require("./fixtures/scripted-openai.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_SESSION_CONTROLS_QA);
assert.match(path.basename(root), /^beichen-session-controls-qa-[a-z0-9]+$/i);
const reopening = process.argv.includes("--reopen");
const requireGpu = process.argv.includes("--require-RTX5080");
const onlyUntil = process.argv.find((arg) => arg.startsWith("--until="))?.slice(8);
const profile = path.join(root, "profile");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const ledger = path.join(root, "phase-one.json");
if (!reopening) assert.equal(fs.readdirSync(root).length, 0, "QA requires its own empty temporary directory");
else assert(fs.existsSync(ledger), "run the first phase before --reopen");
for (const directory of [profile, project, agent, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) {
  fs.mkdirSync(directory, { recursive: true });
}
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("documents", project);
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.on("browser-window-created", (_event, window) => {
  window.show = () => {};
  window.webContents.setBackgroundThrottling(false);
});
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=en");

const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const report = { phase: reopening ? "reopen" : "run", startedAt: new Date().toISOString(), steps: [], providerRequests: 0, rendererErrors: [] };
const carry = reopening ? JSON.parse(fs.readFileSync(ledger, "utf8")) : {};
const gates = new Map();
function gate(name) {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  gates.set(name, { promise, release });
  return promise;
}

// Scripted provider. Routing uses the newest user text; summarization requests
// are recognized by Pi's native summarization system prompt.
const reasoningChunks = Array.from({ length: 36 }, (_, index) => "Reasoning fragment " + index + " checks the next constraint. ");
const fixture = createScriptedOpenAI({
  async plan(request, { lastUserText, systemText, trailingToolResults }) {
    const body = request.body;
    const system = systemText(body);
    const last = lastUserText(body);
    if (/context summarization assistant/i.test(system) && /structured summary of this conversation branch/i.test(last)) {
      return { label: "branch-summary", steps: [{ text: "## Goal\nBranch summary [BRANCH-OK]: keep uppercase names; steer.txt and 100 bulk files were written.\n" }],
        usage: { prompt_tokens: 800, completion_tokens: 50 } };
    }
    if (/context summarization assistant/i.test(system)) {
      return { label: "summary", steps: [{ text: "## Goal\nCompaction summary [CMP-OK] keeps quartz-heron-41 and the notes file.\n" }],
        usage: { prompt_tokens: 900, completion_tokens: 60 } };
    }
    if (last.includes("[SIDE]")) {
      return { label: "side", steps: [{ delay: 30, text: "Side answer [SIDE-OK]: the main task is still running." }] };
    }
    // r3-ux: a turn held open while messages queue, and the queued messages once Pi delivers them.
    if (last.includes("[QHOLD]")) {
      return { label: "qhold", until: gates.get("qhold")?.promise ?? Promise.resolve(), holdInterval: 60,
        holdText: "Holding while messages queue ", after: [{ text: "Held turn finished [QHOLD-OK]." }] };
    }
    if (/\[Q[123]\]/.test(last)) return { label: "queue-applied", steps: [{ text: "Queued message applied [Q-OK]." }] };
    if (last.includes("[STEER]")) {
      return { label: "steer-applied", steps: [{ delay: 20, text: "Steering applied [STEER-OK] after the write finished." }] };
    }
    if (last.includes("[T1]")) {
      return { label: "t1", steps: [...reasoningChunks.map((reasoning) => ({ delay: 70, reasoning })),
        { delay: 20, text: "Turn one answer mentions quartz-heron-41 for the history search." }],
      usage: { prompt_tokens: 1400, completion_tokens: 220 } };
    }
    if (last.includes("[T2]")) return { label: "t2", steps: [{ reasoning: "High level reasoning." }, { text: "Turn two answer." }] };
    if (last.includes("[T2S]")) return { label: "t2s", steps: [{ reasoning: "Small model reasoning." }, { text: "Small model answer." }] };
    if (last.includes("[T2N]")) return { label: "t2n", steps: [{ text: "Plain model answer." }] };
    if (last.includes("[T3]")) {
      if (trailingToolResults(body).length) return { label: "t3-after-tool", steps: [{ text: "Write finished without steering." }] };
      return { label: "t3-write", steps: [{ delay: 40, reasoning: "Writing the file first." },
        { delay: 900, tool: { id: "call-steer-write", name: "write", arguments: { path: "steer.txt", content: "atomic step before steering\n" } } }] };
    }
    if (last.includes("[BULK]")) {
      const messages = body.messages;
      const start = messages.findLastIndex((message) => message.role === "user" && JSON.stringify(message.content).includes("[BULK]"));
      const done = messages.slice(start + 1).filter((message) => message.role === "tool").length;
      if (done >= 100) return { label: "bulk-done", steps: [{ text: "Wrote 100 checkpointed files." }] };
      return { label: "bulk-" + (done + 1), steps: [{ tool: { id: "call-bulk-" + (done + 1), name: "write",
        arguments: { path: "bulk/file-" + String(done + 1).padStart(3, "0") + ".txt", content: "bulk write " + (done + 1) + "\n" } } }] };
    }
    if (last.includes("[BIGUSAGE]")) {
      return { label: "big-usage", steps: [{ text: "Large usage reported [BIG-OK]." }], usage: { prompt_tokens: 21000, completion_tokens: 300 } };
    }
    if (last.includes("[STOP]")) return { label: "stop", hold: true, holdInterval: 35, holdText: "Long reasoning before Stop " };
    if (last.includes("[EARLY]")) return { label: "early", steps: [{ text: "This reply must not be requested." }] };
    if (last.includes("[T8]")) {
      return { label: "t8", until: gates.get("t8")?.promise ?? Promise.resolve(), holdInterval: 60,
        holdText: "Main task still working ", after: [{ text: "Main task finished [T8-OK]." }] };
    }
    if (last.includes("[MODE]")) {
      return { label: "mode", steps: [{ reasoning: "Mode reasoning for " + last.slice(0, 40) + ". The root cause is the missing await; validate with the fixture test next. " },
        { text: "Mode reply." }] };
    }
    if (last.includes("[FORK]")) return { label: "fork-context", steps: [{ text: "Fork reply [FORK-OK]." }] };
    return { label: "default", steps: [{ text: "Default fixture reply." }] };
  },
});

async function until(read, accept, label, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accept(value)) return value;
    await delay(25);
  }
  throw new Error(label + " " + JSON.stringify(value)?.slice(0, 1200));
}

let win;
let web;
const js = (source) => web.executeJavaScript(source);
const onPage = (fn, ...args) => js("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")");
const state = () => js("window.beichen?.command({type:'get_state'})");
const listSessions = (includeArchived = true) => js("window.beichen.listWorkbenchSessions(" + JSON.stringify({ includeArchived }) + ")");
const idle = () => until(state, (value) => value && !value.isStreaming && !value.isCompacting && !value.pendingMessageCount, "Pi idle");
const settle = () => js("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
const composerIdle = () => until(() => js("!document.querySelector('.composer.streaming')"), Boolean, "composer settled");

function key(code) {
  web.sendInputEvent({ type: "keyDown", keyCode: code });
  web.sendInputEvent({ type: "keyUp", keyCode: code });
}

async function typeComposer(text) {
  await onPage((value) => {
    const area = document.querySelector(".composer textarea");
    area.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(area, value);
    area.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
  }, text);
  await until(() => js("document.querySelector('.composer textarea').value"), (value) => value === text, "composer draft");
}

// Presses Enter like a user. While a session is still loading the composer keeps
// the draft and ignores Enter, so the press is repeated until the draft is taken.
async function submit(text, { once = false } = {}) {
  await typeComposer(text);
  web.focus();
  await js("document.querySelector('.composer textarea').focus()");
  for (let attempt = 0; attempt < (once ? 1 : 8); attempt++) {
    key("Return");
    if (once) return;
    const taken = await until(() => js("document.querySelector('.composer textarea').value"), (value) => value !== text, "draft taken", 1500)
      .then(() => true, () => false);
    if (taken) return;
  }
  throw new Error("the composer did not accept " + text);
}

async function center(selector) {
  const box = await onPage((query) => {
    const node = typeof query === "string" ? document.querySelector(query) : null;
    if (!node) return null;
    node.scrollIntoView({ block: "nearest" });
    const rect = node.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  }, selector);
  assert(box, "missing " + selector);
  return box;
}

async function trustedClick(selector, button = "left") {
  const point = await center(selector);
  web.sendInputEvent({ type: "mouseMove", ...point });
  web.sendInputEvent({ type: "mouseDown", button, clickCount: 1, ...point });
  web.sendInputEvent({ type: "mouseUp", button, clickCount: 1, ...point });
  return point;
}

const domClick = (selector, text) => until(() => onPage((query, label) => {
  const node = [...document.querySelectorAll(query)].find((item) => label == null || item.textContent.trim().includes(label));
  if (!node || node.disabled) return false;
  node.click();
  return true;
}, selector, text), Boolean, "click " + selector + " " + (text ?? ""));

async function chooseThinking(level) {
  await domClick(".model-summary-pill");
  // R7 (A5-P0-1): the Model and Reasoning rows are the 42 px grid, label flush left and value flush to the chevron.
  const rows = await js(`[...document.querySelectorAll('.model-reasoning-popover .model-config-row')].map((row) => {
    const style = getComputedStyle(row), value = row.querySelector('strong'), label = row.querySelector('span');
    const rowBox = row.getBoundingClientRect(), valueBox = value.getBoundingClientRect(), chevron = row.querySelector('svg').getBoundingClientRect();
    return { display: style.display, height: row.offsetHeight, valueAlign: getComputedStyle(value).textAlign, labelAlign: getComputedStyle(label).textAlign,
      gap: Math.round(chevron.left - valueBox.right), labelLeft: Math.round(label.getBoundingClientRect().left - rowBox.left) };
  })`);
  assert.equal(rows.length, 2, "two config rows " + JSON.stringify(rows));
  for (const row of rows) assert(row.display === "grid" && row.height === 42 && row.valueAlign === "end" && row.labelAlign === "start" && row.labelLeft <= 14, "model rows keep their grid " + JSON.stringify(row));
  await domClick(".model-config-row", "Reasoning");
  await domClick(".thinking-list-submenu button[role=option]", level);
  await until(state, (value) => value?.thinkingLevel === level.toLowerCase(), "thinking level " + level);
  // "Off" says nothing on its own, so the chip shows only a level that is on (the tooltip names the level either way).
  await until(() => js("document.querySelector('.model-summary-pill span')?.textContent ?? null"), (value) => level === "Off" ? value === null : value === level, "pill label " + level);
  assert.match(await js("document.querySelector('.model-summary-pill').title"), new RegExp("Reasoning: " + level), "the chip tooltip names the level");
}

async function chooseModel(name, expectedId) {
  await domClick(".model-summary-pill");
  await domClick(".model-config-row", "Model");
  await domClick(".model-list-submenu button[role=option]", name);
  await until(state, (value) => value?.model?.id === expectedId, "model " + expectedId);
  await until(() => js("Boolean(document.querySelector('.model-summary-pill')) && !document.querySelector('.model-summary-pill').disabled"), Boolean, "model control idle");
}

const requestsFor = (label) => fixture.requests.filter((request) => request.label === label);
const lastRequest = (label) => requestsFor(label).at(-1);
const nativeFile = async () => (await state()).sessionFile;
const readEntries = (file) => fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const checkpointsNow = () => js("window.beichen.listWorkbenchCheckpoints()");

// Opens a session from its sidebar row and waits for its transcript.
async function switchTo(id) {
  await until(() => onPage((sessionId) => {
    const button = document.querySelector(`.wb-session-row[data-session-id="${sessionId}"] .wb-session-open`);
    if (!button || button.disabled) return false;
    button.click();
    return true;
  }, id), Boolean, "session row " + id);
  await until(state, (value) => value?.sessionId === id, "selected " + id);
  await until(() => js("Boolean(document.querySelector('.wb-virtual-transcript [data-transcript-row]'))"), Boolean, "transcript rows");
}

// Types into the sidebar search like a user.
const setSearch = (value) => onPage((text) => {
  const input = document.querySelector(".wb-navigation input[type=search]");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
}, value);

async function step(name, run) {
  if (report.stopped) return;
  const started = Date.now();
  const entry = { name, ok: false };
  report.steps.push(entry);
  try {
    entry.result = await run();
    entry.ok = true;
  } catch (error) {
    entry.error = error.stack;
    throw error;
  } finally {
    entry.ms = Date.now() - started;
    if (onlyUntil === name) report.stopped = true;
  }
}

function seedSettings() {
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "fixture-model", thinkingLevel: "low" } }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: fixture.baseUrl, api: "openai-completions", apiKey: "loopback-fixture",
    models: [
      { id: "fixture-model", name: "Fixture Reasoner", reasoning: true, input: ["text"], contextWindow: 32768, maxTokens: 8192,
        compat: { supportsThinkingTokenBudget: true } },
      { id: "fixture-small", name: "Fixture Small", reasoning: true, input: ["text"], contextWindow: 32768, maxTokens: 2048,
        compat: { supportsThinkingTokenBudget: true } },
      { id: "fixture-plain", name: "Fixture Plain", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 },
    ],
  } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixture-model",
    defaultThinkingLevel: "low", compaction: { keepRecentTokens: 400 } }));
}

async function runPhase() {
  fs.writeFileSync(path.join(project, "notes.txt"), "Notes before the session.\n");

  await step("S05-S06-S17 first turn streams reasoning at Low with a prompt checkpoint", async () => {
    await until(() => js("document.querySelector('.model-summary-pill span')?.textContent"), (value) => value === "Low", "Low level shown");
    const before = (await checkpointsNow()) ?? [];
    await submit("Turn one: inspect notes.txt and explain [T1]");
    const request = await until(() => lastRequest("t1"), Boolean, "first provider request");
    await until(() => js("Boolean(document.querySelector('.message-card.live .thinking-toggle'))"), Boolean, "live reasoning disclosure");
    const toggle = ".message-card.live .thinking-toggle";
    // Fold while streaming; the folded header keeps counting received characters.
    await js(`document.querySelector(${JSON.stringify(toggle)}).click()`);
    const folded = [];
    for (let index = 0; index < 4; index++) {
      await delay(180);
      folded.push(await onPage((query) => ({ expanded: document.querySelector(query)?.getAttribute("aria-expanded"),
        size: document.querySelector(query + " .reasoning-stream-size")?.textContent ?? null,
        content: Boolean(document.querySelector(".message-card.live .thinking-content")) }), toggle));
      folded.at(-1).providerSentCharacters = request.sentReasoning.length;
    }
    assert(folded.every((sample) => sample.expanded === "false" && !sample.content && /Streaming · [\d,]+ characters/.test(sample.size)), JSON.stringify(folded));
    const counts = folded.map((sample) => Number(sample.size.replace(/\D/g, "")));
    assert(counts.at(-1) > counts[0], "folded size keeps increasing " + counts);
    // Unfold mid-stream: the full received reasoning is present and still growing.
    await js(`document.querySelector(${JSON.stringify(toggle)}).click()`);
    const reopened = await until(() => js("document.querySelector('.message-card.live .thinking-content')?.textContent.length ?? 0"),
      (value) => value > counts.at(-1), "unfolded reasoning continues");
    await delay(240);
    const grown = await js("document.querySelector('.message-card.live .thinking-content')?.textContent.length ?? 0");
    assert(grown > reopened, "reasoning keeps streaming after unfold");
    await idle();
    await composerIdle();
    const finalThinking = await until(() => js("[...document.querySelectorAll('.message-card.assistant-message .thinking-content')].at(-1)?.textContent ?? ''"),
      (value) => value.length >= reasoningChunks.join("").length - 2, "final reasoning complete");
    const after = await checkpointsNow();
    const prompt = after.filter((point) => !before.some((old) => old.id === point.id) && point.reason === "prompt");
    assert.equal(prompt.length, 1, JSON.stringify(after));
    assert(prompt[0].createdAt <= request.at, "prompt checkpoint exists before the first model step");
    const entries = readEntries(await nativeFile());
    const persisted = entries.filter((entry) => entry.type === "message" && entry.message.role === "assistant").at(-1).message;
    assert.equal(persisted.content.find((part) => part.type === "thinking").thinking, reasoningChunks.join(""));
    carry.rootSession = (await state()).sessionId;
    carry.rootFile = await nativeFile();
    return { request: { reasoningEffort: request.reasoningEffort, thinkingBudget: request.thinkingBudget, maxTokens: request.maxTokens },
      folded, foldedCounts: counts, unfoldedAt: reopened, grownTo: grown, finalReasoningCharacters: finalThinking.length,
      promptCheckpoint: { id: prompt[0].id, createdAt: prompt[0].createdAt, firstRequestAt: Math.round(request.at),
        leadMs: Math.round(request.at - prompt[0].createdAt), files: prompt[0].fileCount } };
  });

  await step("S05 adjacent turns switch reasoning level and budget follows the selected model", async () => {
    const low = lastRequest("t1");
    assert.equal(low.reasoningEffort, "low");
    assert.equal(low.thinkingBudget, 2048);
    await chooseThinking("High");
    await submit("Turn two at a higher level [T2]");
    await until(() => lastRequest("t2")?.finishedAt, Boolean, "second request");
    await idle();
    const high = lastRequest("t2");
    assert.equal(high.reasoningEffort, "high");
    assert.equal(high.thinkingBudget, Math.min(16384, high.maxTokens - 1024));
    await chooseModel("Fixture Small", "fixture-small");
    const smallLevels = await js("window.beichen.command({type:'get_available_thinking_levels'})");
    await submit("Turn on the smaller model [T2S]");
    await until(() => lastRequest("t2s")?.finishedAt, Boolean, "small model request");
    await idle();
    const small = lastRequest("t2s");
    assert.equal(small.model, "fixture-small");
    assert.equal(small.reasoningEffort, "high");
    assert(small.maxTokens <= 2048 && small.thinkingBudget === small.maxTokens - 1024, JSON.stringify(small));
    await chooseModel("Fixture Plain", "fixture-plain");
    const plainState = await state();
    const plainLevels = await js("window.beichen.command({type:'get_available_thinking_levels'})");
    await submit("Turn on the plain model [T2N]");
    await until(() => lastRequest("t2n")?.finishedAt, Boolean, "plain model request");
    await idle();
    const plain = lastRequest("t2n");
    assert.equal(plain.reasoningEffort, undefined);
    assert.equal(plain.thinkingBudget, undefined);
    await chooseModel("Fixture Reasoner", "fixture-model");
    const restored = await state();
    assert.equal(restored.thinkingLevel, "high", "the chosen level returns on a reasoning model after a plain model");
    assert.equal(await js("document.querySelector('.model-summary-pill span')?.textContent"), "High");
    await chooseThinking("Medium");
    const changes = readEntries(await nativeFile()).filter((entry) => entry.type === "thinking_level_change").map((entry) => entry.thinkingLevel);
    // Round 4: model and effort show once, in the composer's model pill (the meta line is gone).
    const shown = await js("document.querySelector('.model-summary-pill')?.textContent");
    return { turns: [low, high, small, plain].map(({ label, model, reasoningEffort, thinkingBudget, maxTokens }) =>
      ({ label, model, reasoningEffort: reasoningEffort ?? null, thinkingBudget: thinkingBudget ?? null, maxTokens })),
    smallLevels: smallLevels.levels, plainLevels: plainLevels.levels, plainThinking: plainState.thinkingLevel,
    levelAfterReturningToReasoner: restored.thinkingLevel, nativeThinkingChanges: changes, composerMeta: shown };
  });

  await step("S09 Enter during a run queues steering delivered after the atomic write", async () => {
    await submit("Turn three: write steer.txt [T3]");
    await until(() => lastRequest("t3-write"), Boolean, "write turn request");
    await until(() => js("Boolean(document.querySelector('.composer.streaming'))"), Boolean, "streaming composer");
    const placeholder = await js("document.querySelector('.composer textarea').placeholder");
    await submit("Use uppercase names from now on [STEER]");
    const queued = await until(() => js("document.querySelector('.wb-steer-queue')?.textContent ?? ''"), (value) => value.includes("[STEER]"), "visible steering queue");
    const queuedAt = epoch();
    const firstClosed = lastRequest("t3-write");
    const queuedWhileOpen = !firstClosed.finishedAt;
    assert(queuedWhileOpen, "steering queued while the provider response is still open");
    const applied = await until(() => lastRequest("steer-applied"), Boolean, "steering delivered on the next model call");
    await idle();
    await composerIdle();
    await until(() => js("!document.querySelector('.wb-steer-queue')"), Boolean, "queue cleared after delivery");
    const messages = applied.body.messages;
    const tail = messages.slice(-3).map((message) => ({ role: message.role, text: (typeof message.content === "string" ? message.content
      : Array.isArray(message.content) ? message.content.map((part) => part.text ?? "").join("") : "").slice(0, 120),
      tools: message.tool_calls?.map((call) => call.function.name) }));
    assert.deepEqual(tail.map((item) => item.role), ["assistant", "tool", "user"]);
    assert.deepEqual(tail[0].tools, ["write"]);
    assert.match(tail[2].text, /\[STEER\]/);
    assert.equal(fs.readFileSync(path.join(project, "steer.txt"), "utf8"), "atomic step before steering\n");
    assert.equal(requestsFor("t3-after-tool").length, 0, "no model call between the atomic write and steering");
    const entries = readEntries(await nativeFile()).filter((entry) => entry.type === "message").slice(-4)
      .map((entry) => entry.message.role + (entry.message.role === "toolResult" ? ":" + entry.message.toolName + ":" + entry.message.isError : ""));
    return { placeholder, queuedText: queued.slice(0, 160), queuedBeforeWriteFinished: queuedWhileOpen,
      writeRequestFinishedAfterQueueMs: Math.round(firstClosed.finishedAt - queuedAt), nextRequestTail: tail, nativeTail: entries };
  });

  await step("S09 queued steering can be taken back into the composer without stopping", async () => {
    await submit("Turn three again: write steer.txt [T3]");
    await until(() => requestsFor("t3-write").length === 2, Boolean, "second write turn request");
    await submit("Draft that should return to the composer [STEER-DRAFT]");
    await until(() => js("document.querySelector('.wb-steer-queue')?.textContent ?? ''"), (value) => value.includes("[STEER-DRAFT]"), "queued draft");
    await domClick(".wb-steer-queue header button");
    const draft = await until(() => js("document.querySelector('.composer textarea').value"), (value) => value.includes("[STEER-DRAFT]"), "draft restored");
    await idle();
    await composerIdle();
    const continued = requestsFor("t3-after-tool").at(-1);
    assert(continued, "the run continued after the queue was cleared");
    assert(!fixture.requests.some((request) => JSON.stringify(request.body).includes("[STEER-DRAFT]")), "the cleared draft never reached the provider");
    await typeComposer("");
    return { restoredDraft: draft, continuedWithout: continued.label };
  });

  await step("S09 one queued message can be edited or removed before delivery, and a removal can be undone", async () => {
    const queueTexts = () => js("[...document.querySelectorAll('.wb-steer-queue li .wb-steer-text')].map((node) => node.textContent)");
    gate("qhold");
    await submit("Hold the turn while messages queue [QHOLD]");
    const held = await until(() => lastRequest("qhold"), Boolean, "held turn request");
    await until(() => js("Boolean(document.querySelector('.composer.streaming'))"), Boolean, "streaming composer");
    for (const tag of ["[Q1]", "[Q2]", "[Q3]"]) {
      await submit("Queued message " + tag);
      await until(queueTexts, (items) => items.some((text) => text.includes(tag)), "queued " + tag);
    }
    await until(state, (value) => value?.pendingMessageCount === 3, "Pi holds three queued messages");
    // Remove Q2: Q1 and Q3 stay queued in Pi, in order.
    await domClick('.wb-steer-queue li[data-queue-index="1"] .wb-steer-remove');
    const afterRemove = await until(queueTexts, (items) => items.length === 2 && !items.some((text) => text.includes("[Q2]")), "Q2 removed");
    await until(state, (value) => value?.pendingMessageCount === 2, "Pi queue without Q2");
    const notice = await until(() => js("document.querySelector('.wb-undo-notice')?.textContent ?? ''"), (text) => text.includes("Removed a queued message"), "undo notice");
    // Undo queues it again (now last).
    await domClick(".wb-undo-notice button");
    const afterUndo = await until(queueTexts, (items) => items.length === 3 && items[2].includes("[Q2]"), "Q2 queued again");
    await until(state, (value) => value?.pendingMessageCount === 3, "Pi queue with Q2 again");
    await until(() => js("!document.querySelector('.wb-undo-notice')"), Boolean, "undo notice closed");
    // Edit Q1: it moves into the composer; Q3 and Q2 stay queued.
    await domClick('.wb-steer-queue li[data-queue-index="0"] .wb-steer-edit');
    const draft = await until(() => js("document.querySelector('.composer textarea').value"), (value) => value.includes("[Q1]"), "Q1 in the composer");
    const afterEdit = await until(queueTexts, (items) => items.length === 2 && items[0].includes("[Q3]") && items[1].includes("[Q2]"), "Q3 and Q2 stay queued");
    await until(state, (value) => value?.pendingMessageCount === 2, "Pi queue without Q1");
    assert(!held.finishedAt, "the held turn was still running while the queue was edited");
    gates.get("qhold").release();
    await until(() => requestsFor("queue-applied").length >= 1, Boolean, "queued messages delivered");
    await idle();
    await composerIdle();
    const delivered = fixture.requests.filter((request) => request.label === "queue-applied").map((request) => JSON.stringify(request.body));
    assert(delivered.some((body) => body.includes("[Q3]")) && delivered.some((body) => body.includes("[Q2]")), "Q3 and Q2 reached the model");
    assert(!fixture.requests.some((request) => JSON.stringify(request.body).includes("[Q1]")), "the edited Q1 never reached the provider");
    const order = delivered.at(-1).indexOf("[Q3]") < delivered.at(-1).indexOf("[Q2]");
    assert.equal(await js("document.querySelector('.composer textarea').value"), draft, "Q1 is still the draft");
    await typeComposer("");
    return { afterRemove, notice, afterUndo, afterEdit, draft, deliveredRequests: delivered.length, q3BeforeQ2: order };
  });

  await step("Prompt history: Up in an empty composer recalls sent prompts and Down returns to the empty draft", async () => {
    const composerValue = () => js("document.querySelector('.composer textarea').value");
    await typeComposer("");
    await js("document.querySelector('.composer textarea').focus()");
    const seen = [];
    for (let index = 0; index < 3; index++) {
      key("Up");
      seen.push(await until(composerValue, (value) => value !== (seen.at(-1) ?? ""), "history step " + index));
    }
    assert.deepEqual(seen, ["Queued message [Q3]", "Queued message [Q2]", "Queued message [Q1]"]);
    key("Down");
    assert.equal(await until(composerValue, (value) => value === "Queued message [Q2]", "Down to a newer prompt"), "Queued message [Q2]");
    key("Down");
    key("Down");
    await until(composerValue, (value) => value === "", "past the newest the composer is empty");
    // A draft keeps its arrow keys.
    await typeComposer("a draft of my own");
    key("Up");
    await settle();
    assert.equal(await composerValue(), "a draft of my own");
    await typeComposer("");
    const stored = await js("Object.keys(localStorage).filter((key) => key.startsWith('beichen-prompt-history-v1:')).length");
    assert.equal(stored, 1, "history is kept for this workspace");
    return { recalled: seen };
  });

  await step("S18 every controlled write captures an incremental checkpoint (100 writes)", async () => {
    const before = await checkpointsNow();
    await submit("Write one hundred bulk files [BULK]");
    await until(() => lastRequest("bulk-done")?.finishedAt, Boolean, "bulk writes complete", 120_000);
    await idle();
    await composerIdle();
    const after = await checkpointsNow();
    const added = after.filter((point) => !before.some((old) => old.id === point.id));
    const tools = added.filter((point) => point.reason === "tool");
    assert.equal(tools.length, 100, "one tool checkpoint per controlled write");
    const name = (index) => "bulk/file-" + String(index).padStart(3, "0") + ".txt";
    for (let index = 1; index <= 100; index++) assert(fs.existsSync(path.join(project, name(index))));
    // Each snapshot is taken before its write: it holds the previous file but not the one being written.
    const sessionId = (await state()).sessionId;
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(path.join(profile, "workbench", "workspace", "file-checkpoints.sqlite"), { readOnly: true });
    let storage;
    try {
      const rows = db.prepare(`SELECT c.label, c.created_at, m.entries FROM checkpoints c JOIN checkpoint_manifests m ON m.sha = c.manifest_sha
        WHERE c.session_id = ? AND c.reason = 'tool' AND replace(c.label, '\\', '/') LIKE 'write bulk/%' ORDER BY c.seq`).all(sessionId);
      assert.equal(rows.length, 100);
      rows.forEach((row, offset) => {
        const files = new Set(JSON.parse(row.entries).files.map((file) => file.path.replaceAll("\\", "/")));
        assert.equal(row.label.replaceAll("\\", "/"), "write " + name(offset + 1));
        assert(!files.has(name(offset + 1)), "snapshot precedes write " + (offset + 1));
        if (offset) assert(files.has(name(offset)), "snapshot includes the previous write " + offset);
      });
      storage = { blobs: db.prepare("SELECT count(*) AS n FROM checkpoint_blobs").get().n,
        manifests: db.prepare("SELECT count(*) AS n FROM checkpoint_manifests").get().n,
        checkpoints: db.prepare("SELECT count(*) AS n FROM checkpoints WHERE session_id = ?").get(sessionId).n,
        blobBytes: db.prepare("SELECT COALESCE(SUM(length(data)), 0) AS n FROM checkpoint_blobs").get().n };
    } finally {
      db.close();
    }
    // Unchanged bytes are stored once: blobs grow by one per new file, not per checkpoint.
    assert(storage.blobs <= 110, JSON.stringify(storage));
    carry.bulkSession = sessionId;
    carry.bulkCheckpointCount = after.length;
    const middle = tools.find((point) => point.label.replaceAll("\\", "/") === "write " + name(50));
    const preview = await js("window.beichen.previewWorkbenchCheckpoint(" + JSON.stringify(middle.id) + ")");
    assert.equal(preview.totals.deletes, 51, "restoring before write 50 would remove files 50 through 100");
    carry.bulkMiddleCheckpoint = middle.id;
    return { added: added.length, toolCheckpoints: tools.length, total: after.length, providerRequests: requestsFor("bulk-done").length +
      fixture.requests.filter((request) => /^bulk-\d+$/.test(request.label ?? "")).length, storage,
      previewBeforeWrite50: preview.totals };
  });

  await step("W08 Session Details shows the session's real activity, usage and changed files", async () => {
    await js(shellUi.openPanel("Session details"));
    const read = () => js(`(() => {
      const pane = document.querySelector('.wb-session-details');
      if (!pane || pane.hidden || !pane.querySelector('[data-details-section=activity]')) return null;
      const rows = Object.fromEntries([...pane.querySelectorAll('dl > div')].map((row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent]));
      return { rows, kinds: [...pane.querySelectorAll('.wb-details-kinds li')].map((node) => node.dataset.kind + ':' + node.querySelector('strong').textContent),
        files: [...pane.querySelectorAll('.wb-details-files li')].map((node) => node.textContent),
        meter: pane.querySelector('.wb-details-context meter')?.value ?? null };
    })()`);
    const stats = await js("window.beichen.command({ type: 'get_session_stats' })");
    const details = await until(read, (value) => value && Number(value.rows["Tool calls"]?.split(" ")[0].replace(/,/g, "")) === stats.toolCalls, "details match Pi's statistics");
    const number = (label) => Number(String(details.rows[label] ?? "").split(" ")[0].replace(/,/g, ""));
    assert.equal(number("Prompts"), stats.userMessages);
    assert.equal(number("Total"), stats.tokens.total);
    assert.equal(number("Input"), stats.tokens.input);
    assert(stats.toolCalls >= 101, "the bulk turn and the steering write are counted");
    assert(details.kinds.some((kind) => /^edit:1\d\d$/.test(kind)), "edit calls by kind: " + details.kinds.join(", "));
    assert.equal(details.files[0], "steer.txt", "files in first-touch order");
    assert.equal(details.files[1], "bulk/file-001.txt");
    assert.equal(details.files.at(-1), "89 more", "12 files shown and the rest counted");
    assert(details.rows["Active for"] && details.rows["Last activity"], "session time is shown");
    if (stats.contextUsage?.percent != null) assert(Math.abs(details.meter - stats.contextUsage.percent) < 0.01, "context meter matches Pi");
    return { rows: details.rows, kinds: details.kinds, firstFiles: details.files.slice(0, 3), more: details.files.at(-1), statsToolCalls: stats.toolCalls };
  });

  await step("S07 Stop closes the provider stream and shows the stopped turn", async () => {
    await submit("Turn four: reason for a long time [STOP]");
    const request = await until(() => lastRequest("stop"), Boolean, "held provider request");
    await until(() => request.chunks > 20, Boolean, "held stream delivering");
    await until(() => js("Boolean(document.querySelector('.composer.streaming .send-button.stop'))"), Boolean, "Stop button");
    await js(`window.__stopTrace = {};
      document.addEventListener("pointerdown", (event) => { if (event.target.closest(".send-button.stop")) window.__stopTrace.pointer = performance.timeOrigin + performance.now(); }, { capture: true, once: true });
      document.addEventListener("click", (event) => { if (event.target.closest(".send-button.stop")) window.__stopTrace.click = performance.timeOrigin + performance.now(); }, { capture: true, once: true });
      new MutationObserver((_records, observer) => { if (!document.querySelector(".composer.streaming")) { window.__stopTrace.composerIdle = performance.timeOrigin + performance.now(); observer.disconnect(); } })
        .observe(document.body, { subtree: true, attributes: true, childList: true });`);
    const dispatched = epoch();
    await trustedClick(".composer.streaming .send-button.stop");
    await until(() => request.closedAt || request.finishedAt, Boolean, "provider stream closed");
    const trace = await until(() => js("window.__stopTrace"), (value) => value?.click && value?.composerIdle, "renderer stop trace");
    await idle();
    const countAfterStop = fixture.requests.length;
    await delay(1500);
    assert.equal(fixture.requests.length, countAfterStop, "zero provider requests after Stop");
    const note = await until(() => js("[...document.querySelectorAll('.message-card.stopped-message .wb-stopped-note')].at(-1)?.textContent ?? ''"),
      (value) => value.includes("Stopped"), "stopped note");
    const entries = readEntries(await nativeFile());
    const stopped = entries.filter((entry) => entry.type === "message" && entry.message.role === "assistant").at(-1).message;
    assert.equal(stopped.stopReason, "aborted");
    const keptReasoning = stopped.content.find((part) => part.type === "thinking")?.thinking ?? "";
    assert(request.sentReasoning.startsWith(keptReasoning) && keptReasoning.length > 0, "kept reasoning is the received prefix");
    const tasks = await js("window.beichen.listWorkbenchTasks()");
    return { clickToStreamCloseMs: Number((request.closedAt - trace.click).toFixed(2)),
      pointerToStreamCloseMs: Number((request.closedAt - trace.pointer).toFixed(2)),
      dispatchToStreamCloseMs: Number((request.closedAt - dispatched).toFixed(2)),
      clickToComposerIdleMs: Number((trace.composerIdle - trace.click).toFixed(2)),
      chunksBeforeStop: request.chunks, receivedReasoningCharacters: request.sentReasoning.length, keptReasoningCharacters: keptReasoning.length,
      persistedStopReason: stopped.stopReason, requestsInNext1500ms: fixture.requests.length - countAfterStop, note,
      task: tasks.find((task) => task.sessionId === carry.bulkSession)?.state };
  });

  await step("S07 Stop pressed in the same task as Enter sends zero provider requests", async () => {
    const before = fixture.requests.length;
    await typeComposer("This prompt is stopped before it reaches the model [EARLY]");
    await js(`(() => {
      const area = document.querySelector(".composer textarea");
      area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      return window.beichen.stopWorkbenchRun();
    })()`).catch((error) => ({ error: String(error) }));
    await idle();
    await delay(1500);
    const early = requestsFor("early");
    assert.equal(early.length, 0);
    const draft = await js("document.querySelector('.composer textarea').value");
    const feedback = await until(() => js("document.querySelector('.toast')?.textContent ?? ''"), (value) => value.length > 0, "stop feedback", 4000).catch(() => "");
    const nativeHasPrompt = fs.readFileSync(await nativeFile(), "utf8").includes("[EARLY]");
    await typeComposer("");
    return { requestsForStoppedPrompt: early.length, totalRequestsBefore: before, totalRequestsAfter: fixture.requests.length,
      draftKeptInComposer: draft.includes("[EARLY]"), promptWrittenToSession: nativeHasPrompt, feedback };
  });

  const nodes = () => js("window.beichen.getWorkbenchSessionNodes()");
  const catalogEntry = async (id) => (await listSessions()).find((session) => session.id === id);
  const requestText = (request) => JSON.stringify(request.body.messages);
  const forkTurn = async (marker) => {
    const count = requestsFor("fork-context").length;
    await submit("Continue from this branch [FORK] " + marker);
    const request = await until(() => requestsFor("fork-context").length > count && requestsFor("fork-context").at(-1).finishedAt
      ? requestsFor("fork-context").at(-1) : undefined, Boolean, "fork context request " + marker);
    await idle();
    await composerIdle();
    return request;
  };

  await step("S10 right-click Fork from here creates a new session at the exact message", async () => {
    const root = carry.rootSession;
    const tree = await nodes();
    const target = tree.nodes.find((node) => node.role === "assistant" && node.text.includes("Turn two answer"));
    assert(target, "T2 answer node");
    // The prompt list (formerly the Overview tab) lives in Session details.
    await js(shellUi.openPanel("Session details"));
    await domClick(".wb-overview button", "Turn two at a higher level");
    const selector = `.wb-message[data-entry-id="${target.id}"] .message-content`;
    await until(() => onPage((query, id) => document.querySelector(query) ? true
      : { target: id, mounted: [...document.querySelectorAll(".wb-message")].map((row) => [row.dataset.entryId ?? null, row.textContent.slice(0, 40)]),
        top: document.querySelector(".wb-virtual-transcript")?.scrollTop }, selector, target.id), (value) => value === true, "T2 answer row");
    await trustedClick(selector, "right");
    const menu = await until(() => onPage(() => {
      const node = document.querySelector(".wb-message-menu[role=menu]");
      return node ? { items: [...node.querySelectorAll("[role=menuitem]")].map((item) => item.textContent),
        focused: document.activeElement?.dataset.messageAction ?? null, label: node.getAttribute("aria-label") } : null;
    }), (value) => value?.focused === "fork", "context menu with focused Fork from here");
    key("Down");
    const down = await until(() => js("document.activeElement?.dataset.messageAction"), (value) => value === "copy", "arrow moves to Copy");
    key("Up");
    await until(() => js("document.activeElement?.dataset.messageAction"), (value) => value === "fork", "arrow returns to Fork");
    await js("document.activeElement.click()");
    const forked = await until(state, (value) => value?.sessionId && value.sessionId !== root, "forked session selected");
    const entry = await until(() => catalogEntry(forked.sessionId), (value) => value?.parentSessionId, "catalog fork entry");
    assert.equal(entry.parentSessionId, root);
    assert.equal(entry.forkEntryId, target.id);
    assert(!await js("document.querySelector('.wb-message-menu')"), "menu closed after Fork");
    const request = await forkTurn("[S10]");
    const text = requestText(request);
    assert(text.includes("Turn two answer.") && text.includes("quartz-heron-41"), "context up to the target message");
    for (const later of ["[T2S]", "[T2N]", "[T3]", "[BULK]", "[STOP]"]) assert(!text.includes(later), "excludes later " + later);
    carry.child = forked.sessionId;
    carry.childFile = forked.sessionFile;
    carry.t2Answer = target.id;
    return { menu, keyboard: ["fork", down, "fork"], parent: root, sessionId: forked.sessionId, forkEntryId: entry.forkEntryId,
      contextChecked: { includesTarget: true, excludes: ["[T2S]", "[T2N]", "[T3]", "[BULK]", "[STOP]"] } };
  });

  await step("S11 /fork and /branch use the same fork service and restore the target context", async () => {
    const childLeaf = (await nodes()).leafId;
    await submit("/fork");
    const grand = await until(state, (value) => value?.sessionId && value.sessionId !== carry.child, "/fork selected");
    const grandEntry = await until(() => catalogEntry(grand.sessionId), (value) => value?.parentSessionId, "/fork catalog entry");
    assert.equal(grandEntry.parentSessionId, carry.child);
    assert.equal(grandEntry.forkEntryId, childLeaf);
    await until(() => js("document.querySelector('.composer textarea').value"), (value) => value === "", "/fork clears the command");
    const t1 = (await nodes()).nodes.find((node) => node.role === "user" && node.text.startsWith("Turn one"));
    await submit("/branch " + t1.id);
    const great = await until(state, (value) => value?.sessionId && value.sessionId !== grand.sessionId, "/branch selected");
    const greatEntry = await until(() => catalogEntry(great.sessionId), (value) => value?.parentSessionId, "/branch catalog entry");
    assert.equal(greatEntry.parentSessionId, grand.sessionId);
    assert.equal(greatEntry.forkEntryId, t1.id);
    const request = await forkTurn("[S11]");
    const text = requestText(request);
    assert(text.includes("Turn one: inspect notes.txt") && !text.includes("Turn one answer") && !text.includes("Turn two"), "context ends at the /branch target");
    await submit("/branch not-a-node", { once: true });
    const toast = await until(() => js("document.querySelector('.toast')?.textContent ?? ''"), (value) => value.includes("Choose a saved message to fork"), "invalid /branch feedback", 4000);
    assert.equal((await state()).sessionId, great.sessionId, "invalid /branch keeps the session");
    await typeComposer("");
    carry.grand = grand.sessionId;
    carry.great = great.sessionId;
    return { fork: { sessionId: grand.sessionId, parent: grandEntry.parentSessionId, forkEntryId: grandEntry.forkEntryId },
      branch: { sessionId: great.sessionId, parent: greatEntry.parentSessionId, forkEntryId: greatEntry.forkEntryId },
      branchContext: "ends at the selected user node", invalidBranchFeedback: toast };
  });

  await step("S14 session tree shows parent and child depth and the current branch", async () => {
    const rows = await until(() => onPage(() => [...document.querySelectorAll(".wb-session-row")].map((row) => ({
      id: row.dataset.sessionId, depth: Number(row.dataset.sessionDepth), current: row.classList.contains("current"),
      onBranch: row.classList.contains("on-branch"), fork: Boolean(row.querySelector(".wb-session-fork")),
      label: [...row.querySelectorAll(".wb-visually-hidden")].map((node) => node.textContent).join(" | "),
      indent: parseFloat(getComputedStyle(row).paddingInlineStart) }))), (value) => value.length >= 4, "tree rows");
    const byId = new Map(rows.map((row) => [row.id, row]));
    const expected = [[carry.rootSession, 0], [carry.child, 1], [carry.grand, 2], [carry.great, 3]];
    for (const [id, depth] of expected) assert.equal(byId.get(id)?.depth, depth, "depth of " + id);
    assert(byId.get(carry.great).current);
    for (const id of [carry.rootSession, carry.child, carry.grand]) assert(byId.get(id).onBranch, "lineage " + id);
    await js("document.querySelector('.composer textarea').focus()");
    // Locate lives in the session list menu next to the project name (round B), not as a crosshair on the search row.
    await domClick(".wb-archive-toggle");
    await domClick('.shell-menu [data-menu-item="locate"]');
    const located = await js("document.activeElement?.closest('.wb-session-row')?.dataset.sessionId");
    assert.equal(located, carry.great);
    return { rows: expected.map(([id]) => byId.get(id)), locateFocus: located };
  });

  await step("S16 body search jumps to the message and archives keep restorable content", async () => {
    await setSearch("quartz-heron-41");
    const hits = await until(() => onPage(() => [...document.querySelectorAll(".wb-history-session")].map((node) => ({
      id: node.dataset.historySession, hits: [...node.querySelectorAll(".wb-history-hit")].map((hit) => ({ entry: hit.dataset.historyEntry,
        text: hit.textContent, mark: hit.querySelector("mark")?.textContent })) }))), (value) => value.some((item) => item.id === carry.rootSession),
    "body hits");
    const rootHit = hits.find((item) => item.id === carry.rootSession).hits[0];
    assert.equal(rootHit.mark, "quartz-heron-41");
    await js(`window.__marks = []; new MutationObserver((records) => { for (const r of records) if (r.attributeName === 'data-history-target') window.__marks.push([performance.now() | 0, r.target.dataset.entryId, r.target.getAttribute('data-history-target')]); }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-history-target'] });`);
    await js(`window.__toasts = []; new MutationObserver(() => { const t = document.querySelector(".toast")?.textContent; if (t && window.__toasts.at(-1) !== t) window.__toasts.push(t); }).observe(document.body, { subtree: true, childList: true, characterData: true });`);
    await js(`document.querySelector('.wb-history-session[data-history-session="${carry.rootSession}"] .wb-history-hit').click()`);
    await until(state, (value) => value?.sessionId === carry.rootSession, "hit opened its session");
    const mark = await until(() => onPage(async () => {
      const row = document.querySelector(".wb-message[data-history-target=true]");
      if (!row) return { missing: true, marks: window.__marks, now: performance.now() | 0, toast: document.querySelector(".toast")?.textContent ?? null, toasts: window.__toasts,
        search: await window.beichen.searchWorkbenchHistory({ query: "quartz-heron-41" }).then((result) => result.sessions.map((session) =>
          [session.sessionId.slice(-6), session.hits.map((hit) => hit.entryId + ":" + hit.active)])),
        mounted: [...document.querySelectorAll(".wb-message")].slice(0, 6).map((node) => [node.dataset.entryId, node.textContent.slice(0, 30)]) };
      const port = document.querySelector(".wb-virtual-transcript").getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return { text: row.textContent.includes("quartz-heron-41") ? "quartz-heron-41 in highlighted row" : row.textContent.slice(0, 80),
        visible: box.bottom > port.top && box.top < port.bottom, entry: row.dataset.entryId,
        focused: document.activeElement?.closest("[data-transcript-row]")?.contains(row) ?? false };
    }), (value) => value?.text?.includes("quartz-heron-41") && value.visible, "jumped message highlighted in view");
    assert.equal(mark.entry, rootHit.entry);
    // Archive the first fork, then find and restore it from archived search results.
    const childHash = sha256(carry.childFile);
    await setSearch("");
    await js(shellUi.sessionMenu(`.wb-session-row[data-session-id="${carry.child}"]`, "details"));
    await until(() => js("Boolean(document.querySelector('.wb-session-editor'))"), Boolean, "session editor");
    await onPage(() => {
      const box = [...document.querySelectorAll(".wb-session-editor input[type=checkbox]")].at(-1);
      if (!box.checked) box.click();
      document.querySelector(".wb-session-editor button[type=submit]").click();
    });
    await until(() => catalogEntry(carry.child), (value) => value?.archived === true, "archived in the store");
    await js(shellUi.showArchived(true));
    await setSearch("[S10]");
    const archivedHit = await until(() => onPage((id) => {
      const node = document.querySelector(`.wb-history-session[data-history-session="${id}"]`);
      return node ? { badge: node.querySelector(".wb-history-archived")?.textContent, restore: node.querySelector(".wb-history-restore")?.getAttribute("aria-label") } : null;
    }, carry.child), Boolean, "archived hit");
    await js(`document.querySelector('.wb-history-session[data-history-session="${carry.child}"] .wb-history-restore').click()`);
    await until(() => catalogEntry(carry.child), (value) => value?.archived === false, "restored from archive");
    assert.equal(sha256(carry.childFile), childHash, "archive and restore keep the native file bytes");
    await setSearch("");
    await js(shellUi.showArchived(false));
    return { hits: hits.map((item) => ({ id: item.id, count: item.hits.length })), jumped: mark, archivedHit, childHashUnchanged: true };
  });

  await step("S23 Summarize from here folds later turns into a native branch summary the next request uses", async () => {
    await submit("/rewind");
    await domClick(".wb-checkpoint-list button", "[T2]");
    await until(() => js("Boolean(document.querySelector('.wb-checkpoint-summary'))"), Boolean, "checkpoint preview");
    const before = fixture.requests.length;
    await domClick(".wb-rewind .wb-review-actions button", "Summarize from here");
    const summaryRequest = await until(() => lastRequest("branch-summary"), Boolean, "native branch summary request", 30_000);
    const summarized = await until(state, (value) => value?.sessionId && value.sessionId !== carry.rootSession, "summary branch selected", 30_000);
    await until(() => js("document.querySelector('.wb-branch-summary')?.textContent ?? ''"), (value) => value.length > 0, "branch summary row");
    const entries = readEntries(summarized.sessionFile);
    const summary = entries.find((entry) => entry.type === "branch_summary");
    assert(summary?.summary.includes("[BRANCH-OK]"));
    const request = await forkTurn("[S23]");
    const text = requestText(request);
    assert(text.includes("[BRANCH-OK]") && text.includes("Turn one answer"), "summary and earlier evidence reach the next request");
    assert(!text.includes("[BULK]") && !text.includes("Turn two at a higher level"), "summarized turns are folded");
    carry.summaryBranch = summarized.sessionId;
    return { summaryRequests: fixture.requests.length - before - 1, summaryEntry: { id: summary.id, fromId: summary.fromId, parentId: summary.parentId },
      sessionId: summarized.sessionId, nextRequestHasSummary: true, summaryRequestLabel: summaryRequest.label };
  });

  await step("S27 /compact writes a native compaction node, updates the meter and stays recoverable", async () => {
    await switchTo(carry.rootSession);
    const beforeMeter = await js("document.querySelector('[data-context-meter=composer]')?.textContent");
    const beforeEntries = readEntries(carry.rootFile).length;
    await submit("/compact keep the marker names");
    await until(() => lastRequest("summary"), Boolean, "compaction summary request");
    await until(() => readEntries(carry.rootFile).some((entry) => entry.type === "compaction"), Boolean, "compaction node");
    await idle();
    const marker = await until(() => js("document.querySelector('.wb-compaction-marker summary')?.textContent ?? ''"), (value) => value.includes("Context compacted"), "compaction marker row");
    const afterMeter = await until(() => js("document.querySelector('[data-context-meter=composer]')?.textContent"), (value) => value && value !== "Compacting", "meter after compaction");
    const compaction = readEntries(carry.rootFile).find((entry) => entry.type === "compaction");
    assert(compaction.summary.includes("[CMP-OK]"));
    const stats = await js("window.beichen.command({type:'get_session_stats'})");
    // Recover the pre-compaction context from a node before the compaction.
    await submit("/branch " + carry.t2Answer);
    const recovered = await until(state, (value) => value?.sessionId && value.sessionId !== carry.rootSession, "branch from compacted history");
    const request = await forkTurn("[S27]");
    const text = requestText(request);
    assert(text.includes("Turn two answer.") && text.includes("quartz-heron-41") && !text.includes("[CMP-OK]"), "raw pre-compaction context restored");
    await switchTo(carry.rootSession);
    return { beforeMeter, afterMeter, marker, compaction: { id: compaction.id, firstKeptEntryId: compaction.firstKeptEntryId,
      tokensBefore: compaction.tokensBefore }, entriesBefore: beforeEntries, contextUsage: stats?.contextUsage ?? null,
      recoveredSession: recovered.sessionId };
  });

  await step("S26 native threshold compaction and token usage display still work", async () => {
    const compactionsBefore = readEntries(carry.rootFile).filter((entry) => entry.type === "compaction").length;
    await submit("Report a large context usage [BIGUSAGE]");
    await until(() => readEntries(carry.rootFile).filter((entry) => entry.type === "compaction").length > compactionsBefore, Boolean,
      "automatic threshold compaction", 30_000);
    await idle();
    await composerIdle();
    const auto = readEntries(carry.rootFile).filter((entry) => entry.type === "compaction").at(-1);
    // Round 4: the token footer became the composer's context ring; its popover holds the full token details.
    // R5-P2-10: the ring steps aside below 5 % (the meter stays in the DOM for screen readers); /usage brings it back, expanded.
    const dock = await js("document.querySelector('[data-context-meter=composer]')?.textContent ?? ''");
    const markers = await js("document.querySelectorAll('.wb-compaction-marker').length");
    await submit("/usage");
    await until(() => js("Boolean(document.querySelector('.wb-context-ring'))"), Boolean, "context ring pinned by /usage");
    if (!await js("Boolean(document.querySelector('.wb-context-actions button[aria-expanded=true]'))")) await domClick(".wb-context-actions button[aria-expanded]");
    const panel = await until(() => onPage(() => ({
      latest: document.querySelector(".latest-usage-section .token-section-heading span")?.textContent,
      latestInput: document.querySelector(".latest-usage-grid div strong")?.textContent,
      session: document.querySelector(".session-section .token-section-heading span")?.textContent,
      report: Boolean(document.querySelector(".token-popover .context-report-card, .token-popover [class*=context-report]")) })),
    (value) => value.latest && value.latest !== "—", "token dashboard");
    await js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
    const stats = await js("window.beichen.command({type:'get_session_stats'})");
    assert.match(panel.latest.replace(/[,s]/g, ""), /^21(300|.3K)$/i, "latest response shows the provider usage");
    return { automaticCompaction: { id: auto.id, tokensBefore: auto.tokensBefore }, tokenDock: dock.slice(0, 300), markers,
      tokenPanel: panel, piSessionTokens: stats?.tokens ?? null };
  });

  await step("S26 Quantum and Ghost reshape completed reasoning in the next real request", async () => {
    const modeTurn = async (marker) => {
      const count = requestsFor("mode").length;
      await submit("Check the context mode " + marker + " [MODE]");
      const request = await until(() => requestsFor("mode").length > count && requestsFor("mode").at(-1).finishedAt
        ? requestsFor("mode").at(-1) : undefined, Boolean, "mode request " + marker);
      await idle();
      await composerIdle();
      const history = request.body.messages;
      const serialized = JSON.stringify(history);
      return { reasoningFields: history.filter((message) => message.role === "assistant" && typeof message.reasoning_content === "string" &&
        message.reasoning_content.trim()).length, digests: (serialized.match(/<reasoning_digest>/g) ?? []).length,
        removed: (serialized.match(/<reasoning_removed>/g) ?? []).length, messages: history.length };
    };
    // Round 4: the profile chip left the chrome; the command center lists each response profile.
    const chooseProfile = async (needle, label) => {
      await until(async () => {
        if (!await js("Boolean(document.querySelector('dialog[open].wb-command-center'))")) await js("document.querySelector('.shell-command-button')?.click()");
        return onPage((value) => {
          const option = [...document.querySelectorAll("dialog[open].wb-command-center .wb-command-option")].find((node) => node.textContent.toLowerCase().includes(value));
          option?.click();
          return Boolean(option);
        }, needle);
      }, Boolean, "profile command " + needle);
      await until(() => js("window.beichen.bootstrap().then((data) => data.config.profile)"), (value) => String(value).toUpperCase().includes(label), "profile " + label);
      await until(state, (value) => value?.sessionId === carry.rootSession && !value.isStreaming, "same session after profile restart");
      await until(() => js("Boolean(document.querySelector('.composer textarea:not(:disabled)'))"), Boolean, "profile applied");
    };
    // The threshold compaction just before this step folded every earlier
    // reasoning turn into the summary, so one Codex turn seeds completed
    // reasoning that the measured requests can carry back or reshape.
    await modeTurn("[CODEX-SEED]");
    const codex = await modeTurn("[CODEX]");
    await chooseProfile("drop old reasoning", "GHOST");
    const ghost = await modeTurn("[GHOST]");
    await chooseProfile("summarized reasoning", "QUANTUM");
    const quantum = await modeTurn("[QUANTUM]");
    await chooseProfile("balanced", "CODEX");
    assert(codex.reasoningFields > 0, "CODEX sends completed reasoning back");
    assert(ghost.reasoningFields === 0 && ghost.removed > 0, "Ghost removes completed reasoning");
    assert(quantum.reasoningFields === 0 && quantum.digests > 0, "Quantum replaces completed reasoning with digests");
    return { codex, ghost, quantum };
  });

  await step("S25 Side Chat answers while the main task runs and leaves the main history unchanged", async () => {
    const release = gate("t8");
    void release;
    await submit("Start the long main task [T8]");
    const main = await until(() => lastRequest("t8"), Boolean, "main task request");
    await until(() => js("Boolean(document.querySelector('.composer.streaming'))"), Boolean, "main task streaming");
    const duringHash = sha256(carry.rootFile);
    await submit("/btw what is the main task doing [SIDE]");
    // P2-11: /btw <question> opens Side Chat and submits the question immediately.
    await until(() => js("Boolean(document.querySelector('.wb-sidechat-composer textarea'))"), Boolean, "side chat opened");
    const answer = await until(() => js("document.querySelector('.wb-sidechat-answer')?.textContent ?? ''"), (value) => value.includes("[SIDE-OK]"), "side answer");
    // One frame: the card shows the focus mark and the field inside it draws no outline of its own.
    const frame = await js(`(() => { const field = document.querySelector('.wb-sidechat-composer textarea'); field.focus();
      return { field: getComputedStyle(field).outlineStyle, card: getComputedStyle(field.closest('.wb-sidechat-composer')).boxShadow }; })()`);
    assert.equal(frame.field, "none", "side chat field draws no second frame");
    assert.notEqual(frame.card, "none", "side chat card carries the focus mark");
    assert(!main.finishedAt && !main.closedAt, "main provider response still open while Side Chat answered");
    assert(await js("Boolean(document.querySelector('.composer.streaming'))"), "main composer still streaming");
    assert.equal(sha256(carry.rootFile), duringHash, "Side Chat wrote nothing to the main session");
    await domClick('.wb-dock-tab:has([data-dock-tab="side-chat"]) .wb-dock-tab-close');
    await until(() => js("!document.querySelector('.wb-sidechat')"), Boolean, "side chat closed");
    gates.get("t8").release();
    await until(() => main.finishedAt, Boolean, "main task finished");
    await idle();
    await composerIdle();
    const text = fs.readFileSync(carry.rootFile, "utf8");
    assert(text.includes("[T8-OK]") && !text.includes("[SIDE-OK]") && !text.includes("[SIDE]"));
    const rootTask = await until(
      async () => (await js("window.beichen.listWorkbenchTasks()")).find((task) => task.sessionId === carry.rootSession),
      (task) => task && task.state !== "running",
      "root task settled",
    );
    carry.rootHashAfterRun = sha256(carry.rootFile);
    carry.rootTask = rootTask;
    return { sideAnswer: answer.slice(0, 120), mainOpenWhileSideAnswered: true, mainHashUnchangedDuringSideChat: true,
      rootHashAfterRun: carry.rootHashAfterRun, task: carry.rootTask?.state, sideRequests: requestsFor("side").length };
  });

  report.providerRequests = fixture.requests.length;
}

async function reopenPhase() {
  await step("S25 main history hash and task state are unchanged after restart", async () => {
    assert.equal(sha256(carry.rootFile), carry.rootHashAfterRun);
    const tasks = await js("window.beichen.listWorkbenchTasks()");
    const task = tasks.find((item) => item.sessionId === carry.rootSession);
    assert.equal(task?.state, carry.rootTask.state);
    return { rootHash: carry.rootHashAfterRun, task: task.state, title: task.title };
  });

  await step("S14 the branch tree survives restart and the saved branch can be located and opened", async () => {
    const rows = await until(() => onPage(() => [...document.querySelectorAll(".wb-session-row")].map((row) => ({
      id: row.dataset.sessionId, depth: Number(row.dataset.sessionDepth) }))), (value) => value.length >= 6, "restored tree");
    const depth = new Map(rows.map((row) => [row.id, row.depth]));
    assert.deepEqual([carry.rootSession, carry.child, carry.grand, carry.great].map((id) => depth.get(id)), [0, 1, 2, 3]);
    const point = await center(`.wb-session-row[data-session-id="${carry.great}"] .wb-session-open`);
    web.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
    web.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
    await until(state, (value) => value?.sessionId === carry.great, "reopened saved branch");
    const lineage = await until(() => onPage((ids) => ids.map((id) => {
      const row = document.querySelector(`.wb-session-row[data-session-id="${id}"]`);
      return row ? (row.classList.contains("current") ? "current" : row.classList.contains("on-branch") ? "on-branch" : "other") : "missing";
    }), [carry.great, carry.grand, carry.child, carry.rootSession]), (value) => value[0] === "current", "lineage after restart");
    assert.deepEqual(lineage, ["current", "on-branch", "on-branch", "on-branch"]);
    return { depths: [0, 1, 2, 3], lineage };
  });

  await step("S16 body search after restart opens the fork at the matching message", async () => {
    await switchTo(carry.rootSession);
    await setSearch("[S11]");
    await until(() => js(`Boolean(document.querySelector('.wb-history-session[data-history-session="${carry.great}"] .wb-history-hit'))`), Boolean, "hit after restart");
    await js(`document.querySelector('.wb-history-session[data-history-session="${carry.great}"] .wb-history-hit').click()`);
    await until(state, (value) => value?.sessionId === carry.great, "hit opened fork");
    const mark = await until(() => js("document.querySelector('.wb-message[data-history-target=true]')?.textContent ?? ''"), (value) => value.includes("[S11]"), "highlighted message");
    await setSearch("");
    return { opened: carry.great, highlighted: mark.slice(0, 120) };
  });

  await step("S18 at least 100 checkpoints remain readable after restart", async () => {
    await switchTo(carry.rootSession);
    assert.equal(sha256(carry.rootFile), carry.rootHashAfterRun, "opening the session does not rewrite it");
    const points = await checkpointsNow();
    assert(points.length >= 100 && points.length >= carry.bulkCheckpointCount, String(points.length));
    const preview = await js("window.beichen.previewWorkbenchCheckpoint(" + JSON.stringify(carry.bulkMiddleCheckpoint) + ")");
    await submit("/rewind");
    const rendered = await until(() => js("document.querySelectorAll('.wb-checkpoint-list li').length"), (value) => value >= 100, "timeline rows");
    return { readable: points.length, timelineRows: rendered, middlePreview: preview.totals };
  });

  await step("S27 compaction nodes render after restart", async () => {
    const markers = await until(() => js("document.querySelectorAll('.wb-compaction-marker').length"), (value) => value >= 1, "marker after restart");
    const compactions = readEntries(carry.rootFile).filter((entry) => entry.type === "compaction").length;
    return { markers, compactions };
  });
}

void (async () => {
  await fixture.start();
  if (!reopening) seedSettings();
  else {
    const models = JSON.parse(fs.readFileSync(path.join(agent, "models.json"), "utf8"));
    models.providers.fixture.baseUrl = fixture.baseUrl;
    fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify(models));
  }
  require("../electron/main.cjs");
  await app.whenReady();
  win = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production window");
  web = win.webContents;
  web.on("console-message", (event) => { if (event.level === "error") report.rendererErrors.push(event.message.slice(0, 400)); });
  win.setBounds({ x: 0, y: 0, width: 1440, height: 900 });
  await until(state, (value) => Boolean(value?.sessionId), "real Pi RPC ready");
  await until(() => js("Boolean(document.querySelector('.composer textarea'))"), Boolean, "workbench composer");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing };
  if (requireGpu) assert.match(report.gpu.renderer, /NVIDIA GeForce RTX 5080/i);
  if (!reopening) await runPhase();
  else await reopenPhase();
  report.ok = report.steps.every((entry) => entry.ok);
})().catch((error) => {
  report.ok = false;
  report.error = error.stack;
}).finally(async () => {
  report.providerRequests = fixture.requests.length;
  report.requests = fixture.requests.map(({ index, label, model, reasoningEffort, thinkingBudget, maxTokens, at, finishedAt, closedAt, chunks }) =>
    ({ index, label, model, reasoningEffort, thinkingBudget, maxTokens, at: Math.round(at), finishedAt: Math.round(finishedAt), closedAt: Math.round(closedAt), chunks }));
  try {
    const frame = await web?.capturePage(undefined, { stayHidden: true });
    if (frame) fs.writeFileSync(path.join(root, reopening ? "reopen.png" : "run.png"), frame.toPNG());
  } catch {}
  if (!reopening) fs.writeFileSync(ledger, JSON.stringify(carry, null, 2));
  fs.writeFileSync(path.join(root, reopening ? "report-reopen.json" : "report.json"), JSON.stringify(report, null, 2) + "\n");
  for (const { release } of gates.values()) release();
  await fixture.close();
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
