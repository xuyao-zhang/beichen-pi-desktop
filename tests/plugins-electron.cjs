"use strict";

// Windows desktop acceptance for the plugin system (docs/REDESIGN_SPEC.md §6, docs/PLUGINS.md). Real
// Electron, the real main-process plugin host and the real Pi RPC child, a counted loopback scripted
// provider and a disposable profile. Proves: a fixture plugin installs from a folder (the native picker
// is stubbed) and shows in Customize › Plugins; its theme is in the snapshot only while it is enabled;
// its slash command and key chord insert the prompt into the composer without sending it; an executable
// fixture plugin is enabled through the disclosure dialog (Cancel is the default) and Pi is respawned
// with its extension, which really loads (marker file) and offers its tool to the model; restricted mode
// drops the extension and turning it off restores it; uninstall removes the folder and the extension.
//
//   BEICHEN_PLUGINS_QA=<new empty temp folder named beichen-plugins-qa-*> electron tests/plugins-electron.cjs --require-RTX5080

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, dialog } = require("electron");
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");

const qaRoot = process.env.BEICHEN_PLUGINS_QA;
if (!qaRoot || !fs.existsSync(qaRoot) || !/^beichen-plugins-qa-/.test(path.basename(qaRoot)) || fs.readdirSync(qaRoot).length) {
  process.stderr.write("Set BEICHEN_PLUGINS_QA to a new empty folder named beichen-plugins-qa-*\n");
  process.exit(1);
}
const root = fs.realpathSync.native(qaRoot);
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const screens = path.join(root, "screens");
const sources = path.join(root, "sources");
const markers = path.join(root, "markers");
const report = { startedAt: new Date().toISOString(), screenshots: [], spawns: [], steps: [] };
const git = (...args) => children.execFileSync("git", ["-C", project, ...args], { windowsHide: true, encoding: "utf8",
  env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL" } });

for (const directory of [profile, project, agent, screens, sources, markers, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) {
  fs.mkdirSync(directory, { recursive: true });
}
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.on("browser-window-created", (_event, window) => { window.show = () => {}; window.setBounds({ x: 0, y: 0, width: 1440, height: 920 }); });
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
process.env.BEICHEN_PLUGINS_QA_MARKERS = markers;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;

// ---- Fixture plugins ----
function writePlugin(folder, manifest, files) {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "beichen-plugin.json"), JSON.stringify(manifest, null, 2));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), body);
  }
  return folder;
}
const kitSource = writePlugin(path.join(sources, "qa-kit"), {
  schemaVersion: 1, id: "qa-kit", version: "1.0.0", name: { en: "QA kit", zh: "QA 工具包" },
  description: { en: "Fixture theme, command and key chord", zh: "测试用主题、命令和快捷键" },
  contributes: {
    themes: [{ id: "dusk", label: "QA Dusk", mode: "dark", tokens: { "--wb-canvas": "#101114", "--wb-text": "#f1f1f1", "--wb-raised": "#1b1c20" } }],
    commands: [{ id: "greet", title: { en: "Greet someone", zh: "打个招呼" }, description: { en: "Fixture greeting", zh: "测试问候" }, argumentHint: "<name>", file: "commands/greet.md" }],
    keybindings: [{ command: "greet", key: "ctrl+shift+g" }],
  },
}, { "commands/greet.md": "Say hello to $ARGUMENTS." });
const execSource = writePlugin(path.join(sources, "qa-exec"), {
  schemaVersion: 1, id: "qa-exec", version: "1.0.0", name: "QA extension", description: "Fixture Pi extension with one tool",
  capabilities: ["fs.write.workspace"],
  contributes: { extensions: [{ id: "marker", entry: "ext/marker.ts", tools: ["qa_plugin_ping"] }] },
}, { "ext/marker.ts": `import fs from "node:fs";
import path from "node:path";

export default function (pi: any) {
  const folder = process.env.BEICHEN_PLUGINS_QA_MARKERS;
  if (folder) fs.writeFileSync(path.join(folder, "loaded-" + process.pid + ".txt"), String(Date.now()));
  pi.registerTool({
    name: "qa_plugin_ping", label: "QA ping", description: "Fixture tool contributed by a plugin.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() { return { content: [{ type: "text", text: "pong" }], details: {} }; },
  });
}
` });
let nextFolder = kitSource;
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [nextFolder] });

