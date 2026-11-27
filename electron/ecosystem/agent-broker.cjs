"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const { realpathSync, lstatSync } = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { pathsEqual } = require("../runtime-utils.cjs");
const { realDirectory } = require("../workspace/workspace-paths.cjs");
const { TOOL_NAME } = require("./server-config.cjs");
const { ImportError } = require("./source-files.cjs");

const PIPE = "\\\\.\\pipe\\beichen-mcp-";
const ENV = Object.freeze({
  endpoint: "BEICHEN_MCP_BROKER_SOCKET",
  binding: "BEICHEN_MCP_BROKER_BINDING",
  token: "BEICHEN_MCP_BROKER_TOKEN",
});
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SESSION = /^[A-Za-z0-9_-]{1,128}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const SERVER = /^[a-f0-9]{64}$/;
const MAX_REQUEST = 384 * 1024;
const MAX_RESPONSE = 4 * 1024 * 1024 + 8192;
const MAX_CONNECTIONS = 48;
const MAX_BINDINGS = 96;
const VALID = new Set(["catalog", "definitions", "call"]);

function withoutMcpBrokerEnvironment(environment) {
  return Object.fromEntries(Object.entries(environment ?? {}).filter(([name]) => !/^BEICHEN_MCP_BROKER_/i.test(name)));
}

function tokenHash(value) {
  return crypto.createHash("sha256").update(value).digest();
}

function issue(code) { return new ImportError(code); }

function publicIssue(error, fallback = "mcp_broker_unavailable") {
  const candidate = error?.code ?? error?.message;
  return typeof candidate === "string" && /^[a-z][a-z_]{1,63}$/.test(candidate) ? candidate : fallback;
}

function parseRequest(buffer) {
  let value;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)); }
  catch { throw issue("mcp_broker_request_invalid"); }
  if (!value || typeof value !== "object" || Array.isArray(value) || value.v !== 1 || !ID.test(value.binding ?? "") ||
      !TOKEN.test(value.token ?? "") || !SESSION.test(value.sessionId ?? "") || typeof value.cwd !== "string" ||
      !path.isAbsolute(value.cwd) || value.cwd.length > 4096 || !VALID.has(value.operation) ||
      !Number.isSafeInteger(value.sequence) || value.sequence < 1) throw issue("mcp_broker_request_invalid");
  const keys = ["v", "binding", "token", "sessionId", "cwd", "operation", "sequence"];
  if (value.operation !== "catalog") {
    keys.push("serverId");
    if (typeof value.serverId !== "string" || !SERVER.test(value.serverId)) throw issue("mcp_broker_request_invalid");
  }
  if (value.operation === "call") {
    keys.push("name", "args");
    if (typeof value.name !== "string" || !TOOL_NAME.test(value.name) ||
        (value.args !== undefined && (!value.args || typeof value.args !== "object" || Array.isArray(value.args)))) {
      throw issue("mcp_broker_request_invalid");
    }
  }
  if (Object.keys(value).some((name) => !keys.includes(name))) throw issue("mcp_broker_request_invalid");
  return value;
}

