// Launch smoke for the packaged Windows build (V14).
//
// Starts release/win-unpacked/北辰 Pi.exe with a fresh profile, Pi agent directory and project inside one
// empty %TEMP% directory, answers its single prompt from a loopback OpenAI-compatible fixture, and checks
// that the reply arrived through the packaged Pi RPC child, that the profile stayed inside the temp
// directory and that no process from the run is left behind. No real provider is contacted.
//
//   node tests/packaged-launch-smoke.mjs [release\win-unpacked]
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { createScriptedOpenAI, lastUserText } = require("./fixtures/scripted-openai.cjs");

const repository = path.resolve(import.meta.dirname, "..");
const unpacked = path.resolve(process.argv[2] ?? path.join(repository, "release", "win-unpacked"));
const exe = path.join(unpacked, "北辰 Pi.exe");
assert.ok(fs.statSync(exe, { throwIfNoEntry: false })?.isFile(), `packaged executable missing: ${exe}`);

const temp = fs.realpathSync.native(os.tmpdir());
const root = fs.mkdtempSync(path.join(temp, "beichen-packaged-smoke-"));
const dirs = Object.fromEntries(["appdata", "localappdata", "home", "agent", "project", "out"].map((name) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  return [name, dir];
}));
execFileSync("git", ["init", "-q"], { cwd: dirs.project });
fs.mkdirSync(path.join(dirs.home, "Documents"), { recursive: true });
fs.writeFileSync(path.join(dirs.project, "README.md"), "# Packaged smoke\n");

const reply = "北辰 Pi RPC 正常";
const fixture = createScriptedOpenAI({
  model: "smoke-model",
  async plan(request) {
    return { label: "smoke", steps: [{ text: lastUserText(request.body).includes("北辰 Pi RPC") ? reply : "unexpected prompt" }] };
  },
});
await fixture.start();

fs.writeFileSync(path.join(dirs.agent, "models.json"), JSON.stringify({ providers: { fixture: {
  baseUrl: fixture.baseUrl, api: "openai-completions", apiKey: "loopback-fixture",
  models: [{ id: "smoke-model", name: "Smoke fixture", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 }],
} } }));
fs.writeFileSync(path.join(dirs.agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "smoke-model", defaultThinkingLevel: "off" }));
// Windows resolves the profile through known folders, not %APPDATA%, so the run names its own profile folder.
const profile = path.join(dirs.appdata, "beichen-pi-desktop");
fs.mkdirSync(profile, { recursive: true });
fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
  defaults: { cwd: dirs.project, surface: "codex", profile: "codex", provider: "fixture", modelId: "smoke-model", thinkingLevel: "off",
    contextPolicy: "off", permissionMode: "manual" } }));

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(BEICHEN_|PI_|ELECTRON_|VITE_)/i.test(name)));
Object.assign(env, { APPDATA: dirs.appdata, LOCALAPPDATA: dirs.localappdata, USERPROFILE: dirs.home, HOME: dirs.home,
  PI_CODING_AGENT_DIR: dirs.agent, PI_OFFLINE: "1" });
const output = path.join(dirs.out, "smoke.png");
const started = Date.now();
const child = spawn(exe, [`--user-data-dir=${profile}`, `--smoke-output=${output}`], { cwd: dirs.project, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
child.stdout.on("data", (chunk) => { log += chunk; });
child.stderr.on("data", (chunk) => { log += chunk; });
const exit = await new Promise((resolve) => {
  const timer = setTimeout(() => { child.kill(); resolve({ code: null, timedOut: true }); }, 240_000);
  child.on("exit", (code) => { clearTimeout(timer); resolve({ code, timedOut: false }); });
});
await fixture.close();

// Nothing started from this run may still be alive (Electron helpers or the Pi RPC child).
await new Promise((resolve) => setTimeout(resolve, 1500));
const leftovers = execFileSync("powershell", ["-NoProfile", "-Command",
  `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${root.replaceAll("'", "''")}') } | ForEach-Object { $_.ProcessId }`],
  { encoding: "utf8" }).split(/\s+/).filter(Boolean);

const report = { root, exe, exit, ms: Date.now() - started, requests: fixture.requests.map(({ model, label, url }) => ({ model, label, url })), leftovers };
try {
  assert.equal(exit.timedOut, false, "the packaged app finished its smoke run");
  assert.equal(exit.code, 0, log.slice(-2000));
  const result = JSON.parse(fs.readFileSync(`${output}.json`, "utf8"));
  report.result = result;
  assert.equal(result.success, true, result.error);
  assert.equal(result.lastAssistantText, reply);
  assert.equal(result.provider, "fixture");
  assert.equal(result.model, "smoke-model");
  assert.ok(fs.statSync(output).size > 10_000, "a real window capture was written");
  assert.ok(fixture.requests.length >= 1 && fixture.requests.every((request) => request.model === "smoke-model"));
  assert.ok(fs.existsSync(path.join(profile, "workbench")), "the packaged app used the isolated profile");
  assert.deepEqual(leftovers, []);
  report.ok = true;
} catch (error) {
  report.ok = false;
  report.error = error.stack;
} finally {
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ok: report.ok, root, ms: report.ms, requests: report.requests.length, error: report.error?.split("\n")[0] }));
  process.exitCode = report.ok ? 0 : 1;
}
