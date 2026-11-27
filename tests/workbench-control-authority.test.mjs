import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WorkbenchRuntime } from "../electron/workbench/runtime.cjs";
import { capture, isCurrent } from "../electron/workbench-control-authority.cjs";

test("a native scope round trip invalidates an awaited capture and revalidation with the original final key", async (t) => {
  const temporary = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "beichen-control-scope-"));
  t.after(() => fs.rmdir(root));
  const runtime = new WorkbenchRuntime({});
  const record = { config: { surface: "codex", routeTier: "full", cwd: root }, backend: {},
    window: { isDestroyed: () => false } };
  const readGeneration = (owner) => runtime.life(owner).scopeGeneration;
  const life = runtime.life(record);
  life.session = { id: "session-a" };
  const scope = async () => ({ root, sessionId: life.session.id });
  const roundTrip = () => {
    runtime.sessionChanging(record);
    life.session = { id: "session-b" };
    runtime.sessionChanging(record);
    life.session = { id: "session-a" };
  };

  const wait = Promise.withResolvers();
  const readDelayed = async () => { await wait.promise; return scope(); };
  const pending = capture(record, readDelayed, readGeneration);
  roundTrip();
  wait.resolve();
  await assert.rejects(pending, /workbench_control_scope_unavailable/);

  const binding = await capture(record, scope, readGeneration);
  assert.equal(await isCurrent(binding, scope, readGeneration), true);
  const anotherWait = Promise.withResolvers();
  const pendingCheck = isCurrent(binding, async () => { await anotherWait.promise; return scope(); }, readGeneration);
  roundTrip();
  anotherWait.resolve();
  assert.equal(await pendingCheck, false);
  const rebound = await capture(record, scope, readGeneration);
  assert.equal(rebound.key, binding.key);
  assert.equal(rebound.generation, binding.generation + 2);
  assert.equal(await isCurrent(rebound, scope, readGeneration), true);
});
