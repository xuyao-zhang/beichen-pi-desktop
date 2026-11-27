"use strict";

const path = require("node:path");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
const { SSEClientTransport } = require("@modelcontextprotocol/sdk/client/sse.js");
const { ErrorCode, ToolListChangedNotificationSchema } = require("@modelcontextprotocol/sdk/types.js");
const { checkedEndpoint, expandTemplate } = require("./server-config.cjs");
const { ImportError, directStat } = require("./source-files.cjs");

const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_STREAM_BYTES = 48 * 1024 * 1024;
const MAX_CREDENTIAL_CHARS = 16_384;
const CLIENT_INFO = { name: "beichen-workbench", version: "1.9.0" };
const RESERVED_HEADERS = /^(?:accept|accept-encoding|connection|content-length|content-type|host|last-event-id|mcp-(?:method|name|protocol-version|session-id)|origin|proxy-.+|transfer-encoding)$/i;

function withAbort(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function bodyLimit(response, controller) {
  if (!response.body) return response;
  const eventStream = (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/event-stream");
  const totalLimit = eventStream ? MAX_STREAM_BYTES : MAX_FRAME_BYTES;
  const declaredLength = response.headers.get("content-length");
  const fail = () => {
    const error = new ImportError("response_too_large");
    controller.abort(error);
    return error;
  };
  if (declaredLength && Number(declaredLength) > totalLimit) {
    void response.body.cancel().catch(() => {});
    throw fail();
  }
  let allBytes = 0;
  let frameBytes = 0;
  let lineHasContent = false;
  let afterCr = false;
  const stream = new TransformStream({
    transform(chunk, output) {
      allBytes += chunk.byteLength;
      if (allBytes > totalLimit) throw fail();
      if (eventStream) {
        for (const byte of chunk) {
          if (++frameBytes > MAX_FRAME_BYTES) throw fail();
          if (byte === 10 && afterCr) {
            afterCr = false;
            continue;
          }
          afterCr = byte === 13;
          if (byte === 13 || byte === 10) {
            if (!lineHasContent) frameBytes = 0;
            lineHasContent = false;
          } else {
            lineHasContent = true;
          }
        }
      }
      output.enqueue(chunk);
    },
  });
  return new Response(response.body.pipeThrough(stream), { status: response.status, statusText: response.statusText, headers: response.headers });
}

function scopedFetch(endpoint, controller, fetchImpl) {
  return async (input, init) => {
    if (controller.signal.aborted) throw controller.signal.reason;
    const url = checkedEndpoint(input instanceof Request ? input.url : input.toString());
    if (url.origin !== endpoint.origin) throw new ImportError("endpoint_origin_changed");
    const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    const response = await fetchImpl(input, { ...init, signal, redirect: "manual", credentials: "omit" });
    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      throw new ImportError("redirect_disallowed");
    }
    return bodyLimit(response, controller);
  };
}

function safeCredential(value) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > MAX_CREDENTIAL_CHARS || value.includes("\0")) {
    throw new ImportError("invalid_authentication");
  }
  return value;
}

async function credentialLookup(server, credentials, scope, signal) {
  const values = new Map();
  for (const name of server.item.environmentGrants) {
    const value = await withAbort(credentials?.environment?.({
      serverId: server.item.id, name, projectRoot: scope.projectRoot,
    }), signal);
    values.set(name, safeCredential(value));
  }
  return (name) => values.get(name);
}

async function stdioParameters(server, scope, expand, lookup) {
  const { config } = server;
  const base = scope.projectRoot ?? config.baseDirectory;
  const cwd = config.cwd ? path.resolve(config.baseDirectory, expand(config.cwd)) : base;
  try {
    await directStat(cwd, "directory");
  } catch {
    throw new ImportError("working_directory_unavailable");
  }
  const environment = Object.fromEntries(config.inheritedEnvironment.map((name) => [name, lookup(name)]).filter(([, value]) => value !== undefined));
  return {
    command: expand(config.command),
    args: config.args.map(expand),
    cwd,
    stderr: "ignore",
    maxBufferSize: MAX_FRAME_BYTES,
    env: Object.assign(environment, Object.fromEntries(Object.entries(config.env).map(([name, value]) => [name, expand(value)]))),
  };
}

