"use strict";

// Isolated Electron desktop verification for:
// 1. P0-7: 0 renderer console errors (no Electron 44 sandboxed_renderer null startupData error)
//          and 0 "Ecosystem integration unavailable" stderr warnings on cold launches.
// 2. P0-8: Rapid preference write + window.close() persistence + last-session restoration on relaunch.
// 3. P0-4: Terminal capabilities reasonCode ("worktree_required") + 1-click workbench:terminal-bind-worktree.
//
// Usage: node tests/startup-clean-electron.cjs

const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const REPO = path.resolve(__dirname, "..");
const ELECTRON_EXE = path.join(REPO, "node_modules", "electron", "dist", "electron.exe");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeout = 25_000, interval = 80, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

class MiniCdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.exceptions = [];
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", (event) => reject(new Error(`CDP WS error: ${event.message || event}`)), { once: true });
    });
    this.ws.addEventListener("close", () => {
      for (const [, entry] of this.pending) entry.reject(new Error("CDP socket closed"));
      this.pending.clear();
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data.toString());
      if (message.id) {
        const entry = this.pending.get(message.id);
        if (entry) {
          this.pending.delete(message.id);
          if (message.error) entry.reject(new Error(message.error.message));
          else entry.resolve(message.result);
        }
      } else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        const text = (message.params.args || []).map((a) => a.value ?? a.description ?? JSON.stringify(a)).join(" ");
        this.consoleErrors.push(text);
      } else if (message.method === "Runtime.exceptionThrown") {
        const details = message.params.exceptionDetails || {};
        this.exceptions.push(details.exception?.description || details.text || "exception");
      }
    });
    await this.send("Runtime.enable");
    await this.send("Page.enable");
    return this;
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result?.value;
  }

  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function launchOnce({ dirs, profile }) {
  const port = await getFreePort();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(BEICHEN_|PI_|ELECTRON_|VITE_)/i.test(key)),
  );
  Object.assign(env, {
    APPDATA: dirs.appdata,
    LOCALAPPDATA: dirs.localappdata,
    USERPROFILE: dirs.home,
    HOME: dirs.home,
    PI_CODING_AGENT_DIR: dirs.agent,
    PI_OFFLINE: "1",
    PATH: `${path.join(os.homedir(), ".pi", "agent", "bin")}${path.delimiter}${process.env.PATH}`,
  });

  const child = spawn(ELECTRON_EXE, [".", `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`], {
    cwd: REPO,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });

  const target = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.find((entry) => entry.type === "page" && entry.url && !entry.url.startsWith("devtools://"));
  }, { timeout: 25_000, interval: 40, label: "CDP page target" });

  const cdp = await new MiniCdp(target.webSocketDebuggerUrl).connect();
  await waitFor(async () => {
    const ready = await cdp.eval(`Boolean(window.beichen && document.querySelector('#root')?.innerText?.trim()?.length > 0)`);
    return ready;
  }, { timeout: 25_000, interval: 100, label: "first paint with preload bridge" });

  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code) => resolve(code));
  });

  const gracefulClose = async () => {
    try {
      await cdp.send("Runtime.evaluate", { expression: "void window.beichen.close()", awaitPromise: false });
    } catch {
      try { await cdp.send("Runtime.evaluate", { expression: "window.close()", awaitPromise: false }); } catch {}
    }
    cdp.close();
    const exitCode = await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve(child.exitCode);
      const timer = setTimeout(() => {
        if (child.exitCode === null) {
          try { execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" }); } catch {}
        }
        resolve(child.exitCode);
      }, 20_000);
      exitPromise.then((code) => { clearTimeout(timer); resolve(code); });
    });
    return { exitCode, stdout, stderr };
  };

  return { cdp, gracefulClose, getLogs: () => ({ stdout, stderr }) };
}

function makeIsolatedRoot(prefix) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix));
  const dirs = Object.fromEntries(["appdata", "localappdata", "home", "agent", "project"].map((name) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    return [name, dir];
  }));
  fs.mkdirSync(path.join(dirs.home, "Documents"), { recursive: true });
  const profile = path.join(dirs.appdata, "beichen-pi-desktop");
  fs.mkdirSync(profile, { recursive: true });
  return { root, dirs, profile };
}

