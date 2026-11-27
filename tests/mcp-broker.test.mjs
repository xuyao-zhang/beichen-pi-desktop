import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, RpcClient, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { AgentMcpBroker, MCP_BROKER_ENV, withoutMcpBrokerEnvironment } from "../electron/ecosystem/agent-broker.cjs";
import { EcosystemStore } from "../electron/ecosystem/store.cjs";
import { createEcosystemImporter } from "../electron/ecosystem/importer.cjs";
import { McpGateway } from "../electron/ecosystem/mcp-gateway.cjs";
import { bindDesktopMcp } from "../electron/ecosystem/desktop.cjs";
import { WorkbenchRuntime } from "../electron/workbench/runtime.cjs";
import { createWorktreeService } from "../electron/workspace/worktree-service.cjs";

const require = createRequire(import.meta.url);
const extension = fileURLToPath(new URL("../resources/pi-extensions/mcp-tools.ts", import.meta.url));
const definition = (name) => ({
  name, description: "fixture definition", inputSchema: { type: "object", properties: { value: { type: "string" } } },
});

function testVault() {
  const key = crypto.randomBytes(32);
  return {
    seal(value) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([cipher.update(value), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    open(value) {
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString();
    },
  };
}

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-mcp-broker-test-"));
  const project = path.join(root, "project");
  const sibling = path.join(root, "sibling");
  const vendorHome = path.join(root, "vendor");
  const agent = path.join(root, "agent");
  await Promise.all([project, sibling, vendorHome, agent].map((dir) => fs.mkdir(dir)));
  const db = new EcosystemStore(path.join(root, "ecosystem.sqlite"), testVault());
  const gateway = new McpGateway({ store: db });
  const broker = new AgentMcpBroker({ gateway });
  const startupMarker = path.join(root, "launched");
  const callMarker = path.join(root, "called");
  const script = path.join(root, "stdio-fixture.cjs");
  const sdk = (name) => JSON.stringify(require.resolve("@modelcontextprotocol/sdk/" + name));
  await fs.writeFile(script, [
    'const fs = require("node:fs");',
    'const { Server } = require(' + sdk("server/index.js") + ');',
    'const { StdioServerTransport } = require(' + sdk("server/stdio.js") + ');',
    'const { CallToolRequestSchema, ListToolsRequestSchema } = require(' + sdk("types.js") + ');',
    'const server = new Server({ name: "fixture", version: "1.0" }, { capabilities: { tools: {} } });',
    'const forwardedSecret = Object.keys(process.env).some((key) => /^BEICHEN_MCP_BROKER_/i.test(key));',
    'fs.appendFileSync(process.argv[2], String(forwardedSecret) + "\\n");',
    'server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: ' + JSON.stringify([definition("echo"), definition("private_tool")]) + ' }));',
    'server.setRequestHandler(CallToolRequestSchema, ({ params }) => { fs.appendFileSync(process.argv[3],params.name + "\\n"); return { content: [{ type: "text", text: params.arguments.value }] }; });',
    'server.connect(new StdioServerTransport());',
  ].join("\n"));
  await fs.writeFile(path.join(project, ".mcp.json"), JSON.stringify({
    mcpServers: { "approved-fixture": { type: "stdio", command: process.execPath, args: [script, startupMarker, callMarker] } },
  }));
  const importer = createEcosystemImporter({ store: db, home: vendorHome, appData: path.join(root, "roaming") });
  const scope = { owner: 1, projectRoots: [project] };
  const preview = await importer.preview(scope);
  assert.deepEqual(preview.issues, []);
  const { imported: [item] } = await importer.apply({ ...scope, revision: preview.revision, ids: preview.candidates.map((row) => row.id) });
  t.after(async () => {
    await broker.close();
    await gateway.close();
    db.close();
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true });
  });
  const rootScope = { projectRoot: project };
  async function enable() {
    return gateway.setServerEnabled(item.id, { revision: item.revision, enabled: true }, rootScope);
  }
  async function authorize() {
    const state = await gateway.diagnose(item.id, rootScope);
    assert.equal(state.connection, "connected");
    await gateway.setToolEnabled(item.id, { revision: state.item.revision, name: "echo", enabled: true,
      definitionHash: state.tools.find((tool) => tool.name === "echo").definitionHash }, rootScope);
    await gateway.disconnect(item.id, rootScope);
  }
  return { root, project, sibling, agent, startupMarker, callMarker, item, gateway, broker, rootScope, enable, authorize };
}

