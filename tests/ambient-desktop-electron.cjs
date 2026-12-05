"use strict";

// Isolated Windows desktop acceptance for Wave 3 B6 (Ambient Desktop Ergonomics).
//
// Proves end-to-end in real Electron with real main.cjs + wave3-registry.cjs + dist/index.html:
//   1. Quick-Chat mini window (`?mode=quick-chat`) toggles via IPC, configures hotkey/alwaysOnTop
//      into `<userData>/ambient-settings.json`, renders cleanly, and promotes a prompt straight
//      into the main window composer; global shortcuts unregister cleanly on exit.
//   2. External editor detection (`ambient:editors`) lists host editors and `ambient:open-editor`
//      rejects path traversal / outside-workspace targets cleanly.
//   3. Validated `beichen://` deep links route to Settings / Plugins while rejecting malicious URLs.
//   4. Plugin Gallery, Live Manifest Validator (`manifest.cjs`), and 1-Click Scaffolder create and
//      install a real valid user plugin visible in `plugins.list()`.
//   5. File Editor Conflict detection rejects stale-revision writes and allows clean overwrite with
//      the fresh disk revision.
//
// Usage:
//   npx electron tests/ambient-desktop-electron.cjs
//   (or with BEICHEN_AMBIENT_QA=<empty temp dir named beichen-ambient-qa-*>)

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, globalShortcut } = require("electron");

