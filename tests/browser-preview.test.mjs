import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import policy from "../electron/browser/browser-policy.cjs";
import artifacts from "../electron/browser/browser-artifacts.cjs";

test("preview authority is the approved loopback origin, including the scheme and port", () => {
  const origin = policy.parseLoopbackUrl("http://127.0.0.1:4317/open?session=value").origin;
  assert.equal(origin, "http://127.0.0.1:4317");
  assert.equal(policy.isApprovedRequest(origin + "/asset", origin), true);
  assert.equal(policy.isApprovedRequest("ws://127.0.0.1:4317/hmr", origin), true);
  for (const candidate of ["http://127.0.0.1:4318/away", "http://localhost:4317/alias", "https://127.0.0.1:4317/secure",
    "ws://127.0.0.1:4318/hmr", "data:text/html,test", "file:///C:/example.txt", "https://example.invalid/"]) {
    assert.equal(policy.isApprovedRequest(candidate, origin), false, candidate);
  }
  assert.throws(() => policy.parseLoopbackUrl("http://a:b@127.0.0.1:4317/"), /credential-free/);
  assert.equal(policy.parseLoopbackUrl("http://[::1]:4820/").hostname, "[::1]");
});

test("browser diagnostics redact logged credentials and URL query/fragment data", () => {
  const output = policy.safeDiagnosticText("http://127.0.0.1:9000/api?token=private#fragment token=secret Bearer private");
  assert.equal(output, "http://127.0.0.1:9000/api [redacted] [redacted]");
  assert.equal(policy.diagnosticUrl("ws://localhost:9000/live?key=example#part"), "ws://localhost:9000/live");
});

test("recorded actions contain only bounded fields and cannot authorize another origin", () => {
  const origin = "http://127.0.0.1:4500";
  assert.deepEqual(policy.sanitizeStep({ type: "click", selector: "#go", javascript: "ignored" }, origin), { type: "click", selector: "#go" });
  assert.deepEqual(policy.sanitizeStep({ type: "input", selector: "#search", text: "example" }, origin), { type: "input", selector: "#search", text: "example" });
  assert.equal(policy.sanitizeStep({ type: "input", selector: "#search", text: "token=private" }, origin), null);
  assert.equal(policy.sanitizeStep({ type: "navigate", path: "//127.0.0.1:4501/target" }, origin), null);
  assert.equal(policy.sanitizeStep({ type: "navigate", path: "/target?query=value" }, origin), null);
  assert.equal(policy.sanitizeStep({ type: "scroll", x: -1, y: 30 }, origin), null);
  assert.equal(policy.sanitizeStep({ type: "viewport", width: 2000, height: 500 }, origin), null);
});

test("verification artifacts are durable and workspace-scoped", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-browser-store-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const state = path.join(root, "state");
  const work = path.join(root, "first");
  const creator = new artifacts.BrowserArtifactStore(state, work);
  const artifact = await creator.write({ kind: "recording", origin: "http://127.0.0.1:4321", steps: [{ type: "click", selector: "#check" }] });
  const restarted = new artifacts.BrowserArtifactStore(state, work);
  assert.deepEqual(await restarted.list(), [artifact]);
  assert.equal(artifact.stepCount, 1);
  assert.equal((await restarted.read(artifact.id)).steps[0].selector, "#check");
  const other = new artifacts.BrowserArtifactStore(state, path.join(root, "another"));
  assert.deepEqual(await other.list(), []);
  await assert.rejects(other.read(artifact.id), { code: "ENOENT" });
  await assert.rejects(restarted.read("../escape"), /artifact/);
});
