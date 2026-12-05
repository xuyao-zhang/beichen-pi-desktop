"use strict";

// Isolated Electron E2E test for P1-8:
// Verifies Automation Inbox approve -> merge into project with automatic Rewind
// checkpoint creation + checkpoint restore, plus Inbox Re-plan & Escalate to Code.

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const { startScriptedProvider } = require("./fixtures/scripted-provider.cjs");

const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "beichen-automation-inbox-e2e-"));
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const userData = path.join(root, "user-data");
const sessionData = path.join(root, "session-data");
const home = path.join(root, "home");
const appData = path.join(root, "app-data");
for (const dir of [project, agent, userData, sessionData, home, appData]) fs.mkdirSync(dir, { recursive: true });

const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
};
function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    env: gitEnv,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}

git(project, "init", "-b", "main");
git(project, "config", "user.name", "Automation E2E");
git(project, "config", "user.email", "automation-e2e@example.invalid");
git(project, "config", "core.autocrlf", "false");
fs.writeFileSync(path.join(project, "tracked.txt"), "base line\n");
git(project, "add", "--", "tracked.txt");
git(project, "commit", "-m", "Initial baseline");

app.setPath("userData", userData);
app.setPath("sessionData", sessionData);
app.setPath("home", home);
app.setPath("appData", appData);
app.commandLine.appendSwitch("force_high_performance_gpu");
if (process.platform === "win32") app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.on("browser-window-created", (_event, win) => {
  win.show = () => {};
  win.setBounds({ x: 0, y: 0, width: 1280, height: 840 });
});

process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
process.env.PI_CODING_AGENT_SESSION_DIR = path.join(agent, "sessions");
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=en");

const FIRST_PATCH = [
  "*** Begin Patch",
  "*** Update File: tracked.txt",
  "@@",
  "-base line",
  "+updated by automation",
  "*** Add File: automation-output.txt",
  "+automation evidence",
  "*** End Patch",
].join("\n");

const REPLAN_PATCH = [
  "*** Begin Patch",
  "*** Add File: replan-note.txt",
  "+refined via replan",
  "*** End Patch",
].join("\n");

