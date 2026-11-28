"use strict";

// Desktop evidence for the per-profile single-instance lock.
//
// The primary instance runs the production main process on real Pi RPC with a
// loopback fixture. Two more launches of the same profile follow: a plain one
// must exit at once and bring the existing (minimized) window back, and a fork
// launch (--fork-session/--fork-entry) must exit and have the primary open the
// fork in a new window. Neither later launch may start a window or a Pi child.
//
//   BEICHEN_SINGLE_QA=<empty %TEMP%\beichen-single-qa-*> electron tests/single-instance-fork-electron.cjs [--require-RTX5080]

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

const secondary = process.argv.includes("--secondary");
const root = fs.realpathSync.native(process.env.BEICHEN_SINGLE_QA || "");
assert.match(path.basename(root), /^beichen-single-qa-[a-z0-9]+$/i);
assert.equal(path.dirname(root).toLowerCase(), fs.realpathSync.native(require("node:os").tmpdir()).toLowerCase(), "QA root must be in %TEMP%");
const requireGpu = process.argv.includes("--require-RTX5080");
const profile = path.join(root, "profile");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
if (!secondary) {
  assert.equal(fs.readdirSync(root).length, 0, "QA requires its own empty temporary directory");
  for (const directory of [profile, project, agent, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) {
    fs.mkdirSync(directory, { recursive: true });
  }
}
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("documents", project);
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=en");

if (secondary) {
  // A later launch of the same profile: record what it created, then let main.cjs decide.
  const marker = path.join(root, `secondary-${process.pid}.json`);
  const spawned = [];
  const spawn = children.spawn;
  children.spawn = function guardedSpawn(executable, args, options) {
    if (Array.isArray(args) && args.includes("rpc")) spawned.push("pi");
    return spawn.call(this, executable, args, options);
  };
  const record = (code, how) => {
    if (!fs.existsSync(marker)) fs.writeFileSync(marker, JSON.stringify({ code, how, windows: BrowserWindow.getAllWindows().length, piChildren: spawned.length }));
  };
  const exit = app.exit.bind(app);
  app.exit = (code = 0) => { record(code, "app.exit"); exit(code); };
  process.on("exit", (code) => record(code, "process-exit"));
  require("../electron/main.cjs");
} else {
  const { createScriptedOpenAI } = require("./fixtures/scripted-openai.cjs");
  const report = { startedAt: new Date().toISOString(), steps: [] };
  const fixture = createScriptedOpenAI({ model: "single-model", plan: async () => ({ label: "reply", steps: [{ text: "Single instance fixture reply." }] }) });
  const until = async (read, accept, label, timeout = 20_000) => {
    const deadline = Date.now() + timeout;
    let value;
    while (Date.now() < deadline) {
      value = await read();
      if (accept(value)) return value;
      await delay(40);
    }
    throw new Error(label + " " + JSON.stringify(value)?.slice(0, 800));
  };
  const launch = async (extra) => {
    const started = Date.now();
    const child = children.spawn(process.execPath, [__filename, "--secondary", ...extra], {
      env: { ...process.env, BEICHEN_SINGLE_QA: root }, stdio: "ignore", windowsHide: true });
    const code = await new Promise((resolve) => child.once("exit", resolve));
    const marker = path.join(root, `secondary-${child.pid}.json`);
    const recorded = fs.existsSync(marker) ? JSON.parse(fs.readFileSync(marker, "utf8")) : null;
    return { code, ms: Date.now() - started, recorded };
  };

  void (async () => {
    try {
      await fixture.start();
      fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
        defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "single-model", thinkingLevel: "off", contextPolicy: "off" } }));
      fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
        baseUrl: fixture.baseUrl, api: "openai-completions", apiKey: "loopback-fixture",
        models: [{ id: "single-model", name: "Single fixture", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 }],
      } } }));
      fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "single-model", defaultThinkingLevel: "off" }));
      require("../electron/main.cjs");
      await app.whenReady();
      const win = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production window");
      const js = (source) => win.webContents.executeJavaScript(source);
      const state = () => js("window.beichen?.command({type:'get_state'}).catch(() => null)");
      await until(state, (value) => Boolean(value?.sessionId), "real Pi RPC ready", 30_000);
      const gpu = await app.getGPUInfo("complete");
      report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing };
      if (requireGpu) assert.match(report.gpu.renderer, /NVIDIA GeForce RTX 5080/i);
      await js("window.beichen.command({ type: 'prompt', message: 'Seed the session for a fork' })");
      await until(state, (value) => value && !value.isStreaming && value.sessionFile && fs.existsSync(value.sessionFile), "first reply saved", 30_000);
      const seeded = await state();
      const entries = fs.readFileSync(seeded.sessionFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
      const userEntry = entries.find((entry) => entry.type === "message" && entry.message?.role === "assistant");
      assert(userEntry, "an assistant entry to fork from");

      win.minimize();
      await until(() => win.isMinimized(), Boolean, "minimized");
      const plain = await launch([]);
      report.plain = plain;
      assert.equal(plain.code, 0, "a second launch exits cleanly");
      assert.deepEqual({ windows: plain.recorded?.windows, piChildren: plain.recorded?.piChildren }, { windows: 0, piChildren: 0 },
        "the second launch never opened a window or a Pi child");
      await until(() => !win.isMinimized(), Boolean, "the existing window came back");
      assert.equal(BrowserWindow.getAllWindows().length, 1);

      const fork = await launch(["--fork-session", seeded.sessionId, "--fork-entry", userEntry.id]);
      report.fork = fork;
      assert.equal(fork.code, 0);
      assert.deepEqual({ windows: fork.recorded?.windows, piChildren: fork.recorded?.piChildren }, { windows: 0, piChildren: 0 });
      const opened = await until(() => BrowserWindow.getAllWindows().find((candidate) => candidate !== win), Boolean, "fork window in the primary", 30_000);
      const forkState = await until(() => opened.webContents.executeJavaScript("window.beichen?.command({type:'get_state'}).catch(() => null)"),
        (value) => Boolean(value?.sessionId) && value.sessionId !== seeded.sessionId, "fork session ready", 30_000);
      const sessions = await js("window.beichen.listWorkbenchSessions({ includeArchived: true })");
      const child = sessions.find((session) => session.id === forkState.sessionId);
      assert.equal(child?.parentSessionId, seeded.sessionId, "the new window holds a fork of the seeded session");
      report.forkSession = { id: forkState.sessionId, parent: child.parentSessionId };

      const invalid = await launch(["--fork-session", "not-a-session"]);
      report.invalid = invalid;
      assert.equal(invalid.recorded?.windows, 0);
      await delay(500);
      assert.equal(BrowserWindow.getAllWindows().length, 2, "an invalid fork request opens nothing");
      report.ok = true;
    } catch (error) {
      report.ok = false;
      report.error = error.stack;
    } finally {
      fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
      console.log(JSON.stringify({ ok: report.ok, error: report.error?.split("\n").slice(0, 3).join(" | ") }));
      await fixture.close();
      // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
      app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
      app.quit();
    }
  })();
}
