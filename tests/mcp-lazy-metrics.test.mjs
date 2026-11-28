import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { AgentMcpBroker, MCP_BROKER_ENV } from "../electron/ecosystem/agent-broker.cjs";
import { EcosystemStore } from "../electron/ecosystem/store.cjs";
import { createEcosystemImporter } from "../electron/ecosystem/importer.cjs";
import { McpGateway } from "../electron/ecosystem/mcp-gateway.cjs";

// E21: MCP tools stay lazy. The provider-facing tool definitions on the first turn are the two broker tools only,
// independent of how many servers or schemas are approved; server processes start only on demand; each approved
// tool can be disabled on its own. Set BEICHEN_MCP_LAZY_REPORT to a directory to keep the measured distribution.
const require = createRequire(import.meta.url);
const extension = fileURLToPath(new URL("../resources/pi-extensions/mcp-tools.ts", import.meta.url));
const COLD_SAMPLES = 8;
const WARM_SAMPLES = 30;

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

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)].toFixed(3));
}

const summary = (values) => ({ samples: values.length, p50: percentile(values, 50), p95: percentile(values, 95), max: percentile(values, 100) });

function definitions(count, prefix) {
  return Array.from({ length: count }, (_, index) => ({
    name: `${prefix}_${index}`, description: `Fixture tool ${index} with a deliberately descriptive schema for measuring eager cost.`,
    inputSchema: { type: "object", properties: { value: { type: "string", description: "A value echoed back by the fixture." },
      mode: { type: "string", enum: ["plain", "upper", "lower"] }, count: { type: "integer", minimum: 0, maximum: 64 } }, required: ["value"] },
  }));
}

