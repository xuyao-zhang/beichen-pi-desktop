"use strict";

const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { matchesSelection, modelSelection, MAX_SEED_BYTES } = require("./snapshot.cjs");

const MAX_RESPONSE = MAX_SEED_BYTES + 4 * 1024 * 1024;
const COMMANDS = new Set(["get_state", "get_commands", "get_messages", "get_entries", "prompt", "abort"]);
const BOOT = 18_000;

function waitBounded(promise, timeout) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("side_chat_request_timeout")), timeout);
  })]).finally(() => clearTimeout(timer));
}

function wrapWorker(child) {
  const pending = new Map();
  const listeners = new Set();
  const exited = Promise.withResolvers();
  const ready = Promise.withResolvers();
  let terminal = false;
  let closePromise;
  let buffer = "";
  ready.promise.catch(() => {});
  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  child.stdin.on("error", () => {});

  function publish(event) {
    for (const listener of listeners) {
      try { listener(event); } catch { /* A display listener cannot corrupt the native stream. */ }
    }
  }

  function finish(error) {
    if (terminal) return;
    terminal = true;
    ready.reject(error);
    for (const receiver of pending.values()) receiver.reject(error);
    pending.clear();
    publish({ type: "worker_exit" });
    exited.resolve();
  }
  child.once("error", () => finish(new Error("side_chat_worker_unavailable")));
  child.once("exit", () => finish(new Error("side_chat_worker_exited")));
  child.once("close", () => finish(new Error("side_chat_worker_exited")));
  child.on("message", (event) => {
    if (event?.type === "side_chat_ready" && typeof event.id === "string") ready.resolve(event.id);
    if (event?.type === "side_chat_boot_error" && /^side_chat_[a-z_]+$/.test(event.issue)) ready.reject(new Error(event.issue));
  });
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (line.length > MAX_RESPONSE) { child.kill(); return; }
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === "response") {
        const receiver = pending.get(event.id);
        if (!receiver) continue;
        pending.delete(event.id);
        if (event.success && receiver.type === event.command) receiver.resolve(event.data);
        else receiver.reject(new Error("side_chat_native_command_failed"));
      } else {
        publish(event);
      }
    }
    if (buffer.length > MAX_RESPONSE) child.kill();
  });

  function command(input, timeout = 10_000) {
    if (!COMMANDS.has(input?.type) || terminal) return Promise.reject(new Error("side_chat_worker_unavailable"));
    const id = crypto.randomUUID();
    const reply = Promise.withResolvers();
    pending.set(id, { ...reply, type: input.type });
    try {
      child.stdin.write(JSON.stringify({ ...input, id }) + "\n", (error) => {
        if (error && pending.delete(id)) reply.reject(new Error("side_chat_worker_unavailable"));
      });
    } catch {
      pending.delete(id);
      return Promise.reject(new Error("side_chat_worker_unavailable"));
    }
    return waitBounded(reply.promise, timeout).finally(() => pending.delete(id));
  }

  return {
    pid: child.pid,
    ready: () => waitBounded(ready.promise, BOOT),
    command,
    sendSeed(seed) {
      return new Promise((resolve, reject) => {
        try {
          child.send(seed, (error) => error ? reject(new Error("side_chat_seed_unavailable")) : resolve());
        } catch { reject(new Error("side_chat_seed_unavailable")); }
      });
    },
    disconnectSeed() { if (child.connected) child.disconnect(); },
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    close() {
      return closePromise ??= (async () => {
        if (terminal) return;
        if (child.connected) child.disconnect();
        child.stdin.end();
        try {
          await waitBounded(exited.promise, 2200);
        } catch {
          child.kill();
          await waitBounded(exited.promise, 1600);
        }
      })();
    },
  };
}

function allowedSettings(value) {
  // Execution options follow the parent without making a persistent settings
  // manager or reading its session directory.
  const keys = ["compaction", "retry", "transport", "images", "thinkingBudgets", "httpIdleTimeoutMs", "websocketConnectTimeoutMs"];
  return Object.fromEntries(keys.filter((key) => value?.[key] !== undefined).map((key) => [key, value[key]]));
}

function createSideChatTransport({ resolveNodeRuntime, resolvePiCli, resolveHost, resolveScopeExtension, resolveContextExtension,
  agentDirectory, childEnvironment = () => process.env, settingsForRecord }) {
  return async (snapshot, record, { signal } = {}) => {
    signal?.throwIfAborted();
    const runtime = resolveNodeRuntime();
    const piCli = resolvePiCli();
    if (!path.isAbsolute(piCli)) throw new Error("side_chat_worker_unavailable");
    const setup = {
      agentDir: agentDirectory(record), bundle: path.join(path.dirname(piCli), "index.js"),
      contextExtension: resolveContextExtension(), scopeExtension: resolveScopeExtension(),
    };
    const host = resolveHost();
    if (![runtime, host, ...Object.values(setup)].every(path.isAbsolute)) throw new Error("side_chat_worker_unavailable");
    await Promise.all([runtime, host, setup.bundle, setup.contextExtension, setup.scopeExtension].map((pathname) => fs.access(pathname)));
    const settings = allowedSettings(await settingsForRecord?.(record));
    signal?.throwIfAborted();
    const env = { ...childEnvironment(record), PI_CODING_AGENT_DIR: setup.agentDir, BEICHEN_SIDE_CHAT: "1", FORCE_COLOR: "0" };
    if (process.versions.electron && runtime.toLowerCase() === process.execPath.toLowerCase()) env.ELECTRON_RUN_AS_NODE = "1";
    const child = spawn(runtime, [host], { cwd: snapshot.cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"] });
    const transport = wrapWorker(child);
    const abort = () => { void transport.close().catch(() => {}); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      await waitBounded(transport.sendSeed({
        type: "side_chat_seed", setup, settings, entries: snapshot.entries,
        selection: snapshot.selection, parentSessionId: snapshot.parentSessionId,
      }), BOOT);
      const id = await transport.ready();
      const state = await transport.command({ type: "get_state" });
      const commands = await transport.command({ type: "get_commands" });
      if (state.sessionId !== id || id === snapshot.parentSessionId || state.sessionFile || state.isStreaming || state.isCompacting ||
        !matchesSelection(snapshot.selection, modelSelection(state)) ||
        !commands.commands?.some(({ name }) => name === "beichen-side-chat-scope")) {
        throw new Error("side_chat_boot_scope_invalid");
      }
      signal?.throwIfAborted();
      transport.disconnectSeed();
      return { ...transport, id, seededMessages: state.messageCount };
    } catch (error) {
      await transport.close().catch(() => {});
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  };
}

module.exports = { createSideChatTransport };
