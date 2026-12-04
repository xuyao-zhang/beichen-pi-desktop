"use strict";

// Desktop evidence for the accessibility baseline: the security notice is a
// labelled modal dialog that holds focus (Tab and Shift+Tab stay inside,
// Escape cannot dismiss it), toasts are a polite live region, and the reduced
// motion and forced-colors media rules apply on the RTX 5080 renderer. No model
// request is made; the Pi child receives session controls only.
//
//   BEICHEN_A11Y_QA=<empty %TEMP%\beichen-a11y-qa-*> electron tests/accessibility-electron.cjs [--require-RTX5080]

const assert = require("node:assert/strict");
const { settledCapture } = require("./fixtures/settled-shot.cjs");
const children = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

const root = fs.realpathSync.native(process.env.BEICHEN_A11Y_QA || "");
assert.match(path.basename(root), /^beichen-a11y-qa-[a-z0-9]+$/i);
assert.equal(path.dirname(root).toLowerCase(), fs.realpathSync.native(require("node:os").tmpdir()).toLowerCase(), "QA root must be in %TEMP%");
assert.equal(fs.readdirSync(root).length, 0, "QA requires its own empty temporary directory");
const requireGpu = process.argv.includes("--require-RTX5080");
const profile = path.join(root, "profile");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
for (const directory of [profile, project, agent, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) {
  fs.mkdirSync(directory, { recursive: true });
}
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("documents", project);
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.on("browser-window-created", (_event, window) => {
  window.show = () => {};
  window.webContents.setBackgroundThrottling(false);
});
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=en", "--capture-security-notice");

const report = { startedAt: new Date().toISOString(), steps: [], providerPackets: 0 };
const spawn = children.spawn;
children.spawn = function guardedSpawn(executable, args, options) {
  const child = spawn.call(this, executable, args, options);
  if (!args?.includes("rpc") || !child.stdin) return child;
  const write = child.stdin.write;
  child.stdin.write = function guardedWrite(data, ...rest) {
    let type;
    try { ({ type } = JSON.parse(String(data))); } catch { type = undefined; }
    if (["prompt", "steer", "follow_up", "compact"].includes(type)) report.providerPackets++;
    return write.call(this, data, ...rest);
  };
  return child;
};

async function until(read, accept, label, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accept(value)) return value;
    await delay(40);
  }
  throw new Error(label + " " + JSON.stringify(value)?.slice(0, 800));
}

async function step(name, run) {
  const entry = { name, ok: false };
  report.steps.push(entry);
  try {
    entry.result = await run();
    entry.ok = true;
  } catch (error) {
    entry.error = error.stack;
    throw error;
  }
}

