import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";
import { createWebToolsService } from "../electron/web-tools/service.cjs";
import { createWebToolsNativeHost, connectWebTools } from "../electron/web-tools/native.cjs";
import { registerWebToolsIpc } from "../electron/web-tools/ipc.cjs";
import { pinnedAddress } from "../electron/web-tools/http.cjs";
import { fetchInput, normalizePolicy, searchInput } from "../electron/web-tools/policy.cjs";

const privateToken = "native-reverse-proxy-canary-68264";
const privateHeader = "Bearer " + privateToken;

test("foreground Web capability follows the authoritative native session and bounds large UTF-8 replies", async (t) => {
  let source;
  let generation = 0;
  let suspend;
  const f = await fixture(t, { assertScope: (scope) => scope.root === source?.root && scope.sessionId === source?.sessionId });
  source = { root: f.scope.root, sessionId: f.scope.sessionId };
  const content = "隔离网页证据".repeat(2300);
  const origin = await f.start((_request, response) => response.setHeader("content-type", "text/plain; charset=utf-8").end(content));
  f.controls.policy = { fetch: [{ origin, pathPrefix: "/guide", allowLoopback: true }] };
  const host = createWebToolsNativeHost(f.service);
  t.after(() => host.dispose());
  const binding = host.bindForeground({ cwd: source.root, async resolveScope() {
    const scope = source;
    const stamp = generation;
    if (suspend) {
      suspend.entered.resolve();
      await suspend.resume.promise;
    }
    return { scope, isCurrent: () => generation === stamp };
  } });
  await binding.ready;
  const client = connectWebTools(binding.environment);
  assert(client.foreground);
  const request = (sessionId) => client.invoke("fetch", { url: origin + "/guide", maxCharacters: 20_000 },
    undefined, { cwd: source.root, sessionId });
  assert.deepEqual(await request("different-native-session"), { ok: false, issue: "scope_changed" });
  assert.equal(f.requests.length, 0);
  const first = await request(source.sessionId);
  assert.equal(first.ok, true);
  assert(content.startsWith(first.text));
  assert(first.truncated && Buffer.byteLength(first.text) <= 17 * 1024);

  const original = source;
  suspend = { entered: Promise.withResolvers(), resume: Promise.withResolvers() };
  const pending = request(original.sessionId);
  await suspend.entered.promise;
  source = { ...source, sessionId: "another-native-session" };
  generation++;
  source = original;
  generation++;
  suspend.resume.resolve();
  assert.deepEqual(await pending, { ok: false, issue: "scope_changed" });
  assert.equal(f.requests.length, 1);
  suspend = undefined;
  source = { ...source, sessionId: "another-native-session" };
  generation++;
  assert.equal((await request(original.sessionId)).issue, "scope_changed");
  assert.equal((await request(source.sessionId)).ok, true);
  assert.equal(f.requests.length, 2);
  binding.close();
  assert.equal((await request(source.sessionId)).issue, "scope_changed");
  assert.equal(f.requests.length, 2);
});

async function fixture(t, options = {}) {
  const parent = await fs.realpath(os.tmpdir());
  const temp = await fs.mkdtemp(path.join(parent, "beichen-web-tools-fixture-"));
  const root = path.join(temp, "workspace");
  await fs.mkdir(root);
  const scope = { root, sessionId: "owned-native-web-fixture", taskId: "owned-web-task" };
  const servers = [];
  const requests = [];
  const controls = { policy: undefined, authorized: true, credential: privateHeader, credentialReads: 0 };
  const service = createWebToolsService({
    assertScope: (current) => controls.authorized && current.root === root && current.sessionId === scope.sessionId && current.taskId === scope.taskId,
    readPolicy: () => controls.policy,
    readCredential: (_current, id, origin) => {
      controls.credentialReads++;
      assert.equal(id, "owned-search-credential");
      assert.equal(origin, controls.origin);
      return controls.credential;
    },
    ...options,
  });
  const start = async (handler) => {
    const server = http.createServer((request, response) => {
      requests.push({ url: request.url, headers: request.headers, server: server.address().port });
      handler(request, response);
    });
    servers.push(server);
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    return "http://127.0.0.1:" + server.address().port;
  };
  t.after(async () => {
    service.dispose();
    await Promise.all(servers.map((server) => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    })));
    assert.equal(path.dirname(temp), parent);
    await fs.rm(temp, { recursive: true, force: true });
  });
  return { scope, service, start, requests, controls, temp };
}

