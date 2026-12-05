"use strict";

// Isolated Electron E2E test for P0-2: Provider HTTP 500 error recovery.
// Proves that when a model provider returns HTTP 500:
// 1. Composer immediately settles back to idle (Send button & normal placeholder restored, not stuck on Stop).
// 2. Error banner renders clean localized human-readable copy (en & zh), NOT raw JSON in the main summary.
// 3. Raw error payload is preserved inside a collapsed <details> disclosure.
// 4. Switch Model button is enabled and Retry button re-sends cleanly and succeeds.
//
// Isolated temp profile under %TEMP% (never writes to %APPDATA%):
//   node_modules/electron/dist/electron.exe tests/provider-error-recovery-electron.cjs

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { createScriptedOpenAI } = require("./fixtures/scripted-openai.cjs");
const shellUi = require("./fixtures/shell-ui.cjs");

const root = fs.realpathSync.native(
  process.env.BEICHEN_ERROR_RECOVERY_QA ||
    fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "beichen-error-recovery-qa-")),
);
const profile = path.join(root, "profile");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
for (const dir of [profile, project, agent, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) {
  fs.mkdirSync(dir, { recursive: true });
}
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("documents", project);
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.on("browser-window-created", (_event, win) => {
  win.show = () => {};
  win.focus = () => {};
  win.webContents.setBackgroundThrottling(false);
});
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=en");

const report = { startedAt: new Date().toISOString(), ok: false, requests: [], events: [] };
let allowSuccess = false;

const fixture = createScriptedOpenAI({
  model: "recovery-model",
  async plan(request, { lastUserText }) {
    const prompt = lastUserText(request.body);
    if (prompt.includes("[FAIL500]")) {
      if (!allowSuccess) {
        return { label: "fail-500", status: 500, error: "upstream gateway failure 500" };
      }
      return { label: "retry-ok", steps: [{ text: "Recovered cleanly after HTTP 500." }] };
    }
    return { label: "fallback", steps: [{ text: "Fallback reply." }] };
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
  throw new Error(`${label} ${JSON.stringify(value)?.slice(0, 1500)}`);
}

function seedSettings() {
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({
    securityNoticeAcceptedVersion: 1,
    firstRunCompleted: true,
    defaults: {
      cwd: project,
      surface: "codex",
      profile: "codex",
      provider: "fixture",
      modelId: "recovery-model",
      thinkingLevel: "off",
      contextPolicy: "off",
      permissionMode: "manual",
    },
  }));
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({
    providers: {
      fixture: {
        baseUrl: fixture.baseUrl,
        api: "openai-completions",
        apiKey: "loopback-fixture",
        models: [
          { id: "recovery-model", name: "Recovery Fixture", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 },
          { id: "backup-model", name: "Backup Fixture", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 },
        ],
      },
    },
  }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({
    defaultProvider: "fixture",
    defaultModel: "recovery-model",
    defaultThinkingLevel: "off",
  }));
}

void (async () => {
  await fixture.start();
  seedSettings();
  require("../electron/main.cjs");
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "main window");
  win.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
  const web = win.webContents;
  const js = (source) => web.executeJavaScript(source);

  await until(() => js("window.beichen?.command({type:'get_state'}).catch(() => null)"), (v) => Boolean(v?.sessionId), "Pi RPC ready", 30_000);
  await until(() => js("Boolean(document.querySelector('.composer textarea'))"), Boolean, "composer mounted");

  // Record Pi events in renderer to observe exact HTTP 500 event sequence.
  await js(`(() => {
    window.__piEvents = [];
    window.beichen.onPiEvent((ev) => window.__piEvents.push({ type: ev.type, stopReason: ev.message?.stopReason, hasErr: Boolean(ev.message?.errorMessage), at: Math.round(performance.now()) }));
  })()`);

  // Submit prompt that triggers HTTP 500.
  await js(`(() => {
    const area = document.querySelector('.composer textarea');
    area.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, 'Trigger provider error [FAIL500]');
    area.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'Trigger provider error [FAIL500]', inputType: 'insertText' }));
  })()`);
  await until(() => js("Boolean(document.querySelector('.send-button:not(:disabled)'))"), Boolean, "send button enabled");
  await js("document.querySelector('.send-button').click()");

  // 1. Wait for error message AND verify composer immediately settles back to idle!
  const afterError = await until(() => js(`(() => {
    const err = document.querySelector('.error-message');
    if (!err) return null;
    const details = err.querySelector('.wb-failed-turn details');
    const summaryText = [...err.querySelectorAll('.message-content > :not(.wb-failed-turn)')].map((el) => el.textContent).join(' ').trim();
    return {
      summaryText,
      detailsOpen: details ? details.open : null,
      rawDetails: details?.querySelector('pre')?.textContent ?? '',
      streaming: Boolean(document.querySelector('.composer.streaming')),
      hasStopBtn: Boolean(document.querySelector('.send-button.stop')),
      hasSendBtn: Boolean(document.querySelector('.send-button:not(.stop)')),
      placeholder: document.querySelector('.composer textarea')?.placeholder ?? '',
      modelBtnDisabled: Boolean(document.querySelector('.model-summary-pill')?.disabled),
      buttons: [...err.querySelectorAll('.wb-failed-turn button')].map((b) => b.textContent.trim()),
    };
  })()`), (v) => Boolean(v && !v.streaming && v.hasSendBtn), "composer settles to idle immediately on HTTP 500", 15_000);

  report.afterErrorEn = afterError;
  assert.equal(afterError.streaming, false, "composer must not stay in streaming state");
  assert.equal(afterError.hasStopBtn, false, "stop button must be gone");
  assert.equal(afterError.hasSendBtn, true, "send button must be restored");
  assert.equal(afterError.modelBtnDisabled, false, "model switcher must be enabled");
  assert.match(afterError.summaryText, /Model provider returned HTTP 500/, "friendly English HTTP 500 summary");
  assert.doesNotMatch(afterError.summaryText, /"type"\s*:\s*"fixture"/, "raw JSON must not appear in main summary");
  assert.equal(afterError.detailsOpen, false, "raw error details start collapsed");
  assert.match(afterError.rawDetails, /500|upstream gateway failure/, "raw details preserved inside disclosure");
  assert.doesNotMatch(afterError.placeholder, /adds guidance|Esc stops/i, "normal composer placeholder restored");

  // 2. Verify Chinese localization of the same HTTP 500 banner.
  await js(shellUi.setLocale("zh"));
  const zhSummary = await until(() => js(`(() => {
    const err = document.querySelector('.error-message');
    return err ? [...err.querySelectorAll('.message-content > :not(.wb-failed-turn)')].map((el) => el.textContent).join(' ').trim() : '';
  })()`), (text) => text.includes("500"), "zh HTTP 500 summary");
  report.zhSummary = zhSummary;
  assert.match(zhSummary, /模型服务返回 500 错误/, "friendly Chinese HTTP 500 summary");
  await js(shellUi.setLocale("en"));
  await until(() => js("document.documentElement.lang === 'en'"), Boolean, "locale back to en");

  // 3. Verify Switch Model button opens the model picker popover.
  await js(`(() => {
    const btn = [...document.querySelectorAll('.wb-failed-turn button')].find((b) => /another model/i.test(b.textContent));
    btn?.click();
  })()`);
  await until(() => js("Boolean(document.querySelector('.model-reasoning-popover'))"), Boolean, "model picker opens from error card");
  // Close popover with Escape or clicking outside.
  await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");

  // 4. Verify 1-click Retry button recovers cleanly on the next turn.
  allowSuccess = true;
  await js(`(() => {
    const btn = [...document.querySelectorAll('.wb-failed-turn button')].find((b) => b.textContent.trim() === 'Retry');
    btn?.click();
  })()`);
  await until(() => js(`(() => {
    const cards = [...document.querySelectorAll('.assistant-message:not(.error-message)')];
    return cards.some((card) => card.textContent.includes('Recovered cleanly after HTTP 500.'));
  })()`), Boolean, "retry succeeds and renders reply", 20_000);
  await until(() => js("!document.querySelector('.composer.streaming') && Boolean(document.querySelector('.send-button:not(.stop)'))"), Boolean, "composer idle after retry");
  await until(() => js("window.beichen.command({type:'get_state'}).then((s) => Boolean(s && !s.isStreaming)).catch(() => false)"), Boolean, "Pi backend settled after retry");

  report.events = await js("window.__piEvents");
  report.requests = fixture.requests.map((r) => ({ index: r.index, label: r.label }));
  assert.ok(fixture.requests.some((r) => r.label === "fail-500"), "at least one HTTP 500 request");
  assert.ok(fixture.requests.some((r) => r.label === "retry-ok"), "retry request succeeded");
  report.ok = true;
})().catch((error) => {
  report.ok = false;
  process.exitCode = 1;
  report.error = String(error?.stack || error);
}).finally(async () => {
  fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ok: report.ok, requests: report.requests, error: report.error?.split("\n").slice(0, 3).join(" | ") }));
  await fixture.close();
  if (!report.ok) {
    app.exit(1);
    return;
  }
  app.once("quit", () => app.exit(report.ok ? 0 : 1));
  setTimeout(() => app.exit(0), 3_000).unref();
  app.quit();
});
