"use strict";

// Pinned search executables for the workbench tools.
//
// Pi's built-in grep resolves ripgrep from its own agent directory or PATH and,
// when offline, simply reports that it is missing. The workbench instead accepts
// only the exact builds listed in search-tools.lock.json, wherever they are found,
// so a packaged app, an isolated test profile and a developer checkout all run the
// same verified binary. A file that does not match the pinned size and SHA-256 is
// never executed.

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isInside, pathKey } = require("./workspace-paths.cjs");

const LOCK = require("./search-tools.lock.json");
const SEARCH_TOOLS_ENV = "BEICHEN_WORKBENCH_SEARCH_TOOLS";
const SEARCH_TOOLS_DIRECTORY = "search-tools";
const cache = new Map();

function searchToolSpec(name) {
  const spec = Object.hasOwn(LOCK.tools, name) ? LOCK.tools[name] : undefined;
  if (!spec || typeof spec.file !== "string" || !/^[a-f0-9]{64}$/.test(spec.sha256) || !Number.isSafeInteger(spec.size)) {
    throw new Error(`Unknown search tool: ${name}`);
  }
  return spec;
}

function supportedPlatform() {
  return LOCK.platform === `${process.platform}-${process.arch}`;
}

function identity(real, info) {
  return [pathKey(real), info.size, info.mtimeMs, info.ino, info.dev].join("|");
}

function excluded(real, roots) {
  return roots.some((root) => typeof root === "string" && root &&
    (pathKey(path.resolve(root)) === pathKey(real) || isInside(path.resolve(root), real)));
}

function hashFileSync(file) {
  const hash = createHash("sha256");
  const handle = fs.openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const read = fs.readSync(handle, buffer, 0, buffer.length, null);
      if (!read) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(handle);
  }
  return hash.digest("hex");
}

async function hashFile(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 })) hash.update(chunk);
  return hash.digest("hex");
}

function candidateFile(name, directory) {
  const spec = searchToolSpec(name);
  if (typeof directory !== "string" || !directory || directory.includes("\0")) return undefined;
  const folder = directory.replace(/^"|"$/g, "");
  if (!path.isAbsolute(folder)) return undefined;
  return path.join(folder, spec.file);
}

// Returns the canonical path when the file is exactly the pinned build.
async function verifySearchTool(name, candidate, { exclude = [] } = {}) {
  const spec = searchToolSpec(name);
  if (!supportedPlatform() || typeof candidate !== "string" || !path.isAbsolute(candidate)) return undefined;
  let real;
  let info;
  try {
    real = await fsp.realpath(candidate);
    info = await fsp.stat(real);
  } catch {
    return undefined;
  }
  if (!info.isFile() || info.size !== spec.size || excluded(real, exclude)) return undefined;
  const key = identity(real, info);
  if (!cache.has(key)) cache.set(key, hashFile(real).then((digest) => digest === spec.sha256, () => false));
  if (!await cache.get(key)) {
    cache.delete(key);
    return undefined;
  }
  return real;
}

function verifySearchToolSync(name, candidate, { exclude = [] } = {}) {
  const spec = searchToolSpec(name);
  if (!supportedPlatform() || typeof candidate !== "string" || !path.isAbsolute(candidate)) return undefined;
  let real;
  let info;
  try {
    real = fs.realpathSync.native(candidate);
    info = fs.statSync(real);
  } catch {
    return undefined;
  }
  if (!info.isFile() || info.size !== spec.size || excluded(real, exclude)) return undefined;
  const key = identity(real, info);
  if (cache.get(key) === true) return real;
  let matches = false;
  try { matches = hashFileSync(real) === spec.sha256; } catch { matches = false; }
  if (!matches) return undefined;
  cache.set(key, true);
  return real;
}

// Directories searched in a fixed order. Every candidate still has to match the
// pinned hash, so the order only decides which identical copy is used.
function searchToolDirectories({ env = process.env, moduleDirectory = __dirname } = {}) {
  const directories = [];
  const add = (value) => {
    if (typeof value !== "string" || !value || !path.isAbsolute(value.replace(/^"|"$/g, ""))) return;
    const resolved = path.resolve(value.replace(/^"|"$/g, ""));
    if (!directories.some((known) => pathKey(known) === pathKey(resolved))) directories.push(resolved);
  };
  add(env[SEARCH_TOOLS_ENV]);
  const project = path.resolve(moduleDirectory, "..", "..");
  // Packaged: <resources>/app.asar.unpacked/electron/workspace -> <resources>/search-tools.
  // Checkout: <project>/electron/workspace -> <project>/resources/search-tools.
  if (/^app\.asar(?:\.unpacked)?$/i.test(path.basename(project))) add(path.join(path.dirname(project), SEARCH_TOOLS_DIRECTORY));
  else add(path.join(project, "resources", SEARCH_TOOLS_DIRECTORY));
  if (typeof env.PI_CODING_AGENT_DIR === "string" && env.PI_CODING_AGENT_DIR) add(path.join(env.PI_CODING_AGENT_DIR, "bin"));
  const pathValue = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1];
  if (typeof pathValue === "string") for (const entry of pathValue.split(path.delimiter)) add(entry);
  return directories;
}

async function resolveSearchTool(name, { directories = searchToolDirectories(), exclude = [] } = {}) {
  for (const directory of directories) {
    const candidate = candidateFile(name, directory);
    const verified = candidate && await verifySearchTool(name, candidate, { exclude });
    if (verified) return { name, path: verified, directory, version: searchToolSpec(name).version };
  }
  return undefined;
}

function resolveSearchToolSync(name, { directories = searchToolDirectories(), exclude = [] } = {}) {
  for (const directory of directories) {
    const candidate = candidateFile(name, directory);
    const verified = candidate && verifySearchToolSync(name, candidate, { exclude });
    if (verified) return { name, path: verified, directory, version: searchToolSpec(name).version };
  }
  return undefined;
}

// The environment for a Pi child process: the first directory that holds the
// complete pinned set is named for the workbench tools and placed first on
// PATH, so Pi's own grep and find run the same verified builds instead of
// trying to download them.
function searchToolsEnvironment(env = process.env, { directories = searchToolDirectories({ env }), exclude = [] } = {}) {
  const names = Object.keys(LOCK.tools);
  for (const directory of directories) {
    if (!names.every((name) => resolveSearchToolSync(name, { directories: [directory], exclude }))) continue;
    const key = Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
    const entries = typeof env[key] === "string" && env[key] ? env[key].split(path.delimiter) : [];
    const rest = entries.filter((entry) => !entry || pathKey(path.resolve(entry.replace(/^"|"$/g, ""))) !== pathKey(directory));
    return { ...env, [key]: [directory, ...rest].join(path.delimiter), [SEARCH_TOOLS_ENV]: directory };
  }
  return { ...env };
}

function searchToolUnavailableMessage(name) {
  const spec = searchToolSpec(name);
  return `工作区检索需要固定版本的 ${spec.name} ${spec.version}，但未找到通过 SHA-256 校验的副本。请运行 npm run prepare:search-tools 或重新安装北辰 Pi。 ` +
    `Workspace search needs the pinned ${spec.name} ${spec.version}, but no copy matched its SHA-256. Run npm run prepare:search-tools or reinstall Beichen Pi.`;
}

module.exports = {
  SEARCH_TOOLS_ENV, SEARCH_TOOLS_DIRECTORY, searchToolSpec, searchToolDirectories, verifySearchTool, verifySearchToolSync,
  resolveSearchTool, resolveSearchToolSync, searchToolsEnvironment, searchToolUnavailableMessage,
};
