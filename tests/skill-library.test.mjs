import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createSkillLibrary } from "../electron/skill-library/library.cjs";
import { importPack, snapshot } from "../electron/skill-library/format.cjs";
import { EcosystemStore } from "../electron/ecosystem/store.cjs";

const exec = promisify(execFile);
const nullConfig = process.platform === "win32" ? "NUL" : "/dev/null";
const git = (cwd, ...args) => exec("git", ["-C", cwd, ...args], { windowsHide: true,
  env: { ...process.env, GIT_CONFIG_GLOBAL: nullConfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" } });

function skillFile(name, { description = "Short reviewed description", body = "Exact body is loaded later.\r\n", extra = "" } = {}) {
  return Buffer.from("\uFEFF---\r\nname: " + name + "\r\ndescription: " + description + "\r\n" + extra + "---\r\n" + body);
}

async function seed(directory, name, files) {
  const root = path.join(directory, name);
  for (const [location, bytes] of Object.entries(files)) {
    const file = path.join(root, ...location.split("/"));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes);
  }
  return root;
}

async function fixture(t) {
  const owned = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-skill-library-"));
  t.after(() => fs.rm(owned, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 }));
  const root = path.join(owned, "Local source");
  const foreign = path.join(owned, "Independent destination");
  const cwd = path.join(root, "modules", "nested");
  await fs.mkdir(cwd, { recursive: true });
  await fs.mkdir(foreign);
  for (const project of [root, foreign]) await git(project, "init", "-b", "main");
  const stateDir = path.join(owned, "library");
  return { owned, root, cwd, stateDir, foreign };
}

function choice({ id, version }) { return { id, version }; }

test("real project skills require opt-in, disclose bounded metadata and load only pinned eligible resources", async (t) => {
  const { owned, root, cwd, stateDir } = await fixture(t);
  const name = "review-helper";
  const body = "\uFEFF\r\nDetailed project instructions.\r\n\r\n  Spacing survives.\r\n";
  const nearest = await seed(path.join(cwd, ".claude", "skills"), name, {
    "SKILL.md": skillFile(name, { description: "Nearest instructions", body }),
    "assets/example.json": "{}\r\n",
    "references/notes.txt": "\uFEFFNotes are late and exact.\r\n",
    "scripts/run.ps1": "Set-Content -LiteralPath SHOULD_NOT_EXIST -Value never\r\n",
  });
  await seed(path.join(root, ".agents", "skills"), name, { "SKILL.md": skillFile(name, { description: "Root instructions" }) });
  await seed(path.join(root, ".agents", "skills"), "user-only", {
    "SKILL.md": skillFile("user-only", { extra: "disable-model-invocation: true\r\n" }),
  });
  await seed(path.join(root, ".agents", "skills"), "not-invocable", {
    "SKILL.md": skillFile("not-invocable", { extra: "user-invocable: false\r\n" }),
  });
  await seed(path.join(root, ".codex", "skills"), "ignored-profile", { "SKILL.md": skillFile("ignored-profile") });
  await seed(path.join(root, "other", ".agents", "skills"), "ignored-sibling", { "SKILL.md": skillFile("ignored-sibling") });
  const outside = await seed(owned, "private-fixture-skill", { "SKILL.md": skillFile("private-fixture-skill") });
  await fs.symlink(outside, path.join(root, ".agents", "skills", "private-fixture-skill"), process.platform === "win32" ? "junction" : "dir");
  const library = createSkillLibrary({ stateDir });
  const scope = { root, cwd };
  assert.deepEqual(await library.view(scope), { policy: { enabled: false, revision: 0 }, skills: [], imports: [], issues: [] });
  await library.setProjectEnabled(scope, { enabled: true, revision: 0 });
  await assert.rejects(library.setProjectEnabled(scope, { enabled: true, revision: 0 }), /skill_policy_changed/);
  const view = await library.view(scope);
  assert.deepEqual(view.skills.filter((item) => item.name === name).map((item) => [item.kind, item.effective]), [["claude", true], ["agents", false]]);
  assert.ok(view.issues.some((error) => error.code === "linked_source"));
  assert.ok(!JSON.stringify(view).includes("Detailed project instructions"));
  assert.deepEqual(await library.metadata(scope), [
    { name, description: "Nearest instructions" }, { name: "not-invocable", description: "Short reviewed description" },
  ]);

  const role = await library.open(scope, choice(view.skills[0]));
  assert.equal(role.body, body);
  assert.deepEqual(role.resources, ["references/notes.txt", "assets/example.json"]);
  assert.equal(await role.readResource("references/notes.txt"), "\uFEFFNotes are late and exact.\r\n");
  await assert.rejects(role.readResource("scripts/run.ps1"), /skill_resource_unavailable/);
  await assert.rejects(role.readResource("../private-fixture-skill/SKILL.md"), /skill_resource_path_invalid/);
  await assert.rejects(library.open(scope, choice(view.skills.find(({ name }) => name === "not-invocable"))), /skill_invocation_unavailable/);
  await assert.rejects(fs.stat(path.join(nearest, "SHOULD_NOT_EXIST")), { code: "ENOENT" });

  await fs.writeFile(path.join(nearest, "references", "notes.txt"), "Changed since opening");
  await assert.rejects(role.readResource("references/notes.txt"), /skill_source_changed/);
  await fs.appendFile(path.join(nearest, "SKILL.md"), "New version");
  await assert.rejects(role.assertAuthorized(), /skill_source_changed/);
  await assert.rejects(library.open(scope, choice(view.skills[0])), /skill_selection_stale/);
  await library.setProjectEnabled(scope, { enabled: false, revision: 1 });
  assert.equal((await library.view(scope)).skills.length, 0);
  await assert.rejects(role.assertAuthorized(), /skill_policy_changed/);
  await assert.rejects(role.readResource("assets/example.json"), /skill_policy_changed/);
});

test("team packs round-trip exact binary, CRLF, Unicode and inert script bytes without touching either Git checkout", async (t) => {
  const { root, stateDir, foreign } = await fixture(t);
  const name = "team-pack";
  const manifest = skillFile(name, { body: "Team review instructions.\r\n\r\n" });
  const originPath = await seed(path.join(root, ".agents", "skills"), name, {
    "SKILL.md": manifest, "assets/图像.bin": Uint8Array.from([0, 1, 254, 255, 13, 10]),
    "references/说明.txt": "\uFEFF条目\r\n", "scripts/run.sh": "#!/bin/sh\r\nexit 0\r\n",
  });
  const first = createSkillLibrary({ stateDir: path.join(stateDir, "first") });
  const second = createSkillLibrary({ stateDir: path.join(stateDir, "second") });
  const source = { root, cwd: root };
  const target = { root: foreign, cwd: foreign };
  const [before] = await Promise.all([git(root, "status", "--porcelain=v1", "-z"), first.setProjectEnabled(source, { enabled: true, revision: 0 })]);
  const items = (await first.view(source)).skills;
  const bytes = await first.export(source, [choice(items[0])]);
  assert.deepEqual(await first.export(source, [choice(items[0])]), bytes);
  const preview = await second.previewPack(bytes);
  assert.equal(preview[0].fileCount, 4);
  assert.ok(!JSON.stringify(preview).includes("Team review instructions"));
  await assert.rejects(second.import(target, bytes, () => { throw new Error("stale selected session"); }), /stale selected session/);
  assert.equal((await second.view(target)).skills.length, 0);
  const [imported] = await second.import(target, bytes);
  const reopened = createSkillLibrary({ stateDir: path.join(stateDir, "second") });
  assert.deepEqual(await reopened.export(target, [choice(imported)]), bytes);
  assert.equal((await (await reopened.open(target, choice(imported))).readResource("references/说明.txt")), "\uFEFF条目\r\n");
  const [packed] = await importPack(bytes);
  for (const file of packed.files) assert.deepEqual(Buffer.from(file.data, "base64"), await fs.readFile(path.join(originPath, file.path)));
  const tampered = JSON.parse(bytes);
  tampered.skills[0].files[0].data = Buffer.from("modified bytes").toString("base64");
  await assert.rejects(second.import(target, Buffer.from(JSON.stringify(tampered))), /skill_checksum_mismatch/);
  tampered.skills[0].files[0].path = "../../outside";
  await assert.rejects(second.import(target, Buffer.from(JSON.stringify(tampered))), /skill_resource_path_invalid/);
  assert.equal((await second.view(target)).skills.length, 1);
  assert.equal((await git(root, "status", "--porcelain=v1", "-z")).stdout, before.stdout);
  assert.equal((await git(foreign, "status", "--porcelain=v1", "-z")).stdout, "");
  assert.deepEqual(await fs.readdir(foreign), [".git"]);
});

test("existing authorized ecosystem snapshots are adopted explicitly by revision without opening vendor folders", async (t) => {
  const { root, foreign, stateDir, owned } = await fixture(t);
  const ecosystem = new EcosystemStore(path.join(owned, "authorized.sqlite"), {
    seal: (value) => Buffer.from(value), open: (value) => value.toString("utf8"),
  });
  try {
    const id = randomBytes(32).toString("hex");
    const name = "authorized-skill";
    const [existing] = ecosystem.save([{ item: { id, kind: "skill", title: name, vendor: "claude", source: "explicit import", projectRoot: root },
      payload: { name, files: [{ path: "SKILL.md", executable: false, data: skillFile(name).toString("base64") }] } }]);
    let opened = 0;
    const library = createSkillLibrary({ stateDir, getEcosystemStore: () => ({ list: () => ecosystem.list(), item: (value) => ecosystem.item(value),
      readItem(...args) { opened++; return ecosystem.readItem(...args); } }) });
    assert.equal((await library.view({ root, cwd: root })).imports[0].id, id);
    assert.deepEqual((await library.view({ root: foreign, cwd: foreign })).imports, []);
    assert.equal(opened, 0);
    await assert.rejects(library.adopt({ root, cwd: root }, { id, revision: existing.revision + 1 }), /skill_selection_stale/);
    assert.equal(opened, 0);
    const adopted = await library.adopt({ root, cwd: root }, { id, revision: existing.revision });
    assert.equal(opened, 1);
    assert.equal(adopted.kind, "snapshot");
    assert.equal((await library.open({ root, cwd: root }, choice(adopted))).body, "Exact body is loaded later.\r\n");
    await assert.rejects(library.open({ root: foreign, cwd: foreign }, choice(adopted)), /skill_selection_stale/);
  } finally { ecosystem.close(); }
});

test("pack and source selections reject cross-platform path collisions, protected files and recreated roots", async (t) => {
  const { root, cwd, owned, stateDir } = await fixture(t);
  const name = "pin-root";
  const manifest = skillFile(name);
  await seed(path.join(root, ".agents", "skills"), name, { "SKILL.md": manifest });
  const entry = (path, bytes = "") => ({ path, executable: false, data: Buffer.from(bytes).toString("base64") });
  for (const invalid of [
    [entry("refs/readme.md"), entry("Refs/guide.md")], [entry("readme.md"), entry("readme.md/x")],
    [entry("résumé.txt"), entry("re\u0301sume\u0301.txt")], [entry("assets/CON")], [entry(".ssh/id_ed25519")],
  ]) await assert.rejects(snapshot(name, [entry("SKILL.md", manifest), ...invalid]), /skill_resource_(?:collision|path_invalid)/);
  const scope = { root, cwd };
  const library = createSkillLibrary({ stateDir });
  await library.setProjectEnabled(scope, { enabled: true, revision: 0 });
  assert.equal((await library.view(scope)).skills.length, 1);
  await fs.rename(root, path.join(owned, "previous root"));
  await fs.mkdir(cwd, { recursive: true });
  assert.deepEqual((await library.view(scope)).policy, { enabled: false, revision: 0 });
});
