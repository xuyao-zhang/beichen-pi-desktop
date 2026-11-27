import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { makePdf } from "./fixtures/pdf-document.cjs";

const resources = await fs.realpath(process.argv[2]);
const node = path.join(resources, "runtime", "node.exe");
assert.equal(await fs.realpath(process.execPath), await fs.realpath(node));
assert.equal(createHash("sha256").update(await fs.readFile(node)).digest("hex"),
  "3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237");
const unpacked = path.join(resources, "app.asar.unpacked");
const sdk = path.join(unpacked, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "index.js");
const nativeExtension = path.join(unpacked, "resources", "pi-extensions", "document-tools.ts");
const host = path.join(unpacked, "electron", "documents", "document-service.cjs");
const parent = await fs.realpath(os.tmpdir());
const root = await fs.mkdtemp(path.join(parent, "beichen-documents-packaged-"));
const cwd = path.join(root, "workspace");
const agentDir = path.join(root, "agent");
await Promise.all([fs.mkdir(cwd), fs.mkdir(agentDir)]);
const original = makePdf();
const filename = path.join(cwd, "fixture.pdf");
await fs.writeFile(filename, original);
const imageBytes = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQLFgMAAICAT20//3bAAAAAElFTkSuQmCC";
await fs.writeFile(path.join(cwd, "pixel.png"), Buffer.from(imageBytes, "base64"));
await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
  baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", apiKey: "offline-fixture", models: [
    { id: "images-offline", name: "Offline image metadata", reasoning: false, input: ["text", "image"], contextWindow: 16_384, maxTokens: 1024 },
  ],
} } }));
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.BEICHEN_DOCUMENT_HOST = host;

let session;
try {
  const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import(pathToFileURL(sdk).href);
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, noExtensions: true,
    noSkills: true, noContextFiles: true, additionalExtensionPaths: [nativeExtension] });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const modelRuntime = await ModelRuntime.create({ authPath: path.join(agentDir, "auth.json"), modelsPath: path.join(agentDir, "models.json"), allowModelNetwork: false });
  const model = await modelRuntime.getModel("fixture", "images-offline");
  assert(model?.input.includes("image"));
  ({ session } = await createAgentSession({ cwd, agentDir, settingsManager, resourceLoader, modelRuntime, model,
    sessionManager: SessionManager.inMemory(cwd), tools: ["read_document"] }));
  await session.bindExtensions({ mode: "rpc" });
  assert.deepEqual(session.getActiveToolNames(), ["read_document"]);
  const tool = session.agent.state.tools[0];
  const result = await tool.execute("packaged-evidence", { path: "fixture.pdf", startPage: 2 });
  const evidence = result.details.pages[0].items.find(({ text }) => text === "中文");
  assert.deepEqual({ x: evidence.x, y: evidence.y }, { x: 70, y: 12 });
  const image = await tool.execute("packaged-image", { path: "pixel.png", includeImage: true });
  assert.deepEqual(image.content.find(({ type }) => type === "image"), { type: "image", mimeType: "image/png", data: imageBytes });
  assert.equal(image.details.width, 1);
  assert.equal(image.details.height, 1);
  assert.deepEqual(session.messages, []);
  assert.deepEqual(await fs.readFile(filename), original);
  console.log(JSON.stringify({ node: process.version, extension: nativeExtension, host, page: 2, evidence: evidence.text,
    x: evidence.x, y: evidence.y, imageBytesPreserved: true, nativeMessages: 0 }));
} finally {
  await session?.dispose();
  assert.equal(path.dirname(await fs.realpath(root)), parent);
  await fs.rm(root, { recursive: true, force: true });
}
