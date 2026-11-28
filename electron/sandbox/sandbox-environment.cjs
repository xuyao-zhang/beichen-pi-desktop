"use strict";

// What a sandboxed command sees of the user's machine, besides its Worktree:
//
// - Environment variables: none, a small "core" set (the default), or every
//   host variable. Names that look like credentials (KEY, SECRET, TOKEN,
//   PASSWORD, PASSWD, CREDENTIAL, PRIVATE) and Beichen/Pi/Electron internals
//   are never passed, in any mode.
// - Toolchains: folders of git, node, python and similar tools that the user
//   allowed in Settings → Safety. They are appended to the sandbox Path. When a
//   folder is not readable by AppContainers by default, allowing it grants read
//   and execute once to Beichen's own toolchain capability SID (never to the
//   AppContainer of a single run), and each command then carries that
//   capability. Revoking removes the grant.
//
// The desktop writes these settings; the PowerShell host (which may run
// inside the Pi process) reads them again before every launch. Unreadable
// settings fall back to the core variables and no toolchains.

const fs = require("node:fs/promises");
const path = require("node:path");
const { withRulesDatabase } = require("../workbench-rules/rules-database.cjs");
const { pathKey, isInside } = require("../workspace/workspace-paths.cjs");

const DATABASE = "sandbox-environment.sqlite";
const INHERIT_MODES = Object.freeze(["core", "none", "all"]);
const SECRET_NAME = /KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE/i;
const VALID_NAME = /^[A-Za-z_][A-Za-z0-9_.()-]{0,127}$/;
// The helper sets these itself, or they would point the sandbox at host state.
const RESERVED = new Set(["APPDATA", "LOCALAPPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOMESHARE", "TEMP", "TMP", "SYSTEMROOT",
  "WINDIR", "COMSPEC", "PATH", "PATHEXT", "SYSTEMDRIVE", "PSMODULEPATH", "__PSLOCKDOWNPOLICY"]);
const INTERNAL = /^(?:BEICHEN_|PI_|ELECTRON_|CHROME_|VSCODE_|NPM_CONFIG_|GIT_|GCM_|SSH_|GPG_|NODE_OPTIONS$|NODE_EXTRA_CA_CERTS$|NODE_PATH$|ORIGINAL_XDG_|TERM_PROGRAM)/i;
const CORE = Object.freeze(["NUMBER_OF_PROCESSORS", "OS", "PROCESSOR_ARCHITECTURE", "PROCESSOR_IDENTIFIER", "PROCESSOR_LEVEL", "PROCESSOR_REVISION",
  "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "ProgramData",
  "COMPUTERNAME", "USERNAME", "USERDOMAIN", "LANG", "LC_ALL", "TZ", "NO_COLOR"]);
const SANDBOX_NODE_OPTIONS = "--preserve-symlinks --preserve-symlinks-main";
const VARIABLE_LIMIT = 63; // The helper accepts 64; one is NODE_OPTIONS.
const VALUE_LIMIT = 8192;
const TOOLCHAIN_LIMIT = 24;
// Program names looked for on the host Path, grouped by the folder they are in.
const TOOLS = Object.freeze(["git", "node", "npm", "npx", "pnpm", "yarn", "bun", "deno", "python", "py", "pip", "uv", "cargo", "rustc",
  "go", "dotnet", "java", "javac", "mvn", "gradle", "ruby", "php", "cmake", "make", "rg", "fd"]);
const EXTENSIONS = [".exe", ".cmd", ".bat"];

function issue(code) { return Object.assign(new Error(code), { code }); }

function caseInsensitiveEntries(env) {
  return Object.entries(env ?? {}).filter(([name, value]) => typeof name === "string" && typeof value === "string");
}

