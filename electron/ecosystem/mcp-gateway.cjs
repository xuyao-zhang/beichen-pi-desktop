"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { createConnection, diagnosticCode, withAbort } = require("./mcp-connection.cjs");
const { isRecord, TOOL_NAME } = require("./server-config.cjs");
const { ImportError, samePath } = require("./source-files.cjs");
const { getActivePrivacyGate } = require("../local-compute/privacy-gate.cjs");

const MAX_ACTIVE_CONNECTIONS = 8;
const MAX_RETAINED_STATUS = 128;
const MAX_TOOL_PAGES = 8;
const MAX_TOOL_COUNT = 256;
const MAX_DEFINITIONS_BYTES = 1024 * 1024;
const MAX_APPROVED_SCHEMA_BYTES = 24_000;
const MAX_APPROVED_RESPONSE_BYTES = 96_000;
const MAX_APPROVED_SCHEMA_COUNT = 40;
const MAX_INPUT_BYTES = 256 * 1024;
const MAX_RESULT_BYTES = 4 * 1024 * 1024;
const IDLE_DISCONNECT_MS = 120_000;

function toolAllowed(config, name) {
  return !config.toolPolicy.deny.includes(name) && (config.toolPolicy.allow === null || config.toolPolicy.allow.includes(name));
}

function canonicalJson(value, depth = 0) {
  if (depth > 32) throw new ImportError("tool_definition_too_complex");
  if (Array.isArray(value)) return value.map((item) => canonicalJson(item, depth + 1));
  if (isRecord(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson(value[key], depth + 1)]));
  }
  return value;
}

function normalizeTool(tool) {
  if (typeof tool.name !== "string" || !TOOL_NAME.test(tool.name)) throw new ImportError("invalid_tool_definition");
  const { name, title, description, inputSchema, outputSchema, annotations } = tool;
  const serialized = JSON.stringify(canonicalJson({ name, title, description, inputSchema, outputSchema, annotations }));
  const schema = JSON.stringify(canonicalJson(inputSchema));
  const schemaBytes = Buffer.byteLength(schema);
  return {
    name, bytes: Buffer.byteLength(serialized), schemaBytes,
    ...(schemaBytes <= MAX_APPROVED_SCHEMA_BYTES ? { schema: JSON.parse(schema) } : {}),
    fingerprint: crypto.createHash("sha256").update(serialized).digest("hex"),
  };
}

async function readTools(connection, config, signal) {
  if (!connection.hasTools()) return { tools: new Map(), definitionBytes: 0 };
  const seenNames = new Set();
  const tools = new Map();
  const cursors = new Set();
  let definitionBytes = 0;
  let cursor;
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    signal.throwIfAborted();
    const result = await withAbort(connection.list(cursor, signal), signal);
    for (const definition of result.tools) {
      const tool = normalizeTool(definition);
      if (seenNames.has(tool.name)) throw new ImportError("invalid_tool_definition");
      seenNames.add(tool.name);
      definitionBytes += tool.bytes;
      if (seenNames.size > MAX_TOOL_COUNT || definitionBytes > MAX_DEFINITIONS_BYTES) {
        throw new ImportError("too_many_tool_definitions");
      }
      if (toolAllowed(config, tool.name)) tools.set(tool.name, tool);
    }
    cursor = result.nextCursor;
    if (cursor === undefined) return { tools, definitionBytes };
    if (cursor.length > 4096 || cursors.has(cursor)) throw new ImportError("invalid_tool_cursor");
    cursors.add(cursor);
  }
  throw new ImportError("too_many_tool_definitions");
}

function visibleIn(item, scope) {
  return !item.projectRoot || Boolean(scope.projectRoot && samePath(item.projectRoot, scope.projectRoot));
}

function normalizedScope(scope = {}) {
  if (scope.projectRoot !== undefined && (typeof scope.projectRoot !== "string" || !path.isAbsolute(scope.projectRoot))) {
    throw new ImportError("invalid_project_scope");
  }
  return { projectRoot: scope.projectRoot };
}

function elapsed(started) {
  return Math.max(0, Math.round(performance.now() - started));
}

function preparedArguments(args) {
  if (args === undefined) return {};
  if (!isRecord(args)) throw new ImportError("invalid_tool_arguments");
  try {
    const json = JSON.stringify(args);
    if (Buffer.byteLength(json) > MAX_INPUT_BYTES) throw new ImportError("tool_arguments_too_large");
    const parsed = JSON.parse(json);
    if (!isRecord(parsed)) throw new ImportError("invalid_tool_arguments");
    return parsed;
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError("invalid_tool_arguments");
  }
}

