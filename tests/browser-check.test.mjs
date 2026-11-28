import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createBrowserCheck, checkRequest } = require("../electron/browser-verifier/check.cjs");
const { countedConsoleError, countedNetworkFailure, isFaviconProbe } = require("../electron/browser/browser-policy.cjs");
const { permissionFor } = require("../electron/workbench/permissions.cjs");
const { declaredPorts } = require("../electron/browser-discovery/declarations.cjs");

const origin = "http://127.0.0.1:5199";

test("page errors exclude the favicon probe, blocked requests and console echoes of failed loads", () => {
  assert.equal(isFaviconProbe(origin + "/favicon.ico"), true);
  assert.equal(countedNetworkFailure(origin + "/favicon.ico", 404), false);
  assert.equal(countedNetworkFailure(origin + "/api/items", 404), true);
  assert.equal(countedNetworkFailure(origin + "/favicon.ico", 500), true);
  assert.equal(countedConsoleError("Uncaught TypeError: Cannot read properties of undefined (reading 'name')", origin + "/app.js", origin), true);
  assert.equal(countedConsoleError("Failed to load resource: the server responded with a status of 404 (Not Found)", origin + "/missing.js", origin), false);
  assert.equal(countedConsoleError("GET http://127.0.0.1:6000/x net::ERR_BLOCKED_BY_CLIENT", origin + "/", origin), false);
  assert.equal(countedConsoleError("WebSocket connection to 'ws://127.0.0.1:6000/socket' failed", origin + "/", origin), false);
  assert.equal(countedConsoleError("Bad response from " + origin + "/api/items.", origin + "/", origin), true);
});

test("browser_check requests accept only bounded actions with the fields each type uses", () => {
  assert.deepEqual(checkRequest({ url: origin + "/", actions: [{ type: "click", label: "Save" }, { type: "expect", text: "Saved" }] }).actions,
    [{ type: "click", label: "Save" }, { type: "expect", text: "Saved" }]);
  assert.deepEqual(checkRequest({}).actions, []);
  for (const bad of [{ script: "x" }, { actions: [{ type: "evaluate", code: "1" }] }, { actions: [{ type: "click", label: "Save", target: "abc.1" }] },
    { actions: Array.from({ length: 17 }, () => ({ type: "snapshot" })) }, { actions: [{ type: "key", key: "F12" }] },
    { actions: [{ type: "wait", text: "x", timeoutMs: 60_000 }] }]) {
    assert.throws(() => checkRequest(bad), /browser_check_invalid/, JSON.stringify(bad));
  }
  // Every permission mode lets the host decide: it asks per origin and writes nothing.
  for (const mode of ["manual", "accept-edits", "plan", "auto", "bypass"]) assert.equal(permissionFor(mode, "browser_check", {}), "allow");
});

// A recording verifier double with the real verifier's call shapes.
function fakeVerifier(options, page) {
  const calls = [];
  const runs = new Map();
  let next = 0;
  return { calls, verifier: {
    async begin({ scope, url }) {
      calls.push(["begin", url]);
      const parsed = new URL(url);
      if (!await options.confirmOrigin({ scope, origin: parsed.origin, startPath: parsed.pathname })) return { cancelled: true };
      if (!await options.assertScope(scope)) throw new Error("scope_changed");
      const id = "run-" + ++next;
      runs.set(id, { origin: parsed.origin, path: parsed.pathname, steps: [] });
      return { id, origin: parsed.origin, startPath: parsed.pathname };
    },
    async perform(id, scope, action) {
      calls.push(["perform", action]);
      if (!await options.assertScope(scope)) throw new Error("scope_changed");
      const run = runs.get(id);
      const index = run.steps.length + 1;
      const result = page(action, index, run);
      run.steps.push(result);
      return result;
    },
    async fail(id, _scope, type, failure) {
      calls.push(["fail", type, failure]);
      const run = runs.get(id);
      const result = { index: run.steps.length + 1, type, passed: false, failure, path: run.path };
      run.steps.push(result);
      return result;
    },
    async finish(id) {
      const run = runs.get(id);
      const failed = run.steps.some((step) => !step.passed) || run.errors;
      return { id: "rec-" + id, runId: id, origin: run.origin, startPath: run.path, result: failed ? "failed" : "passed", stepCount: run.steps.length,
        completedSteps: run.steps.filter((step) => step.passed).length, durationMs: 1, createdAt: 1 };
    },
    async readVerification() {
      return { diagnostics: { consoleErrors: 1, networkFailures: 1, blocked: 2,
        console: [{ message: "Uncaught TypeError: boom", url: origin + "/app.js", count: 1 }],
        network: [{ message: "HTTP 404", url: origin + "/api/items", status: 404, count: 2 }] } };
    },
    async cancel(id) { calls.push(["cancel", id]); return { result: "cancelled" }; },
    async dispose() {},
  } };
}

