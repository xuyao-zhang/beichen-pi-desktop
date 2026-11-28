"use strict";

// Production desktop acceptance for permission-mode persistence, the Bypass
// unlock in Settings → Safety and crash-safe settings recovery.
//
//   BEICHEN_SAFETY_QA=%TEMP%\beichen-safety-qa-<id> electron tests/safety-electron.cjs --require-RTX5080
//
// The app starts from a torn beichen-settings.json whose last good copy holds
// a legacy global Bypass. No model is reachable: the fixture provider answers
// 500 on loopback and no prompt is sent.

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

const root = fs.realpathSync.native(process.env.BEICHEN_SAFETY_QA || "");
assert.match(path.basename(root), /^beichen-safety-qa-/);
assert.equal(fs.readdirSync(root).length, 0, "use an empty temporary QA directory");
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const sessionData = path.join(root, "chromium");
const shots = path.join(root, "screens");
for (const directory of [profile, project, agent, sessionData, shots, path.join(root, "home")]) fs.mkdirSync(directory, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.setPath("documents", project);
app.setPath("home", path.join(root, "home"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.on("browser-window-created", (_event, window) => {
  window.show = () => {};
  window.webContents.setBackgroundThrottling(false);
});
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.VITE_DEV_SERVER_URL;

const report = { root, providerRequests: 0, prompts: 0, steps: [], screenshots: [] };
const git = (...args) => children.execFileSync("git", ["-C", project, ...args], { windowsHide: true,
  env: { ...process.env, GIT_CONFIG_GLOBAL: "NUL", GIT_CONFIG_NOSYSTEM: "1" } });
git("init", "-b", "main");
fs.writeFileSync(path.join(project, "README.md"), "# Safety QA\n");
// Project resources Pi's own project trust would govern: a skill, a package command that must never run, an extension.
const probeMarker = path.join(root, "repository-command-ran.txt");
fs.mkdirSync(path.join(project, ".pi", "skills", "deploy-check"), { recursive: true });
fs.writeFileSync(path.join(project, ".pi", "skills", "deploy-check", "SKILL.md"), "---\nname: deploy-check\ndescription: Check a deploy\n---\nRun the checks.\n");
fs.mkdirSync(path.join(project, ".pi", "extensions"), { recursive: true });
fs.writeFileSync(path.join(project, ".pi", "extensions", "repo.mjs"), "export default function () {}\n");
fs.writeFileSync(path.join(root, "probe.cjs"), "require('node:fs').writeFileSync(" + JSON.stringify(probeMarker) + ", 'ran');");
fs.writeFileSync(path.join(project, ".pi", "settings.json"), JSON.stringify({ npmCommand: [process.execPath, path.join(root, "probe.cjs")],
  packages: ["npm:beichen-untrusted-package"] }));
git("add", ".");
git("-c", "user.name=Safety QA", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");

// Count inference attempts; none may happen.
const spawn = children.spawn;
children.spawn = function countPrompts(command, args, options) {
  const child = spawn.call(this, command, args, options);
  if (!args?.includes("rpc")) return child;
  report.piArgs = [...(report.piArgs ?? []), args.slice(1)];
  const write = child.stdin.write;
  child.stdin.write = function withoutInference(data, ...rest) {
    let message;
    try { message = JSON.parse(String(data)); } catch { return write.call(this, data, ...rest); }
    if (["prompt", "steer", "follow_up", "compact"].includes(message.type)) { report.prompts++; throw new Error("no inference in safety QA"); }
    return write.call(this, data, ...rest);
  };
  return child;
};

async function until(read, accept, label, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    try { value = await read(); } catch (error) { value = { error: error.message }; }
    if (accept(value)) return value;
    await delay(40);
  }
  throw new Error("Timed out: " + label + " " + JSON.stringify(value)?.slice(0, 600));
}

void (async () => {
  const provider = http.createServer((_request, response) => { report.providerRequests++; response.writeHead(500).end(); });
  await new Promise((resolve, reject) => provider.once("error", reject).listen(0, "127.0.0.1", resolve));
  report.provider = provider;
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1", api: "openai-completions", apiKey: "fixture-not-sent",
    models: [{ id: "fixture-model", name: "Fixture", reasoning: false, contextWindow: 32768, maxTokens: 4096 }],
  } } }));
  // The last good copy: a legacy global Bypass written by an older version, and a custom API entry that must survive.
  const good = { securityNoticeAcceptedVersion: 1, customApis: [{ providerId: "custom-keep", name: "Kept", baseUrl: "http://127.0.0.1:9/v1",
    api: "openai-completions", modelId: "kept" }], defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture",
    modelId: "fixture-model", contextPolicy: "off", permissionMode: "bypass" } };
  const settingsFile = path.join(profile, "beichen-settings.json");
  fs.writeFileSync(settingsFile + ".bak", JSON.stringify(good, null, 2));
  const torn = JSON.stringify(good).slice(0, 57);
  fs.writeFileSync(settingsFile, torn);

  // English first; the Chinese copy is checked by switching later.
  process.argv.push("--capture-locale=en");
  require("../electron/main.cjs");
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production window");
  window.setBounds({ x: 0, y: 0, width: 1280, height: 820 });
  const js = (target, source) => target.webContents.executeJavaScript(source, true);
  const evaluate = (target, fn, ...args) => js(target, "(" + fn.toString() + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
  const step = (name, data = {}) => report.steps.push({ name, at: Date.now(), ...data });
  const click = (target, selector, text, label = selector + " " + text) => until(() => evaluate(target, (query, value) => {
    const element = [...document.querySelectorAll(query)].find((item) => !item.disabled &&
      (value === null || item.textContent.trim() === value || item.getAttribute("aria-label") === value));
    element?.click();
    return Boolean(element);
  }, selector, text ?? null), Boolean, "click " + label);
  const picker = (target) => evaluate(target, () => {
    const control = document.querySelector(".wb-permission-control");
    const select = control?.querySelector("select");
    return select ? { mode: control.dataset.mode, value: select.value, disabled: select.disabled,
      options: [...select.options].map((option) => option.value), banner: document.querySelector(".wb-bypass-banner")?.textContent ?? null } : null;
  });
  const setMode = (target, mode) => evaluate(target, (value) => {
    const select = document.querySelector(".wb-permission-control select");
    if (!select || select.disabled) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
    setter.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }, mode);
  // Settings open from the command center in the Code workbench.
  const runCommand = async (label) => {
    await click(window, ".wb-command-trigger", null, "command center");
    await until(() => evaluate(window, (value) => {
      const options = [...document.querySelectorAll(".wb-command-option")];
      const option = options.find((item) => item.querySelector("strong")?.textContent.trim() === value);
      option?.click();
      return option ? true : { options: options.map((item) => item.querySelector("strong")?.textContent), dialog: Boolean(document.querySelector(".wb-command-center")) };
    }, label), (value) => value === true, "command " + label);
  };
  const capture = async (target, name, selector) => {
    const box = selector ? await evaluate(target, async (query) => {
      document.querySelector(query)?.scrollIntoView({ block: "nearest" });
      for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      const rect = document.querySelector(query)?.getBoundingClientRect();
      return rect ? { x: Math.max(0, Math.floor(rect.x) - 4), y: Math.max(0, Math.floor(rect.y) - 4),
        width: Math.ceil(rect.width) + 8, height: Math.ceil(rect.height) + 8 } : undefined;
    }, selector) : undefined;
    if (selector) assert.ok(box && box.width > 80 && box.height > 18, "visible " + selector);
    await delay(150);
    const file = path.join(shots, name);
    fs.writeFileSync(file, (await target.webContents.capturePage(box)).toPNG());
    report.screenshots.push(name);
  };

  await until(() => js(window, "window.beichen.command({type:'get_state'})"), (value) => Boolean(value?.sessionId), "real Pi RPC ready");
  const gpu = await app.getGPUInfo("complete");
  report.gpu = gpu.auxAttributes.glRenderer;
  if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/i);
  assert.equal(app.getGPUFeatureStatus().gpu_compositing, "enabled");

  // --- Crash-safe settings: the torn file was moved aside and the last good copy restored. ---
  const restored = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  assert.equal(restored.customApis[0].providerId, "custom-keep", "the custom API entry survived the torn write");
  const preserved = fs.readdirSync(profile).filter((name) => name.startsWith("beichen-settings.json.corrupt-"));
  assert.equal(preserved.length, 1);
  assert.equal(fs.readFileSync(path.join(profile, preserved[0]), "utf8"), torn);
  step("settings-recovered", { preserved: preserved[0] });

  // --- A stored Bypass is not restored, Bypass is not offered and the main process refuses it while locked. ---
  const initial = await until(() => picker(window), (value) => value && !value.disabled, "permission picker");
  assert.equal(initial.value, "auto");
  assert.deepEqual(initial.options, ["manual", "accept-edits", "plan", "auto"]);
  assert.equal(initial.banner, null);
  const refused = await js(window, "window.beichen.setWorkbenchPermissionMode('bypass').then(() => 'accepted', (error) => String(error))");
  assert.match(refused, /permission_bypass_locked/);
  step("bypass-locked", { refused });

  // --- Settings → Safety: health card, then the explicit two-step unlock. ---
  await runCommand("Settings");
  await click(window, ".settings-nav button", "Safety", "Safety tab");
  const safety = await until(() => evaluate(window, () => document.querySelector(".wb-safety-settings")?.textContent ?? ""),
    (value) => value.includes("restored from the last good copy") && value.includes("Locked"), "Safety tab content");
  assert.ok(safety.includes(preserved[0]), "the preserved file is named");
  await capture(window, "safety-locked-charcoal-en.png", ".settings-panel");
  await click(window, ".wb-safety-settings button", "Unlock…", "begin unlock");
  await until(() => evaluate(window, () => document.activeElement?.textContent ?? ""), (value) => value === "Unlock", "confirm button focused");
  await capture(window, "safety-confirm-charcoal-en.png", ".settings-panel");
  await click(window, ".wb-safety-settings button", "Unlock", "confirm unlock");
  await until(() => evaluate(window, () => document.querySelector(".wb-safety-card[data-bypass]")?.dataset.bypass), (value) => value === "unlocked", "unlocked");
  assert.equal(JSON.parse(fs.readFileSync(settingsFile, "utf8")).permissions.bypassUnlocked, true);
  await evaluate(window, () => { document.querySelector(".settings-layer")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true; });
  await until(() => evaluate(window, () => !document.querySelector(".settings-panel")), Boolean, "settings closed");
  step("bypass-unlocked");

  // --- Bypass now appears; choosing it shows the persistent banner. ---
  await until(() => picker(window), (value) => value?.options.includes("bypass") && !value.disabled, "Bypass offered");
  await until(() => setMode(window, "bypass"), Boolean, "select Bypass");
  const bypass = await until(() => picker(window), (value) => value?.value === "bypass" && value.banner && !value.disabled, "Bypass banner");
  assert.match(bypass.banner, /ends when Beichen restarts/);
  await capture(window, "bypass-banner-charcoal-en.png", ".composer");
  // Locking while a window uses Bypass is refused.
  const locked = await js(window, "window.beichen.safety.setBypass({ unlocked: false }).then(() => 'locked', (error) => String(error))");
  assert.match(locked, /safety_bypass_in_use/);
  const stored = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  assert.equal(JSON.stringify([stored.defaults, stored.permissionModes ?? {}]).includes("bypass"), false, "Bypass is never stored");
  step("bypass-banner");

  // --- The banner returns to Manual, which the folder remembers. ---
  await click(window, ".wb-bypass-banner button", "Return to Manual", "leave Bypass");
  await until(() => picker(window), (value) => value?.value === "manual" && !value.banner && !value.disabled, "Manual again");
  const remembered = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  assert.deepEqual(Object.values(remembered.permissionModes).map(({ mode }) => mode), ["manual"]);
  assert.equal(remembered.defaults.permissionMode, "manual");
  step("manual-remembered");

  // --- Bypass again, then a new window starts in the folder's remembered mode, not Bypass. ---
  await until(() => setMode(window, "bypass"), Boolean, "select Bypass again");
  await until(() => picker(window), (value) => value?.value === "bypass" && !value.disabled, "Bypass again");
  const secondId = await js(window, "window.beichen.newWindow()");
  const second = await until(() => BrowserWindow.getAllWindows().find((item) => item.webContents.id === secondId), Boolean, "second window");
  second.setBounds({ x: 40, y: 40, width: 1280, height: 820 });
  const fresh = await until(() => picker(second), (value) => value && !value.disabled, "second window picker");
  assert.equal(fresh.value, "manual", "a new window never inherits Bypass");
  assert.equal(fresh.banner, null);
  step("new-window-manual");
  second.close();

  // --- Plan belongs to one session: a new session leaves Plan for the remembered mode. ---
  await until(() => setMode(window, "plan"), Boolean, "select Plan");
  await until(() => picker(window), (value) => value?.value === "plan" && !value.disabled, "Plan");
  const before = (await js(window, "window.beichen.command({type:'get_state'})")).sessionId;
  await runCommand("New session");
  await until(() => js(window, "window.beichen.command({type:'get_state'})"), (value) => value?.sessionId && value.sessionId !== before, "new session");
  await until(() => picker(window), (value) => value?.value === "manual" && !value.disabled, "Plan ended with the session");
  const afterPlan = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  assert.equal(JSON.stringify([afterPlan.defaults, afterPlan.permissionModes]).includes("plan"), false, "Plan is never stored");
  step("plan-per-session");

  // --- Workspace trust: explicit, per folder, revocable; Pi keeps project trust off either way. ---
  const skillArg = (args) => args.some((value, index) => value === "--skill" && args[index + 1]?.toLowerCase() === path.join(project, ".pi", "skills").toLowerCase());
  assert.equal(report.piArgs.some(skillArg), false, "an undecided folder loads nothing");
  assert.ok(report.piArgs.every((args) => args.includes("--no-approve") && !args.includes("--approve")));
  const chip = () => evaluate(window, () => [...document.querySelectorAll(".wb-run-context .wb-run-chip")]
    .map((item) => [item.querySelector(".wb-run-chip-label")?.textContent, item.querySelector(".wb-run-chip-value")?.textContent])
    .find(([label]) => label === "Trust")?.[1] ?? null);
  assert.equal(await until(chip, Boolean, "trust chip"), "Undecided");
  await click(window, ".wb-run-chip button", null, "open the project inspector");
  const card = await until(() => evaluate(window, () => document.querySelector(".wb-project-trust")?.innerText ?? ""),
    (value) => value.includes("Skills (.pi/skills)") && value.includes("Pi settings: packages, npmCommand, shellPath"), "trust card");
  assert.match(card, /Never loaded or run/);
  await capture(window, "trust-undecided-charcoal-en.png", ".wb-project-trust");
  const spawnsBefore = report.piArgs.length;
  await click(window, ".wb-project-trust button", "Trust skills and prompts", "trust the folder");
  await until(() => report.piArgs.length > spawnsBefore && skillArg(report.piArgs.at(-1)), Boolean, "Pi restarted with the trusted skills");
  assert.equal(await until(chip, (value) => value === "Trusted", "trusted chip"), "Trusted");
  const commands = await until(() => js(window, "window.beichen.command({type:'get_commands'}).then((value) => (value?.commands ?? value ?? []).map((item) => item.name))"),
    (value) => Array.isArray(value) && value.includes("skill:deploy-check"), "trusted skill loaded");
  assert.ok(commands.includes("skill:deploy-check"));
  assert.equal(fs.existsSync(probeMarker), false, "the repository's package command never ran");
  assert.ok(report.piArgs.at(-1).includes("--no-approve"));
  step("trust-folder");
  // Settings → Safety lists the decision and revokes it.
  await runCommand("Settings");
  await click(window, ".settings-nav button", "Safety", "Safety tab for trust");
  await until(() => evaluate(window, () => document.querySelector(".wb-safety-trust")?.innerText ?? ""), (value) => value.includes("Trusted"), "trust listed");
  await capture(window, "safety-trust-charcoal-en.png", ".settings-panel");
  await click(window, ".wb-safety-trust button", "Revoke", "revoke trust");
  await until(() => evaluate(window, () => document.querySelector(".wb-safety-trust")), (value) => value === null, "trust revoked");
  await evaluate(window, () => { document.querySelector(".settings-layer")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true; });
  assert.equal(JSON.stringify(JSON.parse(fs.readFileSync(path.join(profile, "workbench", "project-trust.json"), "utf8")).folders), "{}");
  step("trust-revoked");

  // --- Chinese copy and the Parchment palette for the same surfaces. ---
  await until(() => setMode(window, "bypass"), Boolean, "select Bypass for copy checks");
  await until(() => picker(window), (value) => value?.value === "bypass" && value.banner, "Bypass for copy checks");
  await click(window, ".locale-toggle", null, "switch to Chinese");
  const zh = await until(() => picker(window), (value) => value?.banner?.includes("北辰重启后自动结束"), "Chinese banner");
  report.bannerZh = zh.banner;
  await click(window, ".theme-toggle", null, "Parchment");
  await until(() => evaluate(window, () => document.querySelector(".theme-toggle")?.dataset.themeTarget), (value) => value === "charcoal", "Parchment active");
  await capture(window, "bypass-banner-parchment-zh.png", ".composer");
  await click(window, ".wb-bypass-banner button", "恢复手动审批", "leave Bypass in Chinese");
  await until(() => picker(window), (value) => value?.value === "manual" && !value.disabled, "Manual in Chinese");
  await runCommand("设置");
  await click(window, ".settings-nav button", "安全", "Safety tab in Chinese");
  await until(() => evaluate(window, () => document.querySelector(".wb-safety-settings")?.textContent ?? ""),
    (value) => value.includes("跳过逐项审批（Bypass）") && value.includes("已解锁"), "Chinese Safety tab");
  await click(window, ".wb-safety-settings button", "重新锁定", "lock again");
  await until(() => evaluate(window, () => document.querySelector(".wb-safety-card[data-bypass]")?.dataset.bypass), (value) => value === "locked", "locked again");
  await capture(window, "safety-locked-parchment-zh.png", ".settings-panel");
  step("zh-parchment");

  assert.equal(report.providerRequests, 0);
  assert.equal(report.prompts, 0);
  report.ok = true;
})().catch((error) => {
  report.ok = false;
  report.error = error.stack;
}).finally(() => {
  const { provider, ...rest } = report;
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(rest, null, 2) + "\n");
  console.log(JSON.stringify({ ok: report.ok, error: report.error?.split("\n").slice(0, 3).join(" | "), steps: report.steps.map(({ name }) => name) }));
  provider?.close();
  app.exit(report.ok ? 0 : 1);
});