class McpGateway {
  constructor({ store, credentials, idleMs = IDLE_DISCONNECT_MS, fetch = globalThis.fetch, privacyGate }) {
    this.store = store;
    this.credentials = credentials;
    this.fetch = fetch;
    this.idleMs = idleMs;
    this.privacyGate = privacyGate;
    this.entries = new Map();
    this.disposed = false;
  }

  assertMcpAllowedInPrivacyMode(serverLike) {
    const gate = this.privacyGate || getActivePrivacyGate();
    if (gate && typeof gate.assertMcpServerAllowed === "function") {
      const verdict = gate.assertMcpServerAllowed(serverLike);
      if (!verdict.allowed) {
        throw new ImportError(verdict.code || "airgap_remote_mcp_blocked");
      }
    }
  }

  inspect(id, scope) {
    if (this.disposed) throw new ImportError("gateway_closed");
    const item = this.store.item(id);
    if (item?.kind !== "mcp" || !visibleIn(item, scope)) throw new ImportError("unknown_item");
    return item;
  }

  key(id, scope) {
    const root = scope.projectRoot && path.normalize(scope.projectRoot);
    return JSON.stringify([id, process.platform === "win32" ? root?.toLowerCase() : root]);
  }

  catalog(scope) {
    scope = normalizedScope(scope);
    return this.store.list().filter((item) => item.kind === "mcp" && visibleIn(item, scope))
      .map((item) => this.publicStatus(item, scope));
  }

  async invalidateChanged(items) {
    const revisions = new Map(items.filter((item) => item.kind === "mcp").map((item) => [item.id, item.revision]));
    await Promise.all([...this.entries.values()].filter((entry) =>
      revisions.has(entry.id) && revisions.get(entry.id) !== entry.revision).map((entry) => this.closeEntry(entry)));
  }

  status(id, scope) {
    scope = normalizedScope(scope);
    return this.publicStatus(this.inspect(id, scope), scope);
  }

  publicStatus(item, scope) {
    const previous = this.entries.get(this.key(item.id, scope));
    const entry = item.enabled && previous?.revision === item.revision ? previous : undefined;
    const permission = this.store.toolGrants(item.id);
    const connected = entry?.state === "connected";
    return {
      item,
      connection: entry?.state ?? "disconnected",
      protocolVersion: entry?.protocolVersion,
      issue: entry?.issue,
      approvedTools: [...permission].filter(([, fingerprint]) => Boolean(fingerprint)).map(([name]) => name),
      ...(connected ? {
        tools: [...entry.tools.values()].map((tool) => ({
          name: tool.name, enabled: permission.get(tool.name) === tool.fingerprint, definitionHash: tool.fingerprint,
        })),
        timings: { connectionMs: entry.connectionMs, discoveryMs: entry.discoveryMs, definitionBytes: entry.definitionBytes },
      } : {}),
    };
  }

  async setServerEnabled(id, input, scope) {
    scope = normalizedScope(scope);
    const previous = this.inspect(id, scope);
    if (input?.enabled === true && previous.transport !== "stdio" && !previous.endpointOrigin) {
      throw new ImportError("unresolved_endpoint_origin");
    }
    if (input?.enabled === true) {
      this.assertMcpAllowedInPrivacyMode(previous);
    }
    const item = this.store.setServerEnabled(id, input);
    if (item.revision !== previous.revision) {
      await Promise.all([...this.entries.values()].filter((entry) => entry.id === id)
        .map((entry) => this.closeEntry(entry, { grace: !entry.activeTool })));
    }
    return this.publicStatus(item, scope);
  }

  async setToolEnabled(id, input, scope) {
    scope = normalizedScope(scope);
    const item = this.inspect(id, scope);
    if (input?.revision !== item.revision) throw new ImportError("stale_server");
    const entry = this.entries.get(this.key(id, scope));
    let fingerprint;
    if (input.enabled) {
      const tool = entry?.state === "connected" && entry.revision === item.revision && !entry.dirty && entry.tools.get(input.name);
      if (!tool) throw new ImportError("tool_discovery_required");
      if (input.definitionHash !== tool.fingerprint) throw new ImportError("tool_definition_changed");
      ({ fingerprint } = tool);
    }
    this.store.setToolEnabled(id, { revision: input.revision, name: input.name, enabled: input.enabled, fingerprint });
    if (input.enabled === false) {
      await Promise.all([...this.entries.values()].filter((other) => other.id === id && other.activeTool === input.name)
        .map((other) => this.closeEntry(other)));
    }
    return this.publicStatus(item, scope);
  }

  async diagnose(id, scope, { signal } = {}) {
    scope = normalizedScope(scope);
    const item = this.inspect(id, scope);
    if (!item.enabled) throw new ImportError("server_disabled");
    const server = this.store.server(id);
    try {
      const entry = await this.open(server, scope, signal);
      if (entry.dirty && !entry.activeTool) await this.refresh(entry, server, signal);
    } catch (error) {
      if (signal?.aborted) throw new ImportError("request_cancelled");
      const status = this.status(id, scope);
      if (status.connection === "failed") return status;
      throw new ImportError(diagnosticCode(error, signal));
    }
    return this.status(id, scope);
  }

