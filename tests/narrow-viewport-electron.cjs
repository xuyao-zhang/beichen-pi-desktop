"use strict";

// Isolated 800x600 narrow-viewport Electron verification for P0-3:
// 1. Resizing from wide (with Inspector open) to 800x600 collapses the Inspector cleanly so
//    the Composer Send button and Model picker stay visible, unobstructed, and clickable.
// 2. Title Bar keeps a visible, non-empty session title (never disappears leaving an orphaned chevron).
// 3. Opening the Inspector at 800x600 renders a scrim/backdrop and dismisses cleanly via Esc and via clicking outside.
// Run: electron tests/narrow-viewport-electron.cjs

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "beichen-narrow-qa-"));
const profile = path.join(root, "profile");
const cwd = path.join(root, "project");
const agent = path.join(root, "agent");
for (const directory of [profile, cwd, agent, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) {
  fs.mkdirSync(directory, { recursive: true });
}
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=en");

// Zero model/provider requests during this UI test.
const origSpawn = children.spawn;
children.spawn = function guardedSpawn(executable, args, options) {
  const child = origSpawn.call(this, executable, args, options);
  if (!args?.includes("rpc") || !child.stdin) return child;
  const write = child.stdin.write;
  child.stdin.write = function guardedWrite(data, ...rest) {
    let type;
    try { ({ type } = JSON.parse(String(data))); } catch { type = undefined; }
    if (["prompt", "steer", "follow_up", "compact"].includes(type)) {
      throw new Error("Narrow viewport QA allows no model requests");
    }
    return write.call(this, data, ...rest);
  };
  return child;
};

// Seed offline profile + fixture model so the workbench shell opens directly.
fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({
  providers: {
    fixture: {
      baseUrl: "http://127.0.0.1:1/v1",
      api: "openai-completions",
      apiKey: "offline-fixture",
      models: [{ id: "offline", name: "Offline Fixture Model", reasoning: false, input: ["text"], contextWindow: 16384, maxTokens: 1024 }],
    },
  },
}));
fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({
  defaultProvider: "fixture", defaultModel: "offline", defaultThinkingLevel: "off",
}));
fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({
  securityNoticeAcceptedVersion: 1,
  defaults: { cwd, surface: "codex", provider: "fixture", modelId: "offline", thinkingLevel: "off" },
}));
fs.writeFileSync(path.join(cwd, "README.md"), "# Narrow viewport test project\n");

async function until(observe, accept, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await observe();
    if (accept(value)) return value;
    await delay(40);
  }
  throw new Error(label + " -> " + JSON.stringify(value));
}

