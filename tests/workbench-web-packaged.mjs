import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createWebToolsNativeHost } from "../electron/web-tools/native.cjs";
import { createWebToolsService } from "../electron/web-tools/service.cjs";

const resources = await fs.realpath(process.argv[2]);
const packagedNode = path.join(resources, "runtime", "node.exe");
assert.equal(await fs.realpath(process.execPath), await fs.realpath(packagedNode));
assert.equal(createHash("sha256").update(await fs.readFile(packagedNode)).digest("hex"),
  "3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237");
const unpacked = path.join(resources, "app.asar.unpacked");
const sdk = path.join(unpacked, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "index.js");
const extension = path.join(unpacked, "resources", "pi-extensions", "web-tools.ts");
const nativeTransport = path.join(unpacked, "electron", "web-tools", "native.cjs");
await Promise.all([sdk, extension, nativeTransport].map((filename) => fs.access(filename)));
const temp = await fs.realpath(os.tmpdir());
const root = await fs.mkdtemp(path.join(temp, "beichen-web-packaged-"));
const workspace = path.join(root, "project");
const agent = path.join(root, "agent");
await Promise.all([fs.mkdir(workspace), fs.mkdir(agent)]);
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
await fs.writeFile(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
  api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "unused", models: [
    { id: "native-only", reasoning: false, contextWindow: 16384, maxTokens: 1024 },
  ],
} } }));

const requested = [];
const server = http.createServer((request, response) => {
  requested.push(request.url);
  if (request.url.startsWith("/search?")) {
    response.setHeader("content-type", "application/json").end(JSON.stringify({ results: [
      { url: "https://example.org/packaged", title: "Packaged Web handler", content: "Local fixture search evidence" },
    ] }));
    return;
  }
  assert.equal(request.url, "/docs/local");
  response.setHeader("content-type", "text/html; charset=utf-8").end("<main>已授权正文<script>excluded()</script></main>");
});
await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const scope = { root: workspace, sessionId: "packed-web-native-fixture" };
const service = createWebToolsService({
  assertScope: (input) => input.root === scope.root && input.sessionId === scope.sessionId,
  readPolicy: () => ({
    search: { endpoint: origin + "/search", provider: "searxng", allowLoopback: true },
    fetch: [{ origin, pathPrefix: "/docs", allowLoopback: true }],
  }),
});
const privateHost = createWebToolsNativeHost(service);
let session;
try {
  const binding = await privateHost.attach(scope);
  Object.assign(process.env, binding.environment);
  const pi = await import(pathToFileURL(sdk).href);
  const settingsManager = pi.SettingsManager.inMemory();
  const resourceLoader = new pi.DefaultResourceLoader({ cwd: workspace, agentDir: agent, settingsManager,
    noExtensions: true, noSkills: true, noContextFiles: true, additionalExtensionPaths: [extension] });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const modelRuntime = await pi.ModelRuntime.create({ allowModelNetwork: false });
  ({ session } = await pi.createAgentSession({ cwd: workspace, agentDir: agent, modelRuntime, settingsManager, resourceLoader,
    sessionManager: pi.SessionManager.inMemory(workspace, { id: scope.sessionId }), tools: ["web_search", "web_fetch"] }));
  await session.bindExtensions({ mode: "rpc" });
  assert.deepEqual(session.getActiveToolNames(), ["web_search", "web_fetch"]);
  const tools = new Map(session.agent.state.tools.map((tool) => [tool.name, tool]));
  const search = await tools.get("web_search").execute("packed-search", { query: "test lookup" });
  assert.equal(search.details.sources[0].url, "https://example.org/packaged");
  const fetch = await tools.get("web_fetch").execute("packed-fetch", { url: origin + "/docs/local" });
  assert.equal(fetch.details.text, "已授权正文");
  const denied = await tools.get("web_fetch").execute("packed-denial", { url: origin + "/denied" });
  assert.equal(denied.details.issue, "path_denied");
  assert.equal(requested.length, 2);
  assert.deepEqual(session.messages, []);
  process.stdout.write(JSON.stringify({ ok: true, node: process.version, runtimeExtension: extension,
    nativeTransport, activeTools: session.getActiveToolNames(), actualLoopbackRequests: requested.length, modelPrompts: 0 }) + "\n");
} finally {
  await session?.dispose();
  privateHost.dispose();
  service.dispose();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  assert.equal(path.dirname(await fs.realpath(root)), temp);
  await fs.rm(root, { recursive: true, force: true });
}
