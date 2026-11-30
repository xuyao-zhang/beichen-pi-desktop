import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const mainPath = path.resolve("electron/main.cjs");
const mainSource = fs.readFileSync(mainPath, "utf8");
const requireFromMain = createRequire(pathToFileURL(mainPath));

class FakeStream extends EventEmitter {
  constructor(writeImpl) {
    super();
    this.writeImpl = writeImpl;
    this.ended = false;
    this.encoding = undefined;
  }

  setEncoding(encoding) {
    this.encoding = encoding;
  }

  write(value, callback) {
    if (this.writeImpl) return this.writeImpl(value, callback);
    callback?.(null);
    return true;
  }

  end() {
    this.ended = true;
  }
}

function fakeChild(options = {}) {
  const child = new EventEmitter();
  child.stdin = new FakeStream(options.write);
  child.stdout = new FakeStream();
  child.stderr = new FakeStream();
  child.exitCode = null;
  child.signalCode = null;
  child.killSignals = [];
  child.kill = (signal) => {
    child.killSignals.push(signal);
    return true;
  };
  return child;
}

function rpcChild(state = {}) {
  let child;
  child = fakeChild({
    write(value, callback) {
      callback?.(null);
      const command = JSON.parse(value);
      queueMicrotask(() => {
        child.stdout.emit("data", `${JSON.stringify({
          type: "response",
          id: command.id,
          command: command.type,
          success: true,
          data: typeof state === "function" ? state(command) : state,
        })}\n`);
      });
      return true;
    },
  });
  child.stdin.end = () => {
    child.stdin.ended = true;
    queueMicrotask(() => {
      child.exitCode = 0;
      child.emit("exit", 0, null);
      child.emit("close", 0, null); // a real process closes its pipes after it exits; the stop waits for that
    });
  };
  return child;
}