void (async () => {
  try {
    require("../electron/main.cjs");
    await app.whenReady();
    const win = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production window");
    const wc = win.webContents;
    const js = (code) => wc.executeJavaScript(code, true);
    const click = async (x, y) => {
      const point = { x: Math.round(x), y: Math.round(y) };
      wc.sendInputEvent({ type: "mouseMove", ...point });
      wc.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
      wc.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
    };
    const key = async (keyCode, modifiers = []) => {
      wc.sendInputEvent({ type: "keyDown", keyCode, modifiers });
      wc.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    };

    // Wait for workbench shell & composer to mount at wide desktop size first.
    await until(() => js("Boolean(document.querySelector('.app-shell.workbench-shell .composer textarea'))"), Boolean, "composer mounted");
    win.setContentSize(1280, 800);
    await until(() => js("Math.abs(innerWidth - 1280) <= 4"), Boolean, "wide size 1280x800");

    // Open the Inspector while wide (so it is open before shrinking to 800x600).
    const toggleSel = ".shell-titlebar-actions button[aria-pressed]";
    await until(() => js(`Boolean(document.querySelector(${JSON.stringify(toggleSel)}))`), Boolean, "inspector toggle present");
    if (await js("document.querySelector('#wb-inspector')?.hidden !== false")) {
      await js(`document.querySelector(${JSON.stringify(toggleSel)}).click()`);
      await until(() => js("document.querySelector('#wb-inspector')?.hidden === false"), Boolean, "inspector opened at 1280x800");
    }

    // Resize down to 800x600 (simulating narrow / high-DPI scaled viewport): inspector must auto-collapse so Composer Send & Model stay unobstructed.
    win.setMinimumSize(640, 480);
    win.setContentSize(800, 600);
    await until(() => js("Math.abs(innerWidth - 800) <= 4 && Math.abs(innerHeight - 600) <= 4"), Boolean, "narrow size 800x600");
    await until(() => js("document.querySelector('#wb-inspector')?.hidden === true"), Boolean, "inspector auto-collapsed on entering 800x600");
    assert.equal(await js("Boolean(document.querySelector('.wb-inspector-scrim'))"), false, "no scrim when drawer is closed");

    const auditNarrow = () => js(`(() => {
      const titleEl = document.querySelector('.wb-session-title');
      const titleTextEl = document.querySelector('.wb-session-title .shell-title-text') || titleEl;
      const titleStyle = titleEl ? getComputedStyle(titleEl) : null;
      const titleRect = titleEl ? titleEl.getBoundingClientRect() : null;
      const send = document.querySelector('.composer .send-button');
      const sendRect = send ? send.getBoundingClientRect() : null;
      const sendHit = sendRect ? document.elementFromPoint(sendRect.left + sendRect.width / 2, sendRect.top + sendRect.height / 2) : null;
      const model = document.querySelector('.composer .model-summary-pill');
      const modelRect = model ? model.getBoundingClientRect() : null;
      const modelHit = modelRect ? document.elementFromPoint(modelRect.left + modelRect.width / 2, modelRect.top + modelRect.height / 2) : null;
      return {
        innerWidth, innerHeight,
        titleDisplay: titleStyle?.display ?? '',
        titleText: titleTextEl?.textContent?.trim() ?? '',
        titleWidth: titleRect ? Math.round(titleRect.width) : 0,
        sendVisible: Boolean(sendRect && sendRect.width >= 24 && sendRect.right <= innerWidth + 1 && sendRect.bottom <= innerHeight + 1),
        sendTopmost: Boolean(send && sendHit && (sendHit === send || send.contains(sendHit))),
        modelVisible: Boolean(modelRect && modelRect.width >= 40 && modelRect.right <= innerWidth + 1),
        modelTopmost: Boolean(model && modelHit && (modelHit === model || model.contains(modelHit))),
      };
    })()`);

    const enState = await until(auditNarrow, (s) => s.sendVisible && s.sendTopmost && s.titleWidth > 16, "800x600 composer & title clear");
    assert.notEqual(enState.titleDisplay, "none", "Title Bar session title must not be hidden at 800x600: " + JSON.stringify(enState));
    assert(enState.titleText.length > 0, "Title Bar must have non-empty title: " + JSON.stringify(enState));
    assert(enState.titleWidth >= 24, "Title Bar title must have visible width: " + JSON.stringify(enState));
    assert.equal(enState.sendVisible, true, "Composer Send button visible at 800x600: " + JSON.stringify(enState));
    assert.equal(enState.sendTopmost, true, "Composer Send button clickable/unobstructed at 800x600: " + JSON.stringify(enState));
    assert.equal(enState.modelVisible && enState.modelTopmost, true, "Composer Model picker unobstructed at 800x600: " + JSON.stringify(enState));

    // Explicitly open the Inspector drawer at 800x600 -> verify scrim appears, then dismiss via Escape.
    await js(`document.querySelector(${JSON.stringify(toggleSel)}).click()`);
    await until(() => js("document.querySelector('#wb-inspector')?.hidden === false && Boolean(document.querySelector('.wb-inspector-scrim'))"),
      Boolean, "inspector drawer + scrim opened at 800x600");
    const scrimBox = await js(`(() => {
      const scrim = document.querySelector('.wb-inspector-scrim').getBoundingClientRect();
      const drawer = document.querySelector('#wb-inspector').getBoundingClientRect();
      return { scrimLeft: scrim.left, scrimTop: scrim.top, scrimWidth: scrim.width, scrimHeight: scrim.height, drawerLeft: drawer.left, drawerWidth: drawer.width };
    })()`);
    assert(scrimBox.scrimWidth >= 700 && scrimBox.scrimHeight >= 400, "scrim covers workbench body: " + JSON.stringify(scrimBox));
    assert(scrimBox.drawerLeft > scrimBox.scrimLeft + 40, "outside click area exists to the left of drawer: " + JSON.stringify(scrimBox));

    // Dismiss via Escape key.
    await key("Escape");
    await until(() => js("document.querySelector('#wb-inspector')?.hidden === true && !document.querySelector('.wb-inspector-scrim')"),
      Boolean, "inspector drawer dismissed by Escape");

    // Reopen Inspector drawer at 800x600 -> dismiss by clicking outside on the scrim.
    await js(`document.querySelector(${JSON.stringify(toggleSel)}).click()`);
    await until(() => js("document.querySelector('#wb-inspector')?.hidden === false && Boolean(document.querySelector('.wb-inspector-scrim'))"),
      Boolean, "inspector drawer reopened at 800x600");
    await click(scrimBox.scrimLeft + 32, scrimBox.scrimTop + 120);
    await until(() => js("document.querySelector('#wb-inspector')?.hidden === true && !document.querySelector('.wb-inspector-scrim')"),
      Boolean, "inspector drawer dismissed by clicking scrim");

    // Verify Composer Send button is once again topmost & clickable after dismissing drawer.
    const afterDismiss = await auditNarrow();
    assert.equal(afterDismiss.sendTopmost, true, "Composer Send button clickable after dismissing drawer: " + JSON.stringify(afterDismiss));
    assert.equal(afterDismiss.modelTopmost, true, "Model picker clickable after dismissing drawer: " + JSON.stringify(afterDismiss));

    console.log(JSON.stringify({ ok: true, enState, scrimBox, afterDismiss }, null, 2));
    win.destroy();
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* Best-effort temp cleanup. */ }
  }
})();
