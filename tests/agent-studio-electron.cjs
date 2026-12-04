"use strict";

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const shellUi = require("./fixtures/shell-ui.cjs");

const temporary = fs.realpathSync.native(os.tmpdir());
const root = fs.mkdtempSync(path.join(temporary, "beichen-agent-studio-e2e-"));
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
const sessionData = path.join(root, "chromium");
const home = path.join(root, "home");
const appdata = path.join(root, "appdata");

for (const dir of [profile, project, agent, sessionData, home, appdata]) {
  fs.mkdirSync(dir, { recursive: true });
}

const git = (cwd, ...args) =>
  children.execFileSync("git", ["-C", cwd, ...args], {
    windowsHide: true,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" },
  }).trimEnd();

// Seed an isolated Git repo with an untrusted project agent file to verify trust gating.
git(root, "init", "-b", "main", project);
git(project, "config", "core.autocrlf", "false");
fs.mkdirSync(path.join(project, "src"), { recursive: true });
fs.mkdirSync(path.join(project, ".beichen", "agents"), { recursive: true });
fs.writeFileSync(path.join(project, "src", "index.ts"), "export const ready = true;\n");
fs.writeFileSync(
  path.join(project, ".beichen", "agents", "untrusted-project-bot.json"),
  JSON.stringify({
    id: "untrusted-project-bot",
    scope: "project",
    name: "Untrusted Project Bot",
    description: "Should never load while workspace is untrusted.",
    systemPrompt: "Untrusted prompt.",
    permissionCeiling: "plan",
  }),
);
git(project, "add", "--", ".");
git(project, "-c", "user.name=QA", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "seed");

fs.writeFileSync(
  path.join(profile, "beichen-settings.json"),
  JSON.stringify({
    securityNoticeAcceptedVersion: 1,
    firstRunCompleted: true,
    defaults: { cwd: project, surface: "codex", profile: "codex", contextPolicy: "off" },
  }),
);

app.setPath("userData", profile);
app.setPath("sessionData", sessionData);
app.setPath("home", home);
app.setPath("appData", appdata);
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.on("browser-window-created", (_event, win) => {
  win.show = () => {};
  win.setBounds({ x: 0, y: 0, width: 1360, height: 880 });
});

process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=en");