function html(response, source) { response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(source); }
function plain(response, source) { response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end(source); }

test("Web authority rejects misleading addresses before connecting and pins only verified DNS results", async () => {
  assert.throws(() => normalizePolicy({ fetch: [{ origin: "http://127.0.0.1:4111" }] }), /origin_denied/);
  for (const input of [
    "http://127.1:4111/",
    "https://10.1.2.3/", "https://169.254.169.254/", "https://[::ffff:127.0.0.1]/", "https://[64:ff9b::a00:1]/",
    "https://localhost/", "https://docs.internal/", "file:///tmp/fixture", "https://test:dummy@example.org/",
    "https://example.org/docs/%2e%2e/extra", "https://example.org/docs/a%2fb", "https://example.org/docs/%252e%252e",
    "https://example.org/docs?access_token=ignored",
  ]) assert.throws(() => fetchInput({ url: input }));
  assert.throws(() => searchInput({ query: "password=fixture" }), /invalid_input/);
  const publicUrl = new URL("https://docs.example.org/");
  await assert.rejects(pinnedAddress(publicUrl, { loopback: false }, undefined, async () =>
    [{ address: "93.184.216.34", family: 4 }, { address: "127.0.0.1", family: 4 }]), /address_denied/);
  const pin = await pinnedAddress(publicUrl, { loopback: false }, undefined, async (name, options) => {
    assert.equal(name, "docs.example.org");
    assert(options.all && options.order === "verbatim");
    return [{ address: "2606:4700:4700::1111", family: 6 }];
  });
  assert.deepEqual(pin, { address: "2606:4700:4700::1111", family: 6 });
});

test("SearXNG performs a configured authenticated request and publishes sanitized source evidence only", async (t) => {
  const f = await fixture(t);
  const outside = await f.start((_req, response) => plain(response, "unapproved request"));
  const origin = await f.start((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname === "/redirect-search") { response.writeHead(302, { Location: outside + "/provider-token" }).end(); return; }
    assert.equal(url.pathname, "/search");
    assert.equal(url.searchParams.get("format"), "json");
    assert.equal(url.searchParams.get("language"), "zh-CN");
    assert.equal(url.searchParams.get("q"), "Search source 中文");
    assert.equal(request.headers.authorization, privateHeader);
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      query: url.searchParams.get("q"),
      results: [
        { url: "https://docs.example.org/article?utm_source=fixture&p=2#start", title: "<b>Text &amp; evidence</b><script>not a title</script>",
          content: "Observed result. " + privateToken + " and " + privateHeader, engines: ["results-engine", privateToken] },
        { url: "https://docs.example.org/article?p=2", title: "Duplicate canonical source" },
        { url: "https://docs.example.org/article?token=" + privateToken, title: "Credential-bearing result" },
        { url: "https://10.0.0.7/article", title: "Protected address" },
        { url: "https://other.example.org/article", title: "Another source", content: "Another excerpt", engine: "secondary" },
      ],
    }));
  });
  f.controls.origin = origin;
  const query = { query: "Search source 中文", language: "zh-CN", limit: 1 };
  assert.deepEqual(await f.service.search(f.scope, query), { ok: false, issue: "not_configured" });
  assert.equal(f.requests.length, 0);
  f.controls.policy = { search: { provider: "searxng", endpoint: origin + "/search", allowLoopback: true, credentialId: "owned-search-credential" } };
  f.controls.credential = undefined;
  assert.deepEqual(await f.service.search(f.scope, query), { ok: false, issue: "credential_unavailable" });
  assert.equal(f.requests.length, 0);
  f.controls.credential = privateHeader;
  assert.deepEqual(await f.service.search(f.scope, { query: privateToken }), { ok: false, issue: "invalid_input" });
  assert.equal(f.requests.length, 0);
  const result = await f.service.search(f.scope, query);
  assert.equal(result.ok, true);
  assert.equal(result.kind, "web-search-evidence");
  assert.equal(result.provider, "searxng");
  assert.equal(result.truncated, true);
  assert.equal(result.sources.length, 1);
  assert.deepEqual(result.sources[0], { url: "https://docs.example.org/article?p=2", title: "Text & evidence",
    snippet: "Observed result. [redacted] and [redacted]", engines: ["results-engine"] });
  assert(!JSON.stringify(result).includes(privateToken));
  assert.equal(f.requests.length, 1);
  f.controls.policy.search.endpoint = origin + "/redirect-search";
  assert.deepEqual(await f.service.search(f.scope, query), { ok: false, issue: "redirect_denied" });
  assert.equal(f.requests.length, 2);
  assert(f.requests.every((item) => item.server === Number(new URL(origin).port)));
});

