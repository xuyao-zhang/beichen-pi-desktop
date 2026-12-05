"use strict";

const fs = require("node:fs");
const path = require("node:path");

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"));
    if (typeof pkg.version === "string" && pkg.version) return pkg.version;
  } catch {
    // Fallback below.
  }
  return "2.0.0";
}

const { checkedEndpoint, expandTemplate } = require("./server-config.cjs");
const { ImportError, directStat } = require("./source-files.cjs");
const { privateWebEnvironment } = require("../private-environment.cjs");

const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_STREAM_BYTES = 48 * 1024 * 1024;
const MAX_CREDENTIAL_CHARS = 16_384;
const CLIENT_INFO = { name: "beichen-workbench", version: readPackageVersion() };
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
    if (url.origin !== endpoint.origin) {
      const error = new ImportError("endpoint_origin_changed");
      controller.abort(error);
      throw error;
    }
    const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    const response = await fetchImpl(input, { ...init, signal, redirect: "manual", credentials: "omit" });
    const code = response.status >= 300 && response.status < 400 ? "redirect_disallowed"
      : response.status === 401 || response.status === 403 ? "authentication_required" : undefined;
    if (code) {
      void response.body?.cancel().catch(() => {});
      const error = new ImportError(code);
      controller.abort(error);
      throw error;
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
    if (privateWebEnvironment(name)) continue;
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
    env: Object.assign(environment, Object.fromEntries(Object.entries(config.env).filter(([name]) =>
      !privateWebEnvironment(name)).map(([name, value]) => [name, expand(value)]))),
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
    if (!headers.has("Authorization") && credentials?.accessToken) {
      const token = safeCredential(await withAbort(credentials.accessToken({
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

async function createConnection({ server, scope, credentials, controller, fetchImpl, signal, onProtocol, onToolListChanged, onClosed }) {
  const { config } = server;
  const lookup = await credentialLookup(server, credentials, scope, signal);
  const expand = (value) => expandTemplate(value, config.vendor, lookup);
  if (config.transport === "http") {
    const { endpoint, headers } = await remoteParameters(server, credentials, scope, expand, lookup, signal);
    const { createAdaptiveHttpConnection } = require("./mcp-v2-connection.cjs");
    return createAdaptiveHttpConnection({
      endpoint, headers, fetch: scopedFetch(endpoint, controller, fetchImpl), controller,
      connectTimeoutMs: config.connectTimeoutMs, callTimeoutMs: config.callTimeoutMs, clientInfo: CLIENT_INFO,
      signal, onProtocol, onToolListChanged, onClosed, withAbort,
    });
  }

  const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
  const { ToolListChangedNotificationSchema } = require("@modelcontextprotocol/sdk/types.js");
  let transport;
  if (config.transport === "stdio") {
    const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
    transport = new StdioClientTransport(await stdioParameters(server, scope, expand, lookup));
  } else {
    const { SSEClientTransport } = require("@modelcontextprotocol/sdk/client/sse.js");
    const { endpoint, headers } = await remoteParameters(server, credentials, scope, expand, lookup, signal);
    transport = new SSEClientTransport(endpoint, { fetch: scopedFetch(endpoint, controller, fetchImpl), requestInit: { headers } });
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
    async close() {
      controller.abort();
      await client.close();
    },
  };
}

function diagnosticCode(error, signal) {
  if (error instanceof ImportError) return error.code;
  if (signal?.reason instanceof ImportError) return signal.reason.code;
  const code = error?.code;
  const modernStatus = error?.data?.status;
  if (error?.name === "TimeoutError" || code === -32001 || code === "REQUEST_TIMEOUT" || signal?.reason?.name === "TimeoutError") {
    return "request_timed_out";
  }
  if (error?.name === "AbortError" || signal?.aborted) return "request_cancelled";
  if (code === 401 || code === 403 || modernStatus === 401 || modernStatus === 403 ||
      code === "CLIENT_HTTP_AUTHENTICATION" || code === "CLIENT_HTTP_FORBIDDEN") return "authentication_required";
  if (code === "ENOENT") return "executable_not_found";
  if (code === "EACCES" || code === "EPERM") return "transport_permission_denied";
  if (code === -32000 || code === "CONNECTION_CLOSED") return "connection_closed";
  if (code === "LIST_PAGINATION_EXCEEDED") return "too_many_tool_definitions";
  if (code === -32022 || code === "ERA_NEGOTIATION_FAILED" || code === "METHOD_NOT_SUPPORTED_BY_PROTOCOL_VERSION" ||
      (typeof error?.message === "string" && error.message.startsWith("Server's protocol version is not supported:"))) {
    return "unsupported_protocol";
  }
  return "protocol_error";
}

module.exports = { createConnection, diagnosticCode, withAbort };