async function fixture(t, serverCount) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-mcp-lazy-test-"));
  const project = path.join(root, "project");
  const agent = path.join(root, "agent");
  await Promise.all([project, agent, path.join(root, "vendor")].map((dir) => fs.mkdir(dir)));
  const db = new EcosystemStore(path.join(root, "ecosystem.sqlite"), testVault());
  const gateway = new McpGateway({ store: db });
  const broker = new AgentMcpBroker({ gateway });
  const sdk = (name) => JSON.stringify(require.resolve("@modelcontextprotocol/sdk/" + name));
  const servers = {};
  const launches = [];
  for (let index = 0; index < serverCount; index++) {
    const launch = path.join(root, `launched-${index}`);
    launches.push(launch);
    const script = path.join(root, `stdio-${index}.cjs`);
    await fs.writeFile(script, [
      'const fs = require("node:fs");',
      'const { Server } = require(' + sdk("server/index.js") + ');',
      'const { StdioServerTransport } = require(' + sdk("server/stdio.js") + ');',
      'const { CallToolRequestSchema, ListToolsRequestSchema } = require(' + sdk("types.js") + ');',
      'fs.appendFileSync(process.argv[2], "start\\n");',
      `const server = new Server({ name: "lazy-${index}", version: "1.0" }, { capabilities: { tools: {} } });`,
      'server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: ' + JSON.stringify(definitions(12, `tool${index}`)) + ' }));',
      'server.setRequestHandler(CallToolRequestSchema, ({ params }) => ({ content: [{ type: "text", text: String(params.arguments.value) }] }));',
      'server.connect(new StdioServerTransport());',
    ].join("\n"));
    servers[`lazy-fixture-${index}`] = { type: "stdio", command: process.execPath, args: [script, launch] };
  }
  await fs.writeFile(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
  const importer = createEcosystemImporter({ store: db, home: path.join(root, "vendor"), appData: path.join(root, "roaming") });
  const preview = await importer.preview({ owner: 1, projectRoots: [project] });
  assert.deepEqual(preview.issues, []);
  const { imported } = await importer.apply({ owner: 1, projectRoots: [project], revision: preview.revision, ids: preview.candidates.map(({ id }) => id) });
  assert.equal(imported.length, serverCount);
  const scope = { projectRoot: project };
  t.after(async () => {
    await broker.close();
    await gateway.close();
    db.close();
    assert.equal(path.dirname(await fs.realpath(root)), parent);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  async function approveAll() {
    for (const item of imported) {
      const enabled = await gateway.setServerEnabled(item.id, { revision: item.revision, enabled: true }, scope);
      let state = await gateway.diagnose(item.id, scope);
      assert.equal(state.connection, "connected");
      for (const tool of state.tools) {
        await gateway.setToolEnabled(item.id, { revision: state.item.revision ?? enabled.revision, name: tool.name, enabled: true, definitionHash: tool.definitionHash }, scope);
        state = gateway.status(item.id, scope);
      }
      await gateway.disconnect(item.id, scope);
    }
  }
  const launchCount = async () => (await Promise.all(launches.map((file) => fs.readFile(file, "utf8").catch(() => ""))))
    .reduce((total, text) => total + text.split("\n").filter(Boolean).length, 0);
  return { root, project, agent, imported, gateway, broker, scope, approveAll, launchCount };
}

async function piSession(t, f) {
  const manager = SessionManager.inMemory(f.project);
  const lease = await f.broker.issue({ cwd: f.project,
    verify: () => ({ cwd: f.project, sessionId: manager.getSessionId(), allowCatalog: true, allowCalls: true }) });
  const keys = Object.values(MCP_BROKER_ENV);
  const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, lease.environment);
  t.after(() => {
    delete globalThis[Symbol.for("beichen.mcp.broker.lease")];
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({ cwd: f.project, agentDir: f.agent, settingsManager,
    additionalExtensionPaths: [extension], noContextFiles: true, noSkills: true, noExtensions: true, noPromptTemplates: true });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const modelRuntime = await ModelRuntime.create({ authPath: path.join(f.agent, "auth.json"), modelsPath: path.join(f.agent, "models.json"), allowModelNetwork: false });
  const { session } = await createAgentSession({ cwd: f.project, agentDir: f.agent, settingsManager, resourceLoader,
    modelRuntime, sessionManager: manager, tools: ["mcp_list", "mcp_call"] });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: "rpc" });
  const tools = new Map(session.agent.state.tools.map((tool) => [tool.name, tool]));
  // Bytes of the tool definitions a provider request would carry on the first turn.
  const firstTurnBytes = Buffer.byteLength(JSON.stringify(session.agent.state.tools
    .map(({ name, description, parameters }) => ({ name, description, parameters }))));
  return { session, tools, firstTurnBytes, messages: () => session.messages.length };
}

const measurements = {};

for (const serverCount of [1, 4]) {
  test(`${serverCount} approved MCP server(s) add no first-turn tool definitions and start only on demand`, { timeout: 60_000 }, async (t) => {
    const f = await fixture(t, serverCount);
    await f.approveAll();
    const launchedDuringApproval = await f.launchCount();
    assert.equal(launchedDuringApproval, serverCount);
    const pi = await piSession(t, f);
    assert.deepEqual([...pi.tools.keys()], ["mcp_list", "mcp_call"]);
    const eagerBytes = Buffer.byteLength(JSON.stringify(Array.from({ length: serverCount }, (_, index) => definitions(12, `tool${index}`)).flat()));
    assert.equal(await f.launchCount(), launchedDuringApproval, "binding the Pi session must not start any MCP process");

    const list = async (input) => JSON.parse((await pi.tools.get("mcp_list").execute("list", input)).content[0].text);
    const catalog = await list({});
    assert.equal(catalog.servers.length, serverCount);
    assert(catalog.servers.every(({ connection }) => connection === "disconnected"));
    assert.equal(await f.launchCount(), launchedDuringApproval, "listing servers must not start any MCP process");

    const target = f.imported[0];
    const cold = [];
    const warm = [];
    const calls = [];
    for (let sample = 0; sample < COLD_SAMPLES; sample++) {
      await f.gateway.disconnect(target.id, f.scope);
      const started = performance.now();
      const schemas = await list({ serverId: target.id });
      cold.push(performance.now() - started);
      assert.equal(schemas.tools.length, 12);
    }
    for (let sample = 0; sample < WARM_SAMPLES; sample++) {
      const started = performance.now();
      await list({ serverId: target.id });
      warm.push(performance.now() - started);
      const callStarted = performance.now();
      const reply = await pi.tools.get("mcp_call").execute("call", { serverId: target.id, name: "tool0_0", args: { value: `sample-${sample}` } });
      calls.push(performance.now() - callStarted);
      assert.equal(reply.content[0].text, `sample-${sample}`);
    }
    assert.equal(await f.launchCount(), launchedDuringApproval + COLD_SAMPLES, "only the selected server starts, once per cold request");
    const others = f.imported.slice(1);
    for (const item of others) assert.equal(f.gateway.status(item.id, f.scope).connection, "disconnected");

    const status = f.gateway.status(target.id, f.scope);
    assert.equal(status.connection, "connected");
    await f.gateway.setToolEnabled(target.id, { revision: status.item.revision, name: "tool0_0", enabled: false }, f.scope);
    await assert.rejects(pi.tools.get("mcp_call").execute("call", { serverId: target.id, name: "tool0_0", args: { value: "x" } }), /tool_permission_required/);
    const remaining = await list({ serverId: target.id });
    assert.equal(remaining.tools.length, 11);
    assert(!remaining.tools.some(({ name }) => name === "tool0_0"));
    assert.equal((await pi.tools.get("mcp_call").execute("call", { serverId: target.id, name: "tool0_1", args: { value: "kept" } })).content[0].text, "kept");
    assert.equal(pi.messages(), 0);

    measurements[serverCount] = {
      servers: serverCount, approvedSchemas: serverCount * 12, firstTurnDefinitionBytes: pi.firstTurnBytes, eagerDefinitionBytes: eagerBytes,
      connection: status.timings, coldListMs: summary(cold), warmListMs: summary(warm), warmCallMs: summary(calls),
      processesStartedBySessionBind: 0, modelPrompts: 0,
    };
  });
}

test("first-turn definitions are identical for one and four approved servers", { timeout: 5_000 }, async () => {
  assert(measurements[1] && measurements[4], "measurement tests must run first");
  assert.equal(measurements[1].firstTurnDefinitionBytes, measurements[4].firstTurnDefinitionBytes);
  assert(measurements[4].eagerDefinitionBytes > measurements[4].firstTurnDefinitionBytes * 4);
  if (process.env.BEICHEN_MCP_LAZY_REPORT) {
    const directory = path.resolve(process.env.BEICHEN_MCP_LAZY_REPORT);
    assert.match(path.basename(directory), /^beichen-mcp-lazy-qa-/);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, "report.json"), JSON.stringify({ node: process.version, platform: process.platform,
      os: os.release(), cpu: os.cpus()[0]?.model, measurements }, null, 2) + "\n");
  }
});
