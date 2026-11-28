import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createSkillLibrary } from "../electron/skill-library/library.cjs";
import { createSkillRoleTransport } from "../electron/skill-library/role.cjs";
import { initializeSkillRole } from "../resources/pi-extensions/skill-role-host.mjs";

const bundle = path.join(path.dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle", "index.js");
const host = fileURLToPath(new URL("../resources/pi-extensions/skill-role-host.mjs", import.meta.url));
const model = { provider: "skill-fixture", modelId: "fixture-model", api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1", thinkingLevel: "off" };
const toolName = "beichen_skill_read_resource";

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-skill-role-qa-"));
  const cleanup = [];
  t.after(async () => {
    for (const dispose of cleanup.reverse()) await dispose();
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  });
  const cwd = path.join(directory, "project");
  const agentDir = path.join(directory, "offline agent");
  const localSource = path.join(cwd, ".claude", "skills", "offline-fixture");
  await fs.mkdir(path.join(localSource, "references"), { recursive: true });
  await fs.mkdir(agentDir);
  const body = "The selected skill can use its exact reviewed source.\r\nNo implicit command is launched.\r\n";
  const references = "Exact skill resource on demand.\r\n";
  await fs.writeFile(path.join(localSource, "SKILL.md"), "---\r\nname: offline-fixture\r\ndescription: Scoped fixture\r\n---\r\n" + body);
  await fs.writeFile(path.join(localSource, "references", "note.txt"), references);
  await fs.writeFile(path.join(cwd, "AGENTS.md"), "UNRELATED_PROJECT_CONTEXT_CANARY");
  await fs.writeFile(path.join(agentDir, "APPEND_SYSTEM.md"), "UNRELATED_PROFILE_CONTEXT_CANARY");
  await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { [model.provider]: {
    baseUrl: model.baseUrl, api: model.api, apiKey: "offline-test",
    models: [{ id: model.modelId, name: "Offline fixture only", input: ["text"], reasoning: false, contextWindow: 8192, maxTokens: 1024 }],
  } } }));
  const library = createSkillLibrary({ stateDir: path.join(directory, "state") });
  await library.setProjectEnabled({ root: cwd, cwd }, { enabled: true, revision: 0 });
  const [{ id, version }] = (await library.view({ root: cwd, cwd })).skills;
  const role = await library.open({ root: cwd, cwd }, { id, version });
  const runtime = await fs.realpath(process.execPath);
  const transport = createSkillRoleTransport({ resolveNodeRuntime: () => runtime, resolvePiBundle: () => bundle,
    resolveRoleHost: () => host, agentDirectory: () => agentDir, childEnvironment: () => ({ ...process.env, PI_OFFLINE: "1" }),
  });
  return { directory, cwd, localSource, role, agentDir, body, references, transport, cleanup };
}

test("real Pi SDK uses the exact chosen body and one bounded read-only resource tool in independent context", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  const parent = SessionManager.inMemory(f.cwd);
  parent.appendMessage({ role: "user", content: "PARENT_CONVERSATION_CANARY", timestamp: 1 });
  let reads = 0;
  const initialized = await initializeSkillRole({ agentDir: f.agentDir, bundle, selection: model, parentSessionId: parent.getSessionId(),
    name: f.role.skill.name, body: f.role.body, resources: f.role.resources,
  }, (relative) => { reads++; return f.role.readResource(relative); });
  try {
    const { session, tools } = initialized;
    assert.deepEqual(tools, [toolName]);
    assert.equal(session.sessionFile, undefined);
    assert.notEqual(session.sessionId, parent.getSessionId());
    assert.equal(session.messages.length, 0);
    assert.match(session.systemPrompt, /The selected skill can use its exact reviewed source/);
    assert.doesNotMatch(session.systemPrompt, /PARENT_CONVERSATION_CANARY|UNRELATED_PROJECT_CONTEXT_CANARY|UNRELATED_PROFILE_CONTEXT_CANARY|Exact skill resource on demand/);
    assert.equal(reads, 0);
    const tool = session.getToolDefinition(toolName);
    const actual = await tool.execute("local-fixture", { path: "references/note.txt" });
    assert.equal(actual.content[0].text, f.references);
    assert.equal(reads, 1);
    for (const denied of ["../../AGENTS.md", "scripts/run.ps1", "references/unknown.txt"])
      await assert.rejects(tool.execute("local-fixture", { path: denied }), /skill_resource_unavailable/);
    assert.equal(reads, 1);
    assert.equal(session.messages.length, 0);
    assert.equal(session.isStreaming, false);
  } finally { initialized.session.dispose(); }
});

test("a real pinned native role process boots without prompts and closes when current session authority is revoked", { timeout: 20_000 }, async (t) => {
  const f = await fixture(t);
  let allowed = true;
  const parent = randomUUID();
  const native = await f.transport({ role: f.role, selection: model, parentSessionId: parent, assertCurrent() {
    if (!allowed) throw new Error("skill_scope_unavailable");
  } });
  f.cleanup.push(native.stop);
  assert.equal(native.messageCount, 0);
  assert.notEqual(native.id, parent);
  assert.notEqual(native.pid, process.pid);
  assert.deepEqual(native.tools, [toolName]);
  assert.equal(process.kill(native.pid, 0), true);
  allowed = false;
  await assert.rejects(native.run("Offline fixture must be fenced before a Pi prompt"), /skill_scope_unavailable/);
  assert.throws(() => process.kill(native.pid, 0), { code: "ESRCH" });
  assert.equal((await fs.readFile(path.join(f.cwd, "AGENTS.md"), "utf8")), "UNRELATED_PROJECT_CONTEXT_CANARY");
});
