"use strict";

const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathsEqual } = require("../runtime-utils.cjs");
const { getActivePrivacyGate, resolveModelTargetWithBaseUrl } = require("../local-compute/privacy-gate.cjs");

const FRAME = 3 * 1024 * 1024;
const BOOT_MS = 15_000;
const CONTROL_MS = 6000;
const COMMANDS = new Set(["get_state", "get_commands", "prompt", "abort"]);

function timeout(promise, ms, issue) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(issue)), ms);
  })]).finally(() => clearTimeout(timer));
}

function transport(child) {
  const waiting = new Map();
  const subscribers = new Set();
  const ready = Promise.withResolvers();
  const exited = Promise.withResolvers();
  let buffer = "";
  let stopped = false;
  let stopPromise;
  ready.promise.catch(() => {});
  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  child.stdin.on("error", () => {});

  function publish(event) {
    for (const subscriber of subscribers) {
      try { subscriber(event); } catch { /* A consumer cannot corrupt the role wire. */ }
    }
  }
  function close() {
    if (stopped) return;
    stopped = true;
    const error = new Error("browser_role_worker_exit");
    ready.reject(error);
    for (const pending of waiting.values()) pending.reject(error);
    waiting.clear();
    publish({ type: "worker_exit" });
    exited.resolve();
  }
  child.once("error", close);
  child.once("exit", close);
  child.once("close", close);
  child.on("message", (event) => {
    if (event?.type === "browser_role_ready") ready.resolve(event);
    if (event?.type === "browser_role_boot_error" && /^browser_role_[a-z_]{1,55}$/.test(event.issue)) ready.reject(new Error(event.issue));
  });
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      if (end > FRAME) { child.kill(); return; }
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === "response") {
        const pending = waiting.get(event.id);
        if (!pending) continue;
        waiting.delete(event.id);
        if (event.success && pending.type === event.command) pending.resolve(event.data);
        else pending.reject(new Error("browser_role_native_command_failed"));
      } else if (event.type === "agent_start" || event.type === "agent_settled") {
        publish({ type: event.type });
      } else if (event.type === "agent_end") {
        const last = Array.isArray(event.messages) ? event.messages.findLast((item) => item?.role === "assistant") : undefined;
        publish({ type: "agent_end", failed: ["aborted", "error"].includes(last?.stopReason) });
      }
    }
    if (buffer.length > FRAME) child.kill();
  });

  return {
    pid: child.pid,
    ready: () => timeout(ready.promise, BOOT_MS, "browser_role_boot_timeout"),
    seed(input) {
      return timeout(new Promise((resolve, reject) => {
        try { child.send(input, (error) => error ? reject(new Error("browser_role_seed_unavailable")) : resolve()); }
        catch { reject(new Error("browser_role_seed_unavailable")); }
      }), CONTROL_MS, "browser_role_seed_timeout");
    },
    disconnect() { if (child.connected) child.disconnect(); },
    command(input, ms = CONTROL_MS) {
      if (stopped || !COMMANDS.has(input?.type)) return Promise.reject(new Error("browser_role_worker_unavailable"));
      const id = randomUUID();
      const pending = Promise.withResolvers();
      waiting.set(id, { ...pending, type: input.type });
      const failed = () => pending.reject(new Error("browser_role_worker_unavailable"));
      try { child.stdin.write(JSON.stringify({ ...input, id }) + "\n", (error) => { if (error) failed(); }); }
      catch { failed(); }
      return timeout(pending.promise, ms, "browser_role_native_timeout").finally(() => waiting.delete(id));
    },
    subscribe(callback) { subscribers.add(callback); return () => subscribers.delete(callback); },
    stop() {
      return stopPromise ??= (async () => {
        if (stopped) return;
        if (child.connected) child.disconnect();
        child.stdin.end();
        try { await timeout(exited.promise, 1400, "browser_role_stop_timeout"); }
        catch {
          child.kill();
          await timeout(exited.promise, 1600, "browser_role_stop_timeout");
        }
      })();
    },
  };
}