  async disconnect(id, scope) {
    scope = normalizedScope(scope);
    const item = this.inspect(id, scope);
    const entry = this.entries.get(this.key(id, scope));
    if (entry) await this.closeEntry(entry, { grace: !entry.activeTool });
    return this.publicStatus(item, scope);
  }

  scheduleIdle(entry) {
    clearTimeout(entry.idle);
    if (entry.state !== "connected" || entry.activeTool || entry.refreshing) return;
    entry.idle = setTimeout(() => { void this.closeEntry(entry, { grace: true }); }, this.idleMs);
    entry.idle.unref();
  }

  closeEntry(entry, { grace = false, issue } = {}) {
    if (entry.closing) return entry.closing;
    clearTimeout(entry.idle);
    entry.state = issue ? "failed" : "disconnected";
    entry.issue = issue;
    if (!grace) entry.controller.abort();
    entry.closing = Promise.resolve().then(async () => {
      if (!entry.connection) return;
      try {
        await withAbort(entry.connection.close({ grace }), AbortSignal.timeout(4500));
      } catch {
        // The entry is unavailable even if an external peer never acknowledges its close.
      }
    }).finally(() => { entry.closed = true; });
    return entry.closing;
  }

  prune() {
    for (const [key, entry] of this.entries) {
      if (this.entries.size < MAX_RETAINED_STATUS) break;
      if (entry.closed) this.entries.delete(key);
    }
  }

  async waitForConnection(entry, signal) {
    const waiter = Symbol();
    entry.waiters.add(waiter);
    try {
      return await withAbort(entry.ready, signal);
    } finally {
      entry.waiters.delete(waiter);
      if (entry.state === "connecting" && entry.waiters.size === 0) await this.closeEntry(entry);
    }
  }

  open(server, scope, signal) {
    signal?.throwIfAborted();
    if (!server.item.enabled) throw new ImportError("server_disabled");
    this.assertMcpAllowedInPrivacyMode(server);
    const { id, revision } = server.item;
    const key = this.key(id, scope);
    const previous = this.entries.get(key);
    if (previous?.revision === revision && !previous.closing) {
      return this.waitForConnection(previous, signal);
    }
    const active = [...this.entries.values()].filter((entry) => !entry.closed);
    if (active.length >= MAX_ACTIVE_CONNECTIONS && !active.includes(previous)) throw new ImportError("connection_limit");
    if (this.entries.size >= MAX_RETAINED_STATUS) this.prune();
    const entry = {
      id, revision, scope, state: "connecting", tools: new Map(),
      controller: new AbortController(), waiters: new Set(), catalogGeneration: 0, dirty: false,
    };
    this.entries.set(key, entry);
    entry.ready = Promise.resolve().then(async () => {
      if (previous) await this.closeEntry(previous);
      return this.connect(entry, server);
    });
    return this.waitForConnection(entry, signal);
  }

  async connect(entry, server) {
    const deadline = AbortSignal.timeout(server.config.connectTimeoutMs);
    const signal = AbortSignal.any([entry.controller.signal, deadline]);
    const started = performance.now();
    try {
      signal.throwIfAborted();
      entry.connection = await withAbort(createConnection({
        server, scope: entry.scope, credentials: this.credentials, controller: entry.controller, fetchImpl: this.fetch, signal,
        onProtocol: (version) => { entry.protocolVersion = version; },
        onToolListChanged: () => {
          entry.catalogGeneration++;
          entry.dirty = true;
        },
        onClosed: () => {
          if (entry.state === "connected") void this.closeEntry(entry, { issue: "connection_closed" });
        },
      }), signal);
      await withAbort(entry.connection.connect(), signal);
      entry.connectionMs = elapsed(started);
      await this.refresh(entry, server, signal);
      const current = this.inspect(entry.id, entry.scope);
      if (current.revision !== entry.revision || !current.enabled) throw new ImportError("stale_server");
      signal.throwIfAborted();
      entry.state = "connected";
      this.scheduleIdle(entry);
      return entry;
    } catch (error) {
      const issue = diagnosticCode(error, signal);
      if (!entry.closing) void this.closeEntry(entry, { issue });
      throw new ImportError(issue);
    }
  }