async function remoteParameters(server, credentials, scope, expand, lookup, signal) {
  const { config } = server;
  if (!server.item.endpointOrigin) throw new ImportError("unresolved_endpoint_origin");
  const endpoint = checkedEndpoint(expand(config.endpoint));
  if (endpoint.origin !== server.item.endpointOrigin) throw new ImportError("endpoint_origin_changed");
  const headers = new Headers();
  try {
    for (const [name, value] of Object.entries(config.headers)) {
      if (!RESERVED_HEADERS.test(name)) headers.set(name, expand(value));
    }
    for (const [name, variable] of Object.entries(config.environmentHeaders)) {
      if (RESERVED_HEADERS.test(name)) continue;
      const value = lookup(variable);
      if (value === undefined) throw new ImportError("missing_environment");
      headers.set(name, value);
    }
    if (config.bearerEnvironment) {
      const token = lookup(config.bearerEnvironment);
      if (!token) throw new ImportError("missing_environment");
      headers.set("Authorization", "Bearer " + token);
    }
    if (config.usesExternalLogin && !headers.has("Authorization")) {
      const token = safeCredential(await withAbort(credentials?.accessToken?.({
        serverId: server.item.id, origin: endpoint.origin, scopes: config.scopes, projectRoot: scope.projectRoot,
      }), signal));
      if (token) headers.set("Authorization", "Bearer " + token);
    }
  } catch (error) {
    if (error instanceof ImportError || signal.aborted) throw error;
    throw new ImportError("invalid_authentication");
  }

  return { endpoint, headers };
}

async function createV1Connection({ server, scope, credentials, controller, fetchImpl, signal, onProtocol, onToolListChanged, onClosed }) {
  const { config } = server;
  const lookup = await credentialLookup(server, credentials, scope, signal);
  const expand = (value) => expandTemplate(value, config.vendor, lookup);
  let transport;
  if (config.transport === "stdio") {
    transport = new StdioClientTransport(await stdioParameters(server, scope, expand, lookup));
  } else {
    const { endpoint, headers } = await remoteParameters(server, credentials, scope, expand, lookup, signal);
    const fetch = scopedFetch(endpoint, controller, fetchImpl);
    const options = { fetch, requestInit: { headers } };
    transport = config.transport === "sse"
      ? new SSEClientTransport(endpoint, options)
      : new StreamableHTTPClientTransport(endpoint, options);
  }
  const setProtocolVersion = transport.setProtocolVersion?.bind(transport);
  transport.setProtocolVersion = (version) => {
    setProtocolVersion?.(version);
    onProtocol(version);
  };

  const client = new Client(CLIENT_INFO, { capabilities: {}, enforceStrictCapabilities: true });
  client.onclose = onClosed;
  client.onerror = () => {};
  client.setNotificationHandler(ToolListChangedNotificationSchema, onToolListChanged);
  const request = (requestSignal, timeout) => ({ signal: requestSignal, timeout });

  return {
    async connect() {
      await client.connect(transport, request(signal, config.connectTimeoutMs));
    },
    hasTools() {
      return Boolean(client.getServerCapabilities()?.tools);
    },
    async list(cursor, requestSignal) {
      const params = cursor === undefined ? undefined : { cursor };
      return client.listTools(params, request(requestSignal, config.callTimeoutMs));
    },
    async call(name, args, requestSignal) {
      return client.callTool({ name, arguments: args }, undefined, request(requestSignal, config.callTimeoutMs));
    },
    async close({ grace = false } = {}) {
      if (grace && config.transport === "http" && transport.sessionId && !controller.signal.aborted) {
        const deadline = AbortSignal.timeout(1000);
        try {
          await withAbort(transport.terminateSession(), deadline);
        } catch {
          // The request may outlive the peer. Aborting the transport also closes its streams.
        }
      }
      controller.abort();
      await client.close();
    },
  };
}

function diagnosticCode(error, signal) {
  if (error instanceof ImportError) return error.code;
  if (signal?.reason instanceof ImportError) return signal.reason.code;
  if (error?.name === "TimeoutError" || error?.code === ErrorCode.RequestTimeout || signal?.reason?.name === "TimeoutError") {
    return "request_timed_out";
  }
  if (error?.name === "AbortError" || signal?.aborted) return "request_cancelled";
  if (error?.code === 401 || error?.code === 403) return "authentication_required";
  if (error?.code === "ENOENT") return "executable_not_found";
  if (error?.code === "EACCES" || error?.code === "EPERM") return "transport_permission_denied";
  if (error?.code === ErrorCode.ConnectionClosed) return "connection_closed";
  if (typeof error?.message === "string" && error.message.startsWith("Server's protocol version is not supported:")) return "unsupported_protocol";
  return "protocol_error";
}

module.exports = { createV1Connection, diagnosticCode, withAbort };
