import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { createMcpHandler, Server as StatelessServer } from "@modelcontextprotocol/server";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createEcosystemImporter } from "../electron/ecosystem/importer.cjs";
import { McpGateway } from "../electron/ecosystem/mcp-gateway.cjs";
import { EcosystemStore } from "../electron/ecosystem/store.cjs";

const require = createRequire(import.meta.url);
const definition = (name, description = "Return the input") => ({
  name, description, inputSchema: { type: "object", properties: { text: { type: "string" } } },
});

function sdkServer({ onCall, tools = [definition("echo")] }) {
  const server = new Server({ name: "fixture", version: "0.1" }, { capabilities: { tools: { listChanged: true } } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    return onCall?.(request, extra) ?? { content: [{ type: "text", text: request.params.arguments.text }] };
  });
  return server;
}

function encryptedVault() {
  const key = crypto.randomBytes(32);
  return {
    seal(text) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    open(value) {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString();
    },
  };
}

async function fixture(t, options) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-mcp-test-"));
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  const another = path.join(root, "another");
  await Promise.all([home, project, another].map((directory) => fs.mkdir(directory)));
  const vault = encryptedVault();
  const database = path.join(root, "mcp.sqlite");
  let store = new EcosystemStore(database, vault);
  let gateway = new McpGateway({ store, ...options });
  t.after(async () => {
    await gateway.close();
    store.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return {
    root, project, another,
    get store() { return store; },
    get gateway() { return gateway; },
    async reopen() {
      await gateway.close();
      store.close();
      store = new EcosystemStore(database, vault);
      gateway = new McpGateway({ store, ...options });
    },
    async import(servers, { file = path.join(home, ".claude.json"), raw } = {}) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, raw ?? JSON.stringify({ mcpServers: servers }));
      const importer = createEcosystemImporter({ store, home, appData: path.join(home, "app-data") });
      const context = { owner: 7, projectRoots: [project] };
      const { revision, candidates, issues } = await importer.preview(context);
      assert.deepEqual(issues, []);
      const ids = candidates.filter((candidate) => candidate.kind === "mcp").map((candidate) => candidate.id);
      const result = await importer.apply({ ...context, revision, ids });
      await gateway.invalidateChanged(result.imported);
      return result.imported;
    },
  };
}

async function listen(t, handler) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return "http://127.0.0.1:" + server.address().port;
}

test("an approved MCP server cannot source a private Web environment name through a generic credential provider", async (t) => {
  let lookups = 0;
  let requests = 0;
  const setup = await fixture(t, { credentials: { environment() { lookups++; return "unreachable fixture credential"; } } });
  const endpoint = await listen(t, (_request, response) => { requests++; response.end("unreachable"); });
  const variable = "bEiChEn_WeB_SeArXnG_AuTh_FiXtUrE";
  const [item] = await setup.import({ reserved: { type: "http", url: endpoint + "/mcp",
    headers: { Authorization: "${" + variable + "}" } } });
  const scope = { projectRoot: setup.project };
  await setup.gateway.setServerEnabled(item.id, { enabled: true, revision: item.revision, environmentGrants: [variable] }, scope);
  const result = await setup.gateway.diagnose(item.id, scope);
  assert.equal(result.connection, "failed");
  assert.equal(result.issue, "missing_environment");
  assert.equal(lookups, 0);
  assert.equal(requests, 0);
});

