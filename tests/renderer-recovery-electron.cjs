"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Desktop evidence for render-failure containment and renderer crash recovery.
//
// 1. A real render failure inside the Overview dock pane (the pane's own
//    Intl.DateTimeFormat call throws) shows that pane's fallback while the
//    transcript and composer keep working; Copy diagnostics carries no prompt
//    text; Reload panel brings the pane back once the fault is gone.
// 2. forcefullyCrashRenderer() kills the window's renderer: the window reloads
//    into the same Pi child and native session, and the unsent draft returns.
// 3. A crash loop asks before reloading again (the native prompt is answered
//    by this harness).
//
//   BEICHEN_RECOVERY_QA=<empty %TEMP%\beichen-recovery-qa-*> electron tests/renderer-recovery-electron.cjs [--require-RTX5080]

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, clipboard, dialog } = require("electron");
const { createScriptedOpenAI } = require("./fixtures/scripted-openai.cjs");

const root = fs.realpathSync.native(process.env.BEICHEN_RECOVERY_QA || "");
assert.match(path.basename(root), /^beichen-recovery-qa-[a-z0-9]+$/i);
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
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.on("browser-window-created", (_event, window) => {
  window.show = () => {};
  window.webContents.setBackgroundThrottling(false);
});
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=en");

const report = { startedAt: new Date().toISOString(), steps: [], rendererErrors: [] };
const fixture = createScriptedOpenAI({
  model: "recovery-model",
  async plan(request, { lastUserText }) {
    const last = lastUserText(request.body);
    if (last.includes("[HOLD]")) return { label: "hold", hold: true, holdInterval: 40, holdText: "Long answer in progress " };
    return { label: last.includes("second") ? "second" : "first", steps: [{ text: "Fixture reply for: " + last.slice(0, 40) }] };
  },
});

async function until(read, accept, label, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accept(value)) return value;
    await delay(40);
  }
  throw new Error(label + " " + JSON.stringify(value)?.slice(0, 1200));
}

async function step(name, run) {
  const started = Date.now();
  const entry = { name, ok: false };
  report.steps.push(entry);
  try {
    entry.result = await run();
    entry.ok = true;
  } catch (error) {
    entry.error = error.stack;
    throw error;
  } finally {
    entry.ms = Date.now() - started;
  }
}