function rawRequest(lease, payload) {
  const env = lease.environment;
  const request = { v: 1, binding: env[MCP_BROKER_ENV.binding], token: env[MCP_BROKER_ENV.token], ...payload };
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: env[MCP_BROKER_ENV.endpoint] });
    let output = "";
    socket.setEncoding("utf8");
    socket.on("error", reject);
    socket.setTimeout(6000, () => socket.destroy(new Error("Fixture request timed out")));
    socket.on("data", (chunk) => { output += chunk; });
    socket.on("end", () => {
      try { resolve(JSON.parse(output)); } catch (error) { reject(error); }
    });
    socket.once("connect", () => socket.write(JSON.stringify(request) + "\n"));
  });
}

test("installed Pi tool handlers list and call only approved exact definitions with no eager subprocess launch", { timeout: 16_000 }, async (t) => {
  const f = await fixture(t);
  await f.enable();
  const manager = SessionManager.inMemory(f.project);
  const lease = await f.broker.issue({
    cwd: f.project,
    verify: () => ({ cwd: f.project, sessionId: manager.getSessionId(), allowCatalog: true, allowCalls: true }),
  });
  const envKeys = Object.values(MCP_BROKER_ENV);
  const original = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, lease.environment);
  t.after(() => {
    delete globalThis[Symbol.for("beichen.mcp.broker.lease")];
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({ cwd: f.project, agentDir: f.agent, settingsManager,
    additionalExtensionPaths: [extension], noContextFiles: true, noSkills: true, noExtensions: true, noPromptTemplates: true });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const modelRuntime = await ModelRuntime.create({
    authPath: path.join(f.agent, "auth.json"), modelsPath: path.join(f.agent, "models.json"), allowModelNetwork: false,
  });
  const { session } = await createAgentSession({ cwd: f.project, agentDir: f.agent, settingsManager, resourceLoader,
    modelRuntime, sessionManager: manager, tools: ["mcp_list", "mcp_call"] });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: "rpc" });
  assert.deepEqual(session.getActiveToolNames(), ["mcp_list", "mcp_call"]);
  for (const name of envKeys) assert.equal(process.env[name], undefined);
  assert.deepEqual(withoutMcpBrokerEnvironment({ PATH: "verified", ...lease.environment, beichen_mcp_broker_ignored: "x" }), { PATH: "verified" });

  const tools = new Map(session.agent.state.tools.map((tool) => [tool.name, tool]));
  const list = async (arg) => JSON.parse((await tools.get("mcp_list").execute("list", arg)).content[0].text);
  const call = (name) => tools.get("mcp_call").execute("call", { serverId: f.item.id, name, args: { value: "actual MCP content" } });
  assert.deepEqual((await list({})).servers, [{ id: f.item.id, label: "approved-fixture", transport: "stdio", connection: "disconnected", approvedTools: [] }]);
  assert.deepEqual(await list({ serverId: f.item.id }), { tools: [], truncated: false });
  await assert.rejects(call("echo"), /tool_permission_required/);
  await assert.rejects(fs.stat(f.startupMarker), { code: "ENOENT" });

  await f.authorize();
  assert.deepEqual(await list({ serverId: f.item.id }), { tools: [{ name: "echo", inputSchema: definition("echo").inputSchema }], truncated: false });
  assert.equal((await call("echo")).content[0].text, "actual MCP content");
  await assert.rejects(call("private_tool"), /tool_permission_required/);
  const status = f.gateway.status(f.item.id, f.rootScope);
  await f.gateway.setToolEnabled(f.item.id, { revision: status.item.revision, name: "echo", enabled: false }, f.rootScope);
  await assert.rejects(call("echo"), /tool_permission_required/);
  assert.equal(await fs.readFile(f.startupMarker, "utf8"), "false\nfalse\n");
  assert.equal(await fs.readFile(f.callMarker, "utf8"), "echo\n");
});