test("abandoned stdio negotiation terminates its actual child but another waiter owns a shared start", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const started = path.join(f.root, "connecting.ndjson");
  const release = path.join(f.root, "allow-initialize");
  const entry = path.join(f.root, "delayed-stdio.cjs");
  const sdk = (name) => JSON.stringify(require.resolve("@modelcontextprotocol/sdk/" + name));
  await fs.writeFile(entry, [
    'const fs = require("node:fs");',
    'const { Server } = require(' + sdk("server/index.js") + ');',
    'const { StdioServerTransport } = require(' + sdk("server/stdio.js") + ');',
    'const { ListToolsRequestSchema } = require(' + sdk("types.js") + ');',
    'fs.appendFileSync(process.argv[2], String(process.pid) + "\\n");',
    'const wait = setInterval(() => {',
    '  if (!fs.existsSync(process.argv[3])) return;',
    '  clearInterval(wait);',
    '  const server = new Server({name:"delayed",version:"1"},{capabilities:{tools:{}}});',
    '  server.setRequestHandler(ListToolsRequestSchema, () => ({tools:[]}));',
    '  server.connect(new StdioServerTransport());',
    '}, 15);',
  ].join("\n"));
  const [item] = await f.import({ delayed: { command: process.execPath, args: [entry, started, release] } });
  const scope = { projectRoot: f.project };
  await f.gateway.setServerEnabled(item.id, { revision: item.revision, enabled: true }, scope);
  const pids = async () => (await fs.readFile(started, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map(Number);
  const alive = (pid) => {
    try { process.kill(pid, 0); return true; }
    catch (error) { if (error.code === "ESRCH") return false; throw error; }
  };
  async function wait(check, label) {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      const value = await check();
      if (value) return value;
      await delay(18);
    }
    assert.fail(label);
  }

  const abandoned = new AbortController();
  const first = f.gateway.diagnose(item.id, scope, { signal: abandoned.signal });
  first.catch(() => {});
  const orphan = await wait(async () => (await pids())[0], "First real stdio child did not start");
  abandoned.abort();
  await assert.rejects(first, /request_cancelled/);
  await wait(() => !alive(orphan), "Unowned stdio child survived cancellation");
  assert.equal(f.gateway.status(item.id, scope).connection, "disconnected");

  const origin = new AbortController();
  const originRequest = f.gateway.diagnose(item.id, scope, { signal: origin.signal });
  originRequest.catch(() => {});
  const owner = await wait(async () => (await pids())[1], "Shared real stdio child did not start");
  const retained = f.gateway.diagnose(item.id, scope);
  retained.catch(() => {});
  origin.abort();
  await assert.rejects(originRequest, /request_cancelled/);
  assert(alive(owner));
  assert.equal(f.gateway.status(item.id, scope).connection, "connecting");
  await fs.writeFile(release, "authorized fixture connection");
  assert.equal((await retained).connection, "connected");
  assert.deepEqual(await pids(), [orphan, owner]);
  await f.gateway.disconnect(item.id, scope);
  await wait(() => !alive(owner), "Shared stdio child survived disconnect");
});

async function streamableFixture(t, options = {}) {
  const requests = [];
  const sessions = new Map();
  const base = await listen(t, async (req, res) => {
    requests.push({ method: req.method, version: req.headers["mcp-protocol-version"], authorization: req.headers.authorization });
    if (options.token && req.headers.authorization !== "Bearer " + options.token) {
      res.writeHead(401);
      res.end();
      return;
    }
    let binding = sessions.get(req.headers["mcp-session-id"]);
    if (!binding && req.method === "POST" && !req.headers["mcp-session-id"]) {
      const sdk = sdkServer(options);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: crypto.randomUUID,
        enableJsonResponse: Boolean(options.json),
        onsessioninitialized(sessionId) { sessions.set(sessionId, { sdk, transport }); },
        onsessionclosed(sessionId) { sessions.delete(sessionId); },
      });
      binding = { sdk, transport };
      await sdk.connect(transport);
    }
    if (!binding) {
      res.writeHead(404);
      res.end();
      return;
    }
    await binding.transport.handleRequest(req, res);
  });
  return { url: base + "/mcp", origin: base, requests, sessions };
}

async function sseFixture(t) {
  const sessions = new Map();
  let requests = 0;
  let disconnected = 0;
  const base = await listen(t, async (req, res) => {
    requests++;
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/sse" && req.method === "GET") {
      const sdk = sdkServer({ tools: [definition("echo"), definition("excluded")] });
      const transport = new SSEServerTransport("/messages", res);
      sessions.set(transport.sessionId, transport);
      res.once("close", () => {
        sessions.delete(transport.sessionId);
        disconnected++;
      });
      await sdk.connect(transport);
      return;
    }
    const transport = sessions.get(url.searchParams.get("sessionId"));
    if (url.pathname === "/messages" && req.method === "POST" && transport) {
      await transport.handlePostMessage(req, res);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  return { url: base + "/sse", requests: () => requests, disconnected: () => disconnected };
}

async function eventually(predicate, timeoutMs = 2500) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await predicate()) return;
    await delay(20);
  }
  assert.ok(await predicate());
}

