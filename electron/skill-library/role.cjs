"use strict";

const { fork } = require("node:child_process");
const fs = require("node:fs/promises");
const { realpathSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { directStat } = require("../ecosystem/source-files.cjs");
const { validSelection } = require("../orchestration/mission-transport.cjs");
const { issue } = require("./format.cjs");

const TOOL = "beichen_skill_read_resource";
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_QUESTION_BYTES = 12 * 1024;
const MAX_RESULT_BYTES = 128 * 1024;
const MAX_RESOURCES = 24;
const BOOT_MS = 18_000;
const ROLE_MS = 180_000;

async function bounded(promise, duration, error) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(issue(error)), duration); })]);
  } finally { clearTimeout(timer); }
}

function deliver(child, message) {
  return new Promise((resolve, reject) => {
    if (!child.connected) return reject(issue("role_worker_unavailable"));
    try { child.send(message, (error) => error ? reject(issue("role_worker_unavailable")) : resolve()); }
    catch { reject(issue("role_worker_unavailable")); }
  });
}

function validQuestion(question) {
  return typeof question === "string" && Boolean(question.trim()) && question.isWellFormed() && !question.includes("\0") &&
    Buffer.byteLength(question) <= MAX_QUESTION_BYTES;
}

// The Electron binary runs the role as Node only when it is the host's own
// executable, compared by canonical location (a junctioned install included).
function hostExecutable(runtime) {
  if (!process.versions.electron) return false;
  const physical = (location) => {
    let value = location;
    try { value = realpathSync.native(location); } catch { /* compare the given location */ }
    return process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
  };
  return physical(runtime) === physical(process.execPath);
}

function workerEnvironment(input) {
  return Object.fromEntries(Object.entries(input).filter(([key]) => !/^(?:BEICHEN_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$|NODE_PATH$|PI_CODING_AGENT_DIR$)/i.test(key)));
}

function createSkillRoleTransport({ resolveNodeRuntime, resolvePiBundle, resolveRoleHost, agentDirectory, childEnvironment = () => process.env }) {
  return async function open({ role, selection, parentSessionId, record, assertCurrent, signal }) {
    if (!validSelection(selection) || typeof selection.api !== "string" || typeof selection.baseUrl !== "string" ||
        selection.baseUrl.length > 4096 || !ID.test(parentSessionId ?? "") || typeof role?.readResource !== "function" ||
        typeof assertCurrent !== "function") throw issue("role_scope_invalid");
    const runtime = resolveNodeRuntime();
    const bundle = resolvePiBundle();
    const entry = resolveRoleHost();
    const agentDir = agentDirectory(record);
    if (![runtime, bundle, entry, agentDir].every((location) => typeof location === "string" && path.isAbsolute(location))) throw issue("role_worker_unavailable");
    signal?.throwIfAborted();
    await Promise.all([directStat(runtime, "file"), directStat(bundle, "file"), directStat(entry, "file"), directStat(agentDir, "directory")]);
    await assertCurrent();
    const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-skill-role-"));
    let child;
    let cleaned;
    function cleanup() {
      return cleaned ??= (async () => {
        if (await directStat(root, "directory", true)) await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
      })();
    }
    try {
      const env = workerEnvironment(childEnvironment(record));
      env.PI_CODING_AGENT_DIR = agentDir;
      if (hostExecutable(runtime)) env.ELECTRON_RUN_AS_NODE = "1";
      await assertCurrent();
      signal?.throwIfAborted();
      child = fork(entry, [], { execPath: runtime, execArgv: [], cwd: root, env, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    } catch (error) {
      await cleanup();
      throw error;
    }
    const ready = Promise.withResolvers();
    const answer = Promise.withResolvers();
    const exited = Promise.withResolvers();
    ready.promise.catch(() => {});
    answer.promise.catch(() => {});
    let closing;
    let stopped = false;
    let submitted = false;
    let reads = 0;

    function stop() {
      return closing ??= (async () => {
        stopped = true;
        const error = issue("role_cancelled");
        ready.reject(error);
        answer.reject(error);
        if (child.connected) child.disconnect();
        try { await bounded(exited.promise, 2000, "role_stop_timeout"); }
        catch {
          child.kill();
          await bounded(exited.promise, 1500, "role_stop_timeout");
        }
        await cleanup();
      })();
    }

    const onAbort = () => { void stop().catch(() => {}); };
    signal?.addEventListener("abort", onAbort, { once: true });
    function failed(error) {
      ready.reject(error);
      answer.reject(error);
    }
    child.once("error", () => failed(issue("role_worker_unavailable")));
    let finished = false;
    function onExit() {
      if (finished) return;
      finished = true;
      stopped = true;
      signal?.removeEventListener("abort", onAbort);
      failed(issue("role_worker_closed"));
      exited.resolve();
      void cleanup().catch(() => {});
    }
    child.once("exit", onExit);
    child.once("close", onExit);

    async function current() {
      if (stopped || signal?.aborted) throw issue("role_cancelled");
      await assertCurrent();
      await role.assertAuthorized?.();
      if (stopped || signal?.aborted) throw issue("role_cancelled");
    }

    async function provideResource({ id, path: relative }) {
      if (!ID.test(id ?? "") || typeof relative !== "string" || !submitted || ++reads > MAX_RESOURCES) {
        throw issue("resource_unavailable");
      }
      await current();
      const text = await role.readResource(relative);
      await current();
      await deliver(child, { type: "skill_role_resource_result", id, ok: true, text });
    }

    child.on("message", (message) => {
      if (message?.type === "skill_role_ready") {
        if (!ID.test(message.id ?? "") || message.id === parentSessionId || message.messageCount !== 0 ||
            !Array.isArray(message.tools) || message.tools.length !== 1 || message.tools[0] !== TOOL) return failed(issue("role_scope_invalid"));
        ready.resolve({ id: message.id, tools: [TOOL], messageCount: 0 });
      } else if (message?.type === "skill_role_resource" && ID.test(message.id ?? "")) {
        void provideResource(message).catch(() => deliver(child, { type: "skill_role_resource_result", id: message.id, ok: false }).catch(() => {}));
      } else if (message?.type === "skill_role_finished" && submitted) {
        if (typeof message.text === "string" && Buffer.byteLength(message.text) <= MAX_RESULT_BYTES) answer.resolve(message.text);
        else failed(issue("role_result_unavailable"));
      } else if (message?.type === "skill_role_failed") {
        failed(issue("role_unavailable"));
      }
    });
    if (signal?.aborted) onAbort();

    try {
      await current();
      await bounded(deliver(child, { type: "skill_role_seed", parentSessionId, agentDir, bundle, selection,
        name: role.skill.name, body: role.body, resources: role.resources }), BOOT_MS, "role_boot_timeout");
      const proof = await bounded(ready.promise, BOOT_MS, "role_boot_timeout");
      await current();
      return Object.freeze({ ...proof, pid: child.pid, stop,
        async run(question) {
          if (!validQuestion(question) || submitted) throw issue("role_question_invalid");
          try { await current(); } catch (error) { await stop(); throw error; }
          if (submitted) throw issue("role_question_invalid");
          submitted = true;
          try {
            await bounded(deliver(child, { type: "skill_role_run", question }), 5000, "role_worker_unavailable");
            const result = await bounded(answer.promise, ROLE_MS, "role_timeout");
            await current();
            return result;
          } finally { await stop(); }
        } });
    } catch (error) {
      await stop();
      throw error;
    }
  };
}

module.exports = { createSkillRoleTransport };