test("private broker rejects forged, replayed, sibling and stale bindings before MCP invocation", async (t) => {
  const f = await fixture(t);
  await f.enable();
  await f.authorize();
  let session = "correct-session";
  let checks = 0;
  let switchBeforeInvoke = false;
  let allowCalls = true;
  const lease = await f.broker.issue({
    cwd: f.project,
    verify({ operation }) {
      if (operation === "call" && switchBeforeInvoke && ++checks === 2) session = "replaced-session";
      return { cwd: f.project, sessionId: session, allowCatalog: true, allowCalls };
    },
  });
  const sibling = await f.broker.issue({ cwd: f.sibling, verify: () => ({
    cwd: f.sibling, sessionId: "sibling-session", allowCatalog: true, allowCalls: true,
  }) });
  const catalog = { cwd: f.project, sessionId: session, operation: "catalog", sequence: 1 };
  assert.equal((await rawRequest(lease, { ...catalog, token: sibling.environment[MCP_BROKER_ENV.token] })).issue, "mcp_broker_unauthorized");
  assert.equal((await rawRequest(lease, { ...catalog, cwd: f.sibling })).issue, "mcp_broker_scope_mismatch");
  assert.equal((await rawRequest(lease, { ...catalog, sessionId: "stale-session" })).issue, "mcp_broker_scope_mismatch");
  assert.equal((await rawRequest(lease, catalog)).issue, "mcp_broker_replayed_request");
  assert.equal((await rawRequest(lease, { ...catalog, sequence: 2 })).ok, true);
  const call = { ...catalog, operation: "call", serverId: f.item.id, name: "echo", args: { value: "never dispatched" } };
  assert.equal((await rawRequest(lease, { ...call, sequence: 3, args: { value: "x".repeat(401_000) } })).issue, "mcp_broker_request_limit");
  allowCalls = false;
  assert.equal((await rawRequest(lease, { ...call, sequence: 3 })).issue, "mcp_broker_scope_mismatch");
  allowCalls = true;
  switchBeforeInvoke = true;
  assert.equal((await rawRequest(lease, { ...call, sequence: 4 })).issue, "mcp_broker_scope_mismatch");
  assert.equal(checks, 2);
  await assert.rejects(fs.stat(f.callMarker), { code: "ENOENT" });
  assert.equal((await rawRequest(sibling, { ...call, cwd: f.sibling, sessionId: "sibling-session", sequence: 1 })).issue, "unknown_item");
  lease.revoke();
  assert.equal((await rawRequest(lease, { ...catalog, sequence: 5, sessionId: session })).issue, "mcp_broker_unauthorized");
});


test("native Pi RPC boot registers both broker tools and removes credentials before subprocess use", { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  await f.enable();
  const verification = path.join(f.root, "native-registration.json");
  const probe = path.join(f.root, "probe.cjs");
  await fs.writeFile(probe, "module.exports = pi => pi.on('session_start', () => " +
    "require('node:fs').writeFileSync(" + JSON.stringify(verification) + ", JSON.stringify({" +
    "tools: pi.getActiveTools(), leaked: Object.keys(process.env).some(key => /^BEICHEN_MCP_BROKER_/i.test(key))})));");
  let sessionId;
  const lease = await f.broker.issue({ cwd: f.project, verify: () => ({
    cwd: f.project, sessionId, allowCatalog: true, allowCalls: true,
  }) });
  const native = new RpcClient({
    cwd: f.project,
    cliPath: path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    args: ["--offline", "--no-session", "--no-context-files", "--no-skills", "--no-extensions", "--no-prompt-templates",
      "--tools", "mcp_list,mcp_call", "--extension", extension, "--extension", probe],
    env: { ...withoutMcpBrokerEnvironment(process.env), ...lease.environment, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: f.agent },
  });
  try {
    await native.start();
    const state = await native.getState();
    sessionId = state.sessionId;
    assert.equal(state.messageCount, 0);
    assert.deepEqual(JSON.parse(await fs.readFile(verification, "utf8")), { tools: ["mcp_list", "mcp_call"], leaked: false });
    await assert.rejects(fs.stat(f.startupMarker), { code: "ENOENT" });
  } finally {
    lease.revoke();
    await native.stop();
  }
});

test("a ready native binding cancels its in-flight request while preserving the current child lease", async (t) => {
  const f = await fixture(t);
  await f.enable();
  await f.broker.start();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let hold = true;
  const lease = f.broker.issueReady({ cwd: f.project, async verify() {
    if (hold) {
      entered.resolve();
      await release.promise;
    }
    return { cwd: f.project, sessionId: "ready-session", allowCatalog: true, allowCalls: false };
  } });
  const request = { cwd: f.project, sessionId: "ready-session", operation: "catalog", sequence: 1 };
  const pending = rawRequest(lease, request);
  await entered.promise;
  lease.cancelCurrent();
  try {
    assert.equal((await pending).issue, "mcp_broker_request_cancelled");
  } finally {
    hold = false;
    release.resolve();
  }
  assert.equal((await rawRequest(lease, { ...request, sequence: 2 })).ok, true);
  await assert.rejects(fs.stat(f.startupMarker), { code: "ENOENT" });
});

