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
const { createWorktreeService } = require("../electron/workspace/worktree-service.cjs");
const { createEscalationService } = require("../electron/escalations/service.cjs");
const { registerEscalationIpc } = require("../electron/escalations/ipc.cjs");
const { sha } = require("../electron/escalations/scope.cjs");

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
  assert.equal(process.platform, "win32");
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-outside-approval-electron-"));
  const project = path.join(root, "project checkout");
  const second = path.join(root, "other project");
  const web = path.join(root, "web");
  const profile = path.join(root, "profile");
  await Promise.all([project, second, web, profile].map((folder) => fs.mkdir(folder)));
  app.setPath("userData", profile);
  const helperPath = path.join(root, "beichen-approved-file.exe");
  const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await exec(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
    path.join(repository, "electron", "escalations", "build-replace-helper.ps1"), "-OutputPath", helperPath], { windowsHide: true });
  const git = (...args) => exec("git", ["-C", project, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0" } });
  await git("init", "-b", "main");
  await fs.writeFile(path.join(project, "tracked.txt"), "original checkout\n");
  await git("add", "tracked.txt");
  await git("-c", "user.name=Approval QA", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "QA fixture");
  const checkout = await createWorktreeService({ stateDir: path.join(profile, "workspace") }).create({ cwd: project, title: "Outside approval" });
  const outside = path.join(root, "outside canary.txt");
  const preimage = Buffer.from("private approved host fixture\r\n");
  const next = Buffer.from("updated by one verified file operation\r\n");
  await fs.writeFile(outside, preimage);

  await fs.symlink(path.join(repository, "node_modules"), path.join(web, "node_modules"), "junction");
  await fs.writeFile(path.join(web, "index.html"), '<!doctype html><html><meta charset="utf-8"><div id="root"></div><script type="module" src="/index.jsx"></script></html>');
  const module = path.join(repository, "src", "WorkbenchOutsideApprovalDock.tsx").replaceAll("\\", "/");
  const theme = path.join(repository, "src", "workbench.css").replaceAll("\\", "/");
  await fs.writeFile(path.join(web, "index.jsx"), `import React from "react"; import {createRoot} from "react-dom/client";
    import {WorkbenchOutsideApprovalDock} from ${JSON.stringify(module)}; import ${JSON.stringify(theme)};
    document.body.className="workbench-shell"; document.body.style.margin="0"; document.body.style.minHeight="100vh";
    const root=createRoot(document.querySelector("#root"));
    window.fixtureRender=(scope,tone,locale)=>{document.body.dataset.workbenchTone=tone;
      root.render(<main style={{padding:"10px",maxWidth:"560px"}}><WorkbenchOutsideApprovalDock api={window.approvals} locale={locale} scopeKey={scope}/></main>);};
    window.fixtureRender("project","charcoal","en");`);
  const { build } = await import("vite");
  await build({ root: web, configFile: false, base: "./", logLevel: "error", esbuild: { jsx: "automatic" }, build: { minify: false } });
  const preload = path.join(root, "preload.cjs");
  await fs.writeFile(preload, `const {contextBridge,ipcRenderer}=require("electron");
    const handlers=Object.fromEntries(["view","decide","cancel","revoke","recover"].map(key=>[key,(...args)=>ipcRenderer.invoke("outside-approval:"+key,...args)]));
    contextBridge.exposeInMainWorld("approvals",{...handlers,onChanged(listener){const receive=()=>listener();ipcRenderer.on("outside-approval:changed",receive);
      return ()=>ipcRenderer.removeListener("outside-approval:changed",receive);}});`);

  await app.whenReady();
  const window = new BrowserWindow({ width: 730, height: 650, show: false, webPreferences: { preload, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const first = { projectRoot: project, workspaceRoot: checkout.cwd, cwd: checkout.cwd, sessionId: randomUUID(), generation: 0, mode: "auto" };
  let scope = first;
  const core = createEscalationService({ stateDir: path.join(profile, "approval"), helperPath, protectedRoots: [profile],
    resolveScope: (record) => record === window && !window.isDestroyed() ? scope : null,
    notify(record) { if (record === window && !window.isDestroyed()) window.webContents.send("outside-approval:changed"); },
  });
  const controller = registerEscalationIpc({ ipcMain, recordForEvent: (event) => event.sender.id === window.webContents.id ? window : undefined,
    canAccess: (record) => record === window && !window.isDestroyed(), getService: () => core });
  const report = { root, providerRequests: 0 };
  try {
    await window.loadFile(path.join(web, "dist", "index.html"));
    const evaluate = (code) => window.webContents.executeJavaScript(code, true);
    const has = (text) => evaluate("document.body.innerText.includes(" + JSON.stringify(text) + ")");
    const click = (text) => evaluate(`(() => {const btn=[...document.querySelectorAll("button")].find(item=>item.textContent===${JSON.stringify(text)}&&!item.disabled);
      btn?.click();return Boolean(btn);})()`);
    async function capture(filename) {
      await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
      await fs.writeFile(path.join(root, filename), (await window.webContents.capturePage()).toPNG());
    }
    report.gpu = await evaluate(`(() => {const gl=document.createElement("canvas").getContext("webgl2");const ext=gl?.getExtension("WEBGL_debug_renderer_info");
      return ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):"";})()`);
    if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
    const read = await core.propose(window, { action: "read", file: outside });
    await until(() => has("Allow once"), "Read request card absent");
    assert.equal(await has("private approved host fixture"), false);
    await capture("pending-charcoal.png");
    assert.equal(await click("Deny"), true);
    assert.equal((await read.result).state, "denied");
    assert.deepEqual(await fs.readFile(outside), preimage);

    const write = await core.propose(window, { action: "update", file: outside, expectedSha: sha(preimage), data: next.toString("base64") });
    await evaluate('window.fixtureRender("project","parchment","zh")');
    await until(() => has("授权此项目"), "Localized write approval absent");
    assert.deepEqual(await fs.readFile(outside), preimage);
    await capture("pending-parchment.png");
    assert.equal(await click("授权此项目"), true);
    const written = await write.result;
    assert.equal(written.state, "completed", JSON.stringify(written));
    assert.deepEqual(await fs.readFile(outside), next);
    await until(() => has("此项目的文件授权"), "Saved grant not visible");
    await evaluate(`[...document.querySelectorAll("summary")].find(item=>item.textContent==="此项目的文件授权").click()`);
    assert.equal(await click("撤回"), true);
    await until(async () => (await core.list(window)).grants.length === 0, "Grant was not revoked");
    const nextWrite = await core.propose(window, { action: "update", file: outside, expectedSha: sha(next), data: preimage.toString("base64") });
    assert.equal(nextWrite.request.state, "pending");
    await until(() => has("授权此项目"), "Revocation did not require a new approval");
    assert.equal(await click("拒绝"), true);
    assert.equal((await nextWrite.result).state, "denied");
    controller.cancelRecord(window);
    scope = { ...first, projectRoot: second, workspaceRoot: second, cwd: second, sessionId: randomUUID(), generation: 1 };
    await evaluate('window.fixtureRender("second","parchment","zh")');
    await until(async () => !(await has("执行记录")), "Different project inherited old approval state");
    assert.deepEqual(await fs.readFile(outside), next);
    assert.equal((await git("status", "--porcelain=v1", "-z")).stdout, "");
    Object.assign(report, { deniedWithoutReadResult: true, nativeUpdate: true, revokedAndAskedAgain: true, priorProjectHidden: true, gitUnchanged: true, ok: true });
  } finally {
    await controller.dispose();
    window.destroy();
    await fs.writeFile(path.join(root, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  }
}

run().then(() => app.exit(0), (error) => { console.error(error.stack); app.exit(1); });
