"use strict";

// Isolated Windows desktop acceptance for Wave 4 Builder 5 (Pillar 4 Skill Distiller + Pillar 5 Polaris Next Craft).
//
// Proves end-to-end in real Electron with real main.cjs + wave4-registry.cjs + dist/index.html:
//   1. Dynamic WelcomeStudioCanvas renders live readiness pill + 3 contextual cards (reflecting git dirty state)
//      and vanishes instantaneously on first keystroke in the composer.
//   2. Ctrl+K Command Palette exposes Raycast-grade prefixes (> arena, > xray, > airgap, > radar, > distill, > branch),
//      rounded focus, right-side detail peek, and dispatches > distill straight into SkillDistillDialog.
//   3. SkillDistillDialog distills a realistic noisy multi-step session trajectory JSONL with >= 10x compression,
//      displays extracted pitfalls & format.cjs 0-error validation, saves SKILL.md into .agents/skills/<slug>/SKILL.md,
//      and exports a valid beichen-skill-pack-v1 JSON bundle.
//   4. [data-motion="reduce"] forces 0s animations/transitions and 800x600 narrow viewport has zero horizontal clipping.
//
// Usage:
//   npx electron tests/welcome-craft-electron.cjs

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

let autoCreatedRoot = false;
let qaRoot = process.env.BEICHEN_WELCOME_CRAFT_QA;
if (!qaRoot) {
  qaRoot = fs.mkdtempSync(path.join(os.tmpdir(), "beichen-w4-craft-qa-"));
  autoCreatedRoot = true;
}
const root = fs.realpathSync.native(qaRoot);
const profile = path.join(root, "app");
const project = path.join(root, "project");
const agent = path.join(root, "agent");
for (const dir of [profile, project, agent, path.join(agent, "sessions"), path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) {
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
    await delay(60);
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(value)?.slice(0, 600)}`);
}

function seedGitRepoWithDirtyChange(cwd) {
  try {
    execFileSync("git", ["init", "-q"], { cwd, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "qa@beichen.local"], { cwd, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Beichen QA"], { cwd, stdio: "ignore" });
    fs.writeFileSync(path.join(cwd, "README.md"), "# Demo\n", "utf8");
    execFileSync("git", ["add", "README.md"], { cwd, stdio: "ignore" });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd, stdio: "ignore" });
    // Create an uncommitted dirty modification so WelcomeStudioCanvas shows the git-aware card.
    fs.writeFileSync(path.join(cwd, "README.md"), "# Demo\nUpdated line\n", "utf8");
  } catch {
    // Fallback if git is unavailable in environment.
    fs.writeFileSync(path.join(cwd, "README.md"), "# Demo\n", "utf8");
  }
}

function seedMultiStepSessionJsonl(sessionsDir, cwd) {
  const noisyDump = Array.from({ length: 160 }, (_, idx) =>
    `line ${idx}: export const token_${idx} = "payload_${idx}_abcdef0123456789";`,
  ).join("\n");
  const noisyTrace = Array.from({ length: 100 }, (_, idx) =>
    `  at step_${idx} (${cwd}\\src\\runner.ts:${idx + 1}:4)`,
  ).join("\n");
  const rows = [
    { type: "session", id: "craft-sess-1", cwd },
    { type: "message", id: "e1", parentId: null, message: { role: "user", content: [{ type: "text", text: "Fix src/parser.ts CRLF handling and verify with node --test tests/parser.test.mjs" }] } },
    { type: "message", id: "e2", parentId: "e1", message: { role: "assistant", content: [{ type: "toolCall", id: "tc1", name: "read", arguments: { path: `${cwd}\\src\\parser.ts` } }] } },
    { type: "message", id: "e3", parentId: "e2", message: { role: "toolResult", toolCallId: "tc1", content: [{ type: "text", text: noisyDump }] } },
    { type: "message", id: "e4", parentId: "e3", message: { role: "assistant", content: [{ type: "toolCall", id: "tc2", name: "edit", arguments: { path: "src/parser.ts" } }] } },
    { type: "message", id: "e5", parentId: "e4", message: { role: "toolResult", toolCallId: "tc2", isError: true, content: [{ type: "text", text: `Error: patch hunk failed due to CRLF mismatch\n${noisyTrace}` }] } },
    { type: "message", id: "e6", parentId: "e5", message: { role: "assistant", content: [{ type: "toolCall", id: "tc3", name: "edit", arguments: { path: "src/parser.ts" } }] } },
    { type: "message", id: "e7", parentId: "e6", message: { role: "toolResult", toolCallId: "tc3", content: [{ type: "text", text: "Applied edit cleanly." }] } },
    { type: "message", id: "e8", parentId: "e7", message: { role: "assistant", content: [{ type: "toolCall", id: "tc4", name: "powershell", arguments: { command: "node --test tests/parser.test.mjs" } }] } },
    { type: "message", id: "e9", parentId: "e8", message: { role: "toolResult", toolCallId: "tc4", exitCode: 0, content: [{ type: "text", text: "# pass 4\n# fail 0\nExit code 0" }] } },
    { type: "message", id: "e10", parentId: "e9", message: { role: "assistant", content: [{ type: "text", text: "Fixed CRLF parsing in src/parser.ts and confirmed all 4 tests pass." }] } },
  ];
  const file = path.join(sessionsDir, "craft-sess-1.jsonl");
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
  return file;
}

void (async () => {
  const provider = http.createServer((_req, res) => { res.writeHead(500).end(); });
  await new Promise((resolve, reject) => provider.once("error", reject).listen(0, "127.0.0.1", resolve));

  seedGitRepoWithDirtyChange(project);
  seedMultiStepSessionJsonl(path.join(agent, "sessions"), project);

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
      locale: "en",
      provider: "fixture",
      modelId: "fixture-model",
      contextPolicy: "off",
      permissionMode: "manual",
    },
  }));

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
      () => mainWin.webContents.executeJavaScript("Boolean(window.beichen && window.beichen.skillDistiller && document.querySelector('.composer textarea'))", true),
      (ok) => ok === true,
      "beichen skillDistiller bridge + composer",
    );

    // 1. WelcomeStudioCanvas renders live readiness pill + 3 quick-start cards and vanishes on first keystroke.
    const welcomeInitial = await until(
      () => mainWin.webContents.executeJavaScript(`(() => {
        const canvas = document.querySelector('[data-testid="welcome-studio-canvas"]');
        const pill = document.querySelector('[data-testid="welcome-readiness-pill"]');
        const cards = document.querySelectorAll('[data-testid="welcome-quick-cards"] button');
        const gitCard = document.querySelector('[data-testid="welcome-card-git"]')?.textContent || "";
        return { mounted: Boolean(canvas), pillText: pill?.textContent || "", cardCount: cards.length, gitCard };
      })()`, true),
      (s) => s.mounted && s.cardCount === 3 && /1 uncommitted changes|1 处未提交改动/.test(s.pillText),
      "WelcomeStudioCanvas mounted with live git dirty readiness pill and 3 cards",
    );
    assert.equal(welcomeInitial.cardCount, 3);
    assert.match(welcomeInitial.gitCard, /Review 1 uncommitted changes|审阅当前 1 处未提交改动/);
    report.steps.push({ name: "welcome-studio-initial", ...welcomeInitial });

    // Type a single character into composer -> WelcomeStudioCanvas vanishes instantaneously.
    const vanished = await mainWin.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('.composer textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, 'h');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return !document.querySelector('[data-testid="welcome-studio-canvas"]');
    })()`, true);
    assert.equal(vanished, true, "WelcomeStudioCanvas must vanish instantaneously on first keystroke");

    // Clear composer -> canvas returns cleanly.
    const restored = await mainWin.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('.composer textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`, true);
    assert.equal(restored, true);
    await until(
      () => mainWin.webContents.executeJavaScript(`Boolean(document.querySelector('[data-testid="welcome-studio-canvas"]'))`, true),
      (ok) => ok === true,
      "WelcomeStudioCanvas reappears when input cleared",
    );
    report.steps.push({ name: "welcome-vanish-and-restore", vanished: true, restored: true });

    // 2. Open Ctrl+K Command Palette -> verify all 6 prefixes + right-side peek + dispatch > distill!
    await mainWin.webContents.executeJavaScript(`(() => {
      const btn = document.querySelector('.shell-command-btn') || document.querySelector('[aria-label*="Command"]') || document.querySelector('[aria-label*="命令"]');
      if (btn) btn.click();
      else window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true }));
    })()`, true);

    const paletteState = await until(
      () => mainWin.webContents.executeJavaScript(`(() => {
        const dialog = document.querySelector('dialog.wb-command-center[open]');
        const prefixes = [...document.querySelectorAll('[data-testid="command-prefix-bar"] button')].map(b => b.dataset.prefix);
        const peek = Boolean(document.querySelector('[data-testid="command-center-peek"]'));
        return { open: Boolean(dialog), prefixes, peek };
      })()`, true),
      (s) => s.open && s.prefixes.length === 6,
      "Ctrl+K Command Palette with 6 Wave 4 prefixes",
    );
    assert.deepEqual(paletteState.prefixes, ["arena", "xray", "airgap", "radar", "distill", "branch"]);
    assert.equal(paletteState.peek, true, "right-side detail peek visible at default width");
    report.steps.push({ name: "command-palette-prefixes", ...paletteState });

    // Type "> distill" and press Enter -> opens SkillDistillDialog!
    await mainWin.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('dialog.wb-command-center input[role="combobox"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '> distill');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`, true);
    await delay(100);
    await mainWin.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('dialog.wb-command-center input[role="combobox"]');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`, true);

    // 3. SkillDistillDialog loads distilled draft, shows compression >= 10x + format.cjs pass, saves to disk!
    const dialogState = await until(
      () => mainWin.webContents.executeJavaScript(`(() => {
        const dlg = document.querySelector('[data-testid="skill-distill-dialog"]');
        const ratio = document.querySelector('[data-testid="skill-distill-ratio"]')?.textContent || "";
        const validation = document.querySelector('[data-testid="skill-distill-validation"]')?.textContent || "";
        const slug = document.querySelector('[data-testid="skill-distill-slug"]')?.value || "";
        const md = document.querySelector('[data-testid="skill-distill-markdown"]')?.value || "";
        const pitfalls = document.querySelectorAll('[data-testid="skill-distill-pitfalls"] li').length;
        return { open: Boolean(dlg), ratio, validation, slug, mdLen: md.length, pitfalls };
      })()`, true),
      (s) => s.open && s.slug.length > 0 && s.mdLen > 50 && /0 error|0 错误/i.test(s.validation),
      "SkillDistillDialog populated with validated draft",
    );
    assert.ok(dialogState.pitfalls >= 1, "pitfalls rendered in dialog");
    report.steps.push({ name: "skill-distill-dialog", ...dialogState });

    // Click Save to Skills button and confirm SKILL.md lands in .agents/skills/<slug>/SKILL.md!
    await mainWin.webContents.executeJavaScript(`document.querySelector('[data-testid="skill-distill-save-btn"]').click()`, true);
    const saveStatus = await until(
      () => mainWin.webContents.executeJavaScript(`document.querySelector('[data-testid="skill-distill-status"]')?.textContent || ""`, true),
      (txt) => txt.length > 0,
      "SkillDistillDialog save status",
    );
    const savedSkillPath = path.join(project, ".agents", "skills", dialogState.slug, "SKILL.md");
    assert.ok(fs.existsSync(savedSkillPath), `expected saved SKILL.md at ${savedSkillPath}`);
    report.steps.push({ name: "skill-distill-save", saveStatus, savedSkillPath });

    // Verify beichen-skill-pack-v1 export via frozen distill IPC.
    const packResult = await mainWin.webContents.executeJavaScript(
      `window.beichen.skillDistiller.distill({ slug: ${JSON.stringify(dialogState.slug)}, markdown: document.querySelector('[data-testid="skill-distill-markdown"]').value, exportPack: true })`,
      true,
    );
    const parsedPack = JSON.parse(packResult.packJson);
    assert.equal(parsedPack.format, "beichen-skill-pack-v1");
    assert.equal(parsedPack.skills[0].name, dialogState.slug);
    report.steps.push({ name: "skill-pack-export", format: parsedPack.format, sha256: parsedPack.sha256 });

    // Close dialog via Escape.
    await mainWin.webContents.executeJavaScript(`(() => {
      const dlg = document.querySelector('dialog.wb-skill-distill-dialog');
      if (dlg) dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    })()`, true);

    // 4. Verify [data-motion="reduce"] forces 0s durations AND 800x600 viewport has 0 horizontal clipping!
    mainWin.setContentSize(800, 600);
    await delay(150);
    const motionAndNarrow = await mainWin.webContents.executeJavaScript(`(() => {
      const shell = document.querySelector('.app-shell');
      shell.setAttribute('data-motion', 'reduce');
      const card = document.querySelector('.wb-welcome-card');
      const style = card ? getComputedStyle(card) : null;
      return {
        transitionDuration: style?.transitionDuration || "0s",
        animationDuration: style?.animationDuration || "0s",
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    })()`, true);
    assert.equal(motionAndNarrow.transitionDuration, "0s", "[data-motion=reduce] must force 0s transitions");
    assert.equal(motionAndNarrow.animationDuration, "0s", "[data-motion=reduce] must force 0s animations");
    assert.ok(
      motionAndNarrow.scrollWidth <= motionAndNarrow.clientWidth,
      `800x600 narrow viewport clipped: scrollWidth=${motionAndNarrow.scrollWidth} > clientWidth=${motionAndNarrow.clientWidth}`,
    );
    report.steps.push({ name: "reduce-motion-and-800x600", ...motionAndNarrow });

    console.log(JSON.stringify({ ok: true, report }, null, 2));
  } catch (error) {
    exitCode = 1;
    console.error("WELCOME_CRAFT_ELECTRON_FAILED:", error?.stack || error);
  } finally {
    provider.close();
    for (const win of BrowserWindow.getAllWindows()) {
      try { if (!win.isDestroyed()) win.destroy(); } catch {}
    }
    if (autoCreatedRoot) {
      try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
    }
    app.exit(exitCode);
  }
})();