test("the same real Pi RPC child follows a managed Worktree session switch and rejects old MCP scope", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  await f.enable();
  const git = (...args) => execFileSync("git", args, { cwd: f.project, windowsHide: true, stdio: "pipe", env: {
    ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0",
  } });
  git("init", "--initial-branch=fixture");
  await fs.writeFile(path.join(f.project, "source.txt"), "source checkout\n");
  git("add", "source.txt");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  const checkout = await createWorktreeService({ stateDir: path.join(f.root, "worktrees") }).create({ cwd: f.project, title: "MCP switch" });
  const targetManager = SessionManager.inMemory(checkout.cwd);
  const target = { id: targetManager.getSessionId(), workspaceId: checkout.workspaceId, cwd: checkout.cwd, path: path.join(f.root, "switch-target.jsonl") };
  await fs.writeFile(target.path, JSON.stringify(targetManager.getHeader()) + "\n");
  const probe = path.join(f.root, "scope-probe.cjs");
  const activations = path.join(f.root, "native-activations.ndjson");
  await fs.writeFile(probe, "module.exports = pi => pi.on('session_start', (_event, ctx) => " +
    "require('node:fs').appendFileSync(" + JSON.stringify(activations) + ", JSON.stringify({" +
    "pid: process.pid, cwd: ctx.cwd, sessionId: ctx.sessionManager.getSessionId(), tools: pi.getActiveTools()}) + '\\n')); ");
  await f.broker.start();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let hold = false;
  let native;
  const backend = { config: { cwd: f.project }, child: true,
    async command({ type, sessionPath }) {
      if (type === "switch_session") return native.switchSession(sessionPath);
      assert.equal(type, "get_state");
      if (!hold) return native.getState();
      hold = false;
      const state = await native.getState();
      entered.resolve();
      await release.promise;
      return state;
    },
  };
  const record = { config: { cwd: f.project, surface: "codex", routeTier: "full" }, backend };
  const workbench = new WorkbenchRuntime({ ensureBackend: () => backend, getWindows: () => [record], invalidateTasks: () => {},
    onSessionChanging: () => backend.mcpBinding.invalidateScope(), onSessionChanged: () => backend.mcpBinding.invalidateScope() });
  const binding = backend.mcpBinding = bindDesktopMcp({ broker: f.broker, record, backend,
    assertRecord: (selected) => workbench.assertOpen(selected), lifecycle: (selected) => workbench.life(selected), allowExternalCalls: () => true });
  native = new RpcClient({
    cwd: f.project,
    cliPath: path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "cli.js"),
    args: ["--offline", "--no-context-files", "--no-skills", "--no-extensions", "--no-prompt-templates",
      "--tools", "mcp_list,mcp_call", "--extension", extension, "--extension", probe],
    env: { ...withoutMcpBrokerEnvironment(process.env), ...binding.environment, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: f.agent },
  });
  try {
    await native.start();
    const original = await workbench.readState(record, backend);
    const old = { cwd: f.project, sessionId: original.sessionId, operation: "catalog", sequence: 1 };
    assert.equal((await rawRequest(binding, old)).result.servers[0].id, f.item.id);
    hold = true;
    const outdated = rawRequest(binding, { ...old, sequence: 2 });
    await entered.promise;
    assert.deepEqual(await workbench.replace(record, () => workbench.select(record, target, backend)),
      { cancelled: false, cwd: checkout.cwd, sessionId: target.id });
    assert.equal((await outdated).issue, "mcp_broker_scope_mismatch");
    release.resolve();
    assert.equal((await rawRequest(binding, { ...old, sequence: 3 })).issue, "mcp_broker_scope_mismatch");
    const scoped = { ...old, cwd: checkout.cwd, sessionId: target.id, sequence: 4 };
    assert.deepEqual(await rawRequest(binding, scoped), { v: 1, ok: true, result: { servers: [] } });
    assert.equal((await rawRequest(binding, { ...scoped, sequence: 5, sessionId: original.sessionId })).issue, "mcp_broker_scope_mismatch");
    const observed = (await fs.readFile(activations, "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(new Set(observed.map(({ pid }) => pid)).size, 1);
    assert(observed.length >= 2);
    assert.equal(observed[0].cwd, f.project);
    assert.equal(observed[0].sessionId, original.sessionId);
    assert(observed.slice(1).every(({ cwd, sessionId }) => cwd === checkout.cwd && sessionId === target.id));
    for (const step of observed) assert.deepEqual(step.tools, ["mcp_list", "mcp_call"]);
    assert.equal((await native.getState()).messageCount, 0);
    await assert.rejects(fs.stat(f.startupMarker), { code: "ENOENT" });
  } finally {
    release.resolve();
    binding.revoke();
    await native.stop();
  }
});
