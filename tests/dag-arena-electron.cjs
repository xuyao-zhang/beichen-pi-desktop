"use strict";

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");
const shellUi = require("./fixtures/shell-ui.cjs");
const { createScriptedOpenAI } = require("./fixtures/scripted-openai.cjs");

const temporary = fs.realpathSync.native(os.tmpdir());
const root = fs.mkdtempSync(path.join(temporary, "beichen-dag-arena-e2e-"));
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

git(root, "init", "-b", "main", project);
git(project, "config", "core.autocrlf", "false");
fs.mkdirSync(path.join(project, "src"), { recursive: true });
fs.writeFileSync(path.join(project, "src", "index.ts"), "export const version = 1;\n");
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

  const localModelA = createScriptedOpenAI({
    model: "qwen3-32b-e2e",
    plan: () => ({
      steps: [
        { delay: 20, text: "Proposal A (Local Qwen3):\n" },
        { delay: 20, text: "Use Ed25519 keys with strict read-only verification.\n" },
        { delay: 10, text: "Shared footer line." },
      ],
      usage: { prompt_tokens: 240, completion_tokens: 28, prompt_tokens_details: { cached_tokens: 216 } },
    }),
  });
  const localModelB = createScriptedOpenAI({
    model: "deepseek-r1-e2e",
    plan: () => ({
      steps: [
        { delay: 25, text: "Proposal B (DeepSeek R1):\n" },
        { delay: 25, text: "Keep RS256 alongside Ed25519 during rollout.\n" },
        { delay: 10, text: "Shared footer line." },
      ],
      usage: { prompt_tokens: 240, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 180 } },
    }),
  });

  try {
    await localModelA.start();
    await localModelB.start();

    require("../electron/main.cjs");
    await app.whenReady();
    const win = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "main window");
    win.webContents.on("console-message", (_event, level, message) => {
      if (level >= 3) consoleErrors.push(message);
    });
    const js = (code) => win.webContents.executeJavaScript(code);

    await until(
      () => js("Boolean(window.beichen && window.beichen.branchDag && window.beichen.arena && document.querySelector('.app-shell'))"),
      Boolean,
      "shell & wave4 bridge mount",
    );

    // 1. Register two loopback custom models via real IPC so Arena has selectable contenders.
    await js(`(async () => {
      await window.beichen.saveCustomApi({
        name: "Local Qwen3-32B",
        baseUrl: ${JSON.stringify(localModelA.baseUrl)},
        api: "openai-completions",
        modelId: "qwen3-32b-e2e",
        modelName: "Qwen3-32B",
        contextWindow: 32768,
        maxTokens: 4096,
        useApiKey: false,
      });
      await window.beichen.saveCustomApi({
        name: "Local DeepSeek-R1",
        baseUrl: ${JSON.stringify(localModelB.baseUrl)},
        api: "openai-completions",
        modelId: "deepseek-r1-e2e",
        modelName: "DeepSeek-R1",
        contextWindow: 32768,
        maxTokens: 4096,
        useApiKey: false,
      });
    })()`);

    // Wait briefly for backend to settle with the linear empty session.
    await delay(300);

    // 2. Verify Tier 0 Calm Progressive Disclosure: linear session renders ZERO DAG chrome!
    const linearCheck = await js(`(async () => {
      const tree = await window.beichen.branchDag.inspectTree();
      return {
        linear: tree.linear,
        branchCount: tree.branchCount,
        pillPresent: Boolean(document.querySelector('[data-branch-dag-pill="true"]')),
        railPresent: Boolean(document.querySelector('[data-branch-dag-rail="true"]')),
      };
    })()`);
    assert.equal(linearCheck.linear, true, "fresh session must be linear");
    assert.equal(linearCheck.pillPresent, false, "linear session must render ZERO Title Bar branch pill");
    assert.equal(linearCheck.railPresent, false, "linear session must render ZERO right-edge branch rail");

    // 3. Open Multi-Model Arena and run dual loopback comparison.
    await js(`window.dispatchEvent(new CustomEvent('beichen:wave4-command', { detail: { action: 'arena', open: true } }))`);
    await until(() => js("Boolean(document.querySelector('[data-arena-stage=\"true\"] [data-arena-start=\"true\"]'))"), Boolean, "Arena stage mount");

    // Confirm VETO-3 read-only isolation badge is shown and start Arena via IPC + UI sync.
    const arenaInfo = await js(`(async () => {
      const customs = await window.beichen.listCustomApis();
      const left = customs.find((c) => c.modelId === "qwen3-32b-e2e");
      const right = customs.find((c) => c.modelId === "deepseek-r1-e2e");
      const started = await window.beichen.arena.start({
        prompt: "Compare signing keys for our API",
        left: { provider: left.providerId, modelId: left.modelId, label: left.name, baseUrl: left.baseUrl },
        right: { provider: right.providerId, modelId: right.modelId, label: right.name, baseUrl: right.baseUrl },
        compareDiff: false,
      });
      return { isolationMode: started.isolationMode, writeToolsAllowed: started.writeToolsAllowed, arenaId: started.arenaId };
    })()`);
    assert.equal(arenaInfo.isolationMode, "read-only-snapshot");
    assert.equal(arenaInfo.writeToolsAllowed, false);

    // Wait for both contenders to finish streaming into the live DOM!
    await until(
      () => js(`(() => {
        const left = document.querySelector('[data-arena-body="left"]')?.textContent || '';
        const right = document.querySelector('[data-arena-body="right"]')?.textContent || '';
        const leftPick = document.querySelector('[data-arena-pick="left"]');
        return left.includes('Proposal A') && right.includes('Proposal B') && leftPick && !leftPick.disabled;
      })()`),
      Boolean,
      "dual loopback streaming rendered in Arena panes",
    );

    // Toggle Highlight Differences and verify diff lines render cleanly.
    const diffCheck = await js(`(async () => {
      const toggle = document.querySelector('[data-arena-diff-toggle="true"]');
      toggle.click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        pressed: toggle.getAttribute('aria-pressed'),
        changedLines: document.querySelectorAll('[data-diff-line="changed"]').length,
        leftCost: document.querySelector('[data-arena-cost="left"]')?.textContent || '',
      };
    })()`);
    assert.equal(diffCheck.pressed, "true");
    assert.ok(diffCheck.changedLines >= 2, "divergent lines highlighted");
    assert.match(diffCheck.leftCost, /\$0/);

    // 4. Resize Electron window to 800x600 and verify smooth collapse to .wb-segmented with ZERO horizontal overflow!
    win.setMinimumSize(640, 480);
    win.setBounds({ x: 0, y: 0, width: 800, height: 600 });
    await until(
      () => js("window.innerWidth <= 800 && document.querySelector('[data-arena-stage=\"true\"]')?.getAttribute('data-arena-layout') === 'narrow'"),
      Boolean,
      "Arena narrow collapse at 800x600",
    );
    const narrowMetrics = await js(`(() => {
      const stage = document.querySelector('[data-arena-stage="true"]');
      const segmented = document.querySelector('[data-arena-segmented="true"]');
      const tabs = [...(segmented?.querySelectorAll('.wb-segment') || [])];
      tabs[2]?.click();
      return {
        scrollWidth: stage.scrollWidth,
        clientWidth: stage.clientWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        hasSegmented: Boolean(segmented),
        tabCount: tabs.length,
      };
    })()`);
    assert.equal(narrowMetrics.hasSegmented, true, "narrow viewport shows .wb-segmented switcher");
    assert.equal(narrowMetrics.tabCount, 3, "Model A | Model B | Diff tabs present");
    assert.ok(narrowMetrics.scrollWidth <= narrowMetrics.clientWidth, `Arena stage overflowed at 800x600: ${narrowMetrics.scrollWidth} > ${narrowMetrics.clientWidth}`);
    assert.ok(narrowMetrics.docScrollWidth <= narrowMetrics.docClientWidth, `Document overflowed at 800x600: ${narrowMetrics.docScrollWidth} > ${narrowMetrics.docClientWidth}`);

    // 5. Resize back to 1360x880 and promote Left contender as winner!
    win.setBounds({ x: 0, y: 0, width: 1360, height: 880 });
    await until(
      () => js("document.querySelector('[data-arena-stage=\"true\"]')?.getAttribute('data-arena-layout') === 'wide'"),
      Boolean,
      "Arena wide layout restore",
    );
    await js("document.querySelector('[data-arena-pick=\"left\"]')?.click()");
    await until(
      () => js("Boolean(document.querySelector('[data-arena-winner-banner=\"true\"]'))"),
      Boolean,
      "Arena winner promoted banner",
    );

    // Close Arena and verify Title Bar "2 branches" pill + right-edge 1.5px SVG branch rail bloom immediately!
    await js(`window.dispatchEvent(new CustomEvent('beichen:wave4-command', { detail: { action: 'arena', open: false } }))`);
    await until(
      () => js("Boolean(document.querySelector('[data-branch-dag-pill=\"true\"]') && document.querySelector('[data-branch-dag-rail=\"true\"]'))"),
      Boolean,
      "Branch DAG pill and right-edge SVG rail revealed after Arena winner promotion",
    );

    const postArenaChrome = await js(`(() => {
      const pill = document.querySelector('[data-branch-dag-pill="true"]');
      const rail = document.querySelector('[data-branch-dag-rail="true"]');
      return {
        pillText: pill?.textContent?.trim(),
        branchCount: pill?.getAttribute('data-branch-count'),
        railPaths: rail?.querySelectorAll('path').length || 0,
      };
    })()`);
    assert.equal(postArenaChrome.branchCount, "2");
    assert.match(postArenaChrome.pillText, /2 branches/);
    assert.ok(postArenaChrome.railPaths >= 2, "SVG cubic-bezier paths rendered on right-edge rail");

    // 6. Open BranchDagScrubber by clicking Title Bar pill, test keyboard navigation + diff + branch switch!
    await js("document.querySelector('[data-branch-dag-pill=\"true\"]')?.click()");
    await until(() => js("Boolean(document.querySelector('[data-branch-dag-scrubber=\"true\"] [data-dag-node-id]'))"), Boolean, "BranchDagScrubber open");

    const scrubberCheck = await js(`(async () => {
      const scrubber = document.querySelector('[data-branch-dag-scrubber="true"]');
      const nodes = [...scrubber.querySelectorAll('[data-dag-node-id]')];
      const beforeFocused = scrubber.querySelector('[data-focused="true"]')?.getAttribute('data-dag-node-id');
      scrubber.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const afterFocused = scrubber.querySelector('[data-focused="true"]')?.getAttribute('data-dag-node-id');
      const compareBtn = [...scrubber.querySelectorAll('button')].find((b) => /Compare diff|对比差异/i.test(b.textContent || ''));
      compareBtn?.click();
      return { nodeCount: nodes.length, beforeFocused, afterFocused };
    })()`);
    assert.ok(scrubberCheck.nodeCount >= 3, "User prompt + winner + runner-up nodes visible in DAG");
    assert.notEqual(scrubberCheck.beforeFocused, scrubberCheck.afterFocused, "ArrowRight navigated to sibling branch");

    await until(() => js("Boolean(document.querySelector('[data-branch-diff-panel=\"true\"]'))"), Boolean, "branch diff panel");

    // Verify Chinese locale & Paper theme render cleanly with native zh copy!
    await js(shellUi.setTone("parchment"));
    await js(shellUi.setLanguage("zh"));
    const zhText = await js("document.querySelector('[data-branch-dag-scrubber=\"true\"]')?.textContent || ''");
    assert.match(zhText, /对话分支与时间轴/);
    assert.match(zhText, /2 分支/);

    // Switch back to Obsidian + EN and switch to the runner-up sibling via Enter key!
    await js(shellUi.setTone("charcoal"));
    await js(shellUi.setLanguage("en"));
    await js(`(() => {
      const scrubber = document.querySelector('[data-branch-dag-scrubber="true"]');
      scrubber.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await until(() => js("!document.querySelector('[data-branch-dag-scrubber=\"true\"]')"), Boolean, "BranchDagScrubber closed after Enter switch");

    const afterSwitch = await js("window.beichen.branchDag.inspectTree()");
    assert.equal(afterSwitch.branchCount, 2);
    assert.equal(afterSwitch.activeLeafId, scrubberCheck.afterFocused, "Enter switched active branch to sibling");

    assert.deepEqual(consoleErrors, [], `Unexpected renderer console errors: ${consoleErrors.join(" | ")}`);
    console.log("PASS dag-arena-electron:", JSON.stringify({ linearCheck, diffCheck, narrowMetrics, postArenaChrome, scrubberCheck }));
  } catch (error) {
    console.error("FAIL dag-arena-electron:", error);
    exitCode = 1;
  } finally {
    await localModelA.close().catch(() => undefined);
    await localModelB.close().catch(() => undefined);
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // Ignore Windows handle release timing on temp cleanup.
    }
    app.exit(exitCode);
  }
})();
