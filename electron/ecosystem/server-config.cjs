"use strict";

const path = require("node:path");
const { ImportError } = require("./source-files.cjs");

const TOOL_NAME = /^[a-zA-Z0-9_.:-]{1,128}$/;
const ENV_NAME = /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/;
const HEADER_NAME = /^[!#$%&'*+.^_\x60|~0-9A-Za-z-]{1,128}$/;
const SERVER_NAME = /^[\p{L}\p{N}_.:/ -]{1,100}$/u;
const TEMPLATE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^{}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)|%([A-Za-z_][A-Za-z0-9_]*)%/g;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function checkedString(value, limit, { allowEmpty = false } = {}) {
  if (typeof value !== "string" || (!allowEmpty && !value.trim()) || value.length > limit || value.includes("\0")) {
    throw new ImportError("invalid_server_config");
  }
  return value;
}

function stringList(value, limit = 128, itemLimit = 4096) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) throw new ImportError("invalid_server_config");
  return value.map((item) => checkedString(item, itemLimit, { allowEmpty: true }));
}

function mapOfStrings(value, keyPattern) {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new ImportError("invalid_server_config");
  const entries = Object.entries(value);
  if (entries.length > 64) throw new ImportError("invalid_server_config");
  return Object.fromEntries(entries.map(([key, item]) => {
    if (!keyPattern.test(key)) throw new ImportError("invalid_server_config");
    return [key, checkedString(item, 8192, { allowEmpty: true })];
  }));
}

function toolNames(value) {
  const names = stringList(value, 512, 128);
  if (names.some((name) => !TOOL_NAME.test(name))) throw new ImportError("invalid_server_config");
  return [...new Set(names)];
}

function composeToolPolicy(raw) {
  const allow = raw.enabled_tools ?? raw.includeTools;
  return {
    allow: allow === undefined ? null : toolNames(allow),
    deny: toolNames(raw.disabled_tools ?? raw.excludeTools),
  };
}

function timeoutMs(value, multiplier = 1) {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new ImportError("invalid_server_config");
  }
  return Math.min(120_000, Math.max(100, Math.round(value * multiplier)));
}

function normalizeEnvironmentNames(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 64) throw new ImportError("invalid_server_config");
  const names = new Set();
  for (const item of value) {
    if (isRecord(item) && item.source === "remote") continue;
    const name = typeof item === "string" ? item : item?.name;
    if (typeof name !== "string" || !ENV_NAME.test(name)) throw new ImportError("invalid_server_config");
    names.add(name);
  }
  return [...names];
}

function useTemplate(vendor, match) {
  if (vendor === "claude") return Boolean(match[1]);
  return vendor === "gemini";
}

function templateNames(value, vendor) {
  if (vendor === "codex") return [];
  return [...value.matchAll(TEMPLATE)].filter((match) => useTemplate(vendor, match))
    .map((match) => match[1] ?? match[3] ?? match[4]);
}

function expandTemplate(value, vendor, lookup) {
  return value.replace(TEMPLATE, (...match) => {
    if (!useTemplate(vendor, match)) return match[0];
    const found = lookup(match[1] ?? match[3] ?? match[4]);
    if (found === undefined || found === "") {
      if (match[2] !== undefined) return match[2];
      throw new ImportError("missing_environment");
    }
    return found;
  });
}

function chooseEndpoint(raw) {
  return raw.httpUrl ?? raw.serverUrl ?? raw.url;
}

function selectTransport(raw, vendor) {
  const endpoint = chooseEndpoint(raw);
  if (raw.command !== undefined && endpoint !== undefined) throw new ImportError("invalid_server_config");
  const type = raw.type ?? raw.transport;
  if (type === "stdio" || (type === undefined && raw.command !== undefined)) return "stdio";
  if (type === "http" || type === "streamable-http" || type === "streamableHttp") return "http";
  if (type === "sse") return "sse";
  if (type !== undefined || endpoint === undefined) throw new ImportError("invalid_server_config");
  if (vendor === "gemini" && raw.url !== undefined && raw.httpUrl === undefined && raw.serverUrl === undefined) return "sse";
  return "http";
}

function checkedEndpoint(value) {
  let endpoint;
  try {
    endpoint = new URL(value);
  } catch {
    throw new ImportError("invalid_endpoint");
  }
  if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.hash) {
    throw new ImportError("invalid_endpoint");
  }
  if (endpoint.protocol === "http:" && !["localhost", "[::1]"].includes(endpoint.hostname) &&
    !/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(endpoint.hostname)) {
    throw new ImportError("insecure_endpoint");
  }
  return endpoint;
}

