"use strict";

// Desktop acceptance for the workbench error boundaries.
//
//   electron tests/error-boundary-electron.cjs --require-RTX5080
//
// The production boundary component and the workbench stylesheets are built
// with Vite and rendered in Electron around two panels, as WorkbenchPanels
// wraps each inspector pane. One panel throws while rendering. It alone shows the bilingual
// fallback; the other panel and a counter outside the inspector keep their
// state, "Reload this area" remounts the panel once it can render again, and
// both palettes are captured.

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow } = require("electron");

const repository = path.join(__dirname, "..");
if (process.platform === "win32") app.commandLine.appendSwitch("force_high_performance_gpu");

async function until(operation, label, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  let value;
  do {
    value = await operation();
    if (value) return value;
    await delay(40);
  } while (Date.now() < deadline);
  throw new Error(label + " " + JSON.stringify(value));
}

async function run() {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, "beichen-error-boundary-electron-"));
  const web = path.join(root, "web");
  await fs.mkdir(web);
  app.setPath("userData", path.join(root, "profile"));
  await fs.symlink(path.join(repository, "node_modules"), path.join(web, "node_modules"), "junction");
  const src = (name) => JSON.stringify(path.join(repository, "src", name).replaceAll("\\", "/"));
  await fs.writeFile(path.join(web, "index.html"), '<!doctype html><html><meta charset="utf-8"><div id="root"></div><script type="module" src="/index.jsx"></script></html>');
  await fs.writeFile(path.join(web, "index.jsx"), `import React, { useState } from "react"; import { createRoot } from "react-dom/client";
    import { WorkbenchErrorBoundary } from ${src("WorkbenchErrorBoundary.tsx")};
    import ${src("styles.css")}; import ${src("workbench.css")}; import ${src("workbenchTheme.css")};
    window.bomb = true;
    function Panel({ name }) {
      const [clicks, setClicks] = useState(0);
      if (name === "Files" && window.bomb) throw new Error("Cannot read properties of undefined (reading 'rows')");
      return <section className="fixture-panel" data-panel={name}><h3>{name}</h3>
        <button type="button" onClick={() => setClicks((value) => value + 1)}>{name} clicks {clicks}</button></section>;
    }
    function Outside() {
      const [count, setCount] = useState(0);
      return <button type="button" className="fixture-outside" onClick={() => setCount((value) => value + 1)}>composer {count}</button>;
    }
    const root = createRoot(document.querySelector("#root"));
    window.fixtureRender = (tone, locale) => {
      document.body.className = "app-shell workbench-shell"; document.body.dataset.workbenchTone = tone; document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
      root.render(<main style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, padding: 12, minHeight: "100vh", background: "var(--wb-canvas)" }}>
        <div><Outside /></div>
        <div>{["Files", "Changes"].map((name) => <WorkbenchErrorBoundary key={name} scope={"inspector:" + name} variant="pane"><Panel name={name} /></WorkbenchErrorBoundary>)}</div>
      </main>);
    };
    window.fixtureRender("charcoal", "en");`);
  const { build } = await import("vite");
  await build({ root: web, configFile: false, base: "./", logLevel: "error", esbuild: { jsx: "automatic" }, build: { minify: false } });
  // Destroying the fixture window must not quit before the report is written.
  app.on("window-all-closed", () => {});
  await app.whenReady();
  const window = new BrowserWindow({ width: 900, height: 520, show: false, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { root, errors: [] };
  window.webContents.on("console-message", (event) => { if (event.level === "error") report.errors.push(String(event.message).slice(0, 200)); });
  try {
    await window.loadFile(path.join(web, "dist", "index.html"));
    const evaluate = (code) => window.webContents.executeJavaScript(code, true);
    const text = (selector) => evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.innerText).join("\\n")`);
    const click = (selector, label) => evaluate(`(() => { const node = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find((item) => item.textContent.trim() === ${JSON.stringify(label)}); node?.click(); return Boolean(node); })()`);
    const capture = async (name) => {
      await evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
      await fs.writeFile(path.join(root, name), (await window.webContents.capturePage()).toPNG());
    };
    report.gpu = await evaluate(`(() => { const gl = document.createElement("canvas").getContext("webgl2"); const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ""; })()`);
    if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);

    // Only the failing panel is replaced; the others keep working and keep their state.
    const fallback = await until(() => text(".wb-error-boundary"), "fallback");
    assert.match(fallback, /This panel stopped working/);
    assert.match(fallback, /Other panels and the conversation keep working\./);
    assert.equal(await evaluate("document.querySelector('.wb-error-boundary').getAttribute('role')"), "alert");
    assert.equal(await evaluate("document.querySelector('.wb-error-boundary').dataset.errorScope"), "inspector:Files");
    assert.equal(await click(".fixture-outside", "composer 0"), true);
    assert.equal(await click(".fixture-panel button", "Changes clicks 0"), true);
    await until(async () => (await text(".fixture-outside")) === "composer 1" && (await text("[data-panel=Changes] button")) === "Changes clicks 1", "siblings work");
    // The error message is shown without conversation text, and keyboard users reach the retry button.
    assert.match(fallback, /Cannot read properties of undefined \(reading 'rows'\)/);
    assert.equal(await evaluate("document.querySelector('.wb-error-boundary button').tabIndex"), 0);
    await capture("panel-failed-charcoal-en.png");

    // Retry while the failure persists shows the fallback again; once fixed it remounts cleanly.
    assert.equal(await click(".wb-error-boundary button", "Reload panel"), true);
    await until(() => text(".wb-error-boundary"), "fallback after a failed retry");
    await evaluate("window.bomb = false; true");
    assert.equal(await click(".wb-error-boundary button", "Reload panel"), true);
    await until(async () => (await text("[data-panel=Files] button")) === "Files clicks 0", "panel remounted");
    assert.equal(await evaluate("document.querySelectorAll('.wb-error-boundary').length"), 0);
    assert.equal(await text(".fixture-outside"), "composer 1", "state outside the panel survived");

    // Chinese copy on the Parchment palette.
    // The next render of the same panel fails again and is contained again.
    await evaluate("window.bomb = true; window.fixtureRender('parchment', 'zh'); true");
    const zh = await until(() => text(".wb-error-boundary"), "Chinese fallback");
    assert.match(zh, /此面板已停止工作/);
    assert.match(zh, /重新加载面板/);
    await capture("panel-failed-parchment-zh.png");
    assert.ok(report.errors.some((line) => line.includes("[beichen] inspector:Files failed to render")), "the failure is reported to the console");
    report.ok = true;
  } finally {
    window.destroy();
    await fs.writeFile(path.join(root, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ok: report.ok, root, gpu: report.gpu }));
  }
}

run().then(() => app.exit(0), (error) => { console.error(error.stack); app.exit(1); });