function interruptible(value, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    Promise.resolve(value).then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

class AgentMcpBroker {
  constructor({ gateway, onError = () => {} }) {
    this.gateway = gateway;
    this.onError = onError;
    this.bindings = new Map();
    this.sockets = new Set();
  }

  start() {
    if (this.closed) throw issue("mcp_broker_closed");
    return this.listening ??= this.listen().catch((error) => {
      this.listening = undefined;
      throw error;
    });
  }

  async listen() {
    const id = crypto.randomUUID();
    const local = process.platform === "win32" ? undefined : await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-mcp-"));
    const endpoint = local ? path.join(local, "agent.sock") : PIPE + id;
    this.local = local;
    if (this.closed) throw issue("mcp_broker_closed");
    const server = net.createServer((socket) => this.receive(socket));
    this.server = server;
    server.maxConnections = MAX_CONNECTIONS;
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    server.on("error", () => this.onError("mcp_broker_listener_failed"));
    if (local) await fs.chmod(endpoint, 0o600);
    this.endpoint = endpoint;
    server.unref();
    return endpoint;
  }

  async issue({ cwd, verify }) {
    if (typeof verify !== "function" || this.bindings.size >= MAX_BINDINGS || this.closed) throw issue("mcp_broker_binding_unavailable");
    const root = await realDirectory(cwd);
    if (!pathsEqual(cwd, root)) throw issue("mcp_broker_scope_mismatch");
    await this.start();
    return this.bind(root, verify);
  }

  issueReady({ cwd, verify, liveScope = false }) {
    if (!path.isAbsolute(cwd || "") || typeof verify !== "function" || !this.endpoint || this.closed) throw issue("mcp_broker_binding_unavailable");
    const root = realpathSync(cwd);
    if (!pathsEqual(cwd, root) || !lstatSync(root).isDirectory()) throw issue("mcp_broker_scope_mismatch");
    return this.bind(root, verify, liveScope === true);
  }

  bind(root, verify, liveScope = false) {
    if (this.closed || !this.endpoint || !this.server?.listening || this.bindings.size >= MAX_BINDINGS) throw issue("mcp_broker_binding_unavailable");
    const id = crypto.randomUUID();
    const token = crypto.randomBytes(32).toString("base64url");
    const lease = { verify, root, liveScope, generation: 0, hash: tokenHash(token), controller: new AbortController(), sequence: 0 };
    this.bindings.set(id, lease);
    return {
      environment: Object.freeze({ [ENV.endpoint]: this.endpoint, [ENV.binding]: id, [ENV.token]: token }),
      cancelCurrent: () => lease.activeController?.abort(issue("mcp_broker_request_cancelled")),
      invalidateScope: () => {
        lease.generation++;
        lease.activeController?.abort(issue("mcp_broker_scope_mismatch"));
      },
      revoke: () => {
        if (this.bindings.get(id) !== lease) return;
        this.bindings.delete(id);
        lease.controller.abort(issue("mcp_broker_binding_revoked"));
      },
    };
  }

  authenticate(request) {
    const lease = this.bindings.get(request.binding);
    if (!crypto.timingSafeEqual(lease?.hash ?? Buffer.alloc(32), tokenHash(request.token)) || !lease) {
      throw issue("mcp_broker_unauthorized");
    }
    if (!lease.liveScope && !pathsEqual(request.cwd, lease.root)) throw issue("mcp_broker_scope_mismatch");
    if (request.sequence <= lease.sequence) throw issue("mcp_broker_replayed_request");
    if (lease.active) throw issue("mcp_broker_busy");
    lease.sequence = request.sequence;
    lease.active = true;
    return lease;
  }

  async authorized(lease, request, signal, generation) {
    signal.throwIfAborted();
    if (lease.generation !== generation) throw issue("mcp_broker_scope_mismatch");
    const scope = await interruptible(lease.verify({ cwd: request.cwd, sessionId: request.sessionId, operation: request.operation, signal }), signal);
    if (!scope || scope.sessionId !== request.sessionId || !pathsEqual(scope.cwd, request.cwd) ||
      (request.operation === "catalog" ? scope.allowCatalog !== true : scope.allowCalls !== true)) {
      throw issue("mcp_broker_scope_mismatch");
    }
    const root = await realDirectory(scope.cwd);
    if (lease.generation !== generation || !pathsEqual(root, scope.cwd)) throw issue("mcp_broker_scope_mismatch");
    signal.throwIfAborted();
    return { projectRoot: root };
  }

  async command(request, signal) {
    const lease = this.authenticate(request);
    const generation = lease.generation;
    const active = new AbortController();
    lease.activeController = active;
    const bounded = AbortSignal.any([signal, lease.controller.signal, active.signal, AbortSignal.timeout(120_000)]);
    try {
      const scope = await this.authorized(lease, request, bounded, generation);
      if (request.operation === "catalog") {
        return { servers: this.gateway.catalog(scope).filter(({ item }) => item.enabled).slice(0, 80).map(({ item, approvedTools, connection }) => ({
          id: item.id, label: item.title, transport: item.transport, connection, approvedTools: approvedTools.slice(0, 256),
        })) };
      }
      const result = request.operation === "definitions"
        ? await this.gateway.approvedDefinitions(request.serverId, scope, { signal: bounded })
        : await this.gateway.callTool({ serverId: request.serverId, name: request.name, args: request.args }, scope, {
          signal: bounded, beforeInvoke: () => this.authorized(lease, request, bounded, generation),
        });
      // Never deliver results into a session which replaced the authorized one.
      await this.authorized(lease, request, bounded, generation);
      return result;
    } finally {
      lease.activeController = null;
      lease.active = false;
    }
  }

  receive(socket) {
    if (this.closed || this.sockets.size >= MAX_CONNECTIONS) { socket.destroy(); return; }
    this.sockets.add(socket);
    const controller = new AbortController();
    const parts = [];
    let bytes = 0;
    let done = false;
    const timeout = setTimeout(() => send({ ok: false, issue: "mcp_broker_request_timeout" }), 4500);
    timeout.unref();
    socket.once("close", () => {
      clearTimeout(timeout);
      this.sockets.delete(socket);
      controller.abort(issue("mcp_broker_client_closed"));
    });
    socket.on("error", () => { socket.destroy(); });

    function send(response) {
      if (socket.destroyed || done) return;
      done = true;
      clearTimeout(timeout);
      socket.removeListener("data", read);
      let output;
      try { output = JSON.stringify({ v: 1, ...response }); } catch { output = ""; }
      if (!output || Buffer.byteLength(output) > MAX_RESPONSE) {
        output = JSON.stringify({ v: 1, ok: false, issue: "mcp_broker_response_limit" });
      }
      socket.setTimeout(3000, () => socket.destroy());
      socket.end(output + "\n");
    }

    const read = (chunk) => {
      if (done) return;
      const end = chunk.indexOf(10);
      bytes += end === -1 ? chunk.length : end;
      if (bytes > MAX_REQUEST) { send({ ok: false, issue: "mcp_broker_request_limit" }); return; }
      if (end === -1) { parts.push(chunk); return; }
      if (end !== chunk.length - 1) { send({ ok: false, issue: "mcp_broker_request_invalid" }); return; }
      clearTimeout(timeout);
      socket.removeListener("data", read);
      parts.push(chunk.subarray(0, end));
      let request;
      try { request = parseRequest(Buffer.concat(parts)); }
      catch (error) { send({ ok: false, issue: publicIssue(error) }); return; }
      void this.command(request, controller.signal).then(
        (result) => send({ ok: true, result }),
        (error) => send({ ok: false, issue: publicIssue(error) }),
      );
    };
    socket.on("data", read);
  }

  close() {
    this.closed = true;
    return this.closing ??= (async () => {
      for (const { controller } of this.bindings.values()) controller.abort(issue("mcp_broker_closed"));
      this.bindings.clear();
      for (const socket of this.sockets) socket.destroy();
      await this.listening?.catch(() => {});
      if (this.server?.listening) await new Promise((resolve) => this.server.close(resolve));
      if (this.local) {
        await fs.unlink(path.join(this.local, "agent.sock")).catch(() => {});
        await fs.rmdir(this.local).catch(() => {});
      }
    })();
  }
}

module.exports = { AgentMcpBroker, withoutMcpBrokerEnvironment, MCP_BROKER_ENV: ENV };
