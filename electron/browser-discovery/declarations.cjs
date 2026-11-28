"use strict";

const fs = require("node:fs/promises");
const { inspectWorkspacePath } = require("../workspace/workspace-paths.cjs");

const MAX_MANIFEST_BYTES = 64 * 1024;
const SCRIPTS = ["dev", "serve", "preview", "start"];
const PORT = /^(?:[1-9][0-9]{0,4})$/;
const VITE_COMMANDS = new Set(["dev", "serve", "preview"]);
const NEXT_SWITCHES = new Set(["--turbo", "--turbopack", "--webpack", "--experimental-https"]);
const HOSTS = {
  localhost: ["127.0.0.1", "[::1]"],
  "127.0.0.1": ["127.0.0.1"],
  "::1": ["[::1]"],
  "[::1]": ["[::1]"],
};

function argList(raw) {
  if (typeof raw !== "string" || raw.length > 360 || /[^a-z0-9_:.=\[\]"' \t-]/i.test(raw)) return [];
  const tokens = raw.trim().split(/[ \t]+/);
  if (tokens.length > 24) return [];
  return tokens.map((token) => token.replace(/^(["'])([a-z0-9_:.=\[\]-]+)\1$/i, "$2"));
}

function portNumber(value) {
  if (typeof value !== "string" || !PORT.test(value)) return undefined;
  const port = Number(value);
  return port <= 65535 ? port : undefined;
}

function parseScript(raw, script) {
  const tokens = argList(raw);
  let environmentPort;
  if (tokens[0]?.startsWith("PORT=")) environmentPort = tokens.shift().slice(5);
  const framework = tokens.shift();
  const vite = framework === "vite";
  if (vite) {
    if (environmentPort !== undefined) return [];
    if (VITE_COMMANDS.has(tokens[0])) tokens.shift();
  } else if (framework !== "next" || tokens.shift() !== "dev") return [];

  let host;
  let port;
  let secure = false;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (vite && token === "--strictPort") continue;
    if (!vite && NEXT_SWITCHES.has(token)) {
      if (token === "--experimental-https") secure = true;
      continue;
    }
    const [flag, supplied, extra] = token.split("=");
    const hostFlag = vite ? flag === "--host" : flag === "--hostname" || flag === "-H";
    const portFlag = flag === "--port" || (!vite && flag === "-p");
    if (extra !== undefined || (!hostFlag && !portFlag)) return [];
    const value = supplied ?? tokens[++index];
    if (hostFlag) {
      if (host !== undefined || !Object.hasOwn(HOSTS, value)) return [];
      host = value;
    } else {
      if (port !== undefined || !portNumber(value)) return [];
      port = value;
    }
  }
  const selectedPort = portNumber(port ?? environmentPort);
  if (!host || !selectedPort) return [];
  return HOSTS[host].map((address) => {
    const { origin } = new URL((secure ? "https://" : "http://") + address + ":" + selectedPort);
    return { origin, url: origin + "/", source: "project", framework, script, state: "declared" };
  });
}

function declaredPorts(entries) {
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return [];
  const found = new Map();
  for (const script of SCRIPTS) {
    for (const candidate of parseScript(entries[script], script)) {
      if (!found.has(candidate.origin)) found.set(candidate.origin, candidate);
    }
  }
  return [...found.values()];
}

async function workspaceDeclarations(root) {
  let handle;
  try {
    const { absolute, info } = await inspectWorkspacePath(root, "package.json");
    if (!info || info.nlink !== 1 || info.size > MAX_MANIFEST_BYTES) return [];
    handle = await fs.open(absolute, "r");
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== info.ino || opened.dev !== info.dev ||
      opened.mtimeMs !== info.mtimeMs || opened.size !== info.size) return [];
    const bytes = Buffer.alloc(MAX_MANIFEST_BYTES + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const after = await handle.stat();
    if (bytesRead !== opened.size || bytesRead > MAX_MANIFEST_BYTES || after.mtimeMs !== opened.mtimeMs || after.size !== opened.size) return [];
    const manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, bytesRead)).replace(/^\uFEFF/, ""));
    return declaredPorts(manifest?.scripts);
  } catch {
    return [];
  } finally { await handle?.close().catch(() => {}); }
}

module.exports = { declaredPorts, workspaceDeclarations };
