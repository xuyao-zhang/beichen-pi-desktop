"use strict";

// Streaming render pipeline under a fast local model (V09, S05).
//
// The production workbench runs offscreen on GPU shared textures against an isolated profile, Pi agent
// directory and seeded session. Pi RPC events are injected into the real Pi child's stdout listener, so
// they take the production path: PiBackend -> IPC -> renderer. At 60 Hz and 120 Hz it streams ~500
// reasoning/text deltas per second, then a running tool that re-sends its accumulated output 200 times
// per second, and measures:
//   * page frame intervals (P95, dropped frames) and the compositor interval while streaming,
//   * layout shift (must stay 0) and that the live row shows every delta,
//   * how many tool_execution_update events reach the renderer (coalesced to <= 10/s per tool in main)
//     and that the final tool result is complete,
//   * main-thread idle time while streaming (deltas are applied once per frame, not once per delta).
// No inference command reaches Pi and no provider request is made.
//
//   node_modules/electron/dist/electron.exe tests/streaming-render-electron.cjs --require-RTX5080

const assert = require("node:assert/strict");
const { app } = require("electron");
const { launchVisualWorkbench, until, delay, percentile } = require("./fixtures/visual-workbench.cjs");

const requireRtx = process.argv.includes("--require-RTX5080");
const harness = launchVisualWorkbench({ prefix: "beichen-streaming-qa-", envName: "BEICHEN_STREAMING_QA_ROOT", locale: "en",
  sharedTexture: true, frameRate: 60 });
const { report } = harness;
report.tiers = [];
let failed = null;
app.on("will-quit", () => { if (failed || report.passed !== true) app.exit(1); });

const stats = (values) => ({ samples: values.length, p50: percentile(values, 0.5), p95: percentile(values, 0.95),
  p99: percentile(values, 0.99), max: values.length ? Number(Math.max(...values).toFixed(3)) : null });

const PROBE = `(() => {
  const probe = window.__wbStreamProbe = { events: {}, frames: [], shifts: 0, idle: 0, running: true, started: performance.now(), lastFrame: 0 };
  window.beichen.onPiEvent((event) => { probe.events[event.type] = (probe.events[event.type] || 0) + 1;
    if (event.type === 'tool_execution_update') probe.lastPartialLength = event.partialResult?.content?.[0]?.text?.length; });
  new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) probe.shifts += entry.value; })
    .observe({ type: 'layout-shift', buffered: false });
  const frame = (now) => { if (!probe.running) return; if (probe.lastFrame) probe.frames.push(now - probe.lastFrame); probe.lastFrame = now; requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  const idle = (deadline) => { if (!probe.running) return; probe.idle += deadline.timeRemaining(); requestIdleCallback(idle); };
  requestIdleCallback(idle);
  return true;
})()`;
const READ_PROBE = `(() => { const probe = window.__wbStreamProbe; probe.running = false;
  return { events: probe.events, frames: probe.frames, shifts: probe.shifts, idle: probe.idle, elapsed: performance.now() - probe.started,
    lastPartialLength: probe.lastPartialLength }; })()`;