async function until(check, label, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)?.slice(0, 1000)}`);
}

let provider;
let exitCode = 0;

async function runTest() {
  provider = await startScriptedProvider({
    scripts: {
      "inbox-auto": ({ turn, firstUser }) => {
        const isReplan = firstUser.includes("Follow-up Re-plan Feedback");
        if (turn === 0) {
          return {
            delay: 50,
            tool: { name: "apply_patch", arguments: { patch: isReplan ? REPLAN_PATCH : FIRST_PATCH } },
          };
        }
        return { delay: 50, text: isReplan ? "Re-plan run completed." : "Initial automation run completed." };
      },
    },
  });

  const modelSpec = {
    id: "auto-model",
    name: "Auto Fixture",
    reasoning: false,
    input: ["text"],
    contextWindow: 32768,
    maxTokens: 2048,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  fs.writeFileSync(
    path.join(agent, "models.json"),
    JSON.stringify({
      providers: {
        fixture: {
          baseUrl: provider.url,
          api: "openai-completions",
          apiKey: "loopback-fixture",
          models: [modelSpec],
        },
      },
    }),
  );
  fs.writeFileSync(
    path.join(agent, "settings.json"),
    JSON.stringify({ defaultProvider: "fixture", defaultModel: "auto-model", defaultThinkingLevel: "off", retry: { enabled: false } }),
  );
  fs.writeFileSync(
    path.join(userData, "beichen-settings.json"),
    JSON.stringify({
      securityNoticeAcceptedVersion: 1,
      defaults: { cwd: project, surface: "codex", profile: "codex", provider: "fixture", modelId: "auto-model", thinkingLevel: "off", contextPolicy: "off" },
    }),
  );

  require("../electron/main.cjs");

  const win = await until(() => BrowserWindow.getAllWindows().find((item) => !item.isDestroyed()), "main window", 30_000);
  await until(
    () => win.webContents.executeJavaScript("Boolean(window.beichen && window.beichen.automations && window.beichen.listWorkbenchCheckpoints)").catch(() => false),
    "preload bridge ready",
    30_000,
  );

  // 1. Create, enable, and trigger an automation job through real IPC.
  const created = await win.webContents.executeJavaScript(`(async () => {
    const job = await window.beichen.automations.create({
      title: "Nightly Inbox Patch",
      role: "executor",
      instructions: "[[script:inbox-auto]] Update tracked.txt and add automation-output.txt",
      selection: { provider: "fixture", modelId: "auto-model", thinkingLevel: "off" },
      triggers: {},
    });
    const enabled = await window.beichen.automations.enable({ id: job.id, revision: job.revision, enabled: true });
    const run = await window.beichen.automations.run({ id: enabled.id, revision: enabled.revision, requestId: "e2e-run-1" });
    return { job: enabled, receiptId: run.receipt.id };
  })()`);
  assert.ok(created.receiptId, "automation run must produce a receipt ID");

  // 2. Wait for the background worker to finish and populate Inbox triage.
  const pendingItem = await until(
    () => win.webContents.executeJavaScript(`(async () => {
      const snap = await window.beichen.automations.list();
      return snap.triage.find((entry) => entry.receipt.id === ${JSON.stringify(created.receiptId)}) ?? null;
    })()`),
    "automation triage item",
    45_000,
  );
  assert.equal(pendingItem.state, "pending");
  assert.equal(pendingItem.diff.changes, 2);
  assert.match(pendingItem.diff.preview, /\+updated by automation/);

  // 3. Test Escalate to Code on the Inbox item.
  const escalated = await win.webContents.executeJavaScript(
    `window.beichen.automations.escalate({ reportId: ${JSON.stringify(created.receiptId)} })`,
  );
  assert.equal(escalated.ok, true);
  assert.match(escalated.prompt, /Nightly Inbox Patch/);
  assert.match(escalated.prompt, new RegExp(created.receiptId));
  assert.match(escalated.prompt, /\+updated by automation/);
  assert.ok(escalated.cwd && fs.existsSync(escalated.cwd), "escalate should return valid cwd");

  // 4. Approve report and merge into project; verify Rewind checkpoint is created & works!
  const beforeCheckpoints = await win.webContents.executeJavaScript("window.beichen.listWorkbenchCheckpoints()");
  const beforeIds = new Set(beforeCheckpoints.map((cp) => cp.id));

  const mergeResult = await win.webContents.executeJavaScript(`(async () => {
    const approved = await window.beichen.automations.review({
      receiptId: ${JSON.stringify(created.receiptId)},
      revision: ${JSON.stringify(pendingItem.revision)},
      decision: "approved",
    });
    return window.beichen.automations.merge({
      receiptId: ${JSON.stringify(created.receiptId)},
      revision: approved.revision,
    });
  })()`);
  assert.equal(mergeResult.state, "merged");
  assert.equal(mergeResult.report.merge.applied, true);
  assert.equal(fs.readFileSync(path.join(project, "tracked.txt"), "utf8"), "updated by automation\n");
  assert.equal(fs.readFileSync(path.join(project, "automation-output.txt"), "utf8"), "automation evidence\n");

  const afterCheckpoints = await win.webContents.executeJavaScript("window.beichen.listWorkbenchCheckpoints()");
  const mergeCheckpoint = afterCheckpoints.find((cp) => !beforeIds.has(cp.id));
  assert.ok(mergeCheckpoint, "Inbox merge must record a Rewind checkpoint before mutating the project");

  // Preview and restore the Rewind checkpoint (code only) and prove project reverts cleanly!
  const restored = await win.webContents.executeJavaScript(`(async () => {
    const preview = await window.beichen.previewWorkbenchCheckpoint(${JSON.stringify(mergeCheckpoint.id)});
    return window.beichen.restoreWorkbenchCheckpoint({
      id: ${JSON.stringify(mergeCheckpoint.id)},
      mode: "code",
      revision: preview.revision,
    });
  })()`);
  assert.equal(restored.codeRestored, true, "checkpoint restore must restore code files");
  assert.equal(fs.readFileSync(path.join(project, "tracked.txt"), "utf8"), "base line\n");
  assert.equal(fs.existsSync(path.join(project, "automation-output.txt")), false);

  // 5. Test Re-plan: queues a refined follow-up run carrying feedback notes.
  const replanRes = await win.webContents.executeJavaScript(
    `window.beichen.automations.replan({ reportId: ${JSON.stringify(created.receiptId)}, feedback: "Also add replan-note.txt with refined notes" })`,
  );
  assert.equal(replanRes.ok, true);
  assert.ok(replanRes.runId && replanRes.runId !== created.receiptId);

  const replanItem = await until(
    () => win.webContents.executeJavaScript(`(async () => {
      const snap = await window.beichen.automations.list();
      return snap.triage.find((entry) => entry.receipt.id === ${JSON.stringify(replanRes.runId)}) ?? null;
    })()`),
    "re-planned follow-up triage item",
    45_000,
  );
  assert.equal(replanItem.state, "pending");
  assert.match(replanItem.diff.preview, /replan-note\.txt/);
  assert.match(replanItem.diff.preview, /\+refined via replan/);

  console.log("PASS automation-inbox-merge-electron (merge + rewind checkpoint + replan + escalate)");
}

app.whenReady().then(async () => {
  try {
    await runTest();
  } catch (error) {
    exitCode = 1;
    process.exitCode = 1;
    console.error("FAIL automation-inbox-merge-electron:", error);
  } finally {
    try { await provider?.close(); } catch {}
    app.once("quit", () => app.exit(exitCode));
    app.quit();
    setTimeout(() => process.exit(exitCode), 5000).unref();
  }
});

app.on("will-quit", () => {
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 }); } catch {}
});
