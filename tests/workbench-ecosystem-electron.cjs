"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { desktopFixture } = require("./fixtures/workbench-desktop.cjs");

const f = desktopFixture("beichen-ecosystem-electron-");
const worker = path.join(f.root, "native-mcp-fixture.cjs");
const ledger = path.join(f.root, "server-process.ndjson");
const command = process.env.BEICHEN_TEST_MCP_NODE;
assert(path.isAbsolute(command ?? "") && fs.statSync(command).isFile());
fs.writeFileSync(worker, [
  `const {Server}=require(${JSON.stringify(require.resolve("@modelcontextprotocol/sdk/server/index.js"))});`,
  `const {StdioServerTransport}=require(${JSON.stringify(require.resolve("@modelcontextprotocol/sdk/server/stdio.js"))});`,
  `const {ListToolsRequestSchema,CallToolRequestSchema}=require(${JSON.stringify(require.resolve("@modelcontextprotocol/sdk/types.js"))});`,
  `require('node:fs').appendFileSync(${JSON.stringify(ledger)},JSON.stringify({pid:process.pid, leaked:Object.keys(process.env).some((name)=>/^BEICHEN_MCP_BROKER_/i.test(name))})+'\\n');`,
  'const native=new Server({name:"integration-check",version:"1"},{capabilities:{tools:{}}});',
  'native.setRequestHandler(ListToolsRequestSchema,()=>({tools:[{name:"approved:fixture",inputSchema:{type:"object",properties:{}}}]}));',
  'native.setRequestHandler(CallToolRequestSchema,()=>{throw Error("Management should never call a tool");});',
  "native.connect(new StdioServerTransport()).catch(()=>process.exit(1));",
].join("\n"));
const privateValue = "sealed-fixture-value-that-a-renderer-must-never-receive";
const source = path.join(f.home, ".claude.json");
const original = JSON.stringify({ mcpServers: { reviewed: { command, args: [worker], env: { FIXTURE_SECRET: privateValue } } } });
fs.writeFileSync(source, original);

f.start(async () => {
  const gpu = await f.checkGpu(process.env.BEICHEN_EXPECT_WORKFLOW_GPU);
  const native = async () => f.js("window.beichen.command({type:'get_commands'}).then((result)=>result.commands)");
  assert((await native()).some(({ name, sourceInfo }) => name === "beichen-mcp-status" && sourceInfo.path.endsWith("mcp-tools.ts")));
  assert.equal(await f.js("typeof window.beichen.ecosystem.callTool"), "undefined");
  assert(!fs.existsSync(ledger));

  // Round 4: MCP (Local ecosystem) lives on the Customize page; the inspector launcher's Configure entry opens it.
  await f.wait(() => f.js("window.beichen.ecosystem.available()"), "Ecosystem availability");
  await f.js(shellUi.openPanel("Local ecosystem"));
  await f.wait(() => f.js("!!document.querySelector('.wb-ecosystem-panel')"), "Actual ecosystem view");
  await f.click(".wb-ecosystem-panel button", "Scan local settings");
  await f.wait(() => f.js("document.querySelector('.wb-ecosystem-preview')?.textContent.includes('reviewed')"), "Redacted import preview");
  assert(!fs.existsSync(ledger));
  assert(!String(await f.js("document.body.innerText")).includes(privateValue));
  await f.js("document.querySelector('.wb-ecosystem-preview input[type=checkbox]').click()");
  await f.click(".wb-ecosystem-dialog button", "Import selected");
  const catalog = () => f.js("window.beichen.ecosystem.catalog().then((entries)=>entries[0])");
  const imported = await f.wait(catalog, "Selective native import");
  assert.equal(imported.item.enabled, false);
  assert.equal(imported.connection, "disconnected");
  assert(!JSON.stringify(imported).includes(privateValue));
  assert(!JSON.stringify(imported).includes(worker));
  assert(!fs.existsSync(ledger));

  await f.wait(() => f.js("!!document.querySelector('.wb-ecosystem-server button:not([disabled])')"), "Server controls");
  await f.click(".wb-ecosystem-server button", "Enable");
  await f.click(".wb-ecosystem-dialog button", "Enable");
  await f.wait(async () => (await catalog())?.item.enabled, "Explicit server trust");
  assert(!fs.existsSync(ledger));
  await f.wait(() => f.js("Array.from(document.querySelectorAll('.wb-ecosystem-server button')).some((node)=>node.textContent==='Diagnose connection')"), "Lazy diagnostics action");
  await f.click(".wb-ecosystem-server button", "Diagnose connection");
  const connected = await f.wait(async () => { const state = await catalog(); return state?.connection === "connected" && state; }, "Real SDK stdio negotiation");
  assert.equal(connected.tools[0].name, "approved:fixture");
  assert.equal(connected.tools[0].enabled, false);
  assert(connected.protocolVersion && connected.timings.definitionBytes > 0);
  const launched = fs.readFileSync(ledger, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(launched.length, 1);
  assert.equal(launched[0].leaked, false);
  await f.wait(() => f.js("!!document.querySelector('.wb-ecosystem-tools button:not([disabled])')"), "Per-tool authorization displayed");
  await f.click(".wb-ecosystem-tools button", "Allow");
  await f.wait(async () => (await catalog())?.approvedTools.includes("approved:fixture"), "Exact schema approved");
  await f.wait(() => f.js("Array.from(document.querySelectorAll('.wb-ecosystem-tools button')).some((node)=>node.textContent==='Revoke')"), "Exact schema revocation control");
  await f.click(".wb-ecosystem-tools button", "Revoke");
  await f.wait(async () => (await catalog())?.approvedTools.length === 0, "Exact grant revoked");
  await f.wait(() => f.js("Array.from(document.querySelectorAll('.wb-ecosystem-server button')).some((node)=>node.textContent==='Disconnect')"), "Active connection control");
  await f.click(".wb-ecosystem-server button", "Disconnect");
  await f.wait(async () => (await catalog())?.connection === "disconnected", "Transport closed");
  await f.wait(() => f.js("Array.from(document.querySelectorAll('.wb-ecosystem-server button')).some((node)=>node.textContent==='Diagnose connection' && !node.disabled)"), "Disconnect rendered");
  await f.js(shellUi.openView("Code"));
  await f.wait(() => f.js("!document.querySelector('.wb-ecosystem-panel')"), "Ecosystem view has unsubscribed");
  assert.equal(fs.readFileSync(source, "utf8"), original);
  const database = new DatabaseSync(path.join(f.userData, "workbench", "ecosystem.sqlite"), { readOnly: true });
  try {
    const row = database.prepare("SELECT body FROM ecosystem_items WHERE id=?").get(imported.item.id);
    assert(!Buffer.from(row.body).includes(Buffer.from(privateValue)));
  } finally { database.close(); }
  assert.deepEqual((await f.js("window.beichen.command({type:'get_messages'})")).messages, []);
  await f.js("window.beichen.restartBackend({routeTier:'light'})");
  assert(!(await native()).some(({ name }) => name === "beichen-mcp-status"));
  assert.equal(await f.js("window.beichen.ecosystem.available()"), false);
  console.log(JSON.stringify({ gpu, protocol: connected.protocolVersion, timing: connected.timings, serverProcesses: launched.length,
    nativeMessages: 0, sourceUnchanged: true, root: f.root }));
});
