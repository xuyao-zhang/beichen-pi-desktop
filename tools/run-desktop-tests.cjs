"use strict";

// Runs the desktop (Electron) acceptance tests one at a time against the current build.
//
//   npm run build
//   node tools/run-desktop-tests.cjs [--out <results.json>] [name ...]
//
// Each test gets its own fresh %TEMP%\beichen-<name>-qa-* folder through the environment variable its
// header names, runs with --require-RTX5080 when it supports it, and runs its reopen phase (for example
// --dock-reopen) in the same folder after a passing first phase. The folders are kept: their report.json
// files and screenshots are the evidence cited in PARITY_MATRIX.md. A test that throws while Electron loads
// it is ended at once instead of waiting for the timeout. Tests run sequentially because timing, focus and
// GPU measurements are only meaningful without other load.

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repo = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const out = path.resolve(outIndex >= 0 ? args.splice(outIndex, 2)[1] : path.join(os.tmpdir(), "beichen-desktop-results.json"));
const only = new Set(args);
const electron = path.join(repo, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
const tmp = fs.realpathSync.native(os.tmpdir());
const GPU = "NVIDIA GeForce RTX 5080";
const tests = fs.readdirSync(path.join(repo, "tests")).filter((name) => name.endsWith("-electron.cjs")).sort();
const results = {};

function run(file, flags, env, executable = electron) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(executable, [path.join("tests", file), ...flags], { cwd: repo, env, windowsHide: true });
    let text = "";
    let loadError = false;
    const take = (chunk) => {
      text = (text + chunk).slice(-200_000);
      if (!loadError && text.includes("App threw an error during load")) {
        loadError = true;
        setTimeout(() => child.kill(), 1500);
      }
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const timer = setTimeout(() => child.kill(), 12 * 60_000);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: loadError ? 1 : code, signal, loadError, ms: Date.now() - started,
        tail: text.trim().split(/\r?\n/).slice(-14).join("\n").slice(-3000) });
    });
  });
}

(async () => {
  if (!fs.existsSync(path.join(repo, "dist", "index.html"))) throw new Error("Run npm run build first.");
  let failed = 0;
  for (const file of tests) {
    const name = file.replace(/-electron\.cjs$/, "");
    if (only.size && !only.has(name)) continue;
    const source = fs.readFileSync(path.join(repo, "tests", file), "utf8");
    const envName = source.match(/process\.env\.(BEICHEN_[A-Z0-9_]+_QA)\b/)?.[1];
    const prefix = source.match(/(beichen-[a-z0-9-]+-qa-)/)?.[1] ?? `beichen-${name}-qa-`;
    const reopen = [...new Set(source.match(/--[a-z-]*reopen\b/g) ?? [])].filter((flag) => source.includes(`"${flag}"`));
    const gpu = source.includes("require-RTX5080") ? ["--require-RTX5080"] : [];
    const env = { ...process.env, PATH: `${path.join(os.homedir(), ".pi", "agent", "bin")}${path.delimiter}${process.env.PATH}`,
      BEICHEN_EXPECT_WORKFLOW_GPU: GPU, BEICHEN_EXPECT_WORKTREE_GPU: GPU, BEICHEN_EXPECT_PREVIEW_GPU: GPU,
      BEICHEN_TEST_MCP_NODE: path.join(repo, "resources", "runtime", process.platform === "win32" ? "node.exe" : "node") };
    let dir;
    if (envName) {
      dir = fs.mkdtempSync(path.join(tmp, prefix));
      env[envName] = dir;
    }
    const usesElectronRuntime = /require\(["']electron["']\)|desktopFixture\(|launchVisualWorkbench\(|electron-harness/.test(source);
    const runtime = usesElectronRuntime ? electron : process.execPath;
    const entry = { env: envName, dir, phases: [] };
    entry.phases.push({ args: gpu, ...await run(file, gpu, env, runtime) });
    for (const flag of reopen) {
      if (entry.phases.at(-1).code !== 0) break;
      entry.phases.push({ args: [...gpu, flag], ...await run(file, [...gpu, flag], env, runtime) });
    }
    entry.ok = entry.phases.every((phase) => phase.code === 0);
    if (!entry.ok) failed++;
    results[name] = entry;
    fs.writeFileSync(out, JSON.stringify(results, null, 2));
    process.stdout.write(`${entry.ok ? "PASS" : "FAIL"} ${name} ${entry.phases.map((phase) => `${phase.code}/${Math.round(phase.ms / 1000)}s`).join(" ")}\n`);
  }
  process.stdout.write(`${Object.keys(results).length - failed} passed, ${failed} failed; results in ${out}\n`);
  process.exitCode = failed ? 1 : 0;
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