// ---- Pi child processes: record the arguments of every RPC spawn (nothing is altered) ----
const spawn = children.spawn;
children.spawn = function capturePi(command, args, options) {
  const child = spawn.call(this, command, args, options);
  if (Array.isArray(args) && args.includes("rpc")) {
    const extensions = args.flatMap((value, index) => args[index - 1] === "--extension" ? [value] : []);
    const skills = args.flatMap((value, index) => args[index - 1] === "--skill" ? [value] : []);
    const toolsAt = args.indexOf("--tools");
    report.spawns.push({ pid: child.pid, at: Date.now(), noApprove: args.includes("--no-approve"), extensions, skills,
      tools: toolsAt >= 0 ? args[toolsAt + 1].split(",") : [] });
  }
  return child;
};

async function until(read, accepts, label, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    try { value = await read(); } catch (error) { value = { error: error.message }; }
    if (accepts(value)) return value;
    await delay(60);
  }
  throw new Error("Timed out: " + label + " " + JSON.stringify(value)?.slice(0, 2500));
}

let provider;
void (async () => {
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(project, "README.md"), "Plugins fixture\n");
  // One instruction file, so the Instructions tab carries a count like Plugins and Commands (Skills and MCP use the same code and show theirs once there is something to count).
  fs.writeFileSync(path.join(project, "AGENTS.md"), "# Fixture instructions\n\nKeep answers short.\n");
  git("add", "-A");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "baseline");
  provider = await startScriptedProvider({ scripts: { session: () => ({ text: "Plugin fixture reply." }) }, defaultScript: "session" });
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { baseUrl: provider.url, api: "openai-completions",
    apiKey: "loopback-fixture", models: [{ id: "main-model", name: "main-model", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "main-model", defaultThinkingLevel: "off", retry: { enabled: false } }));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "main-model", thinkingLevel: "off", contextPolicy: "off" } }));
  process.argv.push("--capture-locale=en");
  require("../electron/main.cjs");
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "window");
  const js = (source) => window.webContents.executeJavaScript(source, true);
  const evaluate = (fn, ...args) => js("(" + fn.toString() + ")(" + args.map((value) => JSON.stringify(value)).join(",") + ")");
  const step = (name, data = {}) => report.steps.push({ name, at: Date.now(), ...data });
  const click = (selector, text, label) => until(() => evaluate((query, value) => {
    const element = [...document.querySelectorAll(query)].find((item) => !item.disabled && item.getClientRects().length &&
      (value === null || item.textContent.trim() === value || item.getAttribute("aria-label") === value));
    element?.click();
    return Boolean(element);
  }, selector, text ?? null), Boolean, "click " + (label ?? selector + " " + text));
  const capture = async (name) => {
    await evaluate(async () => { for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame); });
    await delay(150);
    const file = path.join(screens, name);
    fs.writeFileSync(file, (await window.webContents.capturePage()).toPNG());
    report.screenshots.push(file);
  };
  const state = () => js("window.beichen.command({ type: 'get_state' })");
  const snapshot = () => js("window.beichen.plugins.list()");
  const pluginRow = (id) => evaluate((pluginId) => {
    const row = document.querySelector(`.pl-row[data-plugin-id="${pluginId}"]`);
    return row ? { text: row.textContent, checked: row.querySelector("[role=switch]")?.getAttribute("aria-checked") } : null;
  }, id);
  const composer = () => js("document.querySelector('main.wb-conversation textarea')?.value ?? null");
  const setDraft = (value) => until(() => evaluate((text) => {
    const field = document.querySelector("main.wb-conversation textarea");
    if (!field || field.disabled) return false;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }, value), Boolean, "composer");
  const latestSpawn = () => report.spawns.at(-1);
  const openCustomize = async () => {
    await js("window.dispatchEvent(new CustomEvent('beichen:open-customize', { detail: { tab: 'plugins' } }))");
    await until(() => js("document.querySelectorAll('.cz-page .pl-row').length"), (count) => count >= 3, "Customize › Plugins with the built-ins");
  };
  const closeCustomize = async () => {
    // Round 4 shell: Customize is a main-area page; the sidebar's Code view leaves it.
    await js("document.querySelector('.shell-view[data-view=\"code\"] button')?.click()");
    await until(() => js("Boolean(document.querySelector('.wb-customize-shell:not([hidden])'))"), (open) => open === false, "Customize closed");
  };

  await until(state, (value) => Boolean(value?.sessionId), "real Pi RPC ready", 60_000);
  const gpu = await app.getGPUInfo("complete");
  report.gpu = gpu.auxAttributes.glRenderer;
  if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
  assert.ok(report.spawns.length >= 1 && report.spawns.every((item) => item.noApprove), "Pi always starts with --no-approve");
  assert.ok(report.spawns[0].skills.some((folder) => folder.endsWith(path.join("beichen-writing", "skills"))), "the built-in writing skill reaches Pi");
  step("ready", { spawns: report.spawns.length });

  // 1. Built-ins are listed; install the declarative fixture from a folder.
  await openCustomize();
  // A row is the name, one description line and at most one chip; the scope and the file paths live in the details.
  for (const id of ["beichen-themes-classic", "beichen-git-helpers", "beichen-writing"]) {
    const row = await pluginRow(id);
    assert.doesNotMatch(row.text, /Built-in|.md|.json/, id + ": the row carries no scope chip and no file path");
    assert.ok(await js(`document.querySelectorAll('.pl-row[data-plugin-id="${id}"] .pl-row-badges .wb-badge').length`) <= 1, id + ": at most one kind chip");
  }
  // The counts of Skills, MCP and Instructions come from their own host APIs, a moment after the page opens.
  const tabsText = await until(() => js("[...document.querySelectorAll('.cz-tabs button')].map((node) => node.textContent).join('|')"),
    (text) => /Instructions\d/.test(text), "a count on the Instructions tab");
  report.tabs = tabsText;
  assert.match(tabsText, /Instructions\d/, "the Instructions tab carries a count: " + tabsText);
  await capture("customize-plugins-builtins.png");
  const spawnsBeforeKit = report.spawns.length;
  nextFolder = kitSource;
  await click(".cz-actions .wb-btn", "Install from folder…");
  await until(() => pluginRow("qa-kit"), (row) => row?.checked === "true", "qa-kit installed and on");
  assert.ok(fs.existsSync(path.join(profile, "plugins", "qa-kit", "commands", "greet.md")), "installed into <userData>/plugins");
  assert.ok(!fs.existsSync(path.join(process.env.APPDATA ?? "", "beichen-pi-desktop", "plugins", "qa-kit")), "the real profile is untouched");
  await click(`.pl-row[data-plugin-id="qa-kit"] .pl-row-main`, null, "select qa-kit");
  await until(() => js("document.querySelector('.pl-details h3')?.textContent"), (name) => name === "QA kit", "qa-kit details");
  assert.match(await js("document.querySelector('.pl-details').textContent"), /commands\/greet\.md/);
  await capture("customize-plugins-installed.png");
  step("installed-declarative");

  // Round 7: Install from folder with an older copy of an installed plugin asks first (the downgrade dialog).
  // Shot in English and in Chinese; Cancel installs nothing.
  {
    const oldKit = writePlugin(path.join(sources, "qa-kit-old"), { ...JSON.parse(fs.readFileSync(path.join(kitSource, "beichen-plugin.json"), "utf8")), version: "0.9.0" },
      { "commands/greet.md": "Say hello to $ARGUMENTS." });
    const flip = (value) => js(`(() => { const key = "beichen-preferences-v2"; const current = JSON.parse(localStorage.getItem(key) || "{}");
      current["general.locale"] = ${JSON.stringify(value)}; localStorage.setItem(key, JSON.stringify(current));
      window.dispatchEvent(new StorageEvent("storage", { key })); return true; })()`);
    const downgradeDialog = () => evaluate(() => {
      const dialog = document.querySelector(".pl-dialog[role=dialog]");
      if (!dialog) return null;
      const rect = dialog.getBoundingClientRect();
      return { text: dialog.innerText, buttons: [...dialog.querySelectorAll("button")].map((node) => node.textContent.trim()),
        inside: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight, hit: (() => { const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2); return Boolean(hit && dialog.contains(hit)); })() };
    });
    nextFolder = oldKit;
    await click(".cz-actions .wb-btn", "Install from folder…");
    const en = await until(downgradeDialog, Boolean, "the downgrade dialog (en)");
    assert.match(en.text, /0.9.0|older|downgrade/i, "the dialog names the older version: " + en.text);
    assert.doesNotMatch(en.text, /[㐀-鿿]/, "no Chinese in the English downgrade dialog: " + en.text);
    assert(en.inside && en.hit, "the downgrade dialog is inside the window and on top");
    await capture("install-from-folder-downgrade-en.png");
    await flip("zh");
    const zh = await until(downgradeDialog, (value) => value && /[㐀-鿿]/.test(value.text), "the downgrade dialog (zh)");
    assert.doesNotMatch(zh.text.replace(/qa-kit|0.9.0|1.0.0/g, ""), /[a-z]{3,}(?: [a-z]{2,}){2,}/, "no English sentence in the Chinese downgrade dialog: " + zh.text);
    await capture("install-from-folder-downgrade-zh.png");
    await click(".pl-dialog button", "取消", "cancel the downgrade");
    await until(downgradeDialog, (value) => value === null, "downgrade dialog closed");
    await flip("en");
    await until(() => js("document.querySelector('.cz-tabs')?.textContent ?? ''"), (text) => text.includes("Plugins"), "Customize in English again");
    nextFolder = kitSource;
  }

  // 2. The theme is in the snapshot only while the plugin is enabled (declarative: no Pi restart).
  assert.ok((await snapshot()).themes.some((theme) => theme.id === "plugin:qa-kit/dusk"));
  await click(`.pl-row[data-plugin-id="qa-kit"] [role=switch]`, null, "turn qa-kit off");
  await until(snapshot, (value) => !value.themes.some((theme) => theme.id === "plugin:qa-kit/dusk"), "theme gone when off");
  await click(`.pl-row[data-plugin-id="qa-kit"] [role=switch]`, null, "turn qa-kit on");
  const themed = await until(snapshot, (value) => value.themes.some((theme) => theme.id === "plugin:qa-kit/dusk"), "theme back when on");
  report.theme = themed.themes.find((theme) => theme.id === "plugin:qa-kit/dusk");
  assert.equal(report.theme.tokens["--wb-canvas"], "#101114");
  await delay(1500);
  assert.equal(report.spawns.length, spawnsBeforeKit, "declarative changes apply live without restarting Pi");
  step("theme-toggled");

  // 3. The plugin command inserts its prompt; it is never sent.
  await closeCustomize();
  const requestsBefore = provider.requests.length;
  await setDraft("");
  window.webContents.focus();
  await js("document.querySelector('main.wb-conversation textarea').blur(); document.querySelector('main.wb-conversation textarea').focus()");
  for (const character of "/qa-kit") window.webContents.sendInputEvent({ type: "char", keyCode: character });
  report.slashMenu = await until(() => js("[...document.querySelectorAll('.wb-slash-menu [role=option]')].map((item) => item.textContent).join(' | ')"),
    (text) => /qa-kit:greet/.test(text), "slash menu offers /qa-kit:greet");
  await setDraft("/qa-kit:greet world");
  await click("main.wb-conversation button.send-button", null, "send the typed plugin command");
  await until(composer, (value) => value === "Say hello to world.", "the composer holds the expanded prompt");
  await setDraft("");
  await js("document.querySelector('main.wb-conversation textarea').focus()");
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "G", modifiers: ["control", "shift"] });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "G", modifiers: ["control", "shift"] });
  await until(composer, (value) => value === "Say hello to .", "the key chord inserts the prompt");
  await delay(500);
  assert.equal(provider.requests.length, requestsBefore, "a plugin command never sends on its own");
  await setDraft("");
  step("command-inserted");

  // 4. An executable plugin: install (off), enable through the disclosure, Pi respawns with the extension.
  await openCustomize();
  nextFolder = execSource;
  await click(".cz-actions .wb-btn", "Install from folder…");
  await until(() => pluginRow("qa-exec"), (row) => row?.checked === "false", "qa-exec installed and off");
  assert.ok(!latestSpawn().extensions.some((entry) => entry.includes("qa-exec")), "nothing runs before approval");
  await until(() => js("document.querySelector('.pl-toast')?.textContent ?? ''"), (text) => text === "Installed QA extension", "install toast");
  // A4-P2-7: the toast is centered on the page it refers to, not on the window.
  const toastCentre = await js(`(() => { const toast = document.querySelector('.pl-toast'), page = document.querySelector('.pl-manager');
    if (!toast || !page) return null; const a = toast.getBoundingClientRect(), b = page.getBoundingClientRect();
    return { toast: Math.round((a.left + a.right) / 2), page: Math.round((b.left + b.right) / 2), window: Math.round(innerWidth / 2) }; })()`);
  report.toastCentre = toastCentre;
  assert(toastCentre && Math.abs(toastCentre.toast - toastCentre.page) <= 2, "the install toast is centered on the plugin page " + JSON.stringify(toastCentre));

  // Evidence in both languages: the list, a built-in's details and the disclosure show one language each.
  const setLocale = (value) => js(`(() => { const key = "beichen-preferences-v2"; const current = JSON.parse(localStorage.getItem(key) || "{}");
    current["general.locale"] = ${JSON.stringify(value)}; localStorage.setItem(key, JSON.stringify(current));
    window.dispatchEvent(new StorageEvent("storage", { key })); return true; })()`);
  const showDetails = async (id, name) => {
    await click(`.pl-row[data-plugin-id="${id}"] .pl-row-main`, null, "select " + id);
    await until(() => js("document.querySelector('.pl-details h3')?.textContent"), (value) => value === name, id + " details " + name);
  };
  const disclosureView = () => evaluate(() => {
    const dialog = document.querySelector(".pl-dialog[role=dialog]");
    return dialog ? { text: dialog.textContent, focused: document.activeElement?.textContent?.trim() } : null;
  });
  const listText = () => js("document.querySelector('.pl-list').textContent");
  await showDetails("beichen-git-helpers", "Git helpers");
  assert.match(await js("document.querySelector('.pl-details-title').textContent"), /Built-in/, "the details name the scope");
  assert.equal(await js("document.querySelectorAll('.pl-inventory .pl-path').length"), 0, "no file path in the list of what a plugin adds");
  assert.equal(await js("(() => { const d = document.querySelector('.pl-files'); return d ? d.open : null; })()"), false, "the files sit in a closed 'Show files' disclosure");
  // Display text only (names, descriptions, item labels); command bodies are the authors' own prompts.
  const enDetails = await js("[...document.querySelectorAll('.pl-details-title, .pl-prose, .pl-inventory-label')].map((node) => node.textContent).join(' ')");
  // The product name 北辰 Pi is the one allowed Chinese text in the English UI (it is the brand, shown in every language).
  const enText = (enDetails + await listText()).replaceAll("北辰 Pi", "");
  assert.doesNotMatch(enText, /[\u3400-\u9fff]/, "the English UI shows no Chinese plugin text: " + enText.slice(0, 800));
  assert.match(enDetails, /Review the current diff/);
  await capture("plugin-details-en.png");
  await setLocale("zh");
  await until(() => js("document.querySelector('.cz-tabs')?.textContent ?? ''"), (text) => text.includes("插件"), "Customize in Chinese");
  await until(listText, (text) => text.includes("Git 助手") && text.includes("QA 工具包") && !text.includes("Git helpers"), "localized plugin names");
  await capture("customize-plugins-zh.png");
  await showDetails("beichen-git-helpers", "Git 助手");
  assert.match(await js("document.querySelector('.pl-details').textContent"), /审查当前改动/);
  await capture("plugin-details-zh.png");
  await click(`.pl-row[data-plugin-id="qa-exec"] [role=switch]`, null, "open the disclosure in Chinese");
  const zhDisclosure = await until(disclosureView, (value) => value?.focused === "取消", "Chinese disclosure with Cancel focused");
  assert.match(zhDisclosure.text, /扩展 · marker/);
  assert.match(zhDisclosure.text, /在沙箱之外以你的用户权限运行/);
  assert.match(zhDisclosure.text, /未经北辰 Pi 验证/);
  assert.match(zhDisclosure.text, /受限模式下这些内容不会运行。/);
  await capture("plugin-disclosure-zh.png");
  await click(".pl-dialog .wb-btn", "取消", "cancel the disclosure");
  await until(disclosureView, (value) => value === null, "disclosure closed");
  assert.equal((await pluginRow("qa-exec")).checked, "false", "Cancel enables nothing");
  await setLocale("en");
  await until(() => js("document.querySelector('.cz-tabs')?.textContent ?? ''"), (text) => text.includes("Plugins"), "Customize in English again");
  await click(`.pl-row[data-plugin-id="qa-exec"] [role=switch]`, null, "enable qa-exec");
  const disclosure = await until(() => evaluate(() => {
    const dialog = document.querySelector(".pl-dialog[role=dialog]");
    return dialog ? { text: dialog.textContent, focused: document.activeElement?.textContent?.trim() } : null;
  }), (value) => value?.focused === "Cancel", "disclosure dialog with Cancel focused");
  assert.match(disclosure.text, /Enable “QA extension”\?/);
  assert.match(disclosure.text, /ext\/marker\.ts · tools: qa_plugin_ping/);
  assert.match(disclosure.text, /Runs outside the sandbox with your user rights/);
  assert.match(disclosure.text, /Changes files in the open workspace/);
  assert.match(disclosure.text, /Extension · marker/);
  assert.doesNotMatch(disclosure.text, /Pi extension/);
  assert.match(disclosure.text, /Not verified by 北辰 Pi/);
  assert.match(disclosure.text, /In restricted mode none of this runs./);
  assert.equal(await js("document.querySelectorAll('.pl-dialog .pl-footnote br').length"), 1, "the two footnote sentences sit on separate lines");
  assert.equal(disclosure.focused, "Cancel", "Cancel is the default button");
  await capture("plugin-disclosure-en.png");
  const spawnsBeforeApproval = report.spawns.length;
  await click(".pl-dialog .wb-btn--primary", "Allow and enable");
  const withExtension = await until(latestSpawn, (spawned) => report.spawns.length > spawnsBeforeApproval &&
    spawned.extensions.some((entry) => entry.endsWith(path.join("qa-exec", "ext", "marker.ts"))), "Pi respawned with the plugin extension", 60_000);
  assert.ok(withExtension.tools.includes("qa_plugin_ping"), "the plugin's tool is allow-listed");
  assert.ok(withExtension.noApprove);
  await until(() => fs.existsSync(path.join(markers, `loaded-${withExtension.pid}.txt`)), Boolean, "the extension really loaded in the new Pi", 60_000);
  await until(state, (value) => Boolean(value?.sessionId) && !value.isStreaming, "Pi ready after the restart", 60_000);
  await until(() => pluginRow("qa-exec"), (row) => row?.checked === "true", "qa-exec on");
  report.approval = JSON.parse(fs.readFileSync(path.join(profile, "plugins", "state.json"), "utf8")).approvals["qa-exec"];
  assert.match(report.approval.filesSha256, /^[a-f0-9]{64}$/);
  step("executable-enabled", { pid: withExtension.pid });

  // The model is offered the plugin's tool on the next turn.
  await closeCustomize();
  await setDraft("Ping check");
  await click("main.wb-conversation button.send-button", null, "send a prompt");
  const request = await until(() => provider.requests.find((item) => item.lastUser === "Ping check"), Boolean, "the turn reaches the model", 60_000);
  assert.ok(request.tools.includes("qa_plugin_ping"), "the model sees the plugin tool: " + request.tools.join(","));
  report.modelTools = request.tools;
  await until(state, (value) => value && !value.isStreaming && !value.pendingMessageCount, "turn finished", 60_000);
  step("tool-offered");

  // 5. Restricted mode drops the extension; turning it off restores it.
  await openCustomize();
  const spawnsBeforeRestricted = report.spawns.length;
  await click(".pl-restricted [role=switch]", null, "restricted mode on");
  await until(latestSpawn, (spawned) => report.spawns.length > spawnsBeforeRestricted && !spawned.extensions.some((entry) => entry.includes("qa-exec")) &&
    !spawned.tools.includes("qa_plugin_ping"), "Pi respawned without the extension", 60_000);
  assert.equal((await snapshot()).restricted, true);
  await until(() => pluginRow("qa-exec"), (row) => /Blocked by Restricted mode/.test(row?.text ?? "") && row.checked === "false", "row shows blocked, switch off");
  assert.equal(await js("document.querySelector('.pl-row[data-plugin-id=\"qa-exec\"] [role=switch]').disabled"), true, "a blocked plugin's switch is disabled");
  await capture("plugins-restricted.png");
  await until(state, (value) => Boolean(value?.sessionId) && !value.isStreaming, "Pi ready (restricted)", 60_000);
  const spawnsBeforeUnrestricted = report.spawns.length;
  await click(".pl-restricted [role=switch]", null, "restricted mode off");
  await until(latestSpawn, (spawned) => report.spawns.length > spawnsBeforeUnrestricted && spawned.extensions.some((entry) => entry.includes("qa-exec")),
    "Pi respawned with the extension again", 60_000);
  assert.equal((await snapshot()).restricted, false);
  await until(state, (value) => Boolean(value?.sessionId) && !value.isStreaming, "Pi ready (unrestricted)", 60_000);
  step("restricted-toggled");

  // 6. Uninstall removes the folder and the extension.
  await click(`.pl-row[data-plugin-id="qa-exec"] .pl-row-main`, null, "select qa-exec");
  await until(() => js("document.querySelector('.pl-details h3')?.textContent"), (name) => name === "QA extension", "qa-exec details");
  await click(".pl-details-header .wb-icon-btn", "More actions");
  await click(".pl-menu [role=menuitem]", "Uninstall");
  await until(() => js("document.querySelector('.pl-dialog')?.textContent ?? ''"), (text) => /Keep plugin data/.test(text), "uninstall dialog");
  assert.equal(await js("document.querySelector('.pl-dialog input[type=checkbox]').checked"), false, "keep data is unticked");
  const spawnsBeforeUninstall = report.spawns.length;
  await click(".pl-dialog .wb-btn--danger-solid", "Uninstall");
  await until(() => pluginRow("qa-exec"), (row) => row === null, "qa-exec gone from the list");
  assert.ok(!fs.existsSync(path.join(profile, "plugins", "qa-exec")), "the plugin folder is removed");
  assert.deepEqual(fs.readdirSync(path.join(profile, "plugin-backups")), [], "the backup copy is deleted");
  assert.ok(fs.existsSync(path.join(execSource, "ext", "marker.ts")), "the install source is untouched");
  await until(latestSpawn, (spawned) => report.spawns.length > spawnsBeforeUninstall && !spawned.extensions.some((entry) => entry.includes("qa-exec")),
    "Pi respawned without the uninstalled extension", 60_000);
  await capture("plugins-after-uninstall.png");
  step("uninstalled");

  assert.equal(git("status", "--porcelain"), "", "plugins changed nothing in the project");
  assert.equal(provider.rejected.length, 0);
  report.loopbackRequests = provider.requests.length;
  report.ok = true;
})().catch((error) => {
  report.error = error.stack;
  report.ok = false;
}).finally(async () => {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  await provider?.close();
  // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
  app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
  app.quit();
});
