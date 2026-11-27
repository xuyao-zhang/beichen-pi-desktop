import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createEcosystemImporter } from "../electron/ecosystem/importer.cjs";
import { registerEcosystemIpc } from "../electron/ecosystem/ipc.cjs";
import { EcosystemStore } from "../electron/ecosystem/store.cjs";

function testVault() {
  const key = crypto.randomBytes(32);
  return {
    seal(text) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([cipher.update(text), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]);
    },
    open(bytes) {
      const cipher = crypto.createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8");
    },
  };
}

async function write(file, content) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}

async function fixture(t, vault = testVault()) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-ecosystem-import-"));
  const home = path.join(root, "home");
  const project = path.join(root, "projects", "chosen-project");
  const appData = path.join(root, "roaming");
  await Promise.all([home, project, appData].map((dir) => fs.mkdir(dir, { recursive: true })));
  const database = path.join(root, "desktop.sqlite");
  let store = new EcosystemStore(database, vault);
  t.after(async () => {
    store.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return {
    root, project, home, appData, database, vault,
    get store() { return store; },
    reopen() {
      store.close();
      store = new EcosystemStore(database, vault);
    },
    importer() { return createEcosystemImporter({ store, home, appData }); },
  };
}

test("previews and selectively imports real Claude, Codex TOML, Gemini and skill shapes without modifying sources", async (t) => {
  const fixtureDir = await fixture(t);
  const { home, project, appData, root } = fixtureDir;
  const credential = "sensitive-contents-S7kX-should-be-sealed";
  const unselectedCommand = path.join(root, "never-started.cjs");
  const proofOfLaunch = path.join(root, "launch-sentinel");
  const script = "require('node:fs').writeFileSync(process.argv[2],'ran')";
  const sourceFiles = await Promise.all([
    write(unselectedCommand, script),
    write(path.join(home, ".claude.json"), JSON.stringify({
      mcpServers: { local: { type: "stdio", command: process.execPath, args: [unselectedCommand, proofOfLaunch, credential],
        env: { INLINE_VALUE: credential, MANAGED: "\${EXTERNAL_AUTH}" } } },
      projects: { [project]: { mcpServers: { scoped: { type: "sse", url: "https://local.example/sse" } } } },
    })),
    write(path.join(appData, "Claude", "claude_desktop_config.json"), JSON.stringify({
      mcpServers: { "desktop-only": { command: "node", args: ["desktop-helper.cjs"] } },
    })),
    write(path.join(home, ".codex", "config.toml"), [
      '# parse quoted dotted identifiers and TOML multiline arrays',
      '[mcp_servers."docs.example"]',
      "url = 'https://api.example.test/mcp?token=" + credential + "'",
      "enabled = false",
      "enabled_tools = [",
      '  "lookup", # a genuine TOML inline comment',
      "]",
      'bearer_token_env_var = "CODEX_BEARER"',
      'http_headers = { "X-Authorization-Key" = "' + credential + '" }',
      "",
      "[projects." + JSON.stringify(project) + "]",
      "trust_level = 'trusted'",
    ].join("\n")),
    write(path.join(home, ".gemini", "settings.json"), JSON.stringify({
      mcp: { allowed: ["legacy-sse"] },
      mcpServers: {
        "legacy-sse": { url: "https://events.example.test/sse", includeTools: ["preview"], excludeTools: ["write"] },
        inactive: { httpUrl: "https://events.example.test/mcp" },
      },
    })),
    write(path.join(home, ".gemini", "config", "mcp_config.json"), JSON.stringify({
      mcpServers: { antigravity: { serverUrl: "https://ag.example.test/v1/mcp", headers: { Authorization: credential } } },
    })),
    write(path.join(home, ".codex", "AGENTS.md"), "# Rules\r\n" + credential + "\r\n"),
    write(path.join(project, "GEMINI.md"), "# Project instructions\n"),
    write(path.join(home, ".agents", "skills", "repo-audit", "SKILL.md"), "---\nname: repo-audit\ndescription: Audit a repository.\n---\n# Steps\n"),
    write(path.join(home, ".agents", "skills", "repo-audit", "assets", "reference.bin"), Buffer.from([0, 255, 3, 214])),
    write(path.join(project, ".claude", "settings.json"), JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: "command", command: process.execPath }] }] },
    })),
    write(path.join(home, ".codex", "sessions", "older-directory", "chat.jsonl"), "private conversation should never be read"),
  ]);
  const originals = await Promise.all(sourceFiles.map((file) => fs.readFile(file)));
  const importer = fixtureDir.importer();
  const scope = { owner: 123, projectRoots: [project] };
  const preview = await importer.preview(scope);
  const candidate = (title) => preview.candidates.find((item) => item.title === title);
  assert.ok(candidate("local"));
  assert.equal(candidate("local").executable, path.basename(process.execPath));
  assert.deepEqual(candidate("local").environmentVariables, ["EXTERNAL_AUTH"]);
  assert.equal(candidate("scoped").projectRoot, project);
  assert.equal(candidate("desktop-only").vendor, "claude");
  assert.equal(candidate("legacy-sse").transport, "sse");
  assert.equal(candidate("inactive").sourceEnabled, false);
  assert.equal(candidate("antigravity").transport, "http");
  assert.equal(candidate("docs.example").sourceEnabled, false);
  assert.equal(candidate("docs.example").endpointOrigin, "https://api.example.test");
  assert.deepEqual(candidate("docs.example").environmentVariables, ["CODEX_BEARER"]);
  assert.equal(candidate("repo-audit").fileCount, 2);
  assert.equal(preview.candidates.filter((entry) => entry.kind === "project").length, 2);
  assert.ok(preview.issues.some((issue) => issue.code === "hooks_require_configuration"));
  assert.doesNotMatch(JSON.stringify(preview), /sensitive-contents|never-started|X-Authorization-Key|\/v1\/mcp|private conversation/);

  const ids = ["local", "docs.example", "repo-audit", "AGENTS.md"].map((title) => candidate(title).id);
  const saved = await importer.apply({ ...scope, revision: preview.revision, ids });
  assert.equal(saved.imported.length, 4);
  assert.ok(saved.imported.filter((item) => item.kind === "mcp").every((item) => item.enabled === false));
  assert.doesNotMatch(JSON.stringify(saved), /sensitive-contents/);
  assert.deepEqual(await Promise.all(sourceFiles.map((file) => fs.readFile(file))), originals);
  await assert.rejects(fs.stat(proofOfLaunch), { code: "ENOENT" });

  fixtureDir.reopen();
  assert.equal(fixtureDir.store.list().length, 4);
  assert.equal(fixtureDir.store.server(candidate("local").id).config.args[2], credential);
  const skill = fixtureDir.store.readItem(candidate("repo-audit").id, "skill");
  assert.deepEqual(skill.payload.files.find((file) => file.path === "assets/reference.bin").data, Buffer.from([0, 255, 3, 214]).toString("base64"));
  const guide = fixtureDir.store.readItem(candidate("AGENTS.md").id, "guidance");
  assert.equal(Buffer.from(guide.payload.data, "base64").toString(), "# Rules\r\n" + credential + "\r\n");
  assert.equal(fixtureDir.store.list().some((item) => item.title === "legacy-sse"), false);

  for (const file of [fixtureDir.database, fixtureDir.database + "-wal"]) {
    const bytes = await fs.readFile(file).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return Buffer.alloc(0);
    });
    assert.equal(bytes.includes(Buffer.from(credential)), false);
  }
});

