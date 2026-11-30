"use strict";

// Hover hints (round 10a). Chromium's native `title` tooltip is a separate top-level window; while the pointer rests on a
// control with a title it is the process's "main window", so a polite close request (CloseMainWindow, an installer) landed on
// it and the first close was ignored. src/shell/titleTips.ts keeps every title as data-wb-tip and
// draws one hint in the page instead. A title taken away only when the pointer arrives is too late (the browser has the text by
// then), so no title may sit in the DOM at all. This checks the star (owner content: its hint text stays), an icon-only button
// and a disabled button, with real pointer input.
//
// Isolated profile (BEICHEN_TITLE_TIPS_QA, prefix beichen-title-tips-qa-); no provider is contacted.
//
//   node_modules/electron/dist/electron.exe tests/title-tips-electron.cjs [--require-RTX5080]

const assert = require("node:assert/strict");
const path = require("node:path");
const { app } = require("electron");
const { launchVisualWorkbench, seedSession, until, delay } = require("./fixtures/visual-workbench.cjs");

const harness = launchVisualWorkbench({ prefix: "beichen-title-tips-qa-", envName: "BEICHEN_TITLE_TIPS_QA", locale: "en", seed: seedSession });
const { report } = harness;
let failed = null;
app.on("will-quit", () => { if (failed) app.exit(1); });

void (async () => {
  const s = await harness.boot();
  const { js, web, shot } = s;
  await until(() => js("Boolean(document.querySelector('.shell-star'))"), Boolean, "the star chunk loads");
  // The hints module loads as its own chunk after the first paint.
  await delay(600);
  const centre = (selector) => js(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  const hover = async (selector) => { const p = await centre(selector); web.sendInputEvent({ type: "mouseMove", x: p.x, y: p.y }); return p; };
  const away = async () => { web.sendInputEvent({ type: "mouseMove", x: 600, y: 400 }); await delay(80); };

  // The native tooltip needs a `title` attribute in the DOM when the pointer arrives; none may exist at any time.
  const nativeTitles = () => js("document.querySelectorAll('*').length && [...document.querySelectorAll('*')].filter((n) => [...n.attributes].some((a) => a.name === 'title')).map((n) => n.tagName + '.' + String(n.className).slice(0, 40))");
  const state = (selector) => js(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); const tip = document.querySelector('.wb-title-tip'); return { attrs: [...n.attributes].map((a) => a.name), title: n.title, viaGet: n.getAttribute('title'), tip: n.getAttribute('data-wb-tip'), label: n.getAttribute('aria-label'), bubble: tip ? tip.textContent : null, bubbleBox: tip ? (() => { const r = tip.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, vw: innerWidth, vh: innerHeight }; })() : null }; })()`);
  const HINT = "Double-click or press Enter for a meteor";

  const star = ".shell-star";
  assert.deepEqual(await nativeTitles(), [], "no element carries a native title attribute at rest");
  const before = await state(star);
  assert(!before.attrs.includes("title"), "the star has no native title attribute");
  assert.equal(before.title, HINT, "the star's title text is still readable (el.title)");
  assert.equal(before.viaGet, HINT);
  assert.equal(before.tip, HINT);
  assert.equal(before.label, "Meteor", "the star keeps its own accessible name");
  await hover(star);
  const during = await until(() => state(star), (value) => value.bubble, "the hint opens on hover");
  assert.equal(during.bubble, HINT);
  assert(!during.attrs.includes("title"), "still no native title while the pointer rests on the star");
  assert(during.bubbleBox.left >= 0 && during.bubbleBox.right <= during.bubbleBox.vw && during.bubbleBox.top >= 0 && during.bubbleBox.bottom <= during.bubbleBox.vh, "the hint stays inside the window " + JSON.stringify(during.bubbleBox));
  const look = await js("(() => { const cs = getComputedStyle(document.querySelector('.wb-title-tip')); return { position: cs.position, background: cs.backgroundColor, color: cs.color, size: parseFloat(cs.fontSize), weight: cs.fontWeight, pointer: cs.pointerEvents, z: cs.zIndex }; })()");
  report.hintLook = look;
  assert.equal(look.position, "fixed");
  assert.notEqual(look.background, "rgba(0, 0, 0, 0)", "the hint has its own background " + JSON.stringify(look));
  assert(look.size >= 12 && look.size <= 13, "the hint is small text " + JSON.stringify(look));
  assert.equal(look.pointer, "none");
  report.shot = path.basename(await shot("star-hint"));
  await away();
  assert.equal((await state(star)).bubble, null, "the hint closes when the pointer leaves");

  // A press hides the hint.
  await hover(star);
  await until(() => state(star), (value) => value.bubble, "the hint opens again");
  const p = await centre(star);
  web.sendInputEvent({ type: "mouseDown", x: p.x, y: p.y, button: "left", clickCount: 1 });
  web.sendInputEvent({ type: "mouseUp", x: p.x, y: p.y, button: "left", clickCount: 1 });
  await delay(100);
  assert.equal((await state(star)).bubble, null, "a press closes the hint");
  await away();

  // Titles written later (markup, el.title, setAttribute) are taken over too; an icon-only control gets the text as its name.
  await js(`(() => { const host = document.createElement('div'); host.id = 'tip-fixture'; host.style.cssText = 'position:fixed;left:300px;top:300px;z-index:9999;display:flex;gap:40px';
    host.innerHTML = '<button id="tip-icon" type="button" title="Only a title" style="width:32px;height:32px"></button><button id="tip-disabled" type="button" disabled title="Disabled, with a reason" style="width:120px;height:32px">Disabled</button>';
    document.body.append(host); const late = document.createElement('button'); late.id = 'tip-late'; late.type = 'button'; late.textContent = 'Late'; host.append(late); late.title = 'Set by script'; })()`);
  await delay(50);
  assert.deepEqual(await nativeTitles(), [], "titles added later are taken over as well");
  assert.equal((await state("#tip-late")).tip, "Set by script");
  await hover("#tip-icon");
  const icon = await until(() => state("#tip-icon"), (value) => value.bubble, "the hint opens on an icon-only button");
  assert.equal(icon.label, "Only a title", "the title is the accessible name of an icon-only button");
  await away();
  await hover("#tip-disabled");
  const disabled = await until(() => state("#tip-disabled"), (value) => value.bubble, "the hint opens on a disabled button (its reason is the title)");
  assert.equal(disabled.bubble, "Disabled, with a reason");
  assert.equal(disabled.label, null, "a control with its own text keeps its name");
  await away();
  // Removing the title (React does this when a prop goes away) clears the hint text and the stand-in name.
  await js("(() => { const n = document.querySelector('#tip-icon'); n.removeAttribute('title'); })()");
  const gone = await state("#tip-icon");
  assert.equal(gone.tip, null);
  assert.equal(gone.label, null, "the stand-in name goes with the title");
  assert.equal(gone.viaGet, null);
  await js("document.querySelector('#tip-fixture').remove()");
  report.passed = true;
})().catch((error) => {
  failed = error;
  report.passed = false;
  report.error = String(error?.stack || error);
  console.error(error);
}).finally(() => harness.finish(() => {
  console.log(JSON.stringify({ passed: report.passed, root: report.root, error: report.error?.split("\n")[0] }));
}));