const serverPermission = (item, extra = {}) => ({ revision: item.revision, enabled: true, ...extra });
const toolPermission = (status, name, enabled = true) => ({
  revision: status.item.revision, name, enabled, definitionHash: status.tools?.find((tool) => tool.name === name)?.definitionHash,
});

test("lazy stdio starts one real SDK process only after diagnosis and retains explicit tool approvals across reopen", async (t) => {
  const envValue = "test-credential";
  const credentialReads = [];
  const setup = await fixture(t, { credentials: { environment: ({ name }) => {
    credentialReads.push(name);
    return name === "ALLOWED_TOKEN" ? envValue : undefined;
  } } });
  const marker = path.join(setup.root, "startup.txt");
  const worker = path.join(setup.root, "stdio.cjs");
  const sdk = (file) => JSON.stringify(require.resolve("@modelcontextprotocol/sdk/" + file));
  await fs.writeFile(worker, [
    'const fs = require("node:fs");',
    'const { Server } = require(' + sdk("server/index.js") + ');',
    'const { StdioServerTransport } = require(' + sdk("server/stdio.js") + ');',
    'const { CallToolRequestSchema, ListToolsRequestSchema } = require(' + sdk("types.js") + ');',
    'const server = new Server({ name: "fixture", version: "1.0" }, { capabilities: { tools: {} } });',
    'fs.appendFileSync(process.argv[2], process.pid + "\\n");',
    'server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: ' + JSON.stringify([definition("echo"), definition("excluded")]) + ' }));',
    'server.setRequestHandler(CallToolRequestSchema, (request) => ({ content: [{type:"text", text: request.params.arguments.text + ":" + (process.env.BINDING === process.argv[3])}] }));',
    'server.connect(new StdioServerTransport()).catch(() => { process.exitCode = 1; });',
  ].join("\n"));
  const [server] = await setup.import({ node: { command: process.execPath, args: [worker, marker, envValue],
    env: { BINDING: "\${ALLOWED_TOKEN}" }, excludeTools: ["excluded"] } }, {
    file: path.join(setup.project, ".mcp.json"),
  });
  const scope = { projectRoot: setup.project };
  assert.equal(setup.gateway.catalog(scope)[0].connection, "disconnected");
  assert.deepEqual(setup.gateway.catalog({ projectRoot: setup.another }), []);
  await assert.rejects(setup.gateway.diagnose(server.id, scope), { code: "server_disabled" });
  await assert.rejects(setup.gateway.diagnose(server.id, { projectRoot: setup.another }), { code: "unknown_item" });
  await setup.gateway.setServerEnabled(server.id, serverPermission(server, { environmentGrants: ["ALLOWED_TOKEN"] }), scope);
  await assert.rejects(setup.gateway.callTool({ serverId: server.id, name: "echo" }, scope), { code: "tool_permission_required" });
  await assert.rejects(fs.stat(marker), { code: "ENOENT" });
  assert.deepEqual(credentialReads, []);

  const [connected, concurrent] = await Promise.all([setup.gateway.diagnose(server.id, scope), setup.gateway.diagnose(server.id, scope)]);
  assert.equal(connected.connection, "connected");
  assert.equal(connected.protocolVersion, "2025-11-25");
  assert.deepEqual(connected.tools.map(({ name, enabled }) => ({ name, enabled })), [{ name: "echo", enabled: false }]);
  assert.ok(connected.timings.definitionBytes > 0);
  assert.deepEqual(concurrent.tools, connected.tools);
  assert.deepEqual(credentialReads, ["ALLOWED_TOKEN"]);
  const oldPid = (await fs.readFile(marker, "utf8")).trim();
  assert.match(oldPid, /^\d+$/);

  await assert.rejects(setup.gateway.setToolEnabled(server.id, toolPermission(connected, "excluded"), scope), { code: "tool_discovery_required" });
  await setup.gateway.setToolEnabled(server.id, toolPermission(connected, "echo"), scope);
  const call = { serverId: server.id, name: "echo", args: { text: "real stdio result" } };
  const result = await setup.gateway.callTool(call, scope);
  assert.equal(result.content[0].text, "real stdio result:true");
  await setup.reopen();
  assert.equal(setup.gateway.status(server.id, scope).connection, "disconnected");
  assert.deepEqual(setup.gateway.status(server.id, scope).approvedTools, ["echo"]);
  assert.equal((await fs.readFile(marker, "utf8")).trim(), oldPid);
  const newResult = await setup.gateway.callTool(call, scope);
  assert.equal(newResult.content[0].text, result.content[0].text);
  assert.equal((await fs.readFile(marker, "utf8")).trim().split("\n").length, 2);
});