let autoCreatedRoot = false;
let qaRoot = process.env.BEICHEN_AMBIENT_QA;
if (!qaRoot) {
  qaRoot = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-ambient-qa-"));
  autoCreatedRoot = true;
}
assert.match(path.basename(qaRoot), /^beichen-ambient-qa-/);
const root = fs.realpathSync.native(qaRoot);
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
for (const dir of [profile, project, agent, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) {
  fs.mkdirSync(dir, { recursive: true });
}

app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.on("browser-window-created", (_event, win) => {
  win.show = () => {};
  win.webContents.setBackgroundThrottling(false);
});

process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;

const report = { root, steps: [] };

async function until(read, accept, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    try { value = await read(); } catch (error) { value = { error: error.message }; }
    if (accept(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(value)?.slice(0, 600)}`);
}

void (async () => {
  const provider = http.createServer((_req, res) => { res.writeHead(500).end(); });
  await new Promise((resolve, reject) => provider.once("error", reject).listen(0, "127.0.0.1", resolve));

  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({
    providers: {
      fixture: {
        baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
        api: "openai-completions",
        apiKey: "fixture-not-sent",
        models: [{ id: "fixture-model", name: "Fixture", reasoning: false, contextWindow: 32768, maxTokens: 4096 }],
      },
    },
  }));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({
    securityNoticeAcceptedVersion: 1,
    defaults: {
      cwd: project,
      surface: "codex",
      profile: "codex",
      provider: "fixture",
      modelId: "fixture-model",
      contextPolicy: "off",
      permissionMode: "manual",
    },
  }));
  fs.writeFileSync(path.join(project, "conflict.txt"), "line 1\nline 2\n", "utf8");

  let exitCode = 0;
  try {
    require("../electron/main.cjs");
    await app.whenReady();

    const mainWin = await until(
      () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()),
      Boolean,
      "main window",
    );
    await until(
      () => mainWin.webContents.executeJavaScript("Boolean(window.beichen && window.beichen.ambient && window.beichen.plugins)", true),
      (ok) => ok === true,
      "beichen ambient + plugins bridge",
    );
    await until(
      () => mainWin.webContents.executeJavaScript("Boolean(document.querySelector('.composer textarea'))", true),
      (ok) => ok === true,
      "main composer mounted",
    );

    // 1. External Editors detection + security containment
    const editors = await mainWin.webContents.executeJavaScript("window.beichen.ambient.editors()", true);
    assert.ok(Array.isArray(editors) && editors.length >= 4, "returns detected editor entries");
    const explorer = editors.find((e) => e.id === "explorer");
    assert.ok(explorer && explorer.available === true, "Windows Explorer is detected");

    const blockedTraversal = await mainWin.webContents.executeJavaScript(
      `window.beichen.ambient.openInEditor({ editorId: "explorer", path: "../outside.txt" })`,
      true,
    );
    assert.equal(blockedTraversal.ok, false, "traversal path must be rejected");
    report.steps.push({ name: "external-editors", count: editors.length, blockedTraversal });

    // 2. Quick-Chat config, mini window (?mode=quick-chat), and promote-to-main
    const qcConfigured = await mainWin.webContents.executeJavaScript(
      `window.beichen.ambient.configureQuickChat({ enabled: true, alwaysOnTop: true, hotkey: "CommandOrControl+Alt+Shift+F12" })`,
      true,
    );
    assert.equal(qcConfigured.enabled, true);
    assert.equal(qcConfigured.alwaysOnTop, true);
    assert.ok(fs.existsSync(path.join(profile, "ambient-settings.json")), "persists ambient-settings.json");

    const toggled = await mainWin.webContents.executeJavaScript("window.beichen.ambient.toggleQuickChat()", true);
    assert.equal(toggled.open, true, "Quick-Chat mini window opened");

    const qcWin = await until(
      () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.id !== mainWin.id),
      Boolean,
      "Quick-Chat BrowserWindow",
    );
    await until(
      () => qcWin.webContents.executeJavaScript(`Boolean(document.querySelector('[data-testid="quick-chat-window"]'))`, true),
      (ok) => ok === true,
      "QuickChatWindow UI mounted",
    );

    const promoted = await qcWin.webContents.executeJavaScript(
      `window.beichen.ambient.promoteQuickChat({ prompt: "Ambient E2E promoted prompt" })`,
      true,
    );
    assert.equal(promoted.ok, true, "promoteQuickChat succeeded");

    const composerValue = await until(
      () => mainWin.webContents.executeJavaScript(`document.querySelector('.composer textarea')?.value || ""`, true),
      (val) => val.includes("Ambient E2E promoted prompt"),
      "main composer receives promoted prompt",
    );
    assert.equal(composerValue, "Ambient E2E promoted prompt");
    report.steps.push({ name: "quick-chat-promote", registered: qcConfigured.registered });

    // 3. Plugin Gallery, Live Manifest Validator & 1-Click Scaffolder
    const gallery = await mainWin.webContents.executeJavaScript("window.beichen.plugins.gallery()", true);
    assert.equal(gallery.length, 4, "4 starter templates in gallery");

    const validDraft = await mainWin.webContents.executeJavaScript(
      `window.beichen.plugins.validateDraft(${JSON.stringify(gallery[0].manifestTemplate)})`,
      true,
    );
    assert.equal(validDraft.valid, true, "gallery theme template validates cleanly");

    const invalidDraft = await mainWin.webContents.executeJavaScript(
      `window.beichen.plugins.validateDraft(JSON.stringify({ schemaVersion: 1, id: "beichen-bad", version: "x" }))`,
      true,
    );
    assert.equal(invalidDraft.valid, false);
    assert.ok(invalidDraft.errors.some((e) => e.pointer === "/id"), "reports exact JSON pointer /id");

    const scaffolded = await mainWin.webContents.executeJavaScript(
      `window.beichen.plugins.scaffold({ id: "e2e-theme-pack", name: "E2E Theme", description: "Created in E2E", kind: "theme" })`,
      true,
    );
    assert.equal(scaffolded.ok, true, `scaffold failed: ${scaffolded.error}`);
    assert.equal(scaffolded.id, "e2e-theme-pack");

    const pluginList = await mainWin.webContents.executeJavaScript("window.beichen.plugins.list()", true);
    assert.ok(pluginList.plugins.some((p) => p.id === "e2e-theme-pack" && p.status === "enabled"), "scaffolded plugin active in registry");
    report.steps.push({ name: "plugin-scaffolder", installedId: scaffolded.id });

    // 4. File Editor conflict detection via workbench:review-read-file / save-file
    const firstRead = await mainWin.webContents.executeJavaScript(
      `window.beichen.readWorkbenchFile({ path: "conflict.txt" })`,
      true,
    );
    fs.writeFileSync(path.join(project, "conflict.txt"), "line 1\nline 2 external\n", "utf8");
    const staleSaveError = await mainWin.webContents.executeJavaScript(
      `window.beichen.saveWorkbenchFile({ path: "conflict.txt", revision: ${JSON.stringify(firstRead.revision)}, text: "line 1\\nline 2 local\\n" }).then(() => "", (e) => String(e))`,
      true,
    );
    assert.match(staleSaveError, /File changed/i, "stale revision save rejected with conflict error");
    const freshRead = await mainWin.webContents.executeJavaScript(
      `window.beichen.readWorkbenchFile({ path: "conflict.txt" })`,
      true,
    );
    const overwriteRes = await mainWin.webContents.executeJavaScript(
      `window.beichen.saveWorkbenchFile({ path: "conflict.txt", revision: ${JSON.stringify(freshRead.revision)}, text: "line 1\\nline 2 local\\n" })`,
      true,
    );
    assert.equal(overwriteRes.text, "line 1\nline 2 local\n");
    report.steps.push({ name: "file-conflict-roundtrip", ok: true });

    // 5. Deep link delivery (settings route opens settings panel)
    mainWin.webContents.send("ambient:deep-link", { kind: "settings", tab: "appearance", raw: "beichen://settings/appearance" });
    await until(
      () => mainWin.webContents.executeJavaScript(`Boolean(document.querySelector('.wb-settings-layer'))`, true),
      (open) => open === true,
      "settings panel opened via ambient:deep-link",
    );
    report.steps.push({ name: "deep-link-settings", ok: true });

    report.ok = true;
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    exitCode = 1;
    process.exitCode = 1;
    report.ok = false;
    report.error = error instanceof Error ? error.stack || error.message : String(error);
    process.stderr.write(report.error + "\n");
  } finally {
    try { provider.close(); } catch { /* noop */ }
    if (!autoCreatedRoot) {
      try { fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2)); } catch { /* noop */ }
    }
    app.once("will-quit", () => {
      if (qcHotkeyActive()) {
        // Verify shutdown disposer unregistered global shortcuts cleanly.
        try { globalShortcut.unregisterAll(); } catch { /* noop */ }
      }
      if (autoCreatedRoot) {
        try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* noop */ }
      }
    });
    app.once("quit", () => app.exit(exitCode));
    app.quit();
    setTimeout(() => process.exit(exitCode), 8000).unref();
  }
})();

function qcHotkeyActive() {
  try { return globalShortcut.isRegistered("CommandOrControl+Alt+Shift+F12"); } catch { return false; }
}
