import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEnvironmentProfiles, environmentScope, profileInput } from "../electron/environments/profile-store.cjs";

async function fixture(t) {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), "beichen-profile-fixture-"));
  t.after(() => rm(stateDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 }));
  return stateDir;
}

test("execution profile observations and selection persist only for the exact session, task and cwd", async (t) => {
  const stateDir = await fixture(t);
  const input = { sessionId: randomUUID(), cwd: path.join(stateDir, "repo"), taskId: randomUUID() };
  const scope = environmentScope(input);
  const store = createEnvironmentProfiles({ stateDir });
  const blank = store.list(scope);
  assert.deepEqual(blank, []);
  assert.equal(store.selected(scope), "local");
  const draft = profileInput({ kind: "wsl", label: "  Chosen WSL  ", configuration: { distribution: "Workbench WSL" } });
  const saved = store.save(scope, draft);
  assert.equal(saved.label, "Chosen WSL");
  assert.equal(saved.verifiedNow, false);
  store.observation(scope, saved.id, saved.revision, { state: "failed", at: 1234, reason: "environment_wsl_unavailable" });
  store.select(scope, saved.id);

  const reopened = createEnvironmentProfiles({ stateDir });
  assert.equal(reopened.selected(scope), saved.id);
  assert.equal(reopened.get(scope, saved.id).observation.state, "failed");
  assert.equal(reopened.get(scope, saved.id).verifiedNow, false);
  assert.deepEqual(reopened.config(scope, saved.id, saved.revision), { distribution: "Workbench WSL" });
  for (const foreign of [{ ...input, sessionId: randomUUID() }, { ...input, cwd: stateDir }, { ...input, taskId: null }]) {
    const unrelated = environmentScope(foreign);
    assert.equal(reopened.selected(unrelated), "local");
    assert.deepEqual(reopened.list(unrelated), []);
    assert.throws(() => reopened.config(unrelated, saved.id, 1), /environment_profile_unavailable/);
  }
  assert.throws(() => reopened.config(scope, saved.id, saved.revision + 1), /environment_profile_unavailable/);
});

test("profiles require structured input and SSH refuses an unencrypted store", async (t) => {
  const stateDir = await fixture(t);
  const scope = environmentScope({ sessionId: randomUUID(), cwd: stateDir });
  const pin = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from("ssh-ed25519"), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, 9)]);
  const draft = { kind: "ssh", label: "Reference only", configuration: {
    host: "example.invalid", user: "fixture", port: 22, identityFile: path.join(stateDir, "not-created.key"),
    hostKey: "ssh-ed25519 " + pin.toString("base64"),
  } };
  const input = profileInput(draft);
  assert.throws(() => profileInput({ ...draft, cwd: stateDir }), /environment_request_invalid/);
  assert.throws(() => profileInput({ ...draft, configuration: { ...draft.configuration, proxy: "arbitrary" } }), /environment_ssh_profile_invalid/);
  if (process.platform === "win32") {
    assert.throws(() => profileInput({ ...draft, configuration: { ...draft.configuration, identityFile: "\\\\example.invalid\\share\\file" } }),
      /environment_ssh_path_invalid/);
  }
  const store = createEnvironmentProfiles({ stateDir });
  assert.throws(() => store.save(scope, input), /environment_secure_storage_unavailable/);
  assert.deepEqual(store.list(scope), []);
});