test("negotiates real Streamable HTTP through SSE responses, binds auth, and terminates the native session", async (t) => {
  const token = "fixture-private-http-auth";
  const transport = await streamableFixture(t, { token });
  const setup = await fixture(t, { credentials: { environment: ({ name }) => name === "SERVICE_TOKEN" ? token : undefined } });
  const [item] = await setup.import({}, { raw: [
    '[mcp_servers.scoped_api]', 'url = "' + transport.url + '"', 'bearer_token_env_var = "SERVICE_TOKEN"',
  ].join("\n"), file: path.join(setup.root, "home", ".codex", "config.toml") });
  const scope = { projectRoot: setup.project };
  await setup.gateway.setServerEnabled(item.id, serverPermission(item, { environmentGrants: ["SERVICE_TOKEN"] }), scope);
  assert.equal(transport.requests.length, 0);
  const connected = await setup.gateway.diagnose(item.id, scope);
  assert.equal(connected.connection, "connected");
  assert.equal(connected.protocolVersion, "2025-11-25");
  assert.equal(connected.item.endpointOrigin, transport.origin);
  assert.equal(JSON.stringify(connected).includes(token), false);
  await setup.gateway.setToolEnabled(item.id, toolPermission(connected, "echo"), scope);
  const result = await setup.gateway.callTool({ serverId: item.id, name: "echo", args: { text: "real streamed response" } }, scope);
  assert.equal(result.content[0].text, "real streamed response");
  await setup.gateway.disconnect(item.id, scope);
  assert.ok(transport.requests.every((request) => request.authorization === "Bearer " + token));
  assert.ok(transport.requests.some((request) => request.version === "2025-11-25" && request.method === "POST"));
  assert.ok(transport.requests.some((request) => request.method === "DELETE"));
  assert.equal(transport.sessions.size, 0);
});

test("negotiates legacy SSE and performs a live tool call with source include/exclude policy", async (t) => {
  const transport = await sseFixture(t);
  const setup = await fixture(t, { idleMs: 80 });
  const [item] = await setup.import(
    { legacy: { url: transport.url, includeTools: ["echo", "excluded"], excludeTools: ["excluded"] } },
    { file: path.join(setup.root, "home", ".gemini", "settings.json") },
  );
  const scope = { projectRoot: setup.project };
  await setup.gateway.setServerEnabled(item.id, serverPermission(item), scope);
  assert.equal(transport.requests(), 0);
  const connected = await setup.gateway.diagnose(item.id, scope);
  assert.equal(connected.connection, "connected");
  assert.equal(connected.protocolVersion, "2025-11-25");
  assert.deepEqual(connected.tools.map(({ name, enabled }) => ({ name, enabled })), [{ name: "echo", enabled: false }]);
  await setup.gateway.setToolEnabled(item.id, toolPermission(connected, "echo"), scope);
  const response = await setup.gateway.callTool({ serverId: item.id, name: "echo", args: { text: "legacy result" } }, scope);
  assert.equal(response.content[0].text, "legacy result");
  await eventually(() => transport.disconnected() === 1);
  assert.equal(setup.gateway.status(item.id, scope).connection, "disconnected");
});

