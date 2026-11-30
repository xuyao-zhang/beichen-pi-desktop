"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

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
const { pickExpression } = require("./helpers/kit-select.cjs");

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

  // A user-installed toolchain outside Program Files, on the app's Path. AppContainers cannot read it by default.
  const toolchain = path.join(root, "user-tools", "node-bin");
  fs.mkdirSync(toolchain, { recursive: true });
  fs.copyFileSync(children.execFileSync("where.exe", ["node"], { encoding: "utf8", windowsHide: true }).split(/\r?\n/)[0], path.join(toolchain, "node.exe"));
  process.env.Path = toolchain + ";" + process.env.Path;
  report.toolchain = toolchain;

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
  // r3-safety: the permission picker is a menu (tests/fixtures/permission-picker.cjs).
  const { pickerState, pickMode } = require("./fixtures/permission-picker.cjs");
  const picker = (target) => evaluate(target, pickerState);
  const setMode = (target, mode) => evaluate(target, pickMode, mode);
  // Settings open from the command center in the Code workbench.
  const runCommand = async (label) => {
    await click(window, ".shell-command-button", null, "command center");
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

  // The lowest text contrast inside `selector`: each element with its own text against its first opaque background.
  const contrast = (target, selector) => evaluate(target, (query) => {
    const canvas = document.createElement("canvas").getContext("2d");
    const rgba = (value) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = "#000";
      canvas.fillStyle = value;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const luminance = ([r, g, b]) => [r, g, b].map((channel) => {
      const value = channel / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const background = (element) => {
      for (let node = element; node; node = node.parentElement) {
        const color = rgba(getComputedStyle(node).backgroundColor);
        if (color[3] > 0.95) return color;
      }
      return rgba(getComputedStyle(document.body).backgroundColor);
    };
    let lowest = { ratio: 99 };
    for (const element of document.querySelectorAll(query + " *")) {
      const own = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      const style = getComputedStyle(element);
      if (!own || style.visibility === "hidden" || style.display === "none" || element.closest("button:disabled")) continue;
      const [fg, bg] = [luminance(rgba(style.color)), luminance(background(element))];
      const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
      if (ratio < lowest.ratio) lowest = { ratio: Math.round(ratio * 100) / 100, text: element.textContent.trim().slice(0, 60), color: style.color };
    }
    return lowest;
  }, selector);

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
  await click(window, ".wb-settings-nav-row", "Permissions & safety", "Agent page (Safety)");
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
  assert.match(bypass.banner, /ends when 北辰 Pi restarts/);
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
  // Round 4: the run-context strip above the composer is the interface.runContext preference.
  await js(window, shellUi.setPreference("interface.runContext", true));
  const chip = () => evaluate(window, () => [...document.querySelectorAll(".wb-run-context .wb-run-chip")]
    .map((item) => [item.querySelector(".wb-run-chip-label")?.textContent, item.querySelector(".wb-run-chip-value")?.textContent])
    .find(([label]) => label === "Trust")?.[1] ?? null);
  assert.equal(await until(chip, Boolean, "trust chip"), "Undecided");
  await click(window, ".wb-run-chip button", null, "open the project inspector");
  const closedCard = await until(() => evaluate(window, () => document.querySelector(".wb-project-trust")?.innerText ?? ""), Boolean, "trust card before its details open");
  assert.doesNotMatch(closedCard, /\.pi\/|\.agents\/|npmCommand|no-approve|Beichen/, "the file names stay behind Details and no CLI words show");
  const card = await until(() => evaluate(window, () => { const d = document.querySelector(".wb-project-trust-details"); if (d && !d.open) d.open = true; return document.querySelector(".wb-project-trust")?.innerText ?? ""; }),
    (value) => value.includes("Skills (.pi/skills)") && value.includes("Project settings and packages") && !/no-approve|npmCommand|Beichen/.test(value), "trust card");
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
  await click(window, ".wb-settings-nav-row", "Permissions & safety", "Agent page for trust");
  await until(() => evaluate(window, () => document.querySelector(".wb-safety-trust")?.innerText ?? ""), (value) => value.includes("Trusted"), "trust listed");
  await capture(window, "safety-trust-charcoal-en.png", ".settings-panel");
  await click(window, ".wb-safety-trust button", "Revoke", "revoke trust");
  await until(() => evaluate(window, () => document.querySelector(".wb-safety-trust")), (value) => value === null, "trust revoked");
  await evaluate(window, () => { document.querySelector(".settings-layer")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true; });
  assert.equal(JSON.stringify(JSON.parse(fs.readFileSync(path.join(profile, "workbench", "project-trust.json"), "utf8")).folders), "{}");
  step("trust-revoked");

  // --- Sandbox tools: a user-installed toolchain needs read access; allowing it grants Beichen's toolchain capability. ---
  const acl = () => children.execFileSync(path.join(process.env.SystemRoot, "System32", "icacls.exe"), [toolchain], { encoding: "utf8", windowsHide: true });
  const toolRow = () => evaluate(window, (folder) => {
    const item = [...document.querySelectorAll(".wb-sandbox-list > li")]
      .find((row) => row.querySelector("code")?.textContent.toLowerCase() === folder.toLowerCase());
    return item ? { state: item.dataset.state, text: item.innerText } : { rows: document.querySelectorAll(".wb-sandbox-list > li").length,
      card: document.querySelector(".wb-sandbox-tools")?.innerText ?? null };
  }, toolchain);
  await runCommand("Settings");
  await click(window, ".wb-settings-nav-row", "Permissions & safety", "Agent page for sandbox tools");
  await until(() => evaluate(window, () => document.querySelector(".wb-sandbox-tools [role=status]")?.textContent ?? ""),
    (value) => value.includes("Checking which folders"), "sandbox tools loading state", 10_000).catch(() => undefined);
  const listed = await until(toolRow, (value) => value?.state === "needs-access", "toolchain listed", 60_000);
  assert.match(listed.text, /^node\b/);
  assert.match(listed.text, /Needs read access/);
  // The explanation is said once, above the list; a row is one compact line plus its folder, never a repeated paragraph.
  assert.doesNotMatch(listed.text, /never write/);
  const sandboxLayout = await evaluate(window, () => {
    const rows = [...document.querySelectorAll(".wb-sandbox-list > li")];
    const card = document.querySelector(".wb-sandbox-tools");
    return { legend: card?.querySelector(".wb-sandbox-legend")?.textContent ?? "", rows: rows.map((row) => Math.round(row.getBoundingClientRect().height)),
      labels: rows.map((row) => row.querySelector("strong")?.textContent ?? "") };
  });
  assert.match(sandboxLayout.legend, /never write/);
  assert.ok(sandboxLayout.rows.every((height) => height <= 96), "sandbox rows are compact: " + JSON.stringify(sandboxLayout.rows));
  assert.equal(new Set(sandboxLayout.labels).size, sandboxLayout.labels.length, "no two rows share a label: " + JSON.stringify(sandboxLayout.labels));
  const toolsBefore = await js(window, "window.beichen.safety.sandboxTools()");
  assert.equal(toolsBefore.inherit, "core");
  assert.match(toolsBefore.capabilitySid, /^S-1-15-3-1024(?:-\d+){8}$/);
  assert.equal(acl().includes(toolsBefore.capabilitySid), false);
  await click(window, ".wb-sandbox-list button", "Allow read access… · " + toolchain, "begin allow");
  await until(() => evaluate(window, () => document.activeElement?.textContent ?? ""), (value) => value === "Grant read access and allow", "grant button focused");
  await capture(window, "sandbox-tools-confirm-charcoal-en.png", ".wb-sandbox-tools");
  report.sandboxContrast = { charcoal: await contrast(window, ".wb-sandbox-tools") };
  assert.ok(report.sandboxContrast.charcoal.ratio >= 4.5, JSON.stringify(report.sandboxContrast));
  await click(window, ".wb-sandbox-list button", "Grant read access and allow", "grant read access");
  const allowed = await until(toolRow, (value) => value?.state === "allowed", "toolchain allowed", 60_000);
  assert.match(allowed.text, /Allowed/);
  assert.match(acl(), new RegExp(toolsBefore.capabilitySid.replaceAll("-", "\\-") + ":\\(OI\\)\\(CI\\)\\(RX\\)"));
  // Environment variables: choosing None is stored and read back by the main process.
  await click(window, ".wb-sandbox-mode input[value=none]", null, "inherit none");
  await until(() => js(window, "window.beichen.safety.sandboxTools().then((value) => value.inherit)"), (value) => value === "none", "inherit none stored", 60_000);
  await capture(window, "sandbox-tools-allowed-charcoal-en.png", ".wb-sandbox-tools");
  await click(window, ".wb-sandbox-list button", "Revoke · " + toolchain, "revoke toolchain");
  await until(toolRow, (value) => value?.state === "needs-access", "toolchain revoked", 60_000);
  assert.equal(acl().includes(toolsBefore.capabilitySid), false, "revoking removes the grant");
  await click(window, ".wb-sandbox-mode input[value=core]", null, "inherit core");
  await until(() => js(window, "window.beichen.safety.sandboxTools().then((value) => value.inherit)"), (value) => value === "core", "inherit core stored", 60_000);
  step("sandbox-tools", { contrast: report.sandboxContrast.charcoal.ratio });

  // --- r3-safety: permission rules, edited in Settings → Safety and applied to the running Pi's mode channel. ---
  const rulesView = () => evaluate(window, () => {
    const card = document.querySelector(".wb-permission-rules");
    return card ? { groups: Object.fromEntries([...card.querySelectorAll(".wb-permission-rule-group")].map((group) =>
      [group.dataset.effect, [...group.querySelectorAll("code")].map((code) => code.textContent)])),
      message: card.querySelector("[role=alert], [role=status]")?.textContent ?? null,
      busy: Boolean(card.querySelector("button[type=submit]")?.disabled) } : null;
  });
  const addRule = async (effect, rule) => {
    // The effect is a kit select: open its menu and click the row.
    await until(() => js(window, pickExpression(".wb-permission-rule-form .wb-select", effect)), Boolean, "choose the " + effect + " effect");
    return addRuleText(effect, rule);
  };
  const addRuleText = (effect, rule) => evaluate(window, (value) => {
    const card = document.querySelector(".wb-permission-rules");
    const input = card.querySelector(".wb-permission-rule-form input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value.rule);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }, { effect, rule }).then(() => click(window, ".wb-permission-rule-form button[type=submit]", null, "add rule " + rule));
  await until(rulesView, (value) => value && Object.values(value.groups).every((items) => items.length === 0), "empty rules card");
  await addRule("deny", "Edit(./private/**)");
  await until(rulesView, (value) => value?.groups.deny?.[0] === "Edit(private/**)", "deny rule listed");
  await addRule("allow", "PowerShell(Get-Date*)");
  await until(rulesView, (value) => value?.groups.allow?.[0] === "PowerShell(Get-Date*)", "allow rule listed");
  await addRule("ask", "Bash(rm -rf /)");
  const refusedRule = await until(rulesView, (value) => /not valid/.test(value?.message ?? ""), "invalid rule refused");
  const storedRules = await js(window, "window.beichen.safety.status().then((value) => value.permissionRules)");
  assert.deepEqual(storedRules, { deny: ["Edit(private/**)"], ask: [], allow: ["PowerShell(Get-Date*)"] });
  report.rulesContrast = { charcoal: await contrast(window, ".wb-permission-rules") };
  assert.ok(report.rulesContrast.charcoal.ratio >= 4.5, JSON.stringify(report.rulesContrast));
  // A6-P0-1: the Effect select is a quiet field, never an accent bar; only the submit button is primary.
  const effectLook = await evaluate(window, () => {
    const form = document.querySelector(".wb-permission-rule-form");
    const trigger = form.querySelector(".wb-select");
    const input = form.querySelector("input");
    const submit = form.querySelector("button[type=submit]");
    const accent = getComputedStyle(submit).backgroundColor;
    return { triggerBg: getComputedStyle(trigger).backgroundColor, inputBg: getComputedStyle(input).backgroundColor, submitBg: accent,
      triggerWidth: trigger.getBoundingClientRect().width, formWidth: form.getBoundingClientRect().width };
  });
  assert.notEqual(effectLook.triggerBg, effectLook.submitBg, "the Effect select is not accent-filled: " + JSON.stringify(effectLook));
  assert.ok(effectLook.triggerWidth < effectLook.formWidth * 0.75, "the Effect select is not a full-width bar: " + JSON.stringify(effectLook));
  await capture(window, "permission-rules-charcoal-en.png", ".wb-permission-rules");
  await click(window, ".wb-permission-rule-group button", null, "remove a rule");
  await until(rulesView, (value) => value?.groups.deny?.length === 0, "deny rule removed");
  await evaluate(window, () => { document.querySelector(".settings-layer")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return true; });
  await until(() => evaluate(window, () => !document.querySelector(".settings-panel")), Boolean, "settings closed after sandbox tools");
  step("permission-rules", { invalidMessage: refusedRule.message, contrast: report.rulesContrast.charcoal.ratio });

  // --- Chinese copy and the Parchment palette for the same surfaces. ---
  await until(() => setMode(window, "bypass"), Boolean, "select Bypass for copy checks");
  await until(() => picker(window), (value) => value?.value === "bypass" && value.banner, "Bypass for copy checks");
  await js(window, shellUi.setLocale("zh"));
  const zh = await until(() => picker(window), (value) => value?.banner?.includes("北辰 Pi 重启后自动结束"), "Chinese banner");
  report.bannerZh = zh.banner;
  await js(window, shellUi.setTone("parchment"));
  await until(() => js(window, shellUi.tone()), (value) => value === "parchment", "Paper active");
  await capture(window, "bypass-banner-parchment-zh.png", ".composer");
  await click(window, ".wb-bypass-banner button", "恢复手动审批", "leave Bypass in Chinese");
  await until(() => picker(window), (value) => value?.value === "manual" && !value.disabled, "Manual in Chinese");
  await runCommand("设置");
  await click(window, ".wb-settings-nav-row", "权限与安全", "Agent page in Chinese");
  await until(() => evaluate(window, () => document.querySelector(".wb-safety-settings")?.textContent ?? ""),
    (value) => value.includes("跳过逐项审批") && value.includes("已解锁"), "Chinese Safety tab");
  await until(() => evaluate(window, () => document.querySelector(".wb-sandbox-tools")?.innerText ?? ""),
    (value) => value.includes("沙箱中的工具与环境") && value.includes("需要读取权限") && value.includes("基本（推荐）"), "Chinese sandbox tools", 60_000);
  report.sandboxContrast.parchment = await contrast(window, ".wb-sandbox-tools");
  assert.ok(report.sandboxContrast.parchment.ratio >= 4.5, JSON.stringify(report.sandboxContrast));
  // r3-safety: the rules card in Chinese and Parchment.
  await until(() => evaluate(window, () => document.querySelector(".wb-permission-rules")?.textContent ?? ""),
    (value) => value.includes("权限规则") && value.includes("允许"), "Chinese rules card");
  report.rulesContrast.parchment = await contrast(window, ".wb-permission-rules");
  assert.ok(report.rulesContrast.parchment.ratio >= 4.5, JSON.stringify(report.rulesContrast));
  await capture(window, "permission-rules-parchment-zh.png", ".wb-permission-rules");
  await capture(window, "sandbox-tools-parchment-zh.png", ".wb-sandbox-tools");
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