function manualTimers() {
  let sequence = 0;
  const pending = new Map();
  return {
    setTimeout(callback, delay) {
      const id = ++sequence;
      pending.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    runDelay(delay) {
      const matches = [...pending.entries()].filter(([, timer]) => timer.delay === delay);
      for (const [id, timer] of matches) {
        pending.delete(id);
        timer.callback();
      }
      return matches.length;
    },
  };
}

function loadMain({ children = [], timers } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-main-test-"));
  const documents = path.join(root, "Documents");
  const userData = path.join(root, "UserData");
  const agentDir = path.join(root, "PiAgent");
  const installDirectory = path.join(root, "InstallDirectory");
  for (const directory of [documents, userData, agentDir, installDirectory]) {
    fs.mkdirSync(directory, { recursive: true });
  }

  const handlers = new Map();
  const spawned = [];
  const app = Object.assign(new EventEmitter(), {
    commandLine: { appendSwitch() {} },
    exit() {},
    getPath(name) {
      if (name === "documents") return documents;
      if (name === "userData") return userData;
      throw new Error(`unexpected app path: ${name}`);
    },
    getVersion() {
      return "test";
    },
    isPackaged: false,
    quit() {},
    setAppUserModelId() {},
    // Deliberately never resolve: unit tests exercise exported internals and IPC
    // handlers without creating a real BrowserWindow.
    whenReady() {
      return new Promise(() => {});
    },
  });

  const electron = {
    app,
    BrowserWindow: class {
      static getAllWindows() {
        return [];
      }
    },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    ipcMain: {
      handle(channel, handler) {
        handlers.set(channel, handler);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
    safeStorage: {
      decryptString() {
        return "";
      },
      encryptString(value) {
        return Buffer.from(value);
      },
      isEncryptionAvailable() {
        return false;
      },
    },
    shell: {
      openExternal: async () => {},
      openPath: async () => "",
      showItemInFolder() {},
    },
  };

  const spawn = (...args) => {
    const child = children[spawned.length];
    if (!child) throw new Error("test did not provide a child process");
    spawned.push({ args, child });
    return child;
  };
  const mockRequire = (specifier) => {
    if (specifier === "electron") return electron;
    if (specifier === "node:child_process") return { spawn };
    return requireFromMain(specifier);
  };

  const fakeProcess = {
    argv: [],
    cwd: () => installDirectory,
    env: { PI_CODING_AGENT_DIR: agentDir },
    execPath: process.execPath,
    platform: process.platform,
    resourcesPath: root,
    stderr: new EventEmitter(),
    stdout: new EventEmitter(),
  };
  const context = vm.createContext({
    AbortController,
    AbortSignal,
    Buffer,
    Promise,
    clearTimeout: timers?.clearTimeout.bind(timers) ?? clearTimeout,
    console,
    process: fakeProcess,
    setTimeout: timers?.setTimeout.bind(timers) ?? setTimeout,
  });
  const instrumentedSource = `${mainSource}\nmodule.exports.__test = { PiBackend, createInitialConfig, restartBackend, windows, getWorkbench, disposeWorktreeArchive: () => worktreeArchiveIpc.dispose(), closeWorkbench: () => workbenchRuntime?.store.close() };`;
  const wrapper = vm.runInContext(
    `(function (exports, require, module, __filename, __dirname) { ${instrumentedSource}\n})`,
    context,
    { filename: mainPath },
  );
  const module = { exports: {} };
  wrapper(module.exports, mockRequire, module, mainPath, path.dirname(mainPath));

  return {
    ...module.exports.__test,
    app,
    agentDir,
    documents,
    handlers,
    root,
    spawned,
  };
}

function backendConfig(cwd) {
  return {
    cwd,
    profile: "codex",
    routeTier: "full",
    surface: "codex",
    thinkingLevel: "medium",
  };
}

function backendOwner(events) {
  return {
    isDestroyed: () => false,
    webContents: {
      send(channel, payload) {
        events.push({ channel, payload });
      },
    },
  };
}

function contextReport(run, overrides = {}) {
  return {
    v: 1,
    run,
    estimatedBefore: 24000,
    estimatedAfter: 12000,
    targetTokens: 16384,
    contextWindow: 32768,
    compactedResults: 3,
    omittedThinkingBlocks: 0,
    overBudget: false,
    ...overrides,
  };
}

function contextFrame(report) {
  return `BEICHEN_CONTEXT_REPORT ${JSON.stringify(report)}\n`;
}

function reportsFrom(events) {
  return events.filter((event) => event.channel === "context:report").map((event) => event.payload);
}

test("one PiBackend instance emits ready again after an unexpected exit", (t) => {
  const first = fakeChild();
  const second = fakeChild();
  const harness = loadMain({ children: [first, second] });
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  const events = [];
  const backend = new harness.PiBackend(backendOwner(events), backendConfig(harness.documents));

  backend.start();
  first.stdout.emit("data", '{"type":"first"}\n');
  first.exitCode = 1;
  first.emit("exit", 1, null);

  backend.start();
  second.stdout.emit("data", '{"type":"second"}\n');

  const states = events
    .filter((event) => event.channel === "backend:status")
    .map((event) => event.payload.state);
  assert.deepEqual(states, ["starting", "ready", "stopped", "starting", "ready"]);
  assert.equal(harness.spawned.length, 2);
});

test("a synchronous spawn failure reports error and does not commit restart config", async (t) => {
  const harness = loadMain();
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  const events = [];
  const config = backendConfig(harness.documents);
  const owner = backendOwner(events);
  const backend = new harness.PiBackend(owner, config);

  assert.throws(() => backend.start(), /test did not provide a child process/);
  assert.deepEqual(events
    .filter((event) => event.channel === "backend:status")
    .map((event) => event.payload.state), ["starting", "error"]);

  const record = { window: owner, config, backend: null, backendRestartPromise: null };
  await assert.rejects(harness.restartBackend(record, { routeTier: "light" }), /test did not provide a child process/);
  assert.equal(record.config, config);
  assert.equal(record.config.routeTier, "full");
  assert.equal(record.backend, null);
});

test("a restarted PiBackend discards partial stdout and stderr from the old process", (t) => {
  const first = fakeChild();
  const second = fakeChild();
  const harness = loadMain({ children: [first, second] });
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  const events = [];
  const backend = new harness.PiBackend(backendOwner(events), backendConfig(harness.documents));

  backend.start();
  first.stdout.emit("data", '{"type":"stale"');
  first.stderr.emit("data", "old stderr\n");
  assert.notEqual(backend.stdoutBuffer, "");
  assert.deepEqual([...backend.stderrTail], ["old stderr"]);
  first.exitCode = 9;
  first.emit("exit", 9, null);

  backend.start();
  assert.equal(backend.stdoutBuffer, "");
  assert.deepEqual([...backend.stderrTail], []);
  // A late chunk from the exited process must not contaminate the replacement.
  first.stdout.emit("data", '{"type":"late-stale"}\n');
  first.stderr.emit("data", "late old stderr\n");
  second.stdout.emit("data", '{"type":"fresh","value":42}\n');

  const piEvents = events.filter((event) => event.channel === "pi:event");
  assert.equal(piEvents.length, 1);
  assert.equal(piEvents[0].payload.type, "fresh");
  assert.equal(piEvents[0].payload.value, 42);
  assert.deepEqual([...backend.stderrTail], []);
});

test("stop remains pending after SIGKILL until the child reports a terminal event", async (t) => {
  const timers = manualTimers();
  const child = fakeChild();
  const harness = loadMain({ children: [child], timers });
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  const backend = new harness.PiBackend(backendOwner([]), backendConfig(harness.documents));
  backend.start();

  let settled = false;
  const stopping = backend.stop().then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(child.stdin.ended, true);
  assert.equal(settled, false);

  assert.equal(timers.runDelay(1500), 1);
  await Promise.resolve();
  assert.deepEqual(child.killSignals, ["SIGKILL"]);
  assert.equal(settled, false);

  child.signalCode = "SIGKILL";
  child.emit("exit", null, "SIGKILL");
  await Promise.resolve();
  assert.equal(settled, false, "exit alone does not end the stop: the child's pipes are still open");
  child.emit("close", null, "SIGKILL");
  await stopping;
  assert.equal(settled, true);
});

test("pi:raw reports asynchronous stdin write failures to the renderer", async (t) => {
  const writeError = new Error("EPIPE while writing");
  const child = fakeChild({
    write(_value, callback) {
      if (callback) queueMicrotask(() => callback(writeError));
      return false;
    },
  });
  const harness = loadMain({ children: [child] });
  t.after(() => {
    harness.closeWorkbench();
    fs.rmSync(harness.root, { recursive: true, force: true });
  });
  const backend = new harness.PiBackend(backendOwner([]), backendConfig(harness.documents));
  const senderId = 41;
  // The window answers a dialog Pi opened for it (main records each one it forwards).
  harness.windows.set(senderId, { backend, config: backendConfig(harness.documents), openDialogs: { backend, ids: new Set(["approval"]) } });
  const raw = harness.handlers.get("pi:raw");

  await assert.rejects(raw({ sender: { id: senderId } }, { type: "extension_ui_response", id: "forged" }), /no longer open/);
  await assert.rejects(raw({ sender: { id: senderId } }, { type: "extension_ui_response", id: "approval" }), /EPIPE while writing/);
});

test("with no remembered workspace the first window works in a scratch folder under userData, never Documents", (t) => {
  const harness = loadMain();
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));

  const config = harness.createInitialConfig();
  assert.equal(config.cwd, path.join(harness.root, "UserData", "scratch"));
  assert.notEqual(config.cwd, harness.documents);
  assert.ok(fs.statSync(config.cwd).isDirectory(), "the scratch folder is created");
  // A remembered workspace still wins.
  fs.writeFileSync(path.join(harness.root, "UserData", "beichen-settings.json"), JSON.stringify({ defaults: { cwd: harness.documents } }));
  assert.equal(harness.createInitialConfig().cwd, harness.documents);
});

test("context controls default to Auto for legacy settings and normalize invalid values", (t) => {
  const harness = loadMain();
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  const file = path.join(harness.root, "UserData", "beichen-settings.json");
  fs.writeFileSync(file, JSON.stringify({ defaults: { profile: "ghost", thinkingLevel: "high" } }));

  const migrated = harness.createInitialConfig();
  assert.equal(migrated.profile, "ghost");
  assert.equal(migrated.thinkingLevel, "high");
  assert.equal(migrated.contextPolicy, "auto");
  assert.equal(migrated.contextTargetTokens, 0);

  fs.writeFileSync(file, JSON.stringify({ defaults: { contextPolicy: "on", contextTargetTokens: 8192 } }));
  const overridden = harness.createInitialConfig({ contextPolicy: "off", contextTargetTokens: 0 });
  assert.equal(overridden.contextPolicy, "off");
  assert.equal(overridden.contextTargetTokens, 0);
  const invalid = harness.createInitialConfig({ contextPolicy: "invalid", contextTargetTokens: "8192" });
  assert.equal(invalid.contextPolicy, "auto");
  assert.equal(invalid.contextTargetTokens, 0);
});

test("full Codex advertises patching independently of structural context", (t) => {
  const cases = [
    { config: {}, policy: "auto", target: "0", enabled: true },
    { config: { contextPolicy: "on", contextTargetTokens: 4096 }, policy: "on", target: "4096", enabled: true },
    { config: { contextPolicy: "off", contextTargetTokens: 4096 }, policy: "off", target: "4096", enabled: false },
    { config: { surface: "chatgpt", contextPolicy: "on" }, policy: "off", target: "0", enabled: false },
    { config: { routeTier: "light", contextPolicy: "on" }, policy: "off", target: "0", enabled: false },
  ];
  const harness = loadMain({ children: cases.map(() => fakeChild()) });
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  for (const [index, scenario] of cases.entries()) {
    const events = [];
    const config = { ...backendConfig(harness.documents), profile: "ghost", ...scenario.config };
    const backend = new harness.PiBackend(backendOwner(events), config);
    backend.start();
    const { args: [, args, { env }], child } = harness.spawned[index];
    const tools = args.includes("--tools") ? args[args.indexOf("--tools") + 1].split(",") : [];
    assert.equal(env.BEICHEN_CONTEXT_POLICY, scenario.policy);
    assert.equal(env.BEICHEN_CONTEXT_TARGET_TOKENS, scenario.target);
    assert.equal(env.BEICHEN_CONTEXT_MODE, "ghost");
    assert.equal(args[args.indexOf("--thinking") + 1], "medium");
    assert.equal(tools.includes("beichen_recall_tool_result"), scenario.enabled);
    const fullAgent = config.surface === "codex" && config.routeTier === "full";
    assert.equal(tools.includes("apply_patch"), fullAgent);
    assert.equal(args.some((argument) => argument.endsWith("workbench-tools.ts")), fullAgent);
    assert.equal(env.BEICHEN_WORKBENCH_WORKSPACE_STATE, fullAgent ? path.join(harness.root, "UserData", "workbench", "workspace") : "");
    assert.equal(args.includes("--extension"), config.surface === "codex" && config.routeTier === "full");
    child.stdout.emit("data", '{"type":"agent_start"}\n');
    child.stderr.emit("data", contextFrame(contextReport(1)));
    assert.equal(reportsFrom(events).some(Boolean), scenario.enabled);
    assert.deepEqual([...backend.stderrTail], []);
  }
});

test("independent fork launch leaves native model and thinking selection to Pi", (t) => {
  const harness = loadMain();
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  const config = {
    ...backendConfig(harness.documents),
    provider: "app-default-provider",
    modelId: "app-default-model",
    sessionPath: path.join(harness.agentDir, "saved-fork.jsonl"),
    inheritSessionSelection: true,
  };
  const backend = new harness.PiBackend(backendOwner([]), config);
  const args = backend.buildArgs();
  assert.deepEqual([...args.slice(args.indexOf("--session"), args.indexOf("--session") + 2)], ["--session", config.sessionPath]);
  assert.ok(["--model", "--provider", "--thinking"].every((name) => !args.includes(name)));
});

test("desktop binds real file review IPC to the sender workspace and honors file revisions", async (t) => {
  const harness = loadMain();
  t.after(() => {
    harness.closeWorkbench();
    fs.rmSync(harness.root, { recursive: true, force: true });
  });
  const sender = { sender: { id: 81 } };
  const config = backendConfig(harness.documents);
  const file = path.join(harness.documents, "fixture.txt");
  fs.writeFileSync(file, "review before\n");
  const record = { config, backend: { command: async ({ type }) => type === "get_state" ? { sessionId: "review-fixture" } : { entries: [], leafId: null } } };
  harness.windows.set(sender.sender.id, record);
  const list = harness.handlers.get("workbench:review-files");
  const read = harness.handlers.get("workbench:review-read-file");
  const save = harness.handlers.get("workbench:review-save-file");
  const listing = await list(sender, { cwd: harness.root });
  assert.ok(listing.entries.some((entry) => entry.path === "fixture.txt"));
  const version = await read(sender, { path: "fixture.txt" });
  await save(sender, { path: "fixture.txt", revision: version.revision, text: "review after\n" });
  assert.equal(fs.readFileSync(file, "utf8"), "review after\n");
  const checkpoints = await harness.handlers.get("workbench:checkpoints")(sender);
  assert.equal(checkpoints[0].reason, "editor");
  assert.equal(checkpoints[0].entryId, null);
  await assert.rejects(save(sender, { path: "fixture.txt", revision: version.revision, text: "stale\n" }), /changed/i);
  record.config.surface = "chatgpt";
  await assert.rejects(read(sender, { path: "fixture.txt" }), /full Code/);
});

test("context preference changes preserve the effective model, session and other windows", async (t) => {
  const sessionPath = path.join(os.tmpdir(), "active-context-session.jsonl");
  const first = rpcChild({ sessionFile: sessionPath, model: { provider: "active-provider", id: "active-model" }, thinkingLevel: "max" });
  const harness = loadMain({ children: [first, rpcChild(), rpcChild(), rpcChild()] });
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  const file = path.join(harness.root, "UserData", "beichen-settings.json");
  fs.writeFileSync(file, JSON.stringify({ defaults: { provider: "saved-provider", modelId: "saved-model", thinkingLevel: "medium" } }));

  const firstWindow = { window: backendOwner([]), config: harness.createInitialConfig() };
  const secondWindow = { window: backendOwner([]), config: harness.createInitialConfig() };
  firstWindow.backend = new harness.PiBackend(firstWindow.window, firstWindow.config);
  firstWindow.backend.start();

  const enabled = await harness.restartBackend(firstWindow, { contextPolicy: "on" });
  assert.equal(enabled.contextPolicy, "on");
  assert.equal(enabled.provider, "active-provider");
  assert.equal(enabled.modelId, "active-model");
  assert.equal(enabled.thinkingLevel, "max");
  const restartedArgs = harness.spawned[1].args[1];
  assert.equal(restartedArgs[restartedArgs.indexOf("--session") + 1], sessionPath);

  const tuned = await harness.restartBackend(secondWindow, { contextTargetTokens: 4096 });
  assert.equal(tuned.contextPolicy, "auto");
  assert.equal(tuned.contextTargetTokens, 4096);
  assert.equal(firstWindow.config.contextTargetTokens, 0);

  const saved = harness.createInitialConfig();
  assert.equal(saved.contextPolicy, "on");
  assert.equal(saved.contextTargetTokens, 4096);
  assert.equal(saved.provider, "saved-provider");
  assert.equal(saved.modelId, "saved-model");
  assert.equal(saved.thinkingLevel, "medium");

  await harness.restartBackend(secondWindow, { profile: "ghost" });
  assert.equal(harness.createInitialConfig().contextPolicy, "on");
  await Promise.all([firstWindow.backend.stop(), secondWindow.backend.stop()]);
});

test("context preference changes leave a running or compacting backend alone", async (t) => {
  for (const activeProperty of ["isStreaming", "isCompacting"]) {
    const first = rpcChild({ [activeProperty]: true });
    const harness = loadMain({ children: [first] });
    t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
    const record = { window: backendOwner([]), config: harness.createInitialConfig() };
    record.backend = new harness.PiBackend(record.window, record.config);
    record.backend.start();
    await assert.rejects(harness.restartBackend(record, { contextPolicy: "off" }), /暂时无法更改上下文设置/);
    assert.equal(first.stdin.ended, false);
    assert.equal(record.config.contextPolicy, "auto");
    assert.equal(harness.spawned.length, 1);
    await record.backend.stop();
  }
});

test("context telemetry frames survive fragmented reads and keep payloads out of the error tail", (t) => {
  const child = fakeChild();
  const harness = loadMain({ children: [child] });
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  const events = [];
  const backend = new harness.PiBackend(backendOwner(events), backendConfig(harness.documents));
  backend.start();

  const first = contextReport(1);
  const frame = contextFrame(first);
  child.stderr.emit("data", `warning\r\n${frame.slice(0, 12)}`);
  child.stderr.emit("data", frame.slice(12, -1));
  assert.deepEqual(reportsFrom(events), [null]);
  child.stderr.emit("data", "\r\n");
  child.stdout.emit("data", '{"type":"agent_start"}\n');
  assert.deepEqual(reportsFrom(events), [null, first]);

  const latest = contextReport(1, { estimatedAfter: 17000, overBudget: true });
  child.stderr.emit("data", [
    contextFrame(contextReport(1, { untrustedText: "secret inside a rejected frame" })),
    contextFrame(contextReport(1, { estimatedAfter: -2 })),
    contextFrame(contextReport(1, { estimatedAfter: 17000, overBudget: false })),
    contextFrame(contextReport(1, { estimatedBefore: 5_000_000_000 })),
    "BEICHEN_CONTEXT_REPORT invalid\n",
    " BEICHEN_CONTEXT_REPORT ignored\n",
    `BEICHEN_CONTEXT_REPORT ${"x".repeat(4096)}`,
  ].join(""));
  child.stderr.emit("data", `\n${contextFrame(latest)}actual error text`);
  assert.deepEqual(reportsFrom(events), [null, first, latest]);
  assert.deepEqual([...backend.stderrTail], ["warning"]);
  child.exitCode = 1;
  child.emit("exit", 1, null);
  assert.equal(events.at(-1).payload.message, "actual error text");
  assert.equal(reportsFrom(events).at(-1), null);
});

test("reports stay within the current run, session, model and child window", async (t) => {
  let currentSessionFile;
  const first = rpcChild((command) => {
    if (command.type === "switch_session") currentSessionFile = command.sessionPath;
    return { cancelled: false, sessionId: currentSessionFile ? "next-session" : "original-session", sessionFile: currentSessionFile, model: { provider: "new-provider", id: "new-model" } };
  });
  const other = fakeChild();
  const replacement = fakeChild();
  const harness = loadMain({ children: [first, other, replacement] });
  t.after(() => {
    harness.closeWorkbench();
    fs.rmSync(harness.root, { recursive: true, force: true });
  });
  const events = [];
  const otherEvents = [];
  const config = backendConfig(harness.documents);
  const backend = new harness.PiBackend(backendOwner(events), config);
  const otherBackend = new harness.PiBackend(backendOwner(otherEvents), config);
  const sender = { sender: { id: 92 } };
  harness.windows.set(sender.sender.id, { backend, config });
  backend.start();
  otherBackend.start();

  first.stdout.emit("data", '{"type":"agent_start"}\n');
  first.stderr.emit("data", contextFrame(contextReport(1)));
  assert.deepEqual(reportsFrom(otherEvents), [null]);
  assert.deepEqual(reportsFrom(events).at(-1), contextReport(1));

  const sessionPath = path.join(harness.agentDir, "sessions", "new-session.jsonl");
  fs.mkdirSync(path.dirname(sessionPath));
  fs.writeFileSync(sessionPath, `${JSON.stringify({ type: "session", version: 3, id: "next-session", cwd: harness.documents })}\n`);
  const switching = harness.handlers.get("sessions:switch")(sender, sessionPath);
  first.stderr.emit("data", contextFrame(contextReport(1)));
  await switching;
  assert.equal(reportsFrom(events).at(-1), null);

  first.stderr.emit("data", contextFrame(contextReport(2)));
  first.stdout.emit("data", '{"type":"agent_start"}\n');
  first.stderr.emit("data", contextFrame(contextReport(1)));
  assert.deepEqual(reportsFrom(events).at(-1), contextReport(2));

  await harness.handlers.get("backend:set-model")(sender, "new-provider", "new-model");
  first.stderr.emit("data", contextFrame(contextReport(2)));
  assert.equal(reportsFrom(events).at(-1), null);

  const rawSwitch = backend.raw({ type: "new_session", id: "raw-session" });
  first.stdout.emit("data", '{"type":"agent_start"}\n');
  first.stderr.emit("data", contextFrame(contextReport(3)));
  await rawSwitch;
  assert.equal(reportsFrom(events).at(-1), null);

  first.stdout.emit("data", '{"type":"agent_start"}\n');
  const oldFrame = contextFrame(contextReport(4));
  first.stderr.emit("data", oldFrame.slice(0, -1));
  first.exitCode = 1;
  first.emit("exit", 1, null);
  backend.start();
  first.stderr.emit("data", `\n${oldFrame}`);
  replacement.stdout.emit("data", '{"type":"agent_start"}\n');
  replacement.stderr.emit("data", contextFrame(contextReport(1, { compactedResults: 1 })));
  assert.deepEqual(reportsFrom(events).at(-1), contextReport(1, { compactedResults: 1 }));
  assert.deepEqual(reportsFrom(otherEvents), [null]);
});

test("sessions:switch rejects non-string paths before invoking the backend", async (t) => {
  const harness = loadMain();
  t.after(() => {
    harness.closeWorkbench();
    fs.rmSync(harness.root, { recursive: true, force: true });
  });
  const calls = [];
  const senderId = 73;
  harness.windows.set(senderId, {
    backend: {
      command(payload) {
        calls.push(payload);
        return Promise.resolve({ cancelled: false });
      },
    },
    config: {},
  });
  const switchSession = harness.handlers.get("sessions:switch");

  await assert.rejects(switchSession({ sender: { id: senderId } }, { path: "not-a-string" }), /会话路径无效/);
  await assert.rejects(switchSession({ sender: { id: senderId } }, "   "), /会话路径无效/);
  assert.equal(calls.length, 0);
});

test("before-quit waits for backend shutdown before allowing the final quit", async (t) => {
  const harness = loadMain();
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  let releaseStop;
  let stopPromise;
  let stopCalls = 0;
  let quitCalls = 0;
  harness.app.quit = () => {
    quitCalls += 1;
  };
  harness.windows.set(91, {
    backend: {
      stop() {
        if (stopPromise) return stopPromise;
        stopCalls += 1;
        stopPromise = new Promise((resolve) => {
          releaseStop = resolve;
        });
        return stopPromise;
      },
    },
  });

  let prevented = 0;
  const quitEvent = { preventDefault: () => { prevented += 1; } };
  harness.app.emit("before-quit", quitEvent);
  await Promise.resolve();
  assert.equal(prevented, 1);
  assert.equal(stopCalls, 1);
  assert.equal(quitCalls, 0);

  releaseStop();
  // After the stops settle, the stores close and the event loop gets one turn before the final quit.
  for (let turn = 0; turn < 20 && quitCalls === 0; turn++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(quitCalls, 1);

  harness.app.emit("before-quit", quitEvent);
  assert.equal(prevented, 1, "the guarded final quit must not be prevented again");
});

test("concurrent backend restarts are serialized and stop every replaced child", async (t) => {
  const first = rpcChild({ sessionFile: "session.jsonl", thinkingLevel: "medium" });
  const second = rpcChild({ sessionFile: "session.jsonl", thinkingLevel: "medium" });
  const third = rpcChild({ sessionFile: "session.jsonl", thinkingLevel: "medium" });
  const harness = loadMain({ children: [first, second, third] });
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  const record = {
    window: backendOwner([]),
    config: backendConfig(harness.documents),
    backend: null,
    backendRestartPromise: null,
  };
  record.backend = new harness.PiBackend(record.window, record.config);
  record.backend.start();

  const firstRestart = harness.restartBackend(record, { surface: "chatgpt" });
  const secondRestart = harness.restartBackend(record, { surface: "codex" });
  await Promise.all([firstRestart, secondRestart]);

  assert.equal(harness.spawned.length, 3);
  assert.equal(first.stdin.ended, true);
  assert.equal(second.stdin.ended, true, "the intermediate child must not become orphaned");
  assert.equal(third.stdin.ended, false);
  assert.equal(record.config.surface, "codex");
  await record.backend.stop();
});

test("shutdown blocks an in-flight restart from spawning a replacement child", async (t) => {
  let pendingCommand;
  let first;
  first = fakeChild({
    write(value, callback) {
      callback?.(null);
      pendingCommand = JSON.parse(value);
      return true;
    },
  });
  first.stdin.end = () => {
    first.stdin.ended = true;
    queueMicrotask(() => {
      first.exitCode = 0;
      first.emit("exit", 0, null);
      first.emit("close", 0, null);
    });
  };
  const unexpectedReplacement = rpcChild();
  const harness = loadMain({ children: [first, unexpectedReplacement] });
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  let quitCalls = 0;
  harness.app.quit = () => {
    quitCalls += 1;
  };
  const record = {
    window: backendOwner([]),
    config: backendConfig(harness.documents),
    backend: null,
    backendRestartPromise: null,
  };
  record.backend = new harness.PiBackend(record.window, record.config);
  record.backend.start();
  harness.windows.set(101, record);

  const restarting = harness.restartBackend(record, { surface: "chatgpt" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pendingCommand.type, "get_state");
  harness.app.emit("before-quit", { preventDefault() {} });
  first.stdout.emit("data", `${JSON.stringify({
    type: "response",
    id: pendingCommand.id,
    command: pendingCommand.type,
    success: true,
    data: { thinkingLevel: "medium" },
  })}\n`);

  await assert.rejects(restarting, /应用正在退出/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.spawned.length, 1);
  assert.equal(first.stdin.ended, true);
  assert.equal(unexpectedReplacement.stdin.ended, false);
  for (let turn = 0; turn < 20 && quitCalls === 0; turn++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(quitCalls, 1);
});

test("closing a window blocks its delayed restart from spawning an orphan", async (t) => {
  let pendingCommand;
  let first;
  first = fakeChild({
    write(value, callback) {
      callback?.(null);
      pendingCommand = JSON.parse(value);
      return true;
    },
  });
  first.stdin.end = () => {
    first.stdin.ended = true;
    queueMicrotask(() => {
      first.exitCode = 0;
      first.emit("exit", 0, null);
      first.emit("close", 0, null);
    });
  };
  const unexpectedReplacement = rpcChild();
  const harness = loadMain({ children: [first, unexpectedReplacement] });
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  let destroyed = false;
  const owner = backendOwner([]);
  owner.isDestroyed = () => destroyed;
  const record = {
    window: owner,
    config: backendConfig(harness.documents),
    backend: null,
    backendRestartPromise: null,
    closed: false,
  };
  record.backend = new harness.PiBackend(record.window, record.config);
  record.backend.start();

  const restarting = harness.restartBackend(record, { surface: "chatgpt" });
  await new Promise((resolve) => setImmediate(resolve));
  record.closed = true;
  destroyed = true;
  first.stdout.emit("data", `${JSON.stringify({
    type: "response",
    id: pendingCommand.id,
    command: pendingCommand.type,
    success: true,
    data: { thinkingLevel: "medium" },
  })}\n`);

  await assert.rejects(restarting, /窗口已关闭/);
  assert.equal(harness.spawned.length, 1);
  assert.equal(first.stdin.ended, true);
  assert.equal(unexpectedReplacement.stdin.ended, false);
});

test("renderer commands cannot restart Pi after shutdown begins", async (t) => {
  const unexpectedChild = rpcChild();
  const harness = loadMain({ children: [unexpectedChild] });
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  const senderId = 111;
  harness.windows.set(senderId, {
    window: backendOwner([]),
    config: backendConfig(harness.documents),
    backend: null,
    backendRestartPromise: null,
  });
  harness.app.emit("before-quit", { preventDefault() {} });

  const command = harness.handlers.get("pi:command");
  // The handler refuses to start Pi; while the app closes the refusal is answered quietly (no logged handler error).
  assert.equal(await command({ sender: { id: senderId } }, { type: "get_state" }), undefined);
  assert.equal(harness.spawned.length, 0);
  assert.equal(unexpectedChild.stdin.ended, false);
});

test("one real managed Worktree can only be archived through full Code IPC and its verified snapshot", async (t) => {
  const sessionId = "fixture-verified-worktree-archive";
  let state;
  const child = rpcChild(() => state);
  const harness = loadMain({ children: [child] });
  t.after(async () => {
    await harness.disposeWorktreeArchive();
    harness.closeWorkbench();
    fs.rmSync(harness.root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  });
  const git = (...args) => execFileSync("git", ["-C", harness.documents, ...args], { windowsHide: true, stdio: "ignore" });
  git("init", "-b", "main");
  fs.writeFileSync(path.join(harness.documents, "source.txt"), "unchanged source\n");
  git("add", "--all");
  git("-c", "user.name=Archive fixture", "-c", "user.email=archive@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  const workbench = harness.getWorkbench();
  const checkout = await workbench.workspace.create({ cwd: harness.documents, title: "Disposable code", sessionId });
  workbench.workspace.release(checkout.workspaceId);
  const session = await workbench.catalog.writeManagedSession(checkout, { id: sessionId, title: "Disposable code" });
  fs.writeFileSync(path.join(checkout.cwd, "source.txt"), "tracked Worktree change\n");
  state = { sessionId, sessionFile: session.path };
  const senderId = 454;
  const record = { window: backendOwner([]), config: { ...backendConfig(checkout.cwd), surface: "chatgpt" } };
  harness.windows.set(senderId, record);
  const update = harness.handlers.get("workbench:update-session");
  const event = { sender: { id: senderId } };
  await assert.rejects(update(event, sessionId, { archived: true }), /完整 Agent/);
  record.config = { ...backendConfig(checkout.cwd), routeTier: "light" };
  await assert.rejects(update(event, sessionId, { archived: true }), /完整 Agent/);
  assert.equal(workbench.store.session(sessionId).archived, false);
  assert.deepEqual(await workbench.workspace.lifecycle.listWorktreeArchives({ workspaceId: checkout.workspaceId }), []);

  record.config = backendConfig(checkout.cwd);
  assert.equal((await update(event, sessionId, { archived: true })).archived, true);
  const [receipt] = await workbench.workspace.lifecycle.listWorktreeArchives({ workspaceId: checkout.workspaceId });
  assert.equal(receipt.sessionId, sessionId);
  assert.deepEqual(receipt.snapshot.unstagedPaths, ["source.txt"]);
  assert.equal(fs.readFileSync(path.join(harness.documents, "source.txt"), "utf8"), "unchanged source\n");
});

test("Stop aborts native governance preflight before a prompt can reach the Pi transport", async (t) => {
  const pending = Promise.withResolvers();
  const sent = [];
  const child = fakeChild({ write(value, callback) {
    callback(null);
    const command = JSON.parse(value);
    sent.push(command.type);
    if (command.type === "get_commands") pending.resolve(command);
    else if (command.type === "get_state") reply(command, { sessionId: "fixture-native-stop-lease" });
    else if (command.type === "clear_queue") reply(command, { steering: [], followUp: [] });
    else reply(command, null);
    return true;
  } });
  function reply(command, data) {
    queueMicrotask(() => child.stdout.emit("data", `${JSON.stringify({
      type: "response", id: command.id, command: command.type, success: true, data,
    })}\n`));
  }
  const harness = loadMain({ children: [child] });
  t.after(async () => {
    await harness.disposeWorktreeArchive();
    harness.closeWorkbench();
    fs.rmSync(harness.root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  });
  const senderId = 455;
  harness.windows.set(senderId, { window: backendOwner([]), config: backendConfig(harness.documents) });
  const event = { sender: { id: senderId } };
  const submitting = harness.handlers.get("pi:command")(event, { type: "prompt", message: "Unsent local fixture" });
  const policyRequest = await pending.promise;
  const stop = harness.handlers.get("workbench:stop")(event);
  reply(policyRequest, { commands: [
    { name: "beichen-native-permission-policy", source: "extension", sourceInfo: { path: path.resolve("resources/pi-extensions/workbench-permissions.ts") } },
    { name: "beichen-workbench-rules", source: "extension", sourceInfo: { path: path.resolve("resources/pi-extensions/workbench-rules.ts") } },
  ] });
  await assert.rejects(submitting, /消息发送已取消/);
  await stop;
  assert.ok(sent.includes("abort"));
  assert.ok(sent.includes("get_commands"));
  assert.ok(!sent.includes("prompt"));
});

test("an unknown surface or route starts Pi without tools, and a window cannot ask for one", async (t) => {
  const harness = loadMain({ children: [fakeChild()] });
  t.after(() => fs.rmSync(harness.root, { recursive: true, force: true }));
  const backend = new harness.PiBackend(backendOwner([]), { ...backendConfig(harness.documents), routeTier: "medium" });
  backend.start();
  const { args: [, args] } = harness.spawned[0];
  assert.ok(args.includes("--no-tools"), args.join(" "));
  assert.equal(args.includes("--tools"), false);
  assert.equal(args.some((value) => /workbench-(permissions|tools)\.ts$/.test(value)), false);
  assert.ok(args.includes("--no-approve"));
  const restart = harness.handlers.get("backend:restart");
  harness.windows.set(77, { backend: null, config: backendConfig(harness.documents) });
  for (const patch of [{ routeTier: "medium" }, { surface: "agent" }, { modelId: "--approve" }, { inheritSessionSelection: true }]) {
    await assert.rejects(restart({ sender: { id: 77 } }, patch), /Invalid launch setting/, JSON.stringify(patch));
  }
  assert.equal(harness.spawned.length, 1, "a refused restart starts nothing");
});