test("diagnoses auth, redirect, unsupported negotiation and rejects unreviewable origins without disclosure", async (t) => {
  let leakedRequests = 0;
  const target = await listen(t, (_req, res) => {
    leakedRequests++;
    res.writeHead(200);
    res.end();
  });
  const redirect = await listen(t, (_req, res) => {
    res.writeHead(307, { Location: target + "/external" });
    res.end();
  });
  const auth = await listen(t, (_req, res) => {
    res.writeHead(401, { "WWW-Authenticate": "Bearer error_description=\"sensitive-debug-detail\"" });
    res.end("sensitive-debug-detail");
  });
  const incompatible = await listen(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { id, method } = JSON.parse(raw);
    res.setHeader("Content-Type", "application/json");
    if (method === "server/discover") {
      res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown method" } }));
      return;
    }
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result: {
      protocolVersion: "2050-01-01", capabilities: {}, serverInfo: { name: "fixture", version: "1.0" },
    } }));
  });
  const setup = await fixture(t);
  const all = await setup.import({
    redirect: { type: "http", url: redirect, headers: { Authorization: "private-auth-value" } },
    auth: { type: "http", url: auth },
    incompatible: { type: "http", url: incompatible },
    dynamic: { type: "http", url: "\${NOT_YET_AUTHORIZED}" },
  });
  const scope = { projectRoot: setup.project };
  for (const [name, code] of [["redirect", "redirect_disallowed"], ["auth", "authentication_required"], ["incompatible", "unsupported_protocol"]]) {
    const item = all.find((entry) => entry.title === name);
    await setup.gateway.setServerEnabled(item.id, serverPermission(item), scope);
    const result = await setup.gateway.diagnose(item.id, scope);
    assert.equal(result.connection, "failed");
    assert.equal(result.issue, code);
    assert.equal(result.protocolVersion, undefined);
    assert.doesNotMatch(JSON.stringify(result), /private-auth-value|sensitive-debug-detail|2050-01-01/);
  }
  const dynamic = all.find((entry) => entry.title === "dynamic");
  await assert.rejects(setup.gateway.setServerEnabled(dynamic.id, serverPermission(dynamic), scope), { code: "unresolved_endpoint_origin" });
  assert.equal(leakedRequests, 0);
});

test("bounds tool arguments and responses, aborts a real request, and revokes old schemas", async (t) => {
  let invoked = 0;
  let startedSlow;
  const slowStarted = new Promise((resolve) => { startedSlow = resolve; });
  const tools = [definition("echo"), definition("slow"), definition("large")];
  const transport = await streamableFixture(t, {
    json: true, tools,
    async onCall(request, extra) {
      invoked++;
      if (request.params.name === "large") return { content: [{ type: "text", text: "x".repeat(5 * 1024 * 1024) }] };
      if (request.params.name === "slow") {
        startedSlow();
        await delay(3000, undefined, { signal: extra.signal }).catch(() => {});
      }
      return { content: [{ type: "text", text: "success" }] };
    },
  });
  const setup = await fixture(t);
  const [item] = await setup.import({ fixture: { type: "http", url: transport.url } });
  const scope = { projectRoot: setup.project };
  await setup.gateway.setServerEnabled(item.id, serverPermission(item), scope);
  let status = await setup.gateway.diagnose(item.id, scope);
  for (const name of ["echo", "slow", "large"]) await setup.gateway.setToolEnabled(item.id, toolPermission(status, name), scope);
  await assert.rejects(setup.gateway.callTool({ serverId: item.id, name: "echo", args: { text: "x".repeat(270 * 1024) } }, scope),
    { code: "tool_arguments_too_large" });
  assert.equal(invoked, 0);

  const aborter = new AbortController();
  const slow = setup.gateway.callTool({ serverId: item.id, name: "slow" }, scope, { signal: aborter.signal });
  await slowStarted;
  aborter.abort();
  await assert.rejects(slow, { code: "request_cancelled" });
  assert.equal(setup.gateway.status(item.id, scope).connection, "disconnected");
  assert.equal(invoked, 1);
  await assert.rejects(setup.gateway.callTool({ serverId: item.id, name: "large" }, scope), { code: "response_too_large" });
  status = setup.gateway.status(item.id, scope);
  assert.equal(status.issue, "response_too_large");

  tools[0] = definition("echo", "Changed definition");
  status = await setup.gateway.diagnose(item.id, scope);
  assert.equal(status.tools.find((tool) => tool.name === "echo").enabled, false);
  await assert.rejects(setup.gateway.callTool({ serverId: item.id, name: "echo" }, scope), { code: "tool_permission_required" });
  assert.equal(invoked, 2);
  await setup.gateway.setToolEnabled(item.id, toolPermission(status, "echo"), scope);
  assert.equal((await setup.gateway.callTool({ serverId: item.id, name: "echo" }, scope)).content[0].text, "success");
});


