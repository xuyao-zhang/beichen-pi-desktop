import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { declaredPorts, workspaceDeclarations } from "../electron/browser-discovery/declarations.cjs";
import { createDevServerDiscovery } from "../electron/browser-discovery/service.cjs";
import { registerDevServerDiscoveryIpc } from "../electron/browser-discovery/ipc.cjs";
import { WorkbenchRuntime } from "../electron/workbench/runtime.cjs";

const childScript = fileURLToPath(new URL("./fixtures/browser-discovery/server.cjs", import.meta.url));

function receive(child, type) {
  return new Promise((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      child.removeListener("message", message);
      child.removeListener("exit", exit);
      child.removeListener("error", fail);
    };
    const fail = (error) => { finish(); reject(error); };
    const exit = (code) => fail(new Error("Preview fixture exited " + code));
    const message = (result) => { if (result.type === type) { finish(); resolve(result); } };
    const timer = setTimeout(() => fail(new Error("No response from the fixture child")), 4_000);
    child.on("message", message);
    child.once("exit", exit);
    child.once("error", fail);
  });
}

async function serve(defer, root, sessionId, redirect) {
  const child = fork(childScript, redirect ? [redirect] : [], { cwd: root, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
  defer(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolve) => { child.once("exit", resolve); child.kill(); });
  });
  const { origin, pid, startedAt } = await receive(child, "ready");
  assert.equal(pid, child.pid);
  return {
    record: { root, sessionId, origin, pid, startedAt },
    async snapshots() {
      const response = receive(child, "requests");
      child.send("requests");
      return (await response).requests;
    },
    matches(identity) {
      return child.exitCode === null && child.signalCode === null &&
        identity.pid === child.pid && identity.startedAt === startedAt && identity.origin === origin;
    },
  };
}

async function workspace(t) {
  const parent = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(parent, "beichen-dev-server-discovery-"));
  const root = path.join(directory, "project");
  const foreign = path.join(directory, "separate-project");
  const cleanups = [];
  await Promise.all([fs.mkdir(root), fs.mkdir(foreign)]);
  t.after(async () => {
    await Promise.allSettled(cleanups.map((close) => close()));
    assert.equal(path.dirname(await fs.realpath(directory)), parent);
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { root, foreign, defer: (close) => cleanups.push(close) };
}

test("manifest declarations cover literal Vite and Next loopback flags with bounded output", () => {
  const candidates = declaredPorts({
    dev: "vite --host '127.0.0.1' --port=5287 --strictPort",
    serve: "PORT=2481 next dev --hostname localhost --experimental-https",
    preview: "vite preview --host=127.0.0.1 --port 5287",
    start: "next dev -H ::1 -p 3107",
    install: "vite --host 127.0.0.1 --port 6111",
  });
  assert.deepEqual(candidates.map(({ origin, state, script }) => [origin, state, script]), [
    ["http://127.0.0.1:5287", "declared", "dev"], ["https://127.0.0.1:2481", "declared", "serve"],
    ["https://[::1]:2481", "declared", "serve"], ["http://[::1]:3107", "declared", "start"],
  ]);
  for (const value of ["vite --host 0.0.0.0 --port 5173", "vite --port 5173", "next dev -H 127.0.0.1",
    "vite --host 127.0.0.1 --port 60222 && start unrelated", "vite --host=127.0.0.1 --port 65536",
    "vite --host localhost --port 1234 --config external", "vite --host 127.0.0.1 --port $PORT",
    "vite --host 127.0.0.1 --port 1288 --port 1298", "next start -H 127.0.0.1 -p 3107"]) {
    assert.deepEqual(declaredPorts({ dev: value }), [], value);
  }
});

test("the bounded manifest reader ignores multi-link and oversized project manifests", async (t) => {
  const { root, foreign } = await workspace(t);
  const example = JSON.stringify({ scripts: { dev: "vite --host 127.0.0.1 --port 5287" } });
  const file = path.join(root, "package.json");
  const linked = path.join(foreign, "reference.json");
  await fs.writeFile(linked, example);
  await fs.link(linked, file);
  assert.deepEqual(await workspaceDeclarations(root), []);
  await fs.unlink(file);
  await fs.writeFile(file, example + " ".repeat(64 * 1024));
  assert.deepEqual(await workspaceDeclarations(root), []);
  await fs.writeFile(file, example);
  assert.equal((await workspaceDeclarations(root)).at(0).origin, "http://127.0.0.1:5287");
});

test("one actual owned project listener answers HEAD while declared and foreign ports receive no traffic", async (t) => {
  const { root, foreign, defer } = await workspace(t);
  const sessionId = "preview-source";
  const unrelated = await serve(defer, foreign, "separate-session");
  const owned = await serve(defer, root, sessionId, unrelated.record.origin + "/different-project");
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ scripts: {
    dev: "vite --host 127.0.0.1 --port " + new URL(owned.record.origin).port,
    preview: "vite preview --host 127.0.0.1 --port " + new URL(unrelated.record.origin).port,
  } }));
  const verified = [];
  const discovery = createDevServerDiscovery({
    listOwnedListeners: () => [unrelated.record, { ...unrelated.record, root }, { ...owned.record, taskId: "separate-task" },
      { ...owned.record, origin: "http://127.0.0.1:0" }, owned.record],
    assertOwnedListener(identity) { verified.push(identity.pid); return owned.matches(identity); },
  });
  const candidates = await discovery.discover({ root, sessionId }, { scopeCurrent: () => true });
  assert.deepEqual(candidates, [
    { origin: owned.record.origin, url: owned.record.origin + "/", source: "owned", state: "responded", statusCode: 302 },
    { origin: unrelated.record.origin, url: unrelated.record.origin + "/", source: "project", state: "declared", framework: "vite", script: "preview" },
  ]);
  assert.deepEqual(verified, [owned.record.pid, owned.record.pid]);
  assert.deepEqual(await owned.snapshots(), [{ method: "HEAD", path: "/", hasAuthentication: false }]);
  assert.deepEqual(await unrelated.snapshots(), []);
});

