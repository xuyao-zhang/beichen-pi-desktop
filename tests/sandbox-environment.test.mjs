import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sandboxEnvironment from "../electron/sandbox/sandbox-environment.cjs";
import sandboxModule from "../electron/sandbox/windows-sandbox.cjs";

const { sandboxVariables, toolchainRefusal, discoverToolchains, createSandboxEnvironmentStore, effectiveSandboxEnvironment } = sandboxEnvironment;
const { normalizeEnvironment } = sandboxModule;

const host = {
  Path: "C:\\Windows\\System32;C:\\Tools", PATHEXT: ".COM;.EXE", SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\dev",
  APPDATA: "C:\\Users\\dev\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local", TEMP: "C:\\Users\\dev\\AppData\\Local\\Temp",
  PROCESSOR_ARCHITECTURE: "AMD64", NUMBER_OF_PROCESSORS: "16", OS: "Windows_NT", "ProgramFiles(x86)": "C:\\Program Files (x86)",
  ProgramFiles: "C:\\Program Files", USERNAME: "dev", LANG: "zh_CN.UTF-8",
  OPENAI_API_KEY: "sk-never", GITHUB_TOKEN: "ghp-never", AWS_SECRET_ACCESS_KEY: "never", DB_PASSWORD: "never", NPM_CONFIG__AUTH: "never",
  GOOGLE_APPLICATION_CREDENTIALS: "C:\\keys.json", SSH_AUTH_SOCK: "\\\\.\\pipe\\agent", my_private_value: "never",
  BEICHEN_WORKBENCH_SESSION_DATABASE: "C:\\state.sqlite", PI_CODING_AGENT_DIR: "C:\\pi", ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--require x",
  GIT_DIR: "C:\\elsewhere\\.git", JAVA_HOME: "C:\\Program Files\\Java\\jdk", CARGO_TARGET_DIR: "C:\\target",
};

test("the sandbox inherits core variables by default and never a credential-looking or internal one", () => {
  const core = sandboxVariables(host);
  assert.equal(core.inherit, "core");
  assert.deepEqual(core.variables, { NUMBER_OF_PROCESSORS: "16", OS: "Windows_NT", PROCESSOR_ARCHITECTURE: "AMD64",
    ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", USERNAME: "dev", LANG: "zh_CN.UTF-8" });
  const all = sandboxVariables(host, "all");
  assert.equal(all.variables.JAVA_HOME, "C:\\Program Files\\Java\\jdk");
  assert.equal(all.variables.CARGO_TARGET_DIR, "C:\\target");
  for (const name of ["OPENAI_API_KEY", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "DB_PASSWORD", "NPM_CONFIG__AUTH", "GOOGLE_APPLICATION_CREDENTIALS",
    "SSH_AUTH_SOCK", "my_private_value", "BEICHEN_WORKBENCH_SESSION_DATABASE", "PI_CODING_AGENT_DIR", "ELECTRON_RUN_AS_NODE", "NODE_OPTIONS",
    "GIT_DIR", "Path", "PATHEXT", "SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP"]) {
    assert.equal(Object.hasOwn(all.variables, name), false, name);
    assert.equal(Object.hasOwn(core.variables, name), false, name);
  }
  const reasons = Object.fromEntries(all.stripped.map(({ name, reason }) => [name, reason]));
  assert.equal(reasons.OPENAI_API_KEY, "secret");
  assert.equal(reasons.GOOGLE_APPLICATION_CREDENTIALS, "secret");
  assert.equal(reasons.PI_CODING_AGENT_DIR, "internal");
  assert.equal(reasons.Path, "reserved");
  // Secrets are counted as left out in every mode.
  assert.ok(sandboxVariables(host, "none").stripped.some(({ name }) => name === "GITHUB_TOKEN"));
  assert.deepEqual(sandboxVariables(host, "none").variables, {});
  assert.equal(sandboxVariables(host, "anything").inherit, "core");
  // The native helper caps the block at 64 variables; one of them is the sandbox's own NODE_OPTIONS.
  const many = Object.fromEntries(Array.from({ length: 90 }, (_, index) => [`VALUE_${String(index).padStart(2, "0")}`, "x"]));
  const capped = sandboxVariables(many, "all");
  assert.equal(Object.keys(capped.variables).length, 63);
  assert.equal(capped.stripped.filter(({ reason }) => reason === "limit").length, 27);
});

test("toolchain folders exclude personal folders, Windows, app aliases and drive roots", () => {
  for (const [directory, reason] of [["C:\\Users\\dev", "personal"], ["C:\\Users", "personal"], ["C:\\Users\\dev\\AppData\\Local", "personal"],
    ["C:\\Users\\dev\\AppData", "personal"], ["C:\\", "drive-root"], ["C:\\Windows\\System32", "windows"],
    ["C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps", "app-alias"], ["relative\\bin", "invalid"], ["\\\\server\\share\\bin", "invalid"],
    ["C:\\Tools;C:\\Other", "invalid"]]) {
    assert.equal(toolchainRefusal(directory, host), reason, directory);
  }
  for (const directory of ["C:\\Program Files\\Git\\cmd", "C:\\Users\\dev\\AppData\\Local\\Programs\\Python\\Python312", "D:\\toolchains\\node"]) {
    assert.equal(toolchainRefusal(directory, host), undefined, directory);
  }
});

test("discovery groups known tools by their real folder in Path order", async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-toolchains-"));
  t.after(async () => {
    const real = await fs.realpath(base);
    assert.ok(real.toLowerCase().startsWith((await fs.realpath(os.tmpdir())).toLowerCase() + path.sep));
    await fs.rm(real, { recursive: true, force: true });
  });
  const git = path.join(base, "Git", "cmd");
  const node = path.join(base, "nodejs");
  const empty = path.join(base, "empty");
  for (const directory of [git, node, empty]) await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(git, "git.exe"), "");
  await fs.writeFile(path.join(node, "node.exe"), "");
  await fs.writeFile(path.join(node, "npm.cmd"), "");
  await fs.writeFile(path.join(node, "notes.txt"), "");
  const env = { ...host, Path: [`"${git}"`, empty, node, git, path.join(base, "missing")].join(";") };
  const found = await discoverToolchains(env);
  assert.deepEqual(found, [{ directory: await fs.realpath(git), tools: ["git"] }, { directory: await fs.realpath(node), tools: ["node", "npm"] }]);
});