(async () => {
  assert.ok(fs.existsSync(path.join(REPO, "dist", "index.html")), "dist/index.html must be built before running startup-clean-electron.cjs");
  const cleanups = [];
  try {
    // 1. Fresh cold launch × 3: assert 0 console errors & 0 "Ecosystem integration unavailable" stderr.
    for (let i = 0; i < 3; i++) {
      const envBox = makeIsolatedRoot("beichen-startup-clean-");
      cleanups.push(envBox.root);
      const run = await launchOnce(envBox);
      await sleep(600);
      const bridge = await run.cdp.eval(`({
        hasBootstrap: typeof window.beichen?.bootstrap === "function",
        hasBindWorktree: typeof window.beichen?.terminal?.bindWorktree === "function",
        hasRepairWorktree: typeof window.beichen?.workspaceLifecycle?.repairWorktree === "function",
        hasSetRestoreLastSession: typeof window.beichen?.setRestoreLastSession === "function",
      })`);
      assert.deepEqual(bridge, {
        hasBootstrap: true,
        hasBindWorktree: true,
        hasRepairWorktree: true,
        hasSetRestoreLastSession: true,
      }, `run ${i}: preload bridge must expose all new Contract A/B APIs`);
      assert.deepEqual(run.cdp.consoleErrors, [], `run ${i}: expected 0 renderer console errors`);
      assert.deepEqual(run.cdp.exceptions, [], `run ${i}: expected 0 uncaught renderer exceptions`);
      const closed = await run.gracefulClose();
      assert.equal(closed.exitCode, 0, `run ${i}: graceful close should exit with 0 (stderr=${closed.stderr})`);
      assert.equal(closed.stderr.includes("Ecosystem integration unavailable"), false, `run ${i}: stderr must not report ecosystem failure: ${closed.stderr}`);
      process.stdout.write(`[startup-clean] fresh run ${i + 1}/3 ok (consoleErrors=0, exit=0)\n`);
    }

    // 2. Seeded project + session: verify rapid localStorage persistence on close, last-session restoration,
    //    terminal reasonCode === "worktree_required", and 1-click bindWorktree().
    const persistBox = makeIsolatedRoot("beichen-persist-relaunch-");
    cleanups.push(persistBox.root);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: persistBox.dirs.project, windowsHide: true });
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@beichen.invalid", "commit", "--allow-empty", "-q", "-m", "init"], {
      cwd: persistBox.dirs.project,
      windowsHide: true,
    });
    fs.writeFileSync(path.join(persistBox.dirs.project, "README.md"), "# Persist test\n");

    // Seed a real Pi JSONL session file for this project.
    const sessionsDir = path.join(persistBox.dirs.agent, "sessions", "persist-test");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const seededSessionId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const seededSessionFile = path.join(sessionsDir, `${seededSessionId}.jsonl`);
    const nowIso = new Date().toISOString();
    fs.writeFileSync(
      seededSessionFile,
      [
        JSON.stringify({ type: "session", version: 3, id: seededSessionId, timestamp: nowIso, cwd: persistBox.dirs.project }),
        JSON.stringify({
          type: "message",
          id: "msg-1",
          parentId: null,
          timestamp: nowIso,
          message: { role: "user", content: [{ type: "text", text: "PERSIST_SENTINEL_PROMPT" }], timestamp: Date.now() },
        }),
      ].join("\n") + "\n",
    );

    const projectKey = process.platform === "win32"
      ? fs.realpathSync.native(persistBox.dirs.project).toLowerCase()
      : fs.realpathSync.native(persistBox.dirs.project);
    fs.writeFileSync(
      path.join(persistBox.profile, "beichen-settings.json"),
      JSON.stringify({
        securityNoticeAcceptedVersion: 1,
        firstRunCompletedVersion: 1,
        restoreLastSession: true,
        defaults: { cwd: persistBox.dirs.project, surface: "codex", profile: "codex", contextPolicy: "off" },
        lastSessionByCwd: { [projectKey]: seededSessionFile },
      }, null, 2),
    );

    // Launch 1: verify saved session restored, write a last-second localStorage preference, and close immediately.
    const launch1 = await launchOnce(persistBox);
    const state1 = await waitFor(async () => {
      return launch1.cdp.eval(`window.beichen.command({ type: "get_state" }).catch(() => null)`);
    }, { timeout: 20_000, interval: 150, label: "Pi state on launch 1" });
    assert.equal(state1.sessionId, seededSessionId, "launch 1 must restore saved session instead of creating a blank session");

    // Verify unbound terminal capabilities include reasonCode === "worktree_required".
    const termCapsBefore = await launch1.cdp.eval(`window.beichen.terminal.capabilities()`);
    assert.equal(termCapsBefore.available, false);
    if (process.platform === "win32" && fs.existsSync(path.join(REPO, "resources", "windows-sandbox", "BeichenWindowsSandbox.exe"))) {
      assert.equal(termCapsBefore.reasonCode, "worktree_required", `expected worktree_required, got ${JSON.stringify(termCapsBefore)}`);
    }

    // Write a last-second localStorage value and immediately close (testing flushSessionStorage in release phase).
    await launch1.cdp.eval(`localStorage.setItem("beichen.p08.sentinel", "saved-right-before-close")`);
    assert.deepEqual(launch1.cdp.consoleErrors, [], "launch 1 must have 0 console errors");
    const exit1 = await launch1.gracefulClose();
    assert.equal(exit1.exitCode, 0, `launch 1 must exit cleanly with 0 (stderr=${exit1.stderr})`);
    assert.equal(exit1.stderr.includes("Ecosystem integration unavailable"), false, "launch 1 ecosystem must boot cleanly");
    process.stdout.write(`[startup-clean] launch 1 ok (restored=${state1.sessionId}, termReason=${termCapsBefore.reasonCode})\n`);

    // Launch 2: verify rapid localStorage write persisted AND bindWorktree() works in 1 click!
    const launch2 = await launchOnce(persistBox);
    const sentinel = await launch2.cdp.eval(`localStorage.getItem("beichen.p08.sentinel")`);
    assert.equal(sentinel, "saved-right-before-close", "last-second localStorage write must persist across rapid close");

    const state2 = await waitFor(async () => {
      return launch2.cdp.eval(`window.beichen.command({ type: "get_state" }).catch(() => null)`);
    }, { timeout: 20_000, interval: 150, label: "Pi state on launch 2" });
    assert.equal(state2.sessionId, seededSessionId, "launch 2 must restore the same last active session");

    // Test 1-click terminal worktree binding.
    const bound = await launch2.cdp.eval(`window.beichen.terminal.bindWorktree()`);
    assert.equal(bound.ok, true, `bindWorktree should succeed: ${JSON.stringify(bound)}`);
    assert.ok(bound.workspaceId, "bindWorktree returns workspaceId");
    assert.ok(bound.sessionId, "bindWorktree returns sessionId");

    if (process.platform === "win32" && fs.existsSync(path.join(REPO, "resources", "windows-sandbox", "BeichenWindowsSandbox.exe"))) {
      const termCapsAfter = await launch2.cdp.eval(`window.beichen.terminal.capabilities()`);
      assert.equal(termCapsAfter.available, true, `terminal capabilities should become available after bindWorktree: ${JSON.stringify(termCapsAfter)}`);
      assert.equal(termCapsAfter.workspaceId, bound.workspaceId);
    }

    assert.deepEqual(launch2.cdp.consoleErrors, [], "launch 2 must have 0 console errors");
    const exit2 = await launch2.gracefulClose();
    assert.equal(exit2.exitCode, 0, `launch 2 must exit cleanly with 0 (stderr=${exit2.stderr})`);
    assert.equal(exit2.stderr.includes("Ecosystem integration unavailable"), false, "launch 2 ecosystem must boot cleanly");

    process.stdout.write("PASS startup-clean-electron.cjs: 0 console errors (3x fresh + 2x relaunch), ecosystem clean, shutdown persistence + session restore + terminal bindWorktree verified.\n");
  } finally {
    for (const dir of cleanups) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  }
})().then(() => {
  process.exit(0);
}, (error) => {
  console.error("FAIL startup-clean-electron.cjs:", error);
  process.exit(1);
});