/** The variables a sandboxed command inherits under `inherit`, and what was left out and why. */
function sandboxVariables(hostEnv, inherit = "core") {
  const mode = INHERIT_MODES.includes(inherit) ? inherit : "core";
  const entries = caseInsensitiveEntries(hostEnv);
  const variables = {};
  const stripped = [];
  const take = (name, value) => {
    const upper = name.toUpperCase();
    if (SECRET_NAME.test(name)) return stripped.push({ name, reason: "secret" });
    if (RESERVED.has(upper)) return stripped.push({ name, reason: "reserved" });
    if (INTERNAL.test(name)) return stripped.push({ name, reason: "internal" });
    if (!VALID_NAME.test(name) || value.length > VALUE_LIMIT || value.includes("\0")) return stripped.push({ name, reason: "invalid" });
    if (Object.keys(variables).length >= VARIABLE_LIMIT) return stripped.push({ name, reason: "limit" });
    variables[name] = value;
  };
  if (mode === "core") {
    for (const wanted of CORE) {
      const found = entries.find(([name]) => name.toUpperCase() === wanted.toUpperCase());
      if (found) take(wanted, found[1]);
    }
    for (const [name] of entries) {
      if (SECRET_NAME.test(name) && !CORE.some((wanted) => wanted.toUpperCase() === name.toUpperCase())) stripped.push({ name, reason: "secret" });
    }
  } else if (mode === "all") {
    const sorted = [...entries].sort(([a], [b]) => (a.toUpperCase() < b.toUpperCase() ? -1 : 1));
    for (const [name, value] of sorted) take(name, value);
  } else {
    for (const [name] of entries) if (SECRET_NAME.test(name)) stripped.push({ name, reason: "secret" });
  }
  return { inherit: mode, variables, stripped };
}