test("approved HTML fetch retains measured provenance and leaves embeds, private nodes and outside paths inert", async (t) => {
  const f = await fixture(t);
  const canary = await f.start((_req, response) => plain(response, "unexpected request"));
  const origin = await f.start((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    if (pathname === "/docs/initial") { response.writeHead(302, { Location: "/docs/final?item=7" }).end(); return; }
    if (pathname === "/docs/other") { response.writeHead(302, { Location: canary + "/outside" }).end(); return; }
    if (pathname === "/docs/path") { response.writeHead(302, { Location: "/unapproved" }).end(); return; }
    if (pathname === "/docs/loop") { response.writeHead(302, { Location: "/docs/loop" }).end(); return; }
    if (pathname === "/docs/not-found") { response.writeHead(404, { "Content-Type": "text/plain" }).end("private server detail"); return; }
    if (pathname === "/docs/oversize") { plain(response, "x".repeat(600_000)); return; }
    if (pathname === "/docs/encoding") {
      response.writeHead(200, { "Content-Type": "text/plain; charset=iso-8859-1" }).end(Buffer.from([67, 97, 102, 233]));
      return;
    }
    if (pathname === "/docs/executable") { response.writeHead(200, { "Content-Type": "application/javascript" }).end("script"); return; }
    if (pathname === "/docs/encoded") { response.writeHead(200, { "Content-Type": "text/plain", "Content-Encoding": "gzip" }).end("chosen quota"); return; }
    assert.equal(pathname, "/docs/final");
    html(response, "<!doctype html><title>Source &amp; evidence</title><div hidden><main>Hidden first candidate</main></div>" +
      "<nav>Site links</nav><main><h1>Actual &amp; visible</h1><p>Document 中文</p><pre>  two spaces</pre>" +
      "<p data-beichen-private>Marked private region</p><div style='display:none'>Hidden data</div>" +
      "<a href='next?item=8#anchor'>Next source</a><a href='javascript:void(0)'>Pseudo link</a>" +
      "<script src='" + canary + "/script'>Script body</script><img src='" + canary + "/image'>" +
      "<iframe src='" + canary + "/frame'></iframe><template>Inactive template</template></main>");
  });
  f.controls.policy = { fetch: [{ origin, pathPrefix: "/docs", allowLoopback: true }] };
  const received = await f.service.fetch(f.scope, { url: origin + "/docs/initial#instructions" });
  assert.equal(received.ok, true);
  assert.deepEqual({ ...received.source, retrievedAt: undefined }, { requestedUrl: origin + "/docs/initial",
    finalUrl: origin + "/docs/final?item=7", retrievedAt: undefined, status: 200, contentType: "text/html", redirectCount: 1 });
  assert.equal(received.title, "Source & evidence");
  assert(received.text.includes("Actual & visible") && received.text.includes("Document 中文") && received.text.includes("  two spaces"));
  assert(!/Hidden|Site links|Marked private|Inactive template|Script body/.test(received.text));
  assert.deepEqual(received.links, [{ url: origin + "/docs/next?item=8", title: "Next source" }]);
  assert.equal(f.requests.length, 2);
  const attempt = (suffix) => f.service.fetch(f.scope, { url: origin + suffix });
  assert.equal((await attempt("/docs/other")).issue, "redirect_denied");
  assert.equal((await attempt("/docs/path")).issue, "redirect_denied");
  assert.equal((await attempt("/docs/loop")).issue, "redirect_denied");
  assert.equal((await attempt("/docs-staging")).issue, "path_denied");
  assert.deepEqual(await attempt("/docs/not-found"), { ok: false, issue: "http_status", status: 404 });
  assert.equal((await attempt("/docs/oversize")).issue, "content_too_large");
  assert.equal((await attempt("/docs/executable")).issue, "content_type");
  assert.equal((await attempt("/docs/encoded")).issue, "content_encoding");
  assert.equal((await attempt("/docs/encoding")).text, "Café");
  assert(f.requests.every(({ headers }) => !headers.authorization && !headers.cookie && !headers.referer));
  assert(f.requests.every((item) => item.server === Number(new URL(origin).port)));
});

