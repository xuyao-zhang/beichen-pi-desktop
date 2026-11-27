import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createSkillLibrary } from "../electron/skill-library/library.cjs";
import { registerSkillLibraryIpc } from "../electron/skill-library/ipc.cjs";

async function fixture(t, options = {}) {
  const area = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-skill-ipc-"));
  const source = path.join(area, "source");
  const target = path.join(area, "target");
  const skill = path.join(source, ".agents", "skills", "share-fixture");
  const packFile = path.join(area, "selected.beichen-skills.json");
  await fs.mkdir(skill, { recursive: true });
  await fs.mkdir(target);
  await fs.writeFile(path.join(skill, "SKILL.md"), "---\nname: share-fixture\ndescription: Pack fixture\n---\nFixture private body.\n");
  await fs.writeFile(path.join(skill, "binary.bin"), Uint8Array.from([0, 1, 255]));
  const stateDir = path.join(area, "state");
  const library = createSkillLibrary({ stateDir });
  const sender = { scope: { root: source, cwd: source, sessionId: randomUUID(), generation: 0 } };
  const receiver = { scope: { root: target, cwd: target, sessionId: randomUUID(), generation: 0 } };
  const handlers = new Map();
  const ipcMain = { handle: (name, handler) => handlers.set(name, handler), removeHandler: (name) => handlers.delete(name) };
  const controller = registerSkillLibraryIpc({ ipcMain,
    recordForEvent: ({ senderId }) => senderId === 1 ? sender : senderId === 2 ? receiver : undefined,
    scopeForRecord: (record) => record.scope, canAccess: (record) => record === sender || record === receiver,
    getLibrary: () => library, openPackDialog: () => packFile, savePackDialog: () => packFile, ...options });
  t.after(async () => {
    await controller.dispose();
    await fs.rm(area, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  });
  const call = (which, owner, args) => handlers.get("skills:" + which)({ senderId: owner }, args);
  return { area, source, skill, receiver, sender, packFile, call, controller };
}

test("the actual pack IPC writes a fresh native-selected file and binds full preview bytes to one session", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.call("view", 3), /skill_scope_unavailable/);
  assert.deepEqual((await f.call("view", 1)).skills, []);
  await f.call("set-project", 1, { enabled: true, revision: 0 });
  const [{ id, version }] = (await f.call("view", 1)).skills;
  const saved = await f.call("export", 1, { choices: [{ id, version }] });
  const bytes = await fs.readFile(f.packFile);
  assert.equal(saved.bytes, bytes.length);
  await assert.rejects(f.call("export", 1, { choices: [{ id, version }] }), /skill_pack_already_exists/);
  assert.deepEqual(await fs.readFile(f.packFile), bytes);
  assert.equal((await fs.readdir(f.area)).some((name) => name.endsWith(".next")), false);

  const initial = await f.call("preview-import", 2);
  assert.equal(initial.skills[0].fileCount, 2);
  assert.ok(!JSON.stringify(initial).includes("Fixture private body"));
  await assert.rejects(f.call("import", 1, { token: initial.token }), /skill_pack_preview_stale/);
  f.receiver.scope = { ...f.receiver.scope, sessionId: randomUUID(), generation: 1 };
  await assert.rejects(f.call("import", 2, { token: initial.token }), /skill_pack_preview_stale/);
  const preview = await f.call("preview-import", 2);
  await fs.writeFile(f.packFile, "Original preview is pinned by bytes");
  const [imported] = await f.call("import", 2, { token: preview.token });
  assert.equal((await f.call("open", 2, { id: imported.id, version: imported.version })).body, "Fixture private body.\n");
  await assert.rejects(f.call("import", 2, { token: preview.token }), /skill_pack_preview_stale/);
});

test("stopping an authorized pending skill run fences native state lookup before any role or prompt", async (t) => {
  const entered = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  let started = 0;
  const f = await fixture(t, {
    async readNativeState(record) { entered.resolve(); await waiting.promise; return { sessionId: record.scope.sessionId }; },
    async openRoleTransport() { started++; throw new Error("A cancelled selection must never start a process"); },
  });
  await f.call("set-project", 1, { enabled: true, revision: 0 });
  const [{ id, version }] = (await f.call("view", 1)).skills;
  const work = f.call("run", 1, { id, version, question: "This question must never be sent" });
  const rejected = assert.rejects(work, /skill_role_cancelled/);
  await entered.promise;
  assert.equal(await f.call("stop", 1), true);
  waiting.resolve();
  await rejected;
  assert.equal(started, 0);
});