test("native scope change while awaiting owned listener proof stops discovery before the request", async (t) => {
  const { root, defer } = await workspace(t);
  const scope = { root, sessionId: "changing-preview" };
  const owned = await serve(defer, root, scope.sessionId);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let current = true;
  const discovery = createDevServerDiscovery({ listOwnedListeners: () => [owned.record], async assertOwnedListener(identity) {
    started.resolve();
    await release.promise;
    return owned.matches(identity);
  } });
  const pending = discovery.discover(scope, { scopeCurrent: () => current });
  await started.promise;
  current = false;
  release.resolve();
  await assert.rejects(pending, /dev_discovery_scope_unavailable/);
  assert.deepEqual(await owned.snapshots(), []);
});

test("discovery IPC derives project authority without caller ports and rejects a native scope round trip", async (t) => {
  const { root } = await workspace(t);
  const runtime = new WorkbenchRuntime({});
  const record = { config: { cwd: root, surface: "codex", routeTier: "full" }, backend: {},
    window: Object.assign(new EventEmitter(), { isDestroyed: () => false }) };
  const ready = Promise.withResolvers();
  const blocked = Promise.withResolvers();
  const handlers = new Map();
  const ipc = registerDevServerDiscoveryIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), removeHandler: (name) => handlers.delete(name) },
    recordForEvent: () => record,
    scopeForRecord: () => ({ root, sessionId: "round-trip" }),
    scopeGenerationForRecord: (owner) => runtime.life(owner).scopeGeneration,
    service: { async discover() { ready.resolve(); await blocked.promise; return []; } },
  });
  t.after(() => ipc.dispose());
  const invoke = handlers.get("browser-discovery:list");
  await assert.rejects(invoke({}, { url: "http://127.0.0.1:80" }), /dev_discovery_scope_unavailable/);
  const pending = invoke({});
  await ready.promise;
  runtime.sessionChanging(record);
  runtime.sessionChanging(record);
  blocked.resolve();
  await assert.rejects(pending, /dev_discovery_scope_unavailable/);
});

test("discovery shares the Browser preview window gate and revoking a window aborts its pending probe", async (t) => {
  const { assertPreviewWindow } = await import("../electron/browser/browser-preview.cjs");
  const { root } = await workspace(t);
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const record = { config: { cwd: root, surface: "codex", routeTier: "full" }, backend: {}, window };
  const handlers = new Map();
  const started = Promise.withResolvers();
  let aborted = false;
  const ipc = registerDevServerDiscoveryIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), removeHandler: (name) => handlers.delete(name) },
    recordForEvent: () => record,
    // main.cjs composes the same gate as browser:open with the native evidence scope.
    scopeForRecord: async (owner) => { assertPreviewWindow(owner); return { root, sessionId: "gate-session" }; },
    scopeGenerationForRecord: () => 3,
    service: { async discover(_scope, { signal }) {
      started.resolve();
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      aborted = true;
      throw signal.reason;
    } },
  });
  const invoke = handlers.get("browser-discovery:list");
  // A light route or Chat surface cannot list local servers, exactly as it cannot open a preview.
  for (const config of [{ ...record.config, routeTier: "light" }, { ...record.config, surface: "chatgpt" }]) {
    const other = { ...record, config };
    const gated = registerDevServerDiscoveryIpc({
      ipcMain: { handle: (name, handler) => handlers.set("gated", handler), removeHandler: () => {} },
      recordForEvent: () => other,
      scopeForRecord: async (owner) => { assertPreviewWindow(owner); return { root, sessionId: "gate-session" }; },
      scopeGenerationForRecord: () => 3, service: { discover: async () => [] },
    });
    await assert.rejects(handlers.get("gated")({}), /scope_unavailable/);
    gated.dispose();
  }
  const pending = invoke({});
  await started.promise;
  ipc.revoke(record);
  await assert.rejects(pending);
  assert.equal(aborted, true, "session change aborts the in-flight discovery signal");
  // Dispose removes the channel and rejects new requests.
  ipc.dispose();
  assert.equal(handlers.has("browser-discovery:list"), false);
  await assert.rejects(invoke({}), /dev_discovery_scope_unavailable/);
});