test("the policy store remembers inherit mode and allowed folders, and an unreadable store falls back to core", async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "beichen-sandbox-env-"));
  t.after(async () => {
    const real = await fs.realpath(base);
    assert.ok(real.toLowerCase().startsWith((await fs.realpath(os.tmpdir())).toLowerCase() + path.sep));
    await fs.rm(real, { recursive: true, force: true });
  });
  const toolchain = path.join(base, "tools");
  await fs.mkdir(toolchain);
  const store = createSandboxEnvironmentStore(path.join(base, "execution-policy"));
  assert.deepEqual(store.read(), { inherit: "core", toolchains: [] });
  store.setInherit("none");
  store.allow({ directory: toolchain, tools: ["node", "not-a-tool"], access: "granted" });
  store.allow({ directory: path.join(base, "gone"), tools: ["git"], access: "default" });
  assert.throws(() => store.setInherit("everything"), /sandbox_environment_invalid/);
  assert.throws(() => store.allow({ directory: "C:\\Windows\\System32", tools: [], access: "default" }), /sandbox_toolchain_invalid/);
  const effective = await effectiveSandboxEnvironment(store, host);
  // A folder that no longer exists is not put on Path.
  assert.deepEqual(effective.environment, { variables: { NODE_OPTIONS: "--preserve-symlinks --preserve-symlinks-main" }, path: [toolchain],
    toolchainRead: true });
  assert.deepEqual(effective.summary.toolchains, [{ directory: toolchain, tools: ["node"], access: "granted" }]);
  store.remove(toolchain);
  store.remove(path.join(base, "gone"));
  assert.deepEqual((await effectiveSandboxEnvironment(store, host)).environment.path, []);
  await fs.writeFile(path.join(base, "execution-policy", "sandbox-environment.sqlite"), "not a database");
  const fallback = await effectiveSandboxEnvironment(store, host);
  assert.equal(fallback.summary.inherit, "core");
  assert.equal(fallback.summary.unreadable, true);
  assert.deepEqual(fallback.environment.path, []);
});

test("the runner accepts only a well-formed environment for the helper", () => {
  assert.equal(normalizeEnvironment(undefined), undefined);
  assert.deepEqual(normalizeEnvironment({ variables: { A: "1" }, path: ["C:\\Tools", "c:\\tools", "D:\\Other"], toolchainRead: true }),
    { variables: { A: "1" }, path: ["C:\\Tools", "D:\\Other"], toolchainRead: true });
  for (const invalid of [null, [], { extra: true }, { variables: { A: 1 } }, { variables: { A: "x\0" } }, { path: ["relative"] },
    { path: ["C:\\a;C:\\b"] }, { toolchainRead: "yes" }]) {
    assert.throws(() => normalizeEnvironment(invalid), /Invalid sandbox environment/, JSON.stringify(invalid));
  }
});