  refresh(entry, server, signal) {
    if (entry.refreshing) return withAbort(entry.refreshing, signal);
    const catalogGeneration = entry.catalogGeneration;
    const deadline = AbortSignal.timeout(server.config.callTimeoutMs);
    const bounded = AbortSignal.any([entry.controller.signal, deadline, ...(signal ? [signal] : [])]);
    const started = performance.now();
    clearTimeout(entry.idle);
    entry.refreshing = readTools(entry.connection, server.config, bounded).then(({ tools, definitionBytes }) => {
      entry.tools = tools;
      entry.definitionBytes = definitionBytes;
      entry.discoveryMs = elapsed(started);
      entry.dirty = entry.catalogGeneration !== catalogGeneration;
    }).catch((error) => {
      const issue = diagnosticCode(error, bounded);
      if (!entry.closing) void this.closeEntry(entry, { issue: issue === "request_cancelled" ? undefined : issue });
      throw new ImportError(issue);
    }).finally(() => {
      entry.refreshing = undefined;
      this.scheduleIdle(entry);
    });
    return entry.refreshing;
  }

  async approvedDefinitions(id, scope, { signal } = {}) {
    scope = normalizedScope(scope);
    const item = this.inspect(id, scope);
    if (!item.enabled) throw new ImportError("server_disabled");
    const server = this.store.server(id);
    if (![...server.toolGrants.values()].some(Boolean)) return { tools: [], truncated: false };
    const entry = await this.open(server, scope, signal);
    if (entry.activeTool) throw new ImportError("server_busy");
    if (entry.dirty || entry.connection.revalidateTools?.()) await this.refresh(entry, server, signal);
    if (entry.dirty) throw new ImportError("tool_discovery_required");
    signal?.throwIfAborted();
    const latest = this.store.server(id);
    if (!latest.item.enabled || latest.item.revision !== entry.revision) throw new ImportError("stale_server");
    let bytes = 0;
    let truncated = false;
    const tools = [];
    for (const tool of entry.tools.values()) {
      if (latest.toolGrants.get(tool.name) !== tool.fingerprint) continue;
      if (!tool.schema || tools.length >= MAX_APPROVED_SCHEMA_COUNT || bytes + tool.schemaBytes > MAX_APPROVED_RESPONSE_BYTES) {
        truncated = true;
        continue;
      }
      tools.push({ name: tool.name, inputSchema: structuredClone(tool.schema) });
      bytes += tool.schemaBytes;
    }
    return { tools, truncated };
  }

  async callTool({ serverId, name, args }, scope, { signal, beforeInvoke } = {}) {
    scope = normalizedScope(scope);
    const item = this.inspect(serverId, scope);
    if (!item.enabled) throw new ImportError("server_disabled");
    if (typeof name !== "string" || !TOOL_NAME.test(name)) throw new ImportError("tool_permission_required");
    const server = this.store.server(serverId);
    if (!server.toolGrants.get(name) || !toolAllowed(server.config, name)) throw new ImportError("tool_permission_required");
    const prepared = preparedArguments(args);
    if (signal?.aborted) throw new ImportError("request_cancelled");
    let entry;
    try {
      entry = await this.open(server, scope, signal);
    } catch (error) {
      throw new ImportError(diagnosticCode(error, signal));
    }
    if (entry.activeTool) throw new ImportError("server_busy");
    entry.activeTool = name;
    clearTimeout(entry.idle);
    const deadline = AbortSignal.timeout(server.config.callTimeoutMs);
    const bounded = AbortSignal.any([entry.controller.signal, deadline, ...(signal ? [signal] : [])]);
    let dispatched = false;
    try {
      if (entry.dirty || entry.connection.revalidateTools?.()) await this.refresh(entry, server, bounded);
      await withAbort(beforeInvoke?.(), bounded);
      const { item: latest, toolGrants } = this.store.server(serverId);
      if (!latest.enabled || latest.revision !== entry.revision) throw new ImportError("stale_server");
      const tool = entry.tools.get(name);
      if (entry.dirty || !tool || toolGrants.get(name) !== tool.fingerprint) throw new ImportError("tool_permission_required");
      bounded.throwIfAborted();
      dispatched = true;
      const result = await withAbort(entry.connection.call(name, prepared, bounded), bounded);
      bounded.throwIfAborted();
      if (Buffer.byteLength(JSON.stringify(result)) > MAX_RESULT_BYTES) throw new ImportError("response_too_large");
      return result;
    } catch (error) {
      const issue = diagnosticCode(error, bounded);
      if (dispatched && !entry.closing) void this.closeEntry(entry, { issue: issue === "request_cancelled" ? undefined : issue });
      throw new ImportError(issue);
    } finally {
      entry.activeTool = undefined;
      this.scheduleIdle(entry);
    }
  }

  async close() {
    this.disposed = true;
    await Promise.all([...this.entries.values()].map((entry) => this.closeEntry(entry, { grace: !entry.activeTool })));
    this.entries.clear();
  }
}

module.exports = { McpGateway };