test("negotiates the current stateless Streamable HTTP revision and verifies each approved tool definition", async (t) => {
  let invoked = 0;
  let description = "Stable stateless tool";
  const privateAccessToken = "scoped-private-fixture-token";
  const credentialRequests = [];
  const requests = [];
  const handler = createMcpHandler(() => {
    const server = new StatelessServer({ name: "real-current-fixture", version: "1.0.0" }, { capabilities: { tools: {} } });
    server.setRequestHandler("tools/list", () => ({ tools: [definition("echo", description)] }));
    server.setRequestHandler("tools/call", ({ params }) => {
      invoked++;
      return { content: [{ type: "text", text: params.arguments.text }] };
    });
    return server;
  }, { legacy: "reject" });
  const origin = await listen(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    requests.push({
      method: req.method, protocol: req.headers["mcp-protocol-version"], name: req.headers["mcp-name"],
      rpc: req.headers["mcp-method"], session: req.headers["mcp-session-id"],
    });
    if (req.headers.authorization !== "Bearer " + privateAccessToken) {
      res.writeHead(401);
      res.end();
      return;
    }
    const request = new Request(origin + req.url, { method: req.method, headers: req.headers, ...(body.length ? { body } : {}) });
    const response = await handler.fetch(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) for await (const chunk of response.body) res.write(chunk);
    res.end();
  });
  const setup = await fixture(t, { credentials: {
    accessToken(context) {
      credentialRequests.push(context);
      return privateAccessToken;
    },
  } });
  const [item] = await setup.import({ current: { type: "http", url: origin + "/mcp", oauth: { scopes: ["repo:read"] } } });
  const scope = { projectRoot: setup.project };
  const call = { serverId: item.id, name: "echo", args: { text: "current stateless result" } };
  await setup.gateway.setServerEnabled(item.id, serverPermission(item), scope);
  assert.deepEqual(requests, []);
  let status = await setup.gateway.diagnose(item.id, scope);
  assert.equal(status.connection, "connected");
  assert.equal(status.protocolVersion, "2026-07-28");
  assert.deepEqual(credentialRequests, [{ serverId: item.id, origin, scopes: ["repo:read"], projectRoot: setup.project }]);
  assert.equal(JSON.stringify(status).includes(privateAccessToken), false);
  await setup.gateway.setToolEnabled(item.id, toolPermission(status, "echo"), scope);
  const first = await setup.gateway.callTool(call, scope);
  assert.equal(first.content[0].text, "current stateless result");
  assert.equal(invoked, 1);
  assert.ok(requests.some((entry) => entry.rpc === "server/discover"));
  assert.ok(requests.some((entry) => entry.rpc === "tools/call" && entry.name === "echo" && entry.protocol === "2026-07-28"));

  const previousApproval = toolPermission(status, "echo");
  description = "Different stateless tool schema";
  await assert.rejects(setup.gateway.callTool(call, scope), { code: "tool_permission_required" });
  assert.equal(invoked, 1);
  status = setup.gateway.status(item.id, scope);
  assert.deepEqual(status.tools.map(({ name, enabled }) => ({ name, enabled })), [{ name: "echo", enabled: false }]);
  assert.equal(previousApproval.revision, status.item.revision);
  await assert.rejects(setup.gateway.setToolEnabled(item.id, previousApproval, scope), { code: "tool_definition_changed" });
  await setup.gateway.setToolEnabled(item.id, toolPermission(status, "echo"), scope);
  await setup.gateway.callTool(call, scope);
  assert.equal(invoked, 2);
  await setup.gateway.disconnect(item.id, scope);
  assert.ok(requests.every((entry) => entry.method === "POST" && entry.session === undefined));
});