function createBrowserRoleTransport({ resolveNodeRuntime, resolvePiCli, resolveRoleHost, resolveVerificationExtension,
  agentDirectory, childEnvironment = () => process.env }) {
  return async (context, signal) => {
    const executable = resolveNodeRuntime();
    const cli = resolvePiCli();
    const host = resolveRoleHost();
    const agent = agentDirectory(context.scope);
    const extension = resolveVerificationExtension();
    if (![executable, cli, host, agent, extension].every((value) => typeof value === "string" && path.isAbsolute(value))) {
      throw new Error("browser_role_runtime_unavailable");
    }
    const privacyGate = getActivePrivacyGate();
    if (privacyGate?.isAirGapped?.()) {
      const target = resolveModelTargetWithBaseUrl(
        {
          provider: context?.expected?.provider,
          modelId: context?.expected?.modelId,
          baseUrl: context?.expected?.baseUrl,
        },
        { piAgentDir: agent },
      );
      const check = privacyGate.assertModelAllowed(target);
      if (!check.allowed) {
        const err = new Error(check.reason || "Air-Gapped mode blocks non-loopback browser verifier models.");
        err.code = check.code || "airgap_cloud_model_blocked";
        throw err;
      }
    }
    const setup = { agentDirectory: agent, bundle: path.join(path.dirname(cli), "index.js"), extension };
    await Promise.all([executable, host, setup.bundle, setup.extension].map((file) => fs.access(file)));
    signal.throwIfAborted();
    const parent = childEnvironment(context.scope);
    const env = Object.fromEntries(Object.entries(parent).filter(([key]) =>
      !/^(?:NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|PI_CODING_AGENT_SESSION_DIR|BEICHEN_BROWSER_VERIFIER_.*)$/i.test(key)));
    const privacyMode = privacyGate?.getMode?.();
    const privacyModeFile = privacyGate?.getStatus?.()?.modeFilePath;
    Object.assign(
      env,
      context.environment,
      ...(privacyMode ? [{ BEICHEN_PRIVACY_MODE: privacyMode }] : []),
      ...(privacyModeFile ? [{ BEICHEN_PRIVACY_MODE_FILE: privacyModeFile }] : []),
      { PI_CODING_AGENT_DIR: setup.agentDirectory, FORCE_COLOR: "0" },
    );
    if (process.versions.electron && pathsEqual(executable, process.execPath)) env.ELECTRON_RUN_AS_NODE = "1";
    const child = spawn(executable, [host], { cwd: context.scope.root, windowsHide: true, env, stdio: ["pipe", "pipe", "pipe", "ipc"] });
    const channel = transport(child);
    const abort = () => { void channel.stop().catch(() => {}); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      await channel.seed({ type: "browser_role_seed", setup, expected: context.expected, sessionId: context.sessionId });
      const ready = await channel.ready();
      const state = await channel.command({ type: "get_state" });
      if (ready.sessionId !== context.sessionId || state.sessionId !== context.sessionId || state.sessionFile || state.isStreaming ||
        state.isCompacting || state.messageCount !== 0 || ready.seededMessages !== 0 || !Array.isArray(ready.tools) || ready.tools.length !== 1 ||
        ready.tools[0] !== "browser_verify" || !Number.isInteger(ready.systemPromptBytes) || ready.systemPromptBytes < 1 ||
        ready.systemPromptBytes > 2048 || state.model?.provider !== context.expected.provider || state.model?.id !== context.expected.modelId ||
        state.model?.api !== context.expected.api || state.model?.baseUrl !== context.expected.baseUrl ||
        state.thinkingLevel !== context.expected.thinkingLevel) throw new Error("browser_role_scope_invalid");
      signal.throwIfAborted();
      channel.disconnect();
      return { ...channel, readiness: ready };
    } catch (error) {
      await channel.stop().catch(() => {});
      throw error;
    } finally { signal.removeEventListener("abort", abort); }
  };
}

module.exports = { createBrowserRoleTransport, timeout };