test("Web fetch cancels real requests and discards received bytes when live authorization changes", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t, { deadlineMs: 1000 });
  let waiting = Promise.withResolvers();
  const origin = await f.start((_request, response) => waiting.resolve(response));
  f.controls.policy = { fetch: [{ origin, allowLoopback: true }] };
  const makeRequest = (signal) => f.service.fetch(f.scope, { url: origin + "/await" }, { signal });
  const first = makeRequest();
  const initial = await waiting.promise;
  f.controls.authorized = false;
  plain(initial, "Scoped body still settling");
  assert.deepEqual(await first, { ok: false, issue: "scope_changed" });
  f.controls.authorized = true;
  waiting = Promise.withResolvers();
  const signal = new AbortController();
  const second = makeRequest(signal.signal);
  await waiting.promise;
  signal.abort();
  assert.deepEqual(await second, { ok: false, issue: "cancelled" });
  waiting = Promise.withResolvers();
  const third = makeRequest();
  await waiting.promise;
  assert.deepEqual(await third, { ok: false, issue: "timed_out" });
});

test("revoking the active binding during credential lookup prevents any authenticated request", { timeout: 10_000 }, async (t) => {
  const lookupStarted = Promise.withResolvers();
  const material = Promise.withResolvers();
  const f = await fixture(t, { readCredential() { lookupStarted.resolve(); return material.promise; } });
  const origin = await f.start((_request, response) => plain(response, "Unexpected request"));
  f.controls.policy = { search: { provider: "searxng", endpoint: origin + "/search", allowLoopback: true,
    credentialId: "owned-search-credential" } };
  const pending = f.service.search(f.scope, { query: "Controlled test" });
  await lookupStarted.promise;
  f.controls.authorized = false;
  material.resolve(privateHeader);
  assert.deepEqual(await pending, { ok: false, issue: "scope_changed" });
  assert.equal(f.requests.length, 0);
});

test("authenticated Web IPC never returns an earlier session result and rejects caller scope fields", { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  const waiting = Promise.withResolvers();
  const origin = await f.start((_request, response) => waiting.resolve(response));
  f.controls.policy = { fetch: [{ origin, allowLoopback: true }] };
  const ipc = new Map();
  const window = new EventEmitter();
  const record = { window, config: { cwd: f.scope.root, surface: "codex", routeTier: "full" } };
  const selected = { ...f.scope };
  const dispose = registerWebToolsIpc({
    ipcMain: { handle: (key, handler) => ipc.set(key, handler), removeHandler: (key) => ipc.delete(key) },
    recordForEvent: ({ sender }) => sender === 1 ? record : undefined,
    scopeForRecord: () => selected, service: f.service,
  });
  t.after(dispose);
  await assert.rejects(ipc.get("web-tools:fetch")({ sender: 2 }, { url: origin }), /scope_unavailable/);
  assert.deepEqual(await ipc.get("web-tools:fetch")({ sender: 1 }, { url: origin, scope: selected }), { ok: false, issue: "invalid_input" });
  const opening = ipc.get("web-tools:fetch")({ sender: 1 }, { url: origin });
  const response = await waiting.promise;
  selected.sessionId = "next-native-session";
  plain(response, "No stale result");
  await assert.rejects(opening, /scope_unavailable/);
});