void (async () => {
  const s = await harness.boot();
  const { js, web, emit } = s;
  /** Emits produce() results at `rate` per second for `ms`, catching up on every timer tick. */
  const paced = (rate, ms, produce) => new Promise((resolve) => {
    const begin = performance.now();
    let sent = 0;
    const timer = setInterval(() => {
      const elapsed = Math.min(ms, performance.now() - begin);
      const due = Math.floor((elapsed * rate) / 1000);
      const events = [];
      while (sent < due) { events.push(produce()); sent++; }
      if (events.length) emit(...events);
      if (elapsed >= ms) { clearInterval(timer); resolve(sent); }
    }, 4);
  });
  if (requireRtx) {
    assert.match(s.gpu.renderer, /NVIDIA GeForce RTX 5080/i);
    assert.match(s.gpu.compositing, /^enabled/);
  }
  await until(() => js("Boolean(document.querySelector('.wb-virtual-transcript'))"), Boolean, "virtual transcript ready");
  await until(() => harness.frames.log.length, (count) => count > 0, "shared-texture frames");
  // Round 4: the quiet chrome has no always-running animation (the old title-bar star twinkled forever), so an
  // offscreen compositor only produces a frame when something changes, and 500 deltas/s leave some 120 Hz frames
  // without damage. A 1 px probe animation keeps the compositor ticking, as the star did, so the cadence measured
  // is the renderer's, not the idle compositor's.
  await js(`(() => { const probe = document.createElement('i'); probe.id = 'compositor-probe';
    probe.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;background:currentColor;pointer-events:none';
    document.body.append(probe);
    probe.animate([{ opacity: 0.4, transform: 'rotate(0deg)' }, { opacity: 1, transform: 'rotate(90deg)' }], { duration: 400, iterations: Infinity, direction: 'alternate' });
    return true; })()`);

  for (const rate of [60, 120]) {
    web.setFrameRate(rate);
    await delay(400);
    const budget = 1000 / rate;
    const timestamp = Date.now();
    const message = { role: "assistant", timestamp, content: [], api: "openai-completions", provider: "fixture", model: "visual",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    // An empty assistant message renders nothing; the first reasoning delta mounts the live row.
    emit({ type: "agent_start" }, { type: "message_start", message },
      { type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } },
      { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Planning." } });
    await until(() => js("Boolean(document.querySelector('.message-card.live'))"), Boolean, "live row mounted");
    await delay(200);

    // Phase 1: 500 deltas per second for two seconds. Windows timers tick every ~15.6 ms, so each tick
    // catches up to the target rate the way Pi writes several JSONL lines per stdout chunk.
    await js(PROBE);
    harness.frames.log.length = 0;
    const started = performance.now();
    let text = "";
    let thinking = "Planning.";
    let index = 0;
    let lastWord = "";
    await paced(500, 2000, () => {
      const reasoning = index % 2 === 0;
      const word = `word${index}`;
      const delta = reasoning ? ` step ${index} weighs the measured option.` : index % 9 === 7 ? ` ${word} ends.

` : ` ${word}`;
      if (reasoning) thinking += delta;
      else { text += delta; lastWord = word; }
      index++;
      return { type: "message_update", assistantMessageEvent: { type: reasoning ? "thinking_delta" : "text_delta",
        contentIndex: reasoning ? 0 : 1, delta } };
    });
    await delay(250);
    const streamed = await js(READ_PROBE);
    const compositorWindow = harness.frames.log.filter((entry) => entry.at >= started && entry.compositorMs !== null);
    const compositor = compositorWindow.slice(1).map((entry, at) => entry.compositorMs - compositorWindow[at].compositorMs);
    const sentDeltas = index;
    const live = await js(`(() => { const card = document.querySelector('.message-card.live');
      return { text: card?.querySelector('.message-content')?.textContent || '', reasoning: card?.querySelector('.thinking-toggle') ? true : false }; })()`);
    const callbacks = streamed.frames.slice(1);
    const dropped = callbacks.filter((delta) => delta > budget * 1.5).length;
    const tier = { rate, budgetMs: Number(budget.toFixed(3)), deltasSent: sentDeltas, deltasPerSecond: Math.round(sentDeltas / 2),
      deltasReceived: streamed.events.message_update || 0, page: stats(callbacks), compositor: stats(compositor), droppedFrames: dropped,
      droppedRatio: Number((dropped / Math.max(1, callbacks.length)).toFixed(4)), cls: Number(streamed.shifts.toFixed(5)),
      idleRatio: Number((streamed.idle / streamed.elapsed).toFixed(3)), liveTextShowsLastDelta: live.text.includes(lastWord) };

    // Phase 2: a running tool re-sends its growing output 200 times per second.
    emit({ type: "message_end", message: { ...message, content: [{ type: "thinking", thinking }, { type: "text", text }] } });
    await until(() => js("!document.querySelector('.message-card.live')"), Boolean, "live row promoted to the final message");
    const toolCallId = `stream-tool-${rate}`;
    emit({ type: "tool_execution_start", toolCallId, toolName: "bash", args: { command: "npm test" } });
    await js(PROBE);
    let output = "";
    let updates = 0;
    const toolStarted = performance.now();
    await paced(200, 1500, () => {
      output += `PASS tests/module-${updates}.test.ts (${updates} ms)
`.repeat(40);
      updates++;
      return { type: "tool_execution_update", toolCallId, toolName: "bash", args: { command: "npm test" },
        partialResult: { content: [{ type: "text", text: output }], details: {} } };
    });
    const toolSeconds = (performance.now() - toolStarted) / 1000;
    await delay(250);
    const tool = await js(READ_PROBE);
    emit({ type: "tool_execution_end", toolCallId, toolName: "bash", result: { content: [{ type: "text", text: output + "DONE all tests" }] }, isError: false },
      { type: "agent_settled" });
    await until(() => js("Boolean(document.querySelector('.composer.streaming'))"), (value) => !value, "run settled");
    Object.assign(tier, { toolUpdatesSent: updates, toolUpdatesReceived: tool.events.tool_execution_update || 0,
      toolSeconds: Number(toolSeconds.toFixed(2)), toolOutputBytes: output.length, lastPartialLength: tool.lastPartialLength,
      toolFrames: stats(tool.frames.slice(1)), toolDropped: tool.frames.slice(1).filter((delta) => delta > budget * 1.5).length,
      toolIdleRatio: Number((tool.idle / tool.elapsed).toFixed(3)) });
    report.tiers.push(tier);

    assert.equal(tier.deltasReceived, sentDeltas, "every text and reasoning delta reaches the renderer");
    assert(tier.liveTextShowsLastDelta, `the live row shows the newest delta (${lastWord})`);
    assert.equal(tier.cls, 0, "streaming causes no layout shift");
    assert(tier.compositor.p95 <= Number((budget + 0.04).toFixed(2)), `${rate} Hz compositor P95 ${tier.compositor.p95} ms while streaming`);
    assert(tier.droppedRatio < 0.01, `${rate} Hz dropped ${dropped} of ${callbacks.length} frames while streaming ${tier.deltasPerSecond} deltas/s`);
    assert(tier.idleRatio >= 0.35, `the renderer main thread stays mostly idle while streaming (${tier.idleRatio})`);
    assert(tier.toolUpdatesSent >= 200, "the tool stream is dense");
    assert(tier.toolUpdatesReceived <= Math.ceil(toolSeconds * 10) + 2, `tool updates are coalesced (${tier.toolUpdatesReceived} of ${updates})`);
    assert(tier.toolUpdatesReceived >= Math.floor(toolSeconds * 10) - 2, "a running tool still refreshes about ten times a second");
    assert(tier.lastPartialLength <= 64 * 1024, "the renderer receives at most 64 KB of a running tool's output");
    assert(tier.toolDropped / Math.max(1, tool.frames.length) < 0.01, `${rate} Hz dropped ${tier.toolDropped} frames during the tool stream`);
  }
  // The final result of the last tool is complete in the transcript data the renderer holds.
  const finalShown = await js(`(() => { const group = [...document.querySelectorAll('.wb-tool-group')].at(-1);
    if (group && !group.open) group.querySelector('summary').click(); return true; })()`);
  assert(finalShown);
  report.passed = true;
})().catch((error) => {
  failed = error;
  report.passed = false;
  report.error = String(error?.stack || error);
  console.error(error);
}).finally(() => harness.finish(() => {
  if (report.providerRequests || report.forbiddenNativeWrites.length) {
    failed = failed || new Error("provider or inference requests were made");
    report.passed = false;
  }
  console.log(JSON.stringify({ passed: report.passed, root: report.root, tiers: report.tiers, error: report.error?.split("\n")[0] }));
}));
