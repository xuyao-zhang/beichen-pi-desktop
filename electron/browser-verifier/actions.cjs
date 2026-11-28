"use strict";

const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { isApprovedNavigation } = require("../browser/browser-policy.cjs");
const { KEYS, MAX_CAPTURES, route } = require("./policy.cjs");
const { evaluate, publicControls } = require("./page.cjs");

const FORMAT = "beichen-browser-verifier-v1";
const ACTION_FAILURES = new Set([
  "target_unavailable", "option_unavailable", "private_page", "capture_limit", "capture_unavailable",
  "page_unavailable", "input_rejected", "assertion_failed", "wait_timeout", "viewport_unavailable",
  "baseline_unavailable", "scope_changed", "cancelled",
]);

function observedPath(entry) {
  const content = entry.browser.webContents;
  if (content.isDestroyed()) return "";
  const url = content.getURL();
  if (!isApprovedNavigation(url, entry.browser.origin)) return "";
  try { return route(new URL(url).pathname, entry.browser.origin); }
  catch { return ""; }
}

async function page(entry, input) {
  entry.controller.signal.throwIfAborted();
  const navigation = entry.navigation;
  const state = await evaluate(entry.browser, input);
  entry.controller.signal.throwIfAborted();
  if (entry.navigation !== navigation) throw new Error("page_unavailable");
  return state;
}

function knownTarget(entry, value) {
  const target = entry.targets.get(value);
  if (!target) throw new Error("target_unavailable");
  return { target, selector: { snapshot: entry.snapshot, index: Number(target.target.split(".")[1]) } };
}

function approved(result) {
  if (result.issue) throw new Error(ACTION_FAILURES.has(result.issue) ? result.issue : "page_unavailable");
  return result;
}

async function setViewport(entry, view) {
  const { browser } = entry;
  entry.owner.setContentSize(view.width, view.height);
  browser.view.setBounds({ x: 0, y: 0, width: view.width, height: view.height });
  browser.view.setVisible(true);
  await browser.send("Emulation.setDeviceMetricsOverride", {
    width: view.width, height: view.height, deviceScaleFactor: 1, mobile: view.mobile, screenWidth: view.width, screenHeight: view.height,
  });
  entry.viewport = { ...view };
  browser.viewport = { width: view.width, height: view.height };
}

function observedViewport(entry, state) {
  if (![state.width, state.height].every((value) => Number.isInteger(value) && value > 0 && value < 5000)) {
    throw new Error("viewport_unavailable");
  }
  return { width: state.width, height: state.height, mobile: entry.viewport.mobile };
}

async function takeCapture(entry) {
  if (entry.captures >= MAX_CAPTURES) throw new Error("capture_limit");
  approved(await page(entry, { action: "capture-ready" }));
  const before = entry.navigation;
  const image = await entry.browser.screenshot();
  if (entry.navigation !== before) throw new Error("capture_unavailable");
  approved(await page(entry, { action: "capture-ready" }));
  if (entry.navigation !== before) throw new Error("capture_unavailable");
  await entry.authorize();
  entry.controller.signal.throwIfAborted();
  const { png, width, height, pixelSha256 } = image;
  const saved = await entry.store.write({
    kind: "screenshot", format: FORMAT, runId: entry.browser.id, origin: entry.browser.origin,
    path: observedPath(entry), width, height, pixelSha256, viewport: entry.viewport,
  }, png);
  entry.captures++;
  return { id: saved.id, width, height, pixelSha256 };
}

async function matches(entry, condition) {
  if (condition.kind === "path") return observedPath(entry) === condition.path;
  if (condition.kind === "page-text") return (await page(entry, { action: "page-text", text: condition.includes })).matched === true;
  const { selector } = knownTarget(entry, condition.target);
  const checked = await page(entry, {
    action: condition.kind, ...selector, ...(condition.kind === "text" ? { text: condition.includes } : {}),
  });
  return checked.matched === true;
}

async function performAction(entry, action) {
  const { browser, controller } = entry;
  const pass = { passed: true };
  switch (action.type) {
    case "navigate":
      await browser.navigate(new URL(action.path, browser.origin).href);
      if (!observedPath(entry)) throw new Error("page_unavailable");
      return pass;
    case "snapshot": {
      const snapshot = randomUUID().replaceAll("-", "").slice(0, 12);
      const state = approved(await page(entry, { action: "snapshot", snapshot }));
      const { controls, truncated } = publicControls(state.descriptions, snapshot);
      entry.snapshot = snapshot;
      entry.targets = new Map(controls.map((control) => [control.target, control]));
      return { ...pass, snapshot: {
        path: observedPath(entry), viewport: observedViewport(entry, state), controls, truncated: state.truncated === true || truncated,
      } };
    }
    case "click": {
      const { selector } = knownTarget(entry, action.target);
      const { x, y } = approved(await page(entry, { action: "click", ...selector }));
      if (![x, y].every(Number.isFinite)) throw new Error("target_unavailable");
      controller.signal.throwIfAborted();
      const navigation = entry.navigation;
      await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
      controller.signal.throwIfAborted();
      if (entry.navigation !== navigation) throw new Error("page_unavailable");
      await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
      return pass;
    }
    case "fill":
    case "select": {
      const { selector, target } = knownTarget(entry, action.target);
      if (action.type === "select" && !target.options?.includes(action.label)) throw new Error("option_unavailable");
      approved(await page(entry, { action: action.type, ...selector, text: action.type === "fill" ? action.text : action.label }));
      return pass;
    }
    case "key": {
      if (action.target) approved(await page(entry, { action: "focus", ...knownTarget(entry, action.target).selector }));
      approved(await page(entry, { action: "active" }));
      const [windowsVirtualKeyCode, code] = KEYS[action.key];
      const key = action.key === "Space" ? " " : action.key;
      const properties = { key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode };
      controller.signal.throwIfAborted();
      await browser.send("Input.dispatchKeyEvent", { type: "keyDown", ...properties });
      controller.signal.throwIfAborted();
      await browser.send("Input.dispatchKeyEvent", { type: "keyUp", ...properties });
      return pass;
    }
    case "viewport":
      await setViewport(entry, { width: action.width, height: action.height, mobile: action.mobile });
      return { ...pass, viewport: observedViewport(entry, await page(entry, { action: "metrics" })) };
    case "wait": {
      const limit = performance.now() + action.timeoutMs;
      do {
        if (await matches(entry, action.condition)) return pass;
        await delay(55, undefined, { signal: controller.signal });
      } while (performance.now() < limit);
      return { passed: false, failure: "wait_timeout" };
    }
    case "assert": {
      const check = action.condition;
      if (check.kind === "screenshot") {
        const baseline = await entry.readCapture(check.baselineId);
        if (baseline.origin !== browser.origin) throw new Error("baseline_unavailable");
        const screenshot = await takeCapture(entry);
        const matched = baseline.pixelSha256 === screenshot.pixelSha256 &&
          baseline.width === screenshot.width && baseline.height === screenshot.height;
        return matched ? { ...pass, screenshot } : { passed: false, failure: "assertion_failed", screenshot };
      }
      return await matches(entry, check) ? pass : { passed: false, failure: "assertion_failed" };
    }
    case "screenshot":
      return { ...pass, screenshot: await takeCapture(entry) };
    default:
      throw new Error("invalid_action");
  }
}

module.exports = { ACTION_FAILURES, FORMAT, observedPath, setViewport, performAction };