void (async () => {
  await fixture.start();
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "recovery-model", thinkingLevel: "off",
      contextPolicy: "off" } }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: fixture.baseUrl, api: "openai-completions", apiKey: "loopback-fixture",
    models: [{ id: "recovery-model", name: "Recovery fixture", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 }],
  } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "recovery-model", defaultThinkingLevel: "off" }));

  const prompts = [];
  dialog.showMessageBox = async (_window, options) => {
    prompts.push(options?.message ?? "");
    return { response: 0 };
  };

  require("../electron/main.cjs");
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production window");
  win.setBounds({ x: 0, y: 0, width: 1440, height: 900 });
  const web = win.webContents;
  web.on("console-message", (event) => { if (event.level === "error") report.rendererErrors.push(event.message.slice(0, 300)); });
  const js = (source) => web.executeJavaScript(source);
  const onPage = (fn, ...args) => js("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")");
  const state = () => js("window.beichen?.command({type:'get_state'}).catch(() => null)");
  const key = (keyCode) => {
    web.sendInputEvent({ type: "keyDown", keyCode });
    web.sendInputEvent({ type: "keyUp", keyCode });
  };
  const type = async (text) => {
    await onPage((value) => {
      const area = document.querySelector(".composer textarea");
      area.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(area, value);
      area.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
    }, text);
    await until(() => js("document.querySelector('.composer textarea')?.value"), (value) => value === text, "draft typed");
  };
  const submit = async (text) => {
    await type(text);
    for (let attempt = 0; attempt < 8; attempt++) {
      await js("document.querySelector('.composer textarea').focus()");
      key("Return");
      if (await until(() => js("document.querySelector('.composer textarea').value"), (value) => value !== text, "taken", 1500).then(() => true, () => false)) return;
    }
    throw new Error("composer did not take " + text);
  };
  const idle = () => until(state, (value) => value && !value.isStreaming && !value.pendingMessageCount, "Pi idle", 30_000);

  try {
    await until(state, (value) => Boolean(value?.sessionId), "real Pi RPC ready", 30_000);
    await until(() => js("Boolean(document.querySelector('.composer textarea'))"), Boolean, "composer");
    const gpu = await app.getGPUInfo("complete");
    report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing };
    if (requireGpu) assert.match(report.gpu.renderer, /NVIDIA GeForce RTX 5080/i);

    await step("a render failure stays inside its dock pane", async () => {
      await submit("first question");
      await idle();
      await js(shellUi.openPanel("Session details"));
      await until(() => js("document.querySelectorAll('#wb-inspector .wb-overview li').length"), (count) => count >= 1, "overview turns");
      // Only the Session details turn list formats times with exactly { hour: "numeric", minute: "2-digit" }.
      await js(`(() => {
        const Original = Intl.DateTimeFormat;
        window.__restoreIntl = () => { Intl.DateTimeFormat = Original; };
        Intl.DateTimeFormat = function (locale, options) {
          if (options && options.hour === "numeric" && options.minute === "2-digit" && Object.keys(options).length === 2) throw new Error("Injected overview fault");
          return new Original(locale, options);
        };
        Intl.DateTimeFormat.prototype = Original.prototype;
        return true;
      })()`);
      await submit("second question");
      const fallback = await until(() => onPage(() => {
        const node = document.querySelector('#wb-inspector [data-error-scope="inspector:overview"]');
        return node ? { role: node.getAttribute("role"), title: node.querySelector("h2")?.textContent, buttons: [...node.querySelectorAll("button")].map((button) => button.textContent.trim()) } : null;
      }), Boolean, "overview fallback");
      assert.equal(fallback.role, "alert");
      assert.equal(fallback.title, "This panel stopped working");
      assert.deepEqual(fallback.buttons, ["Reload panel", "Copy diagnostics"]);
      await idle();
      const alive = await until(() => js("[...document.querySelectorAll('.wb-message')].map((node) => node.textContent).join(' ')"),
        (text) => text.includes("Fixture reply for: second question"), "transcript keeps rendering");
      assert(await js("Boolean(document.querySelector('.composer textarea')) && !document.querySelector('.composer textarea').disabled"), "composer still usable");
      assert.equal(await js("Boolean(document.querySelector('[data-error-scope=\"window\"]'))"), false, "the window fallback never appeared");
      clipboard.clear();
      await js("[...document.querySelectorAll('#wb-inspector [data-error-scope=\"inspector:details\"] button')].find((button) => button.textContent.includes('Copy diagnostics')).click()");
      const copied = await until(() => clipboard.readText(), (text) => text.startsWith("Beichen Pi render failure"), "diagnostics on the clipboard");
      assert.match(copied, /surface: inspector:overview/);
      assert.match(copied, /Injected overview fault/);
      assert(!copied.includes("second question") && !copied.includes("Fixture reply"), "diagnostics carry no conversation text");
      await until(() => js("document.querySelector('#wb-inspector .wb-error-boundary-status')?.textContent"), (text) => text === "Diagnostics copied", "copy confirmation");
      await js("window.__restoreIntl()");
      await js("[...document.querySelectorAll('#wb-inspector [data-error-scope=\"inspector:details\"] button')].find((button) => button.textContent.includes('Reload panel')).click()");
      const turns = await until(() => js("document.querySelectorAll('#wb-inspector .wb-overview li').length"), (count) => count >= 2, "overview restored");
      return { fallback, transcriptAlive: alive.length > 0, diagnosticsLines: copied.split("\n").length, turnsAfterReload: turns };
    });

    await step("Esc in the composer stops a running turn and nothing is requested afterwards", async () => {
      await submit("Keep talking [HOLD]");
      const held = await until(() => fixture.requests.find((request) => request.label === "hold"), Boolean, "held request");
      await until(() => js("Boolean(document.querySelector('.composer.streaming'))"), Boolean, "composer streaming");
      const stop = await js("({ keys: document.querySelector('.send-button.stop')?.getAttribute('aria-keyshortcuts'), title: document.querySelector('.send-button.stop')?.title, placeholder: document.querySelector('.composer textarea').placeholder })");
      assert.equal(stop.keys, "Escape");
      assert.match(stop.placeholder, /Esc stops/);
      await js("document.querySelector('.composer textarea').focus()");
      const before = fixture.requests.length;
      key("Escape");
      await until(() => held.closedAt, Boolean, "provider stream closed by Esc");
      await idle();
      await until(() => js("!document.querySelector('.composer.streaming')"), Boolean, "composer idle after Esc");
      await delay(800);
      assert.equal(fixture.requests.length, before, "no provider request after the stop");
      return { stop, closedAfterMs: Math.round(held.closedAt - held.at) };
    });

    await step("[ and ] move between user turns outside the composer", async () => {
      const focusedTurn = () => js("document.activeElement?.closest('[data-transcript-row]')?.textContent?.replace(/\\s+/g, ' ').trim().slice(0, 60) ?? null");
      await js("document.activeElement?.blur(); true");
      const visited = [];
      for (const [keyName, expected] of [["[", "Keep talking [HOLD]"], ["[", "second question"], ["[", "first question"], ["]", "second question"]]) {
        web.sendInputEvent({ type: "char", keyCode: keyName });
        web.sendInputEvent({ type: "keyDown", keyCode: keyName });
        web.sendInputEvent({ type: "keyUp", keyCode: keyName });
        const text = await until(focusedTurn, (value) => typeof value === "string" && value.includes(expected), "turn " + expected);
        visited.push(text);
      }
      await js("document.querySelector('.composer textarea').focus()");
      key("]");
      await delay(150);
      assert.equal(await js("document.activeElement === document.querySelector('.composer textarea')"), true, "the composer keeps brackets as text");
      return { visited };
    });

    await step("a crashed renderer reloads into the same Pi session with the unsent draft", async () => {
      const before = await state();
      await type("unsent draft that must survive a renderer crash");
      await delay(600);
      const loads = [];
      web.on("did-finish-load", () => loads.push(Date.now()));
      const crashedAt = Date.now();
      web.forcefullyCrashRenderer();
      await until(() => loads.length, (count) => count >= 1, "renderer reloaded", 30_000);
      await until(() => js("Boolean(document.querySelector('.composer textarea'))").catch(() => false), Boolean, "composer after reload", 30_000);
      const after = await until(state, (value) => Boolean(value?.sessionId), "Pi state after reload");
      assert.equal(after.sessionId, before.sessionId, "same native session");
      assert.equal(after.sessionFile, before.sessionFile);
      const draft = await until(() => js("document.querySelector('.composer textarea')?.value"), (value) => value === "unsent draft that must survive a renderer crash", "draft restored");
      const transcript = await until(() => js("document.body.innerText"), (text) => text.includes("Fixture reply for: second question"), "transcript after reload");
      return { sessionId: after.sessionId, reloadMs: loads[0] - crashedAt, draftRestored: Boolean(draft), transcriptRestored: Boolean(transcript) };
    });

    await step("a crash loop asks before reloading again", async () => {
      const loads = [];
      web.on("did-finish-load", () => loads.push(Date.now()));
      // The previous step crashed once; two more crashes inside the same minute still reload on their own.
      for (let crash = 0; crash < 2; crash++) {
        const seen = loads.length;
        web.forcefullyCrashRenderer();
        await until(() => loads.length, (count) => count > seen, "reload " + crash, 30_000);
        await until(() => js("document.readyState").catch(() => ""), (value) => value === "complete", "loaded " + crash);
      }
      assert.equal(prompts.length, 0, "three crashes inside a minute reload without asking");
      const seen = loads.length;
      web.forcefullyCrashRenderer();
      await until(() => prompts.length, (count) => count === 1, "crash-loop prompt", 30_000);
      await until(() => loads.length, (count) => count > seen, "reload after choosing Reload", 30_000);
      await until(() => js("Boolean(document.querySelector('.composer textarea'))").catch(() => false), Boolean, "composer after the loop", 30_000);
      return { prompt: prompts[0], reloads: loads.length };
    });
    report.ok = report.steps.every((entry) => entry.ok);
  } catch (error) {
    report.ok = false;
    report.error = error.stack;
  } finally {
    report.providerRequests = fixture.requests.length;
    fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify({ ok: report.ok, error: report.error?.split("\n").slice(0, 3).join(" | ") }));
    await fixture.close();
    // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
    app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
    app.quit();
  }
})();