function pathEntries(hostEnv) {
  const value = caseInsensitiveEntries(hostEnv).find(([name]) => name.toUpperCase() === "PATH")?.[1] ?? "";
  return value.split(";").map((entry) => entry.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
}

function personalFolders(hostEnv) {
  const env = Object.fromEntries(caseInsensitiveEntries(hostEnv).map(([name, value]) => [name.toUpperCase(), value]));
  const profile = env.USERPROFILE;
  return [profile, env.APPDATA, env.LOCALAPPDATA, profile && path.join(profile, "Documents"), profile && path.join(profile, "Desktop"),
    profile && path.dirname(profile)].filter((value) => typeof value === "string" && path.win32.isAbsolute(value));
}

/**
 * Why a folder cannot be a toolchain folder, or undefined when it can. The native helper applies the same rules
 * before it grants anything.
 */
function toolchainRefusal(directory, hostEnv = process.env) {
  if (typeof directory !== "string" || !path.win32.isAbsolute(directory) || directory.startsWith("\\\\") || /[;"*?<>|\0]/.test(directory) ||
    directory.indexOf(":", 2) >= 0 || directory.length > 400) return "invalid";
  if (path.win32.parse(directory).root.toLowerCase() === path.win32.resolve(directory).toLowerCase()) return "drive-root";
  const systemRoot = caseInsensitiveEntries(hostEnv).find(([name]) => name.toUpperCase() === "SYSTEMROOT")?.[1] || "C:\\Windows";
  if (pathKey(directory) === pathKey(systemRoot) || isInside(systemRoot, directory)) return "windows";
  if (/\\WindowsApps(?:\\|$)/i.test(directory)) return "app-alias";
  for (const folder of personalFolders(hostEnv)) {
    if (pathKey(folder) === pathKey(directory) || isInside(directory, folder)) return "personal";
  }
  return undefined;
}

/** Folders on the host Path that hold known developer tools, in Path order. */
async function discoverToolchains(hostEnv = process.env, { limit = TOOLCHAIN_LIMIT } = {}) {
  const found = [];
  for (const entry of pathEntries(hostEnv)) {
    if (found.length >= limit) break;
    let directory;
    try {
      directory = await fs.realpath(path.win32.resolve(entry));
      if (!(await fs.stat(directory)).isDirectory()) continue;
    } catch { continue; }
    if (toolchainRefusal(directory, hostEnv) || found.some((item) => pathKey(item.directory) === pathKey(directory))) continue;
    let names;
    try { names = await fs.readdir(directory); } catch { continue; }
    const lower = new Set(names.map((name) => name.toLowerCase()));
    const tools = TOOLS.filter((tool) => EXTENSIONS.some((extension) => lower.has(tool + extension)));
    if (tools.length) found.push({ directory, tools });
  }
  return found;
}

function createSandboxEnvironmentStore(stateDir, { clock = Date.now } = {}) {
  if (typeof stateDir !== "string" || !path.isAbsolute(stateDir)) throw issue("sandbox_environment_storage_invalid");
  function db(write, operation) {
    return withRulesDatabase(stateDir, DATABASE, write, (database) => {
      database.exec("PRAGMA busy_timeout = 2000");
      if (write) {
        database.exec(`CREATE TABLE IF NOT EXISTS sandbox_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS sandbox_toolchains (directory_key TEXT PRIMARY KEY, directory TEXT NOT NULL, tools TEXT NOT NULL,
            access TEXT NOT NULL CHECK (access IN ('default', 'granted')), allowed_at INTEGER NOT NULL);`);
      }
      return operation(database);
    });
  }
  const hasSchema = (database) => Boolean(database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sandbox_toolchains'").get());
  return Object.freeze({
    read() {
      try {
        return db(false, (database) => {
          if (!hasSchema(database)) return { inherit: "core", toolchains: [] };
          const inherit = database.prepare("SELECT value FROM sandbox_settings WHERE name='inherit'").get()?.value;
          const toolchains = database.prepare("SELECT * FROM sandbox_toolchains ORDER BY allowed_at, directory_key").all()
            .map((row) => ({ directory: row.directory, tools: JSON.parse(row.tools), access: row.access, allowedAt: row.allowed_at }))
            .filter((row) => !toolchainRefusal(row.directory) && Array.isArray(row.tools));
          return { inherit: INHERIT_MODES.includes(inherit) ? inherit : "core", toolchains };
        }) ?? { inherit: "core", toolchains: [] };
      } catch {
        return { inherit: "core", toolchains: [], unreadable: true };
      }
    },
    setInherit(inherit) {
      if (!INHERIT_MODES.includes(inherit)) throw issue("sandbox_environment_invalid");
      db(true, (database) => database.prepare("INSERT INTO sandbox_settings VALUES('inherit', ?) ON CONFLICT(name) DO UPDATE SET value=excluded.value").run(inherit));
    },
    allow({ directory, tools, access }) {
      if (toolchainRefusal(directory) || !Array.isArray(tools) || !["default", "granted"].includes(access)) throw issue("sandbox_toolchain_invalid");
      db(true, (database) => database.prepare("INSERT INTO sandbox_toolchains VALUES(?,?,?,?,?) ON CONFLICT(directory_key) DO UPDATE SET " +
        "directory=excluded.directory, tools=excluded.tools, access=excluded.access").run(pathKey(directory), directory,
        JSON.stringify(tools.filter((tool) => TOOLS.includes(tool))), access, clock()));
    },
    remove(directory) {
      db(true, (database) => database.prepare("DELETE FROM sandbox_toolchains WHERE directory_key=?").run(pathKey(directory)));
    },
  });
}

/**
 * The environment one sandboxed command receives (the `environment` option of the sandbox runner), plus a summary
 * of the policy for the effective-rules view and the execution audit.
 */
async function effectiveSandboxEnvironment(store, hostEnv = process.env) {
  const settings = store.read();
  const { variables, stripped, inherit } = sandboxVariables(hostEnv, settings.inherit);
  // An AppContainer cannot read the attributes of the drive root or C:\Users, and Node's module loader
  // walks every ancestor with lstat to resolve the real path of a script, so `node script.js` fails with
  // EPERM. Keeping the path as given avoids that walk. The sandbox refuses links in the Worktree anyway.
  variables.NODE_OPTIONS = SANDBOX_NODE_OPTIONS;
  const toolchains = [];
  for (const toolchain of settings.toolchains) {
    const info = await fs.stat(toolchain.directory).catch(() => undefined);
    if (info?.isDirectory()) toolchains.push(toolchain);
  }
  return {
    environment: { variables, path: toolchains.map((item) => item.directory), toolchainRead: toolchains.some((item) => item.access === "granted") },
    summary: { inherit, variables: Object.keys(variables), stripped: stripped.length,
      toolchains: toolchains.map(({ directory, tools, access }) => ({ directory, tools, access })), ...(settings.unreadable ? { unreadable: true } : {}) },
  };
}

module.exports = {
  createSandboxEnvironmentStore, discoverToolchains, effectiveSandboxEnvironment, sandboxVariables, toolchainRefusal,
  INHERIT_MODES, SECRET_NAME, CORE_VARIABLES: CORE, TOOLCHAIN_TOOLS: TOOLS,
};