async function until(read, accepts, label, timeout = 25_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (accepts(value)) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(value)?.slice(0, 800)}`);
}

void (async () => {
  const consoleErrors = [];
  let exitCode = 0;
  try {
    require("../electron/main.cjs");
    await app.whenReady();
    const win = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "main window");
    win.webContents.on("console-message", (_event, level, message) => {
      if (level >= 3) consoleErrors.push(message);
    });
    const js = (code) => win.webContents.executeJavaScript(code);

    await until(() => js("Boolean(window.beichen && window.beichen.agentStudio && document.querySelector('.app-shell'))"), Boolean, "shell mount");

    // 1. Verify Agent Studio IPCs + trust gating.
    const ipcCheck = await js(`(async () => {
      const initial = await window.beichen.agentStudio.list();
      const ids = initial.map((a) => a.id);
      const untrustedBlocked = !ids.includes("untrusted-project-bot");
      let projectSaveBlocked = false;
      try {
        await window.beichen.agentStudio.save({ id: "sneaky", scope: "project", name: "Sneaky", systemPrompt: "Nope" });
      } catch {
        projectSaveBlocked = true;
      }
      const saved = await window.beichen.agentStudio.save({
        id: "e2e-reviewer",
        name: "E2E Reviewer",
        nameZh: "端到端审查员",
        description: "Checks Wave 3 Agent Studio flows.",
        systemPrompt: "Verify Wave 3 contracts strictly.",
        permissionCeiling: "plan",
        allowedTools: ["read", "grep", "ls"],
        memoryScope: "project",
        tags: ["e2e", "wave3"],
      });
      const dup = await window.beichen.agentStudio.duplicate("architect");
      const removed = await window.beichen.agentStudio.remove(dup.id);
      return {
        builtinCount: initial.filter((a) => a.scope === "builtin").length,
        untrustedBlocked,
        projectSaveBlocked,
        savedId: saved.id,
        dupId: dup.id,
        removedOk: removed.ok,
      };
    })()`);
    assert.equal(ipcCheck.builtinCount, 4, "4 starter personas present");
    assert.equal(ipcCheck.untrustedBlocked, true, "untrusted project agent blocked");
    assert.equal(ipcCheck.projectSaveBlocked, true, "untrusted project save blocked");
    assert.equal(ipcCheck.savedId, "e2e-reviewer");
    assert.equal(ipcCheck.dupId, "architect-copy");
    assert.equal(ipcCheck.removedOk, true);

    // 2. Open Customize › Agents in real renderer and verify Agent Studio UI in EN + ZH and Obsidian + Paper.
    await js(`(() => {
      window.dispatchEvent(new CustomEvent('beichen:open-customize', { detail: { tab: 'agents' } }));
    })()`);
    await until(() => js("Boolean(document.querySelector('.cz-tabs [role=tab]'))"), Boolean, "Customize page");
    await js(`(() => {
      const tabs = [...document.querySelectorAll('.cz-tabs [role=tab]')];
      const agentsTab = tabs.find((el) => /agents|智能体/i.test(el.textContent || ''));
      if (!agentsTab) throw new Error("Agents tab missing in Customize");
      agentsTab.click();
    })()`);

    await until(() => js("Boolean(document.querySelector('[data-agent-studio=\"true\"] [data-agent-id=\"e2e-reviewer\"]'))"), Boolean, "Agent Studio panel & custom agent card");

    // Switch to Paper theme and Chinese locale to confirm clean theming & i18n.
    await js(shellUi.setTone("parchment"));
    await js(shellUi.setLanguage("zh"));
    const zhStudioText = await js("document.querySelector('[data-agent-studio=\"true\"]')?.textContent || ''");
    assert.match(zhStudioText, /智能体工作室/);
    assert.match(zhStudioText, /端到端审查员/);
    await js(shellUi.setTone("charcoal"));
    await js(shellUi.setLanguage("en"));

    // 3. Create a multi-step Mission with custom persona and verify MissionDagView + telemetry IPC.
    const missionId = await js(`(async () => {
      const created = await window.beichen.createWorkbenchMission({
        title: "Wave 3 Swarm DAG E2E",
        tasks: [
          { key: "design", title: "Architect spec", role: "agent:architect", text: "Draft architecture spec.", dependsOn: [], workspaceKey: "main" },
          { key: "review", title: "E2E review", role: "agent:e2e-reviewer", text: "Verify spec against contracts.", dependsOn: ["design"], workspaceKey: "main" },
        ],
      });
      return created.id;
    })()`);
    assert.ok(missionId);

    const telemetry = await js(`window.beichen.missionControl.telemetry(${JSON.stringify(missionId)})`);
    assert.equal(telemetry.missionId, missionId);
    assert.equal(telemetry.tasks.length, 2);
    assert.equal(telemetry.tasks[0].role, "agent:architect");
    assert.equal(telemetry.tasks[1].role, "agent:e2e-reviewer");
    assert.deepEqual(telemetry.tasks[1].dependsOn, ["design"]);

    await js(shellUi.openView("Missions"));
    await until(() => js(`Boolean(document.querySelector('[data-mission-dag="${missionId}"]'))`), Boolean, "MissionDagView mount");
    const dagState = await js(`(async () => {
      const root = document.querySelector('[data-mission-dag="${missionId}"]');
      const nodes = [...root.querySelectorAll('[data-dag-node]')].map((el) => el.dataset.dagNode);
      const edges = root.querySelectorAll('.wb-dag-edge').length;
      const metrics = [...root.querySelectorAll('[data-metric]')].map((el) => el.dataset.metric);
      // Toggle Trace Tree view and wait for React paint
      const traceBtn = [...root.querySelectorAll('.wb-segment')].find((el) => /trace/i.test(el.textContent || ''));
      traceBtn?.click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const traceRows = root.querySelectorAll('[data-trace-node]').length;
      return { nodes, edges, metrics, traceRows };
    })()`);
    assert.deepEqual(dagState.nodes, ["design", "review"]);
    assert.equal(dagState.edges, 1);
    assert.ok(dagState.metrics.includes("tokens") && dagState.metrics.includes("cost"));
    assert.equal(dagState.traceRows, 2);

    assert.deepEqual(consoleErrors, [], `Unexpected renderer console errors: ${consoleErrors.join(" | ")}`);
    console.log("PASS agent-studio-electron:", JSON.stringify({ ipcCheck, dagState }));
  } catch (error) {
    console.error("FAIL agent-studio-electron:", error);
    exitCode = 1;
  } finally {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // Ignore cleanup races on Windows file handles.
    }
    app.exit(exitCode);
  }
})();