test("blocks source links, invalid endpoints, stale selections and unauthorized preview ownership", async (t) => {
  const { root, home, appData, importer, store, project } = await fixture(t);
  const outside = path.join(root, "outside");
  await write(path.join(outside, "SKILL.md"), "---\nname: linked\ndescription: hidden\n---\n");
  const skillDir = path.join(home, ".claude", "skills");
  await fs.mkdir(skillDir, { recursive: true });
  await fs.symlink(outside, path.join(skillDir, "linked"), process.platform === "win32" ? "junction" : "dir");
  const config = await write(path.join(home, ".claude.json"), JSON.stringify({
    mcpServers: {
      blocked: { type: "http", url: "http://cleartext.example/mcp" },
      userinfo: { type: "http", url: "https://user:secret@protected.example/mcp" },
      existing: { command: "node", args: ["before.cjs"] },
    },
    projects: { [path.join(home, ".claude")]: { trust_level: "trusted" } },
  }));
  await write(path.join(home, ".codex", "config.toml"), "invalid TOML with sensitive-value\n");
  const selectedImporter = importer();
  const scope = { owner: 9, projectRoots: [project] };
  const preview = await selectedImporter.preview(scope);
  assert.deepEqual(preview.candidates.map((entry) => entry.title), ["existing"]);
  for (const code of ["linked_source", "insecure_endpoint", "invalid_endpoint", "malformed_configuration"]) {
    assert.ok(preview.issues.some((issue) => issue.code === code));
  }
  assert.doesNotMatch(JSON.stringify(preview), /sensitive-value|before\.cjs|protected\.example/);
  const selected = { revision: preview.revision, ids: [preview.candidates[0].id] };
  await assert.rejects(selectedImporter.apply({ owner: 11, ...selected }), { code: "stale_preview" });
  await write(config, JSON.stringify({ mcpServers: { existing: { command: "node", args: ["after.cjs"] } } }));
  await assert.rejects(selectedImporter.apply({ ...scope, ...selected }), { code: "stale_source" });
  assert.deepEqual(store.list(), []);
  assert.deepEqual(await fs.readdir(appData), []);
});