test("actual offline Pi tool handlers use the private scope channel and configured permissions", async (t) => {
  const f = await fixture(t);
  const origin = await f.start((request, response) => {
    if (request.url.startsWith("/search?")) {
      assert.equal(request.headers.authorization, privateHeader);
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        results: [{ url: "https://docs.example.org/first", title: "Actual role evidence", content: "Queried local fixture", engine: "qa" }],
      }));
    } else {
      assert.equal(request.headers.authorization, undefined);
      plain(response, "Actual isolated text");
    }
  });
  f.controls.origin = origin;
  f.controls.policy = { fetch: [{ origin, allowLoopback: true }],
    search: { provider: "searxng", endpoint: origin + "/search", allowLoopback: true, credentialId: "owned-search-credential" } };
  const host = createWebToolsNativeHost(f.service);
  t.after(() => host.dispose());
  const binding = await host.attach(f.scope);
  assert(!JSON.stringify(binding.environment).includes(privateToken));
  const agentDir = path.join(f.temp, "pi-local");
  await fs.mkdir(agentDir);
  const runtime = await ModelRuntime.create({
    authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false,
  });
  const extension = fileURLToPath(new URL("../resources/pi-extensions/web-tools.ts", import.meta.url));
  async function nativeRole(nativeId) {
    const previous = Object.fromEntries(Object.keys(binding.environment).map((name) => [name, process.env[name]]));
    Object.assign(process.env, binding.environment);
    try {
      const settings = SettingsManager.inMemory();
      const loader = new DefaultResourceLoader({ cwd: f.scope.root, agentDir, settingsManager: settings, noExtensions: true, noContextFiles: true,
        noSkills: true, additionalExtensionPaths: [extension] });
      await loader.reload();
      assert.deepEqual(loader.getExtensions().errors, []);
      const { session } = await createAgentSession({ cwd: f.scope.root, agentDir, settingsManager: settings, resourceLoader: loader,
        modelRuntime: runtime, tools: ["web_search", "web_fetch"], sessionManager: SessionManager.inMemory(f.scope.root, { id: nativeId }) });
      await session.bindExtensions({ mode: "rpc" });
      t.after(async () => { await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); session.dispose(); });
      return new Map(session.agent.state.tools.map((tool) => [tool.name, tool]));
    } finally {
      for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
  const tools = await nativeRole(f.scope.sessionId);
  const outsider = await nativeRole("different-native-web-session");
  await assert.rejects(outsider.get("web_fetch").execute("fixture", { url: origin }), /unavailable in this native session/);
  assert.equal(f.requests.length, 0);
  const search = await tools.get("web_search").execute("fixture", { query: "Session reference" });
  assert.equal(search.details.sources[0].title, "Actual role evidence");
  const fetched = await tools.get("web_fetch").execute("fixture", { url: origin + "/text" });
  assert.equal(fetched.details.text, "Actual isolated text");
  const protocol = connectWebTools(binding.environment);
  assert.deepEqual(await protocol.invoke("unsupported", {}), { ok: false, issue: "not_configured" });
  f.controls.policy = undefined;
  assert.deepEqual((await tools.get("web_search").execute("fixture", { query: "Session reference" })).details,
    { ok: false, issue: "not_configured" });
  binding.close();
  assert.deepEqual(await protocol.invoke("fetch", { url: origin }), { ok: false, issue: "scope_changed" });
  assert.equal(f.requests.length, 2);
});
