"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

function desktopFixture(prefix) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix));
  const subdir = (name) => { const folder = path.join(root, name); fs.mkdirSync(folder); return folder; };
  const cwd = subdir("workspace"), agent = subdir("pi"), userData = subdir("user");
  const home = subdir("home"), appData = subdir("app-data"), sessionData = subdir("session");
  for (const [name, directory] of Object.entries({ home, appData, userData, sessionData })) app.setPath(name, directory);
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", apiKey: "offline-fixture", models: [
      { id: "offline", name: "Offline fixture", reasoning: false, input: ["text"], contextWindow: 16384, maxTokens: 1024 },
    ],
  } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "offline", defaultThinkingLevel: "off" }));
  fs.writeFileSync(path.join(userData, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd, surface: "codex", provider: "fixture", modelId: "offline", thinkingLevel: "off" } }));
  process.env.PI_CODING_AGENT_DIR = agent;
  process.env.PI_OFFLINE = "1";
  delete process.env.PI_CODING_AGENT_SESSION_DIR;
  app.commandLine.appendSwitch("force-high-performance-gpu");
  app.commandLine.appendSwitch("disable-background-networking");
  if (process.platform === "win32") app.commandLine.appendSwitch("use-angle", "d3d11");
  process.argv.push("--capture-locale=en");

  let win;
  const js = (code) => win.webContents.executeJavaScript(code);
  async function wait(check, description) {
    const end = Date.now() + 12_000;
    while (Date.now() < end) {
      const present = await check();
      if (present) return present;
      await delay(40);
    }
    const text = win && !win.isDestroyed() ? await js("document.body?.innerText") : "";
    throw new Error(description + "\n" + text);
  }
  const click = async (selector, text) => {
    assert(await js(`(() => {
      const button = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find((node) => node.textContent.trim() === ${JSON.stringify(text)});
      if (!button || button.disabled) return false;
      button.click(); return true;
    })()`), text);
  };
  function start(verify) {
    require("../../electron/main.cjs");
    let status = 0;
    app.on("will-quit", () => { if (status) app.exit(status); });
    app.whenReady().then(async () => {
      win = await wait(() => BrowserWindow.getAllWindows()[0], "Workbench BrowserWindow");
      win.setBounds({ x: 10, y: 10, width: 1140, height: 740 });
      await wait(() => js("typeof window.beichen?.command === 'function' && Boolean(document.querySelector('.wb-view-switch'))"), "Actual Workbench bridge");
      return verify();
    }).catch((error) => { status = 1; console.error(error); }).finally(() => app.quit());
  }
  async function checkGpu(required) {
    const info = await app.getGPUInfo("complete");
    const renderer = info.auxAttributes.glRenderer;
    const features = app.getGPUFeatureStatus();
    if (required) {
      assert(renderer.includes(required), renderer);
      assert.match(features.gpu_compositing, /^enabled/);
    }
    return { renderer, compositing: features.gpu_compositing, canvas: features["2d_canvas"] };
  }
  return { root, cwd, userData, home, appData, start, js, wait, click, checkGpu };
}

module.exports = { desktopFixture };