void (async () => {
  // No securityNoticeAcceptedVersion: the notice opens on start.
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ defaults: { cwd: project, surface: "codex", profile: "codex",
    provider: "fixture", modelId: "a11y-model", thinkingLevel: "off" } }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "offline-fixture",
    models: [{ id: "a11y-model", name: "A11y fixture", reasoning: false, input: ["text"], contextWindow: 16384, maxTokens: 1024 }],
  } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "a11y-model", defaultThinkingLevel: "off" }));
  require("../electron/main.cjs");
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production window");
  win.setBounds({ x: 0, y: 0, width: 1440, height: 900 });
  const web = win.webContents;
  const js = (source) => web.executeJavaScript(source);
  const key = (keyCode, modifiers = []) => {
    web.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    web.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  };
  const focusInfo = () => js(`(() => {
    const card = document.querySelector('.security-notice-modal');
    return { inside: Boolean(card && card.contains(document.activeElement)), label: document.activeElement?.textContent?.trim() ?? document.activeElement?.tagName };
  })()`);
  try {
    const gpu = await app.getGPUInfo("complete");
    report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing };
    if (requireGpu) assert.match(report.gpu.renderer, /NVIDIA GeForce RTX 5080/i);

    await step("the security notice is a labelled modal dialog that holds focus", async () => {
      const dialog = await until(() => js(`(() => {
        const card = document.querySelector('.security-notice-modal');
        if (!card) return null;
        return { role: card.getAttribute('role'), modal: card.getAttribute('aria-modal'),
          title: document.getElementById(card.getAttribute('aria-labelledby'))?.textContent,
          description: document.getElementById(card.getAttribute("aria-describedby"))?.textContent?.slice(0, 80) };
      })()`), Boolean, "security notice", 30_000);
      assert.deepEqual({ role: dialog.role, modal: dialog.modal, title: dialog.title },
        { role: "dialog", modal: "true", title: "Understand the security boundary" });
      assert.match(dialog.description, /^Commands \(the PowerShell the agent runs/);
      web.focus();
      assert.equal((await until(focusInfo, (value) => value.inside, "focus moved into the dialog")).inside, true);
      const visited = [];
      for (let press = 0; press < 5; press++) {
        key("Tab");
        await delay(60);
        const info = await focusInfo();
        assert.equal(info.inside, true, "Tab stays inside the dialog");
        visited.push(info.label);
      }
      key("Tab", ["shift"]);
      await delay(60);
      assert.equal((await focusInfo()).inside, true, "Shift+Tab stays inside the dialog");
      key("Escape");
      await delay(200);
      assert.equal(await js("Boolean(document.querySelector('.security-notice-modal'))"), true, "Escape cannot skip the notice");
      assert(visited.includes("Exit") && visited.includes("I understand and continue"), JSON.stringify(visited));
      await js("[...document.querySelectorAll('.security-notice-modal button')].find((button) => button.textContent.includes('I understand')).click()");
      await until(() => js("!document.querySelector('.security-notice-modal')"), Boolean, "notice accepted");
      return { dialog, visited };
    });

    await step("toasts are announced through a polite live region", async () => {
      await until(() => js("Boolean(document.querySelector('.composer textarea'))"), Boolean, "composer", 30_000);
      web.focus();
      await js("document.querySelector('.composer textarea').focus()");
      key("Escape", ["shift"]);
      const region = await until(() => js(`(() => {
        const node = document.querySelector('.toast-region');
        return node ? { role: node.getAttribute('role'), live: node.getAttribute('aria-live'), text: node.textContent.trim(),
          width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height } : null;
      })()`), (value) => value?.text, "toast in the live region");
      assert.deepEqual({ role: region.role, live: region.live }, { role: "status", live: "polite" });
      // C9-P0-1: the region once collapsed to 0 px wide, so a toast shrank to one word per line. A five-word toast is one readable line.
      assert(region.width >= 150 && region.height <= 80, "the toast keeps a readable width " + JSON.stringify(region));
      assert.equal(region.text, "All sessions marked as read.");
      return region;
    });

    await step("reduced motion and forced colors apply", async () => {
      // Round 4: the inspector starts closed; the composer frame is always on screen and transitions its border.
      const motion = () => js("getComputedStyle(document.querySelector('.wb-conversation .composer')).transitionDuration");
      const normal = await motion();
      web.debugger.attach("1.3");
      await web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      const reduced = await until(motion, (value) => value !== normal, "reduced motion applied");
      assert(reduced.split(",").every((value) => Number.parseFloat(value) <= 0.0001), reduced);
      await web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
      const forced = await until(() => js(`({ matches: matchMedia('(forced-colors: active)').matches,
        adjust: getComputedStyle(document.querySelector('.send-button')).forcedColorAdjust })`), (value) => value.matches, "forced colors applied");
      assert.equal(forced.adjust, "none");
      // C9-P2-5: the shot must show the shell, not a splash or a loading line.
      await until(() => js(`(() => Boolean(document.querySelector('.shell-titlebar') && document.querySelector('.wb-conversation .composer')) && !/Opening…|Starting…|正在启动|正在打开/.test(document.querySelector('.app-shell')?.innerText ?? ''))()`), Boolean, "the shell is on screen before the forced-colors shot");
      const shot = await settledCapture(web, { ready: [".shell-titlebar", ".wb-conversation .composer"] });
      fs.writeFileSync(path.join(root, "forced-colors.png"), shot.toPNG());
      await web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
      web.debugger.detach();
      return { normal, reduced, forced };
    });
    assert.equal(report.providerPackets, 0, "no model request");
    report.ok = true;
  } catch (error) {
    report.ok = false;
    report.error = error.stack;
  } finally {
    fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify({ ok: report.ok, error: report.error?.split("\n").slice(0, 3).join(" | ") }));
    // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
    app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
    app.quit();
  }
})();