function normalizeServer(name, raw, context) {
  if (!SERVER_NAME.test(name) || !isRecord(raw)) throw new ImportError("invalid_server_config");
  const { vendor, baseDirectory } = context;
  const transport = selectTransport(raw, vendor);
  const oauth = isRecord(raw.oauth) ? raw.oauth : {};
  const scopes = stringList(raw.scopes ?? raw.oauth_scopes ?? oauth.scopes, 64, 256).filter((scope) =>
    /^[a-zA-Z0-9:/._%+-]{1,256}$/.test(scope));
  const base = {
    transport, vendor, name,
    sourceEnabled: context.sourceEnabled !== false && raw.enabled !== false && raw.disabled !== true,
    toolPolicy: composeToolPolicy(raw),
    connectTimeoutMs: timeoutMs(raw.startup_timeout_sec, 1000) ?? timeoutMs(raw.timeout) ?? 10_000,
    callTimeoutMs: timeoutMs(raw.tool_timeout_sec, 1000) ?? timeoutMs(raw.timeout) ?? 30_000,
    scopes,
  };
  if (transport === "stdio") {
    const command = checkedString(raw.command, 4096);
    if (/\r|\n/.test(command)) throw new ImportError("invalid_server_config");
    const args = stringList(raw.args);
    const env = mapOfStrings(raw.env, ENV_NAME);
    const cwd = raw.cwd === undefined ? undefined : checkedString(raw.cwd, 4096);
    const inheritedEnvironment = normalizeEnvironmentNames(raw.env_vars);
    const authEnvironment = [...new Set([...inheritedEnvironment, ...[command, ...args, ...Object.values(env), cwd ?? ""]
      .flatMap((value) => templateNames(value, vendor))])];
    const executable = path.win32.basename(path.posix.basename(command));
    return {
      payload: { ...base, command, args, env, cwd, baseDirectory, inheritedEnvironment, authEnvironment },
      publicFields: { transport, sourceEnabled: base.sourceEnabled, executable: /^[a-zA-Z0-9 ._-]{1,100}$/.test(executable) ? executable : undefined,
        hasAuthentication: authEnvironment.length > 0 || Object.keys(env).length > 0, declaredScopes: scopes, environmentVariables: authEnvironment },
    };
  }

  const endpoint = checkedString(chooseEndpoint(raw), 8192);
  const headers = mapOfStrings(raw.http_headers ?? raw.headers, HEADER_NAME);
  const environmentHeaders = mapOfStrings(raw.env_http_headers, HEADER_NAME);
  if (Object.values(environmentHeaders).some((name) => !ENV_NAME.test(name))) throw new ImportError("invalid_server_config");
  const bearerEnvironment = raw.bearer_token_env_var;
  if (bearerEnvironment !== undefined && (typeof bearerEnvironment !== "string" || !ENV_NAME.test(bearerEnvironment))) {
    throw new ImportError("invalid_server_config");
  }
  const endpointNames = templateNames(endpoint, vendor);
  const literalAuthority = /^https?:\/\/[^/?#]+/i.exec(endpoint)?.[0];
  const origin = endpointNames.length
    ? (literalAuthority && !templateNames(literalAuthority, vendor).length ? checkedEndpoint(literalAuthority).origin : undefined)
    : checkedEndpoint(endpoint).origin;
  const authEnvironment = [...new Set([...Object.values(environmentHeaders), ...(bearerEnvironment ? [bearerEnvironment] : []),
    ...endpointNames, ...Object.values(headers).flatMap((value) => templateNames(value, vendor))])];
  const usesExternalLogin = raw.auth === "chatgpt" || raw.auth === "oauth" || Object.keys(oauth).length > 0 || scopes.length > 0;
  return {
    payload: { ...base, endpoint, headers, environmentHeaders, bearerEnvironment, authEnvironment, usesExternalLogin },
    publicFields: {
      transport, sourceEnabled: base.sourceEnabled, endpointOrigin: origin, declaredScopes: scopes, environmentVariables: authEnvironment,
      hasAuthentication: authEnvironment.length > 0 || Object.keys(headers).length > 0 || usesExternalLogin ||
        (!endpointNames.length && Boolean(new URL(endpoint).search)),
    },
  };
}

module.exports = { ENV_NAME, HEADER_NAME, TOOL_NAME, checkedEndpoint, expandTemplate, isRecord, normalizeServer };
