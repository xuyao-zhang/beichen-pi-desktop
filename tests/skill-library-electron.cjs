"use strict";

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { promisify } = require("node:util");
const { app, BrowserWindow, ipcMain } = require("electron");
const { createSkillLibrary } = require("../electron/skill-library/library.cjs");
const { registerSkillLibraryIpc } = require("../electron/skill-library/ipc.cjs");
const { importPack } = require("../electron/skill-library/format.cjs");

const repository = path.join(__dirname, "..");
const exec = promisify(execFile);
if (process.platform === "win32") app.commandLine.appendSwitch("force_high_performance_gpu");

async function until(operation, label) {
  const deadline = Date.now() + 12_000;
  do {
    if (await operation()) return;
    await delay(40);
  } while (Date.now() < deadline);
  throw new Error(label);
}

async function run() {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-skill-library-electron-"));
  const source = path.join(root, "source checkout");
  const target = path.join(root, "target checkout");
  const web = path.join(root, "web");
  const profile = path.join(root, "profile");
  await Promise.all([source, target, web, profile].map((folder) => fs.mkdir(folder)));
  app.setPath("userData", profile);
  const git = (cwd, ...args) => exec("git", ["-C", cwd, ...args], {
    windowsHide: true, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0" },
  });
  for (const checkout of [source, target]) await git(checkout, "init", "-b", "main");
  const skill = path.join(source, ".agents", "skills", "review-notes");
  await fs.mkdir(path.join(skill, "references"), { recursive: true });
  const original = Buffer.from("\uFEFF---\r\nname: review-notes\r\ndescription: Review one Share fixture\r\n---\r\nExact on-demand body canary.\r\n");
  await fs.writeFile(path.join(skill, "SKILL.md"), original);
  await fs.writeFile(path.join(skill, "references", "proof.txt"), "Reference bytes.\r\n");

  await fs.symlink(path.join(repository, "node_modules"), path.join(web, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  await fs.writeFile(path.join(web, "index.html"), '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/index.jsx"></script></body></html>');
  const panel = path.join(repository, "src", "WorkbenchSkillLibraryPanel.tsx").replaceAll("\\", "/");
  const theme = path.join(repository, "src", "workbench.css").replaceAll("\\", "/");
  await fs.writeFile(path.join(web, "index.jsx"), `import React from "react"; import {createRoot} from "react-dom/client";
    import {WorkbenchSkillLibraryPanel} from ${JSON.stringify(panel)}; import ${JSON.stringify(theme)};
    document.body.className="workbench-shell"; document.body.style.margin="0"; document.body.style.minHeight="100vh";
    const root=createRoot(document.querySelector("#root"));
    window.fixtureRender=(scope,tone,locale)=>{document.body.dataset.workbenchTone=tone;
      root.render(<main style={{padding:"10px",maxWidth:"462px"}}><WorkbenchSkillLibraryPanel api={window.skills} locale={locale} scopeKey={scope}/></main>);};
    window.fixtureRender("source","charcoal","en");`);
  const { build } = await import("vite");
  await build({ root: web, configFile: false, base: "./", logLevel: "error", esbuild: { jsx: "automatic" }, build: { minify: false } });
  const preload = path.join(root, "preload.cjs");
  await fs.writeFile(preload, `const { contextBridge, ipcRenderer }=require("electron");
    const actions={view:"view",setProject:"set-project",adopt:"adopt",open:"open",previewImport:"preview-import",
      import:"import",cancelImport:"cancel-import",export:"export",run:"run",stop:"stop"};
    contextBridge.exposeInMainWorld("skills",Object.fromEntries(Object.entries(actions).map(([key,action])=>
      [key,(...args)=>ipcRenderer.invoke("skills:"+action,...args)])));`);
  await app.whenReady();

  const file = path.join(root, "approved-team.beichen-skills.json");
  const library = createSkillLibrary({ stateDir: path.join(profile, "skill-library") });
  const window = new BrowserWindow({ width: 680, height: 750, show: false, webPreferences: { preload, sandbox: true,
    contextIsolation: true, backgroundThrottling: false } });
  let active = { root: source, cwd: source, sessionId: randomUUID(), generation: 0 };
  const controller = registerSkillLibraryIpc({ ipcMain, recordForEvent: (event) => event.sender.id === window.webContents.id ? window : undefined,
    scopeForRecord: () => active, canAccess: (record) => record === window && !window.isDestroyed(), getLibrary: () => library,
    savePackDialog: () => file, openPackDialog: () => file });
  const report = { root, providerRequests: 0 };
  try {
    const prior = (await git(source, "status", "--porcelain=v1", "-z")).stdout;
    await window.loadFile(path.join(web, "dist", "index.html"));
    const evaluate = (js) => window.webContents.executeJavaScript(js, true);
    const has = (text) => evaluate("document.body.innerText.includes(" + JSON.stringify(text) + ")");
    const click = (text) => evaluate(`(() => {const item=[...document.querySelectorAll("button")].find(
      b=>b.textContent.trim()===${JSON.stringify(text)}&&!b.disabled);item?.click();return Boolean(item);})()`);
    async function screenshot(name) {
      await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
      await fs.writeFile(path.join(root, name), (await window.webContents.capturePage()).toPNG());
    }
    report.gpu = await evaluate(`(() => {const gl=document.createElement("canvas").getContext("webgl2");
      const ext=gl?.getExtension("WEBGL_debug_renderer_info");return ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):"";})()`);
    if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
    await until(() => has("This project has no authorized skills."), "Discovery was not opt-in");
    assert.equal(await has("review-notes"), false);
    await evaluate('document.querySelector(".wb-skill-policy input").click()');
    await until(() => has("Review one Share fixture"), "Authorized source metadata missing");
    assert.equal(await has("Exact on-demand body canary."), false);
    assert.equal(await click("Review instructions"), true);
    await until(() => has("Exact on-demand body canary."), "Explicit source preview missing");
    assert.equal(await has("The separate session is unavailable here."), true);
    // The checkboxes carry the product accent at the kit size, not the system blue box.
    const check = await evaluate('(() => { const style = getComputedStyle(document.querySelector(".wb-skill-policy input")); const accent = getComputedStyle(document.documentElement).getPropertyValue("--wb-accent").trim(); return { width: style.width, height: style.height, accent: style.accentColor, token: accent }; })()');
    assert.equal(check.width, "16px"); assert.equal(check.height, "16px");
    assert.notEqual(check.accent, "auto", "skill checkbox uses the accent color");
    await screenshot("scoped-source-charcoal.png");
    await evaluate('document.querySelector("[aria-label^=\\"Select for export\\"]").click()');
    assert.equal(await click("Export selected skills"), true);
    await until(() => has("Team pack saved"), "Export status missing");
    const exported = await fs.readFile(file);
    const [packed] = await importPack(exported);
    assert.deepEqual(Buffer.from(packed.files.find((entry) => entry.path === "SKILL.md").data, "base64"), original);

    controller.cancelRecord(window);
    active = { root: target, cwd: target, sessionId: randomUUID(), generation: 1 };
    await evaluate('window.fixtureRender("target","parchment","zh")');
    await until(() => has("当前项目没有已授权的技能。"), "Fresh project shows old scope");
    assert.equal(await has("Exact on-demand body canary."), false);
    assert.equal(await click("打开团队包"), true);
    await until(() => has("核验团队包"), "Import preview missing");
    assert.equal(await has("Exact on-demand body canary."), false);
    assert.deepEqual((await library.view(active)).skills, []);
    assert.equal(await click("确认导入"), true);
    await until(() => has("团队包已导入"), "Import receipt missing");
    assert.equal((await library.view(active)).skills[0].kind, "pack");
    assert.equal(await click("查看指令"), true);
    await until(() => has("Exact on-demand body canary."), "Imported exact body preview missing");
    await screenshot("imported-team-parchment.png");
    assert.deepEqual(await fs.readFile(path.join(skill, "SKILL.md")), original);
    assert.equal((await git(source, "status", "--porcelain=v1", "-z")).stdout, prior);
    assert.equal((await git(target, "status", "--porcelain=v1", "-z")).stdout, "");
    assert.deepEqual(await fs.readdir(target), [".git"]);
    Object.assign(report, { explicitDiscovery: true, onDemandBody: true, packDigest: packed.version,
      exactManifest: true, confirmedImport: true, gitUnchanged: true, ok: true });
  } finally {
    await controller.dispose();
    window.destroy();
    await fs.writeFile(path.join(root, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  }
}

run().then(() => app.exit(0), (error) => { console.error(error.stack); app.exit(1); });
