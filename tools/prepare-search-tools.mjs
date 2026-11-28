// Provisions the pinned ripgrep and fd builds into resources/search-tools.
//
//   node tools/prepare-search-tools.mjs [--source <directory>]... [--output <directory>]
//
// The workbench never downloads these executables at run time. This step copies
// them from a local directory the developer already trusts (by default Pi's own
// managed bin directory and PATH), and accepts a copy only when its size, SHA-256
// and reported version equal electron/workspace/search-tools.lock.json. The
// packaged app ships the verified copies as <resources>/search-tools.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lock = require("../electron/workspace/search-tools.lock.json");
const tools = require("../electron/workspace/search-tools.cjs");

function parseArguments(argv) {
  const sources = [];
  let output = path.join(projectRoot, "resources", tools.SEARCH_TOOLS_DIRECTORY);
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if ((value === "--source" || value === "--output") && typeof argv[index + 1] === "string") {
      const resolved = path.resolve(argv[++index]);
      if (value === "--source") sources.push(resolved);
      else output = resolved;
    } else {
      throw new Error(`Unknown argument: ${value}`);
    }
  }
  return { sources, output };
}

function defaultSources(env) {
  const sources = [];
  if (env.BEICHEN_SEARCH_TOOLS_SOURCE) sources.push(env.BEICHEN_SEARCH_TOOLS_SOURCE);
  if (env.PI_CODING_AGENT_DIR) sources.push(path.join(env.PI_CODING_AGENT_DIR, "bin"));
  sources.push(path.join(os.homedir(), ".pi", "agent", "bin"));
  return sources;
}

function versionMatches(name, executable) {
  const spec = tools.searchToolSpec(name);
  try {
    const output = execFileSync(executable, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 10_000 });
    return new RegExp(spec.versionPattern).test(output.split(/\r?\n/)[0] ?? "");
  } catch {
    return false;
  }
}

function provision(name, output, directories) {
  const spec = tools.searchToolSpec(name);
  const destination = path.join(output, spec.file);
  const existing = tools.resolveSearchToolSync(name, { directories: [output] });
  if (existing && versionMatches(name, existing.path)) return { name, status: "verified", path: existing.path };
  for (const directory of directories) {
    const found = tools.resolveSearchToolSync(name, { directories: [directory] });
    if (!found || !versionMatches(name, found.path)) continue;
    fs.mkdirSync(output, { recursive: true });
    const staged = path.join(output, `.${spec.file}.${process.pid}.tmp`);
    try {
      fs.copyFileSync(found.path, staged);
      fs.renameSync(staged, destination);
    } finally {
      fs.rmSync(staged, { force: true });
    }
    const copied = tools.resolveSearchToolSync(name, { directories: [output] });
    if (!copied || !versionMatches(name, copied.path)) throw new Error(`The copied ${spec.name} did not verify: ${destination}`);
    return { name, status: "copied", path: copied.path, from: found.path };
  }
  return { name, status: "missing" };
}

const { sources, output } = parseArguments(process.argv.slice(2));
if (lock.platform !== `${process.platform}-${process.arch}`) {
  console.log(`Pinned search tools target ${lock.platform}; this host is ${process.platform}-${process.arch}. Nothing to prepare.`);
  process.exit(0);
}
const directories = [...sources, ...defaultSources(process.env), ...tools.searchToolDirectories({ env: process.env })]
  .filter((directory, index, all) => all.findIndex((other) => path.resolve(other).toLowerCase() === path.resolve(directory).toLowerCase()) === index)
  .filter((directory) => path.resolve(directory).toLowerCase() !== path.resolve(output).toLowerCase());
const results = Object.keys(lock.tools).map((name) => provision(name, output, directories));
for (const result of results) {
  const spec = tools.searchToolSpec(result.name);
  if (result.status === "missing") continue;
  console.log(`${spec.name} ${spec.version} ${result.status === "copied" ? `copied from ${result.from}` : "already verified"} -> ${result.path}`);
}
const missing = results.filter((result) => result.status === "missing");
if (missing.length) {
  for (const { name } of missing) {
    const spec = tools.searchToolSpec(name);
    console.error(`未找到通过校验的 ${spec.name} ${spec.version}。 · No verified ${spec.name} ${spec.version} was found.`);
    console.error(`  Expected ${spec.file}: ${spec.size} bytes, SHA-256 ${spec.sha256}`);
    console.error(`  Obtain ${spec.asset} from ${spec.upstream}, then rerun with --source <directory containing ${spec.file}>.`);
  }
  process.exit(1);
}
