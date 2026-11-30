"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Frame-time verification for the workbench (V09).
//
// The production workbench renders offscreen into GPU shared textures on the
// recorded device. For the 60 Hz and 120 Hz frame-rate tiers it scrolls the
// transcript with real mouse-wheel input at the tier's frame rate while tool steps
// expand and collapse and the palette switches, then reports the compositor capture interval and the page
// requestAnimationFrame interval (P50/P95/P99/max). The physical monitor rate is
// recorded; it is not changed. No inference command reaches Pi.
//
//   node_modules/electron/dist/electron.exe tests/workbench-frame-timing-electron.cjs --require-RTX5080

const assert = require("node:assert/strict");
const { app } = require("electron");
const { launchVisualWorkbench, until, delay, percentile } = require("./fixtures/visual-workbench.cjs");

const requireRtx = process.argv.includes("--require-RTX5080");
const harness = launchVisualWorkbench({ prefix: "beichen-frames-qa-", envName: "BEICHEN_FRAMES_QA_ROOT", locale: "en", sharedTexture: true, frameRate: 60 });
const { report } = harness;
report.tiers = [];
let failed = null;
app.on("will-quit", () => { if (failed) app.exit(1); });

const stats = (values) => ({ samples: values.length, p50: percentile(values, 0.5), p95: percentile(values, 0.95), p99: percentile(values, 0.99),
  max: values.length ? Number(Math.max(...values).toFixed(3)) : null });

