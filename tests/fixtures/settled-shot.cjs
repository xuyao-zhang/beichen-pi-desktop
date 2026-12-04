"use strict";

// One way for desktop tests to take a screenshot that proves something: the window is woken, every running
// animation and transition has finished (a card fading in is not a card), three frames have been painted, and
// the picture is the app, not a splash (a near-empty picture is retaken).

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Distinct colors in an evenly spaced sample of the picture, capped at `cap`. */
function colorVariety(image, cap = 64) {
  const bitmap = image.toBitmap();
  const seen = new Set();
  const step = Math.max(4, Math.floor(bitmap.length / 4 / 4000) * 4);
  for (let at = 0; at + 3 < bitmap.length && seen.size < cap; at += step) seen.add(bitmap.readUInt32LE(at));
  return seen.size;
}

/** Resolves when no animation is running in the page and the elements named by `ready` (a selector list) are on screen. */
async function settle(web, { ready = [] } = {}) {
  const script = `(async () => {
    const need = ${JSON.stringify(ready)};
    for (let attempt = 0; attempt < 80; attempt++) {
      const present = need.every((selector) => document.querySelector(selector));
      const running = document.getAnimations().some((animation) => animation.playState === "running" && animation.effect && animation.effect.getComputedTiming().iterations !== Infinity && animation.effect.getComputedTiming().progress < 1);
      if (present && !running) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
    const opacity = (selector) => { const node = document.querySelector(selector); return node ? Number(getComputedStyle(node).opacity) : 1; };
    const auto = [".wb-approval-dock", ".wb-plan-card", ".wb-undo-notice", "[role=dialog]"].filter((selector) => document.querySelector(selector));
    return { opacities: [...need, ...auto].map(opacity), splash: /Opening…|Starting…|正在启动|正在打开/.test(document.querySelector(".app-shell")?.innerText ?? "") };
  })()`;
  return web.executeJavaScript(script);
}

/**
 * Takes the picture. `web` is the webContents; `ready` lists selectors that must exist (and be fully opaque)
 * before the capture. Throws when the app never settles, instead of saving a half-faded or splash frame.
 */
async function settledCapture(web, { ready = [], rect } = {}) {
  for (let attempt = 0; attempt < 6; attempt++) {
    await web.capturePage(undefined, { keepAwake: true, stayHidden: true });
    const state = await settle(web, { ready });
    await delay(120);
    const image = await web.capturePage(rect, { keepAwake: true, stayHidden: true });
    if (!state.splash && state.opacities.every((value) => value >= 0.999) && colorVariety(image) >= 24) return image;
    await delay(250);
  }
  throw new Error("the window never settled for a screenshot (still fading, or only a splash): " + JSON.stringify(ready));
}

module.exports = { settledCapture, colorVariety };
