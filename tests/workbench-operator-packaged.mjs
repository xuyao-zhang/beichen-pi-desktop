import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createOperatorBroker } from "../electron/operator-tools/broker.cjs";

// Run with the packaged runtime: resources/runtime/node.exe tests/workbench-operator-packaged.mjs <win-unpacked/resources>
const resources = await fs.realpath(process.argv[2]);
const packagedNode = path.join(resources, "runtime", "node.exe");
assert.equal(await fs.realpath(process.execPath), await fs.realpath(packagedNode));
assert.equal(createHash("sha256").update(await fs.readFile(packagedNode)).digest("hex"),
  "3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237");
const unpacked = path.join(resources, "app.asar.unpacked");
const sdk = path.join(unpacked, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "index.js");
const extension = path.join(unpacked, "resources", "pi-extensions", "operator-tools.ts");
const unpackedClient = path.join(unpacked, "electron", "operator-tools", "client.cjs");
const unpackedContract = path.join(unpacked, "electron", "operator-tools", "contract.cjs");
await Promise.all([sdk, extension, unpackedClient, unpackedContract].map((filename) => fs.access(filename)));
// The broker and store stay in the ASAR for the Electron main process; only the Pi-side client is unpacked.
await assert.rejects(fs.access(path.join(unpacked, "electron", "operator-tools", "broker.cjs")), { code: "ENOENT" });

const temp = await fs.realpath(os.tmpdir());
const root = await fs.mkdtemp(path.join(temp, "beichen-operator-packaged-"));
const workspace = path.join(root, "project");
const agent = path.join(root, "agent");
const stateDir = path.join(root, "app-state", "operator");
await Promise.all([fs.mkdir(workspace), fs.mkdir(agent)]);
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;

const questions = [
  { id: "method", kind: "single", header: "Method", question: "Select an approach.", options: [{ id: "keep", label: "Keep" }, { id: "move", label: "Move" }] },
  { id: "checks", kind: "multi", header: "Checks", question: "Select two checks.", minimum: 2, maximum: 2,
    options: [{ id: "runtime", label: "Runtime" }, { id: "keyboard", label: "Keyboard" }, { id: "layout", label: "Layout" }] },
  { id: "notes", kind: "text", header: "Notes", question: "Enter the expected result." },
];
const answers = [
  { id: "notes", choices: [], text: "包内核验\nexact" },
  { id: "checks", choices: ["layout", "runtime"] },
  { id: "method", choices: ["move"] },
];
const expected = [{ id: "method", choices: ["move"] }, { id: "checks", choices: ["runtime", "layout"] }, { id: "notes", choices: [], text: "包内核验\nexact" }];

async function until(operation, message) {
  const ends = Date.now() + 10_000;
  do {
    const value = await operation();
    if (value) return value;
    await delay(20);
  } while (Date.now() < ends);
  throw new Error(message);
}

const brokers = [];
let session;
try {
  const pi = await import(pathToFileURL(sdk).href);
  const manager = pi.SessionManager.inMemory(workspace, { id: "packed-operator-native-fixture" });
  const scope = { sessionId: manager.getSessionId(), cwd: workspace, taskId: null };
  const broker = createOperatorBroker({ stateDir });
  brokers.push(broker);
  await broker.start();
  const binding = broker.bind({ resolveScope: () => scope });
  Object.assign(process.env, binding.environment);
  const settingsManager = pi.SettingsManager.inMemory();
  const resourceLoader = new pi.DefaultResourceLoader({ cwd: workspace, agentDir: agent, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true, additionalExtensionPaths: [extension] });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const modelRuntime = await pi.ModelRuntime.create({ allowModelNetwork: false });
  ({ session } = await pi.createAgentSession({ cwd: workspace, agentDir: agent, modelRuntime, settingsManager, resourceLoader,
    sessionManager: manager, tools: ["AskUserQuestion", "TodoWrite"] }));
  await session.bindExtensions({ mode: "rpc" });
  assert.deepEqual(session.getActiveToolNames().sort(), ["AskUserQuestion", "TodoWrite"]);
  const runner = session.extensionRunner;
  assert.ok(runner.getRegisteredCommands().some(({ name }) => name === "beichen-workbench-operator"));
  const context = runner.createContext();
  const ask = runner.getToolDefinition("AskUserQuestion");
  const todo = runner.getToolDefinition("TodoWrite");

  const asked = ask.execute("packed-question-1", { questions }, new AbortController().signal, undefined, context);
  const card = await until(() => broker.view(scope).pending, "packaged question never opened");
  await broker.answer(scope, { id: card.id, responses: answers });
  const answered = await asked;
  assert.deepEqual(answered.details, { id: card.id, status: "answered", responses: expected });

  const stopped = new AbortController();
  const pendingStop = ask.execute("packed-question-2", { questions: questions.slice(0, 1) }, stopped.signal, undefined, context);
  const second = await until(() => broker.view(scope).pending, "second packaged question never opened");
  assert.notEqual(second.id, card.id);
  assert.equal(binding.cancel("stop"), 1);
  const settled = await pendingStop;
  assert.equal(settled.details.status, "cancelled");
  assert.equal(settled.details.cause, "stop");
  stopped.abort();

  const items = [{ id: "pack", content: "Inspect unpacked tools", status: "completed" }, { id: "reopen", content: "Reopen saved checklist", status: "in_progress", activeForm: "Reopening" }];
  const written = await todo.execute("packed-todo-1", { todos: items, expectedRevision: 0 }, undefined, undefined, context);
  assert.equal(written.details.revision, 1);
  const loadedFrom = Object.keys(createRequire(import.meta.url).cache).filter((name) => /operator-tools[\\/](client|contract)\.cjs$/.test(name));
  assert.ok(loadedFrom.some((name) => path.resolve(name).toLowerCase() === path.resolve(unpackedClient).toLowerCase()), JSON.stringify(loadedFrom));
  await session.dispose();
  session = undefined;
  await broker.dispose();
  const reopened = createOperatorBroker({ stateDir });
  brokers.push(reopened);
  await reopened.start();
  const view = reopened.view(scope);
  assert.deepEqual(view.checklist.items.map(({ id, status }) => ({ id, status })), [{ id: "pack", status: "completed" }, { id: "reopen", status: "in_progress" }]);
  assert.deepEqual(view.latest.find(({ id }) => id === card.id)?.responses, expected);
  assert.equal(view.pending, undefined);
  assert.deepEqual(manager.getEntries().filter(({ type }) => type === "message"), []);
  process.stdout.write(JSON.stringify({ ok: true, node: process.version, runtimeExtension: extension, unpackedClient,
    activeTools: ["AskUserQuestion", "TodoWrite"], answered: true, stopCancelled: true, checklistReopened: true, modelPrompts: 0 }) + "\n");
} finally {
  await session?.dispose();
  await Promise.allSettled(brokers.map((broker) => broker.dispose()));
  assert.equal(path.dirname(await fs.realpath(root)), temp);
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
