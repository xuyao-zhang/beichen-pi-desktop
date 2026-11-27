import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const resources = await fs.realpath(process.argv[2]);
const executable = path.join(resources, "runtime", "node.exe");
assert.equal(await fs.realpath(process.execPath), await fs.realpath(executable));
assert.equal(createHash("sha256").update(await fs.readFile(executable)).digest("hex"),
  "3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237");
const unpacked = path.join(resources, "app.asar.unpacked");
const host = path.join(unpacked, "electron", "browser-verifier", "role-host.mjs");
const modelChoices = path.join(unpacked, "electron", "browser-verifier", "model-choices.mjs");
const extension = path.join(unpacked, "resources", "pi-extensions", "browser-verification.ts");
const bundle = path.join(unpacked, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "index.js");
await Promise.all([host, extension, bundle, modelChoices].map((filename) => fs.access(filename)));
const { openWorkerEndpoint } = createRequire(import.meta.url)(path.join(unpacked, "electron", "browser-verifier", "transport.cjs"));
const temporary = await fs.realpath(os.tmpdir());
const root = await fs.mkdtemp(path.join(temporary, "beichen-browser-role-packaged-"));
const workspace = path.join(root, "project");
const agentDirectory = path.join(root, "agent");
await Promise.all([fs.mkdir(workspace), fs.mkdir(agentDirectory)]);
const sessionId = randomUUID();
const expected = { provider: "fixture", modelId: "offline", thinkingLevel: "off",
  api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1" };
await fs.writeFile(path.join(agentDirectory, "models.json"), JSON.stringify({ providers: { fixture: {
  api: expected.api, baseUrl: expected.baseUrl, apiKey: "not-sent",
  models: [{ id: expected.modelId, reasoning: false, contextWindow: 16384, maxTokens: 1024 }],
} } }));

let calls = 0;
const endpoint = await openWorkerEndpoint({ sessionId, cwd: workspace, onInterrupted() {}, invoke() {
  calls++;
  throw new Error("Packaging check does not run model or browser tasks");
} });
const allowedEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(?:path|systemroot|windir|temp|tmp|userprofile|appdata|localappdata|comspec|pathext|home|lang)$/i.test(key)));
const child = spawn(executable, [host], {
  cwd: workspace, windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"],
  env: { ...allowedEnv, ...endpoint.environment, PI_CODING_AGENT_DIR: agentDirectory, PI_OFFLINE: "1" },
});
child.stderr.resume();
const exit = new Promise((resolve) => child.once("close", resolve));
const ready = Promise.withResolvers();
child.once("error", ready.reject);
const state = Promise.withResolvers();
const lines = createInterface({ input: child.stdout });
lines.on("line", (line) => {
  let event;
  try { event = JSON.parse(line); } catch { return; }
  if (event.type === "response" && event.id === "read-only") state.resolve(event.data);
});
child.on("message", (event) => {
  if (event.type === "browser_role_ready") ready.resolve(event);
  if (event.type === "browser_role_boot_error") ready.reject(new Error(event.issue));
});
const bootDeadline = AbortSignal.timeout(12_000);
const limited = (promise) => Promise.race([promise, new Promise((_, reject) =>
  bootDeadline.addEventListener("abort", () => reject(new Error("Packaged native Browser role timed out")), { once: true }))]);
try {
  child.send({ type: "browser_role_seed", setup: { agentDirectory, bundle, extension }, expected, sessionId });
  const attestation = await limited(ready.promise);
  assert.equal(attestation.sessionId, sessionId);
  assert.deepEqual(attestation.tools, ["browser_verify"]);
  assert.equal(attestation.seededMessages, 0);
  assert(attestation.systemPromptBytes > 0 && attestation.systemPromptBytes < 2048);
  child.stdin.write(JSON.stringify({ id: "read-only", type: "get_state" }) + "\n");
  const native = await limited(state.promise);
  assert.equal(native.sessionId, sessionId);
  assert.equal(native.model.id, expected.modelId);
  assert.equal(native.sessionFile, undefined);
  assert.equal(native.messageCount, 0);
  assert.equal(calls, 0);
  const { configuredBrowserModels } = await import(pathToFileURL(modelChoices).href);
  const offered = await configuredBrowserModels({ getAvailableSnapshot: () => [native.model] }, bundle);
  assert.deepEqual(offered.map(({ provider, modelId, thinkingLevels }) => ({ provider, modelId, thinkingLevels })),
    [{ provider: expected.provider, modelId: expected.modelId, thinkingLevels: ["off"] }]);
  process.stdout.write(JSON.stringify({ ok: true, node: process.version, unpackedRole: host, unpackedTool: extension,
    roles: attestation.tools, systemPromptBytes: attestation.systemPromptBytes, offlineStateRequests: 1,
    nativeThinkingOptions: offered[0].thinkingLevels, modelPromptWrites: 0 }) + "\n");
} finally {
  lines.close();
  endpoint.close();
  child.kill();
  await exit;
  assert.equal(path.dirname(await fs.realpath(root)), temporary);
  await fs.rm(root, { recursive: true, force: true });
}
