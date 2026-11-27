import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { AgentMcpBroker, withoutMcpBrokerEnvironment } from "../electron/ecosystem/agent-broker.cjs";

const resources = await fs.realpath(process.argv[2]);
const node = path.join(resources, "runtime", "node.exe");
assert.equal(await fs.realpath(process.execPath), await fs.realpath(node));
assert.equal(createHash("sha256").update(await fs.readFile(node)).digest("hex"),
  "3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237");
const unpacked = path.join(resources, "app.asar.unpacked");
const cliPath = path.join(unpacked, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
const packaged = path.join(unpacked, "resources", "pi-extensions", "mcp-tools.ts");
const parent = await fs.realpath(os.tmpdir());
const root = await fs.mkdtemp(path.join(parent, "beichen-mcp-packaged-"));
const cwd = path.join(root, "worktree");
const agent = path.join(root, "agent");
const probe = path.join(root, "probe.cjs");
const output = path.join(root, "native.json");
await Promise.all([fs.mkdir(cwd), fs.mkdir(agent)]);
await fs.writeFile(probe, "module.exports = pi => pi.on('session_start', () => require('node:fs').writeFileSync(" +
  JSON.stringify(output) + ", JSON.stringify({tools: pi.getActiveTools(), leaked: Object.keys(process.env).some((name) => /BEICHEN_MCP_BROKER_/i.test(name))}))); ");
const broker = new AgentMcpBroker({ gateway: { catalog: () => [] } });
const binding = await broker.issue({ cwd, verify: () => undefined });
const client = new RpcClient({ cliPath, cwd,
  env: { ...withoutMcpBrokerEnvironment(process.env), ...binding.environment, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agent },
  args: ["--offline", "--no-session", "--no-extensions", "--no-skills", "--no-context-files", "--no-prompt-templates",
    "--tools", "mcp_list,mcp_call", "--extension", packaged, "--extension", probe],
});
try {
  await client.start();
  const state = await client.getState();
  assert.equal(state.messageCount, 0);
  const commands = await client.getCommands();
  assert.equal(commands.find(({ name }) => name === "beichen-mcp-status")?.sourceInfo.path, packaged);
  const report = JSON.parse(await fs.readFile(output, "utf8"));
  assert.deepEqual(report, { tools: ["mcp_list", "mcp_call"], leaked: false });
  console.log(JSON.stringify({ node: process.version, extension: packaged, ...report, nativeMessages: 0 }));
} finally {
  binding.revoke();
  await client.stop();
  await broker.close();
  assert.equal(path.dirname(await fs.realpath(root)), parent);
  await fs.rm(root, { recursive: true, force: true });
}