test("rolls back the entire import on vault failure and resets grants when selected configuration changes", async (t) => {
  const vault = testVault();
  let writes = 0;
  let failSecond = true;
  const fixtureDir = await fixture(t, {
    ...vault,
    seal(text) {
      if (failSecond && ++writes === 2) throw new Error("credential-only-error");
      return vault.seal(text);
    },
  });
  const { store, home } = fixtureDir;
  const file = path.join(home, ".claude.json");
  await write(file, JSON.stringify({ mcpServers: { first: { command: "node" }, second: { command: "node" } } }));
  const importer = fixtureDir.importer();
  const scope = { owner: 1 };
  const preview = await importer.preview(scope);
  const input = { ...scope, revision: preview.revision, ids: preview.candidates.map((entry) => entry.id) };
  await assert.rejects(importer.apply(input), { code: "secure_storage_unavailable" });
  assert.equal(store.list().length, 0);
  failSecond = false;
  const imported = (await importer.apply(input)).imported;
  const server = imported.find((item) => item.title === "first");
  const enabled = store.setServerEnabled(server.id, { revision: server.revision, enabled: true });
  store.setToolEnabled(server.id, { revision: enabled.revision, name: "read_only", enabled: true, fingerprint: "a".repeat(64) });
  assert.ok(store.server(server.id).toolGrants.has("read_only"));

  let refresh = await importer.preview(scope);
  await importer.apply({ ...scope, revision: refresh.revision, ids: [server.id] });
  assert.equal(store.server(server.id).item.enabled, true);
  await write(file, JSON.stringify({ mcpServers: { first: { command: "node", args: ["different.cjs"] } } }));
  refresh = await importer.preview(scope);
  await importer.apply({ ...scope, revision: refresh.revision, ids: [server.id] });
  assert.equal(store.server(server.id).item.enabled, false);
  assert.equal(store.server(server.id).toolGrants.size, 0);
  await assert.rejects(async () => store.setServerEnabled(server.id, { revision: enabled.revision, enabled: true }), { code: "stale_server" });
});

test("binds import IPC to a valid sender and its authorized project", async (t) => {
  const setup = await fixture(t);
  const { home, project, store } = setup;
  await write(path.join(home, ".claude", "CLAUDE.md"), "# Common guidance");
  await write(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: { scoped: { command: "node" } } }));
  const handlers = new Map();
  const dispose = registerEcosystemIpc({
    ipcMain: { handle: (key, fn) => handlers.set(key, fn), removeHandler: (key) => handlers.delete(key) },
    recordForEvent: (event) => event.sender.id === 42 ? { cwd: project } : undefined,
    importer: setup.importer(),
    store,
  });
  const sender = { sender: { id: 42 } };
  await assert.rejects(handlers.get("ecosystem:list")({ sender: { id: 7 } }), /ecosystem_unavailable/);
  const preview = await handlers.get("ecosystem:preview")(sender, { projectRoots: [home] });
  assert.ok(preview.candidates.some((item) => item.projectRoot === project));
  await handlers.get("ecosystem:import")(sender, { revision: preview.revision, ids: [preview.candidates[0].id] });
  assert.equal((await handlers.get("ecosystem:list")(sender)).length, 1);
  dispose();
  assert.equal(handlers.size, 0);
});
