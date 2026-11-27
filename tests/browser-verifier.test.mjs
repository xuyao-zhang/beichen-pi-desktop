import assert from "node:assert/strict";
import { test } from "node:test";
import os from "node:os";
import { originRequest, publicStep, verifyAction } from "../electron/browser-verifier/policy.cjs";
import { publicControls } from "../electron/browser-verifier/page.cjs";
import { openWorkerEndpoint, connectVerifier } from "../electron/browser-verifier/transport.cjs";

const origin = "http://127.0.0.1:4191";
const target = "0123456789ab.1";

test("Browser verification accepts bounded types and credential-free relative navigation only", () => {
  assert.deepEqual(originRequest(origin + "/items"), { origin, path: "/items", href: origin + "/items" });
  assert.throws(() => originRequest(origin + "/items?value=not-part-of-a-route"), /invalid_path/);
  assert.throws(() => originRequest("http://fixture:dummy@127.0.0.1:4191/"), /credential-free/);
  for (const path of ["//127.0.0.1:4192/", "/\\127.0.0.1:4192/", "/items#test", "/%00", "file:///temporary", "https://example.invalid/"]) {
    assert.throws(() => verifyAction({ type: "navigate", path }, origin));
  }
  assert.throws(() => verifyAction({ type: "evaluate", script: "2 + 2" }, origin), /invalid_action/);
  assert.throws(() => verifyAction({ type: "click", target, injected: true }, origin), /invalid_action/);
  assert.throws(() => verifyAction({ type: "click", target: "#fixture" }, origin), /invalid_target/);
  assert.throws(() => verifyAction({ type: "key", key: "F12" }, origin), /invalid_key/);
  assert.throws(() => verifyAction({ type: "key", key: "constructor" }, origin), /invalid_key/);
  assert.throws(() => verifyAction({ type: "fill", target, text: "password=fixture-canary" }, origin), /unsafe_input/);
  assert.throws(() => verifyAction({ type: "wait", condition: { kind: "path", path: "/" }, timeoutMs: 20000 }, origin), /invalid_wait/);
  assert.deepEqual(verifyAction({ type: "viewport", width: 390, height: 640, mobile: true }, origin),
    { type: "viewport", width: 390, height: 640, mobile: true });
});

test("recorded steps omit supplied text and visible observations obey a byte ceiling", () => {
  const control = { role: "input", target };
  assert.deepEqual(publicStep(verifyAction({ type: "fill", target, text: "Current fixture value" }, origin), control),
    { type: "fill", target: control, inputRequired: true });
  assert.deepEqual(publicStep(verifyAction({ type: "assert", condition: { kind: "text", target, includes: "Current fixture value" } }, origin), control),
    { type: "assert", condition: { kind: "text", target: control, inputRequired: true } });
  const dense = Array.from({ length: 56 }, (_, index) => ({
    index: index + 1, role: "select", label: "安全".repeat(50), options: Array(30).fill("选项".repeat(60)),
  }));
  const projected = publicControls(dense, "0123456789ab");
  assert(projected.truncated && projected.controls.length > 0);
  assert(Buffer.byteLength(JSON.stringify(projected.controls)) <= 14 * 1024 + 2);
});

test("worker pipe accepts only the expected isolated session and aborts a disconnected authorized action", async (t) => {
  const connected = Promise.withResolvers();
  const interrupted = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  let calls = 0;
  const endpoint = await openWorkerEndpoint({
    sessionId: "fixture-browser-worker", cwd: os.tmpdir(),
    async invoke(action) {
      calls++;
      if (action.type === "wait") { connected.resolve(); await waiting.promise; }
      return { passed: true, type: action.type };
    },
    onInterrupted() { interrupted.resolve(); },
  });
  t.after(() => { waiting.resolve(); endpoint.close(); });
  const worker = connectVerifier(endpoint.environment);
  const foreign = connectVerifier({ ...endpoint.environment, BEICHEN_BROWSER_VERIFIER_SESSION: "other-browser-worker" });
  const mismatch = connectVerifier({ ...endpoint.environment, BEICHEN_BROWSER_VERIFIER_PROOF: "0".repeat(64) });
  await assert.rejects(foreign.invoke({ type: "snapshot" }), /verification_unavailable/);
  await assert.rejects(mismatch.invoke({ type: "snapshot" }), /verification_unavailable/);
  assert.equal(calls, 0);
  assert.deepEqual(await worker.invoke({ type: "snapshot" }), { passed: true, type: "snapshot" });
  const abort = new AbortController();
  const request = worker.invoke({ type: "wait" }, abort.signal);
  await connected.promise;
  abort.abort(new Error("Fixture cancellation"));
  await assert.rejects(request, /Fixture cancellation/);
  await interrupted.promise;
  assert.equal(calls, 2);
});