void (async () => {
  const s = await harness.boot();
  const { js, web } = s;
  if (requireRtx) {
    assert.match(s.gpu.renderer, /NVIDIA GeForce RTX 5080/i);
    assert.match(s.gpu.compositing, /^enabled/);
  }
  await until(() => js("Boolean(document.querySelector('.wb-tool-group') && (document.querySelector('.wb-virtual-transcript') || document.querySelector('.transcript')))"), Boolean, "workbench ready");
  await until(() => harness.frames.log.length, (count) => count > 0, "shared-texture frames");
  // Expand the tool steps once so the transcript is long enough to scroll for the whole run.
  await js("document.querySelector('.wb-tool-group:not([open]) > summary')?.click()");
  await until(() => js("document.querySelectorAll('.wb-tool-group[open] .wb-tool-step').length"), (count) => count === 4, "tool rows open (30 reads and 10 searches fold into one row each)");

  // The first palette switch of a process pays for one-time work (the render path and the style and layout caches are cold), so the
  // measured switches below are the ones a reader repeats: switch out and back once, unmeasured, before the tiers.
  for (let pass = 0; pass < 2; pass++) { await js(shellUi.toggleTone()); await delay(500); }

  for (const rate of [60, 120]) {
    web.setFrameRate(rate);
    await delay(400);
    // A frame-rate change takes a few hundred milliseconds to reach the page: measure only once ten frames in a row arrive at the new cadence.
    await js(`new Promise((resolve) => { const limit = ${(1000 / rate) * 1.25}; const end = performance.now() + 4000; let last = 0, good = 0;
      const tick = (now) => { good = last && now - last <= limit ? good + 1 : 0; last = now; if (good >= 10 || performance.now() > end) resolve(); else requestAnimationFrame(tick); };
      requestAnimationFrame(tick); })`);
    const budget = 1000 / rate;
    const point = await js(`(() => { const rect = document.querySelector('.wb-virtual-transcript, .transcript').getBoundingClientRect(); return { x: Math.round(rect.left + 12), y: Math.round(rect.top + 200) }; })()`);
    // Prime the input pipeline with a short unmeasured burst at the tier's pace. Electron's offscreen host sometimes keeps a new frame
    // rate in a stalled state (the page's callbacks tick at the full rate while the compositor presents about four frames a second
    // and the wheel does not scroll), whatever the page does. The burst detects that state; the rate is then set again, and each
    // recovery is recorded. A page that cannot keep the cadence while it is scrolling is still measured and still fails below.
    report.rateRecoveries = report.rateRecoveries ?? [];
    for (let attempt = 0; ; attempt++) {
      web.focus();
      web.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y });
      await delay(50);
      const before = await js("document.querySelector('.wb-virtual-transcript, .transcript').scrollTop");
      const primeStart = performance.now();
      harness.frames.log.length = 0;
      for (let prime = 0; prime < 24; prime++) { web.sendInputEvent({ type: "mouseWheel", ...point, deltaX: 0, deltaY: (Math.floor(prime / 3) % 2 ? -1 : 1) * 40, canScroll: true }); await delay(budget); }
      web.sendInputEvent({ type: "mouseWheel", ...point, deltaX: 0, deltaY: 0, phase: "ended", canScroll: true });
      const moved = (await js("document.querySelector('.wb-virtual-transcript, .transcript').scrollTop")) !== before;
      const presented = harness.frames.log.length / ((performance.now() - primeStart) / budget);
      if ((moved && presented > 0.5) || attempt >= 3) break;
      report.rateRecoveries.push({ rate, attempt, moved, presented: Number(presented.toFixed(2)), state: await js(`(() => { const t = document.querySelector('.wb-virtual-transcript, .transcript'); const cs = getComputedStyle(t); return { st: t.scrollTop, sh: t.scrollHeight, ch: t.clientHeight, ov: cs.overflowY, anim: t.getAnimations().length, docAnim: document.getAnimations().length, vis: document.visibilityState, focus: document.hasFocus(), top: document.elementFromPoint(${point.x}, ${point.y})?.className.toString().slice(0, 40) }; })()`) });
      web.stopPainting();
      { const bounds = s.win.getBounds(); s.win.setBounds({ ...bounds, width: bounds.width + 2 }); await delay(150); s.win.setBounds(bounds); }
      web.setFrameRate(rate === 120 ? 60 : 120);
      await delay(400);
      web.setFrameRate(rate);
      web.startPainting();
      web.invalidate();
      await delay(600);
    }
    // The prime above can pass and the wheel still be dropped afterwards: offscreen Chromium sometimes ignores the first notches of a
    // new gesture that follows an ended one (the "wheel input scrolled the transcript 0 px" failures; the same drop made
    // transcript-app resend its wheel, ede73b6). Probe with a few real notches before measuring and send them again until one
    // lands. The measured burst below is unchanged and its budgets are not touched; only a stalled input pipeline is re-primed.
    report.wheelProbes = report.wheelProbes ?? [];
    for (let attempt = 0; ; attempt++) {
      await delay(300);
      const before = await js("document.querySelector('.wb-virtual-transcript, .transcript').scrollTop");
      for (let notch = 0; notch < 4; notch++) { web.sendInputEvent({ type: "mouseWheel", ...point, deltaX: 0, deltaY: 40, canScroll: true }); await delay(budget); }
      await delay(150);
      const landed = (await js("document.querySelector('.wb-virtual-transcript, .transcript').scrollTop")) !== before;
      web.sendInputEvent({ type: "mouseWheel", ...point, deltaX: 0, deltaY: 0, phase: "ended", canScroll: true });
      if (landed || attempt >= 3) { report.wheelProbes.push({ rate, attempts: attempt + 1, landed }); break; }
      web.focus();
      web.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y });
    }
    await delay(300);
    harness.frames.log.length = 0;
    const started = performance.now();
    // Continuous reading motion: one wheel notch per frame, reversing every few frames, over the transcript's own left margin so an
    // expanded tool output that scrolls by itself never takes the wheel. A user scrolls with input events, which the compositor handles.
    let notch = 0;
    const wheel = setInterval(() => web.sendInputEvent({ type: "mouseWheel", ...point, deltaX: 0, deltaY: (Math.floor(notch++ / 3) % 2 ? -1 : 1) * 40, canScroll: true }), budget);
    const page = await js(`new Promise((resolve) => {
      const viewport = document.querySelector('.wb-virtual-transcript') || document.querySelector('.transcript');
      const limit = viewport.scrollHeight - viewport.clientHeight;
      const deltas = [];
      let last = 0, start = 0, toggled = 0, switched = false, low = Infinity, high = -Infinity;
      const step = (now) => {
        if (!start) start = now;
        if (last) deltas.push(now - last);
        last = now;
        low = Math.min(low, viewport.scrollTop);
        high = Math.max(high, viewport.scrollTop);
        // Disclosure churn: one tool step opens or closes every 250 ms.
        if (now - start > (toggled + 1) * 250) {
          toggled++;
          const steps = document.querySelectorAll('.wb-tool-step > summary');
          steps[toggled % steps.length]?.click();
        }
        // One palette switch half way through, as a user would flip it while reading.
        if (!switched && now - start > 1600) { switched = true; (() => { const k = 'beichen-preferences-v2'; const v = JSON.parse(localStorage.getItem(k) || '{}'); v['appearance.theme'] = document.querySelector('.app-shell')?.dataset.workbenchTone === 'parchment' ? 'codex' : 'paper'; localStorage.setItem(k, JSON.stringify(v)); window.dispatchEvent(new StorageEvent('storage', { key: k })); })(); }
        if (now - start < 3200) requestAnimationFrame(step);
        else resolve({ deltas, toggled, switched, limit, travelled: high - low });
      };
      requestAnimationFrame(step);
    })`);
    clearInterval(wheel);
    // End the wheel gesture, so the next tier starts a new one instead of continuing a latched sequence.
    web.sendInputEvent({ type: "mouseWheel", ...point, deltaX: 0, deltaY: 0, phase: "ended", canScroll: true });
    const window = harness.frames.log.filter((entry) => entry.at >= started && entry.compositorMs !== null);
    const compositor = window.slice(1).map((entry, index) => entry.compositorMs - window[index].compositorMs);
    const callbacks = page.deltas.slice(1);
    const dropped = callbacks.filter((delta) => delta > budget * 1.5).length;
    const tier = { rate, budgetMs: Number(budget.toFixed(3)), compositor: stats(compositor), page: stats(callbacks),
      droppedFrames: dropped, droppedRatio: Number((dropped / Math.max(1, callbacks.length)).toFixed(4)),
      paints: window.length, toggled: page.toggled, switched: page.switched, scrollRange: page.limit, travelled: page.travelled };
    report.tiers.push(tier);
    assert(page.travelled > 20, `${rate} Hz wheel input scrolled the transcript ${page.travelled} px`);
    assert(tier.paints > rate * 2.5, `${rate} Hz produced ${tier.paints} frames`);
    assert(tier.compositor.p95 <= Number((budget + 0.04).toFixed(2)), `${rate} Hz compositor P95 ${tier.compositor.p95} ms`);
    // Page callbacks carry sub-millisecond scheduling jitter around the vsync tick; dropped frames are what a reader sees.
    assert(tier.droppedRatio < 0.01, `${rate} Hz dropped ${dropped} of ${callbacks.length} frames`);
    await js(shellUi.toggleTone());
    await delay(300);
  }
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
  console.log(JSON.stringify({ passed: report.passed, root: report.root, tiers: report.tiers.map((tier) => ({ rate: tier.rate,
    compositorP95: tier.compositor.p95, pageP95: tier.page.p95, dropped: tier.droppedFrames, paints: tier.paints })), error: report.error?.split("\n")[0] }));
}));