test("browser_check resolves labels, records unresolved targets, adds evidence, remembers the origin per session and cancels on abort", async (t) => {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-browser-check-"));
  t.after(async () => { assert.equal(path.dirname(await fs.realpath(root)), parent); await fs.rm(root, { recursive: true, force: true }); });
  const scope = { root, sessionId: "main-session" };
  const approvals = [];
  let current = true;
  let made;
  const host = createBrowserCheck({
    createVerifier: (options) => (made = fakeVerifier(options, (action, index, run) => {
      if (action.type === "snapshot") return { index, type: "snapshot", passed: true, path: run.path,
        snapshot: { controls: [{ target: "abcdefabcdef." + 1, role: "button", label: "Save" }, { target: "abcdefabcdef.2", role: "heading", label: "Items" }] } };
      if (action.type === "screenshot") return { index, type: "screenshot", passed: true, path: run.path, screenshot: { id: "shot-" + index, width: 800, height: 540 } };
      if (action.type === "click") { assert.equal(action.target, "abcdefabcdef.1"); return { index, type: "click", passed: true, path: run.path,
        errors: { console: 1, network: 1 } }; }
      if (action.type === "assert") { assert.deepEqual(action.condition, { kind: "page-text", includes: "Saved" }); return { index, type: "assert", passed: true, path: run.path }; }
      return { index, type: action.type, passed: true, path: run.path };
    })).verifier,
    scopeOf: async () => scope,
    isCurrent: async () => current,
    // The real declaration parser output, after a session listener that did not answer.
    discover: async () => [{ origin: "http://127.0.0.1:5300", url: "http://127.0.0.1:5300/", source: "owned", state: "unreachable" },
      ...declaredPorts({ dev: "vite --host 127.0.0.1 --port 5199" })],
    approveOrigin: async (_record, request) => { approvals.push(request); return true; },
  });
  const record = {};
  const backend = {};
  const result = await host.check(record, backend, scope, { actions: [{ type: "click", label: "save" }, { type: "fill", label: "Missing field", text: "x" },
    { type: "expect", text: "Saved" }] }, new AbortController().signal);
  assert.deepEqual(result.discovered, { origin, source: "declared" });
  assert.equal(result.verdict, "failed");
  assert.equal(result.url, origin + "/");
  assert.deepEqual(result.steps.map(({ type, passed, failure, label }) => [type, passed, failure ?? null, label ?? null]), [
    ["snapshot", true, null, null], ["click", true, null, "save"], ["snapshot", true, null, null], ["fill", false, "target_unavailable", "Missing field"],
    ["assert", true, null, null], ["snapshot", true, null, null], ["screenshot", true, null, null]]);
  assert.deepEqual(result.steps[1].errors, { console: 1, network: 1 });
  assert.deepEqual([result.console.errors, result.network.failures, result.network.items[0].count, result.blocked], [1, 1, 2, 2]);
  assert.deepEqual(result.screenshots, [{ id: "shot-7", width: 800, height: 540 }]);
  assert.deepEqual(result.page.controls, [{ role: "button", label: "Save" }, { role: "heading", label: "Items" }]);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 8 * 1024);
  // The same origin in the same session is not asked again; another session is.
  await host.check(record, backend, scope, { url: origin + "/" }, new AbortController().signal);
  assert.equal(approvals.length, 1);
  await host.check(record, backend, { ...scope, sessionId: "next-session" }, { url: origin + "/" }, new AbortController().signal);
  assert.equal(approvals.length, 2);
  // Abort (Stop) cancels the run; a lost scope refuses it.
  const controller = new AbortController();
  const pending = host.check(record, backend, scope, { url: origin + "/", actions: [{ type: "wait", text: "never" }] }, controller.signal);
  controller.abort();
  await assert.rejects(pending, /browser_check_cancelled/);
  current = false;
  await assert.rejects(host.check(record, backend, scope, { url: origin + "/" }, new AbortController().signal), /browser_check_(?:denied|unavailable)/);
  assert.ok(made.calls.some(([kind]) => kind === "begin"));
  await assert.rejects(host.check(record, backend, scope, { url: "https://example.com/" }, new AbortController().signal), /browser_check_(?:origin_invalid|denied|unavailable)/);
});

test("Plan mode lets browser_check open, read and capture a page but never operate it", async () => {
  const scope = { root: os.tmpdir(), sessionId: "plan-session" };
  const begun = [];
  const host = createBrowserCheck({
    createVerifier: (options) => fakeVerifier(options, (action, index, run) => {
      begun.push(action.type);
      return action.type === "snapshot" ? { index, type: "snapshot", passed: true, path: run.path, snapshot: { controls: [] } }
        : { index, type: action.type, passed: true, path: run.path };
    }).verifier,
    scopeOf: async () => scope, isCurrent: async () => true, discover: async () => [],
    approveOrigin: async () => true, readOnly: async () => true,
  });
  for (const action of [{ type: "click", label: "Save" }, { type: "fill", label: "Name", text: "x" }, { type: "select", label: "Size", option: "L" },
    { type: "key", key: "Enter" }]) {
    await assert.rejects(host.check({}, {}, scope, { url: origin + "/", actions: [action] }, new AbortController().signal), /browser_check_plan_mode/);
  }
  assert.deepEqual(begun, [], "a refused Plan-mode check never opens the page");
  const read = await host.check({}, {}, scope, { url: origin + "/", actions: [{ type: "expect", text: "Ready" }, { type: "screenshot" }] },
    new AbortController().signal);
  assert.equal(read.verdict, "passed");
  // Without a URL and without a declared or running dev server, nothing opens.
  await assert.rejects(host.check({}, {}, scope, {}, new AbortController().signal), /browser_check_no_server/);
});
