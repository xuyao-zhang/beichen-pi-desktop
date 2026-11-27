import assert from "node:assert/strict";
import path from "node:path";
import { createInterface } from "node:readline";
import { DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, createAgentSession } from "@earendil-works/pi-coding-agent";

const [nativeId, extensionPath] = process.argv.slice(2);
const cwd = process.cwd();
const agentDir = process.env.PI_CODING_AGENT_DIR;
assert(path.isAbsolute(agentDir) && path.isAbsolute(extensionPath));

const modelRuntime = await ModelRuntime.create({
  authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false,
});
const settingsManager = SettingsManager.inMemory();
const resourceLoader = new DefaultResourceLoader({
  cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, additionalExtensionPaths: [extensionPath],
});
await resourceLoader.reload();
assert.deepEqual(resourceLoader.getExtensions().errors, []);
const { session } = await createAgentSession({
  cwd, agentDir, modelRuntime, settingsManager, resourceLoader,
  sessionManager: SessionManager.inMemory(cwd, { id: nativeId }), tools: ["browser_verify"],
});
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
try {
  await session.bindExtensions({ mode: "rpc" });
  const names = session.getActiveToolNames();
  assert.deepEqual(names, ["browser_verify"]);
  const tool = session.agent.state.tools[0];
  send({ kind: "ready", pid: process.pid, nativeId, names });
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    const request = JSON.parse(line);
    assert(Number.isInteger(request.id) && request.action);
    try {
      const result = await tool.execute("fixture", { action: request.action });
      send({ kind: "result", id: request.id, result: result.details });
    } catch (error) {
      send({ kind: "result", id: request.id, error: String(error.message).slice(0, 240) });
    }
  }
} finally {
  await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }).catch(() => {});
  session.dispose();
}
