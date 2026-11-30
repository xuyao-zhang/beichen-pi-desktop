"use strict";

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { generateKeyPairSync, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { promisify } = require("node:util");
const { app, BrowserWindow, ipcMain, safeStorage } = require("electron");
const { WorkbenchStore } = require("../electron/workbench/store.cjs");
const { createWorktreeService } = require("../electron/workspace/worktree-service.cjs");
const { registerEnvironmentIpc } = require("../electron/environments/ipc.cjs");

const repository = path.join(__dirname, "..");
const exec = promisify(execFile);
if (process.platform === "win32") app.commandLine.appendSwitch("force_high_performance_gpu");

async function until(operation, label) {
  const limit = Date.now() + 12_000;
  do {
    const result = await operation();
    if (result) return result;
    await delay(40);
  } while (Date.now() < limit);
  throw new Error(label);
}

function publicFixtureKey() {
  const prefix = Buffer.from("ssh-ed25519");
  const publicBytes = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  const encode = (bytes) => { const length = Buffer.alloc(4); length.writeUInt32BE(bytes.length); return Buffer.concat([length, bytes]); };
  return `ssh-ed25519 ${Buffer.concat([encode(prefix), encode(publicBytes)]).toString("base64")}`;
}

async function run() {
  assert.equal(process.platform, "win32");
  assert.equal(process.arch, "x64");
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-environments-electron-"));
  const source = path.join(root, "source");
  const web = path.join(root, "web");
  const userData = path.join(root, "profile");
  await Promise.all([source, web, userData].map((directory) => fs.mkdir(directory)));
  app.setPath("userData", userData);
  const options = { stateDir: path.join(userData, "environment"), workspaceStateDir: path.join(userData, "workspace"),
    sessionDatabase: path.join(userData, "state.sqlite"), helperPath: path.join(root, "sandbox-helper.exe") };
  const nativeShell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await exec(nativeShell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
    path.join(repository, "tools", "build-windows-sandbox.ps1"), "-OutputPath", options.helperPath], { windowsHide: true });
  const git = (...args) => exec("git", ["-C", source, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0" } });
  await git("init", "-b", "main");
  await fs.writeFile(path.join(source, "tracked.txt"), "disposable source\n");
  await git("add", "--all");
  await git("-c", "user.name=Environments QA", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "QA checkout");
  const checkout = await createWorktreeService({ stateDir: options.workspaceStateDir }).create({ cwd: source, title: "Environment UI fixture" });
  const scope = { cwd: checkout.cwd, sessionId: randomUUID() };
  const state = new WorkbenchStore(options.sessionDatabase);
  try { state.addManagedSession(scope.sessionId, { workspaceId: checkout.workspaceId, title: "Environment UI" }); }
  finally { state.close(); }
  const keyFile = path.join(root, "explicit approved QA key reference");
  await fs.writeFile(keyFile, "Path canary only. No key is accessed by the local configuration probe.");
  const publicKey = publicFixtureKey();

  await fs.symlink(path.join(repository, "node_modules"), path.join(web, "node_modules"), "junction");
  await fs.writeFile(path.join(web, "index.html"), `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/index.jsx"></script></body></html>`);
  const component = path.join(repository, "src", "WorkbenchEnvironmentPanel.tsx").replaceAll("\\", "/");
  const theme = path.join(repository, "src", "workbench.css").replaceAll("\\", "/");
  await fs.writeFile(path.join(web, "index.jsx"), `import React from 'react'; import {createRoot} from 'react-dom/client';
    import {WorkbenchEnvironmentPanel} from ${JSON.stringify(component)}; import ${JSON.stringify(theme)};
    document.body.className='workbench-shell'; document.body.style.margin='0'; document.body.style.minHeight='100vh';
    const root=createRoot(document.querySelector('#root'));
    window.fixtureRender=(scope,tone,locale)=>{document.body.dataset.workbenchTone=tone;
      root.render(<main style={{padding:'10px',maxWidth:'420px'}}><WorkbenchEnvironmentPanel api={window.environments} locale={locale} scopeKey={scope}/></main>);};
    window.fixtureRender('current','charcoal','en');`);
  const { build } = await import("vite");
  await build({ root: web, configFile: false, base: "./", logLevel: "error", esbuild: { jsx: "automatic" }, build: { minify: false } });
  const preload = path.join(root, "preload.cjs");
  await fs.writeFile(preload, `const {contextBridge,ipcRenderer}=require('electron'); contextBridge.exposeInMainWorld('environments',{
    view:()=>ipcRenderer.invoke('environments:view'),save:(input)=>ipcRenderer.invoke('environments:save',input),
    verifyConfig:(input)=>ipcRenderer.invoke('environments:verify-config',input),verify:(input)=>ipcRenderer.invoke('environments:verify',input),
    activate:(input)=>ipcRenderer.invoke('environments:activate',input)});`);
  await app.whenReady();
  let selected = scope;
  const window = new BrowserWindow({ width: 640, height: 780, show: false, webPreferences: { preload, sandbox: true,
    contextIsolation: true, backgroundThrottling: false } });
  const controller = registerEnvironmentIpc({ ipcMain, recordForEvent: (event) => event.sender.id === window.webContents.id ? window : undefined,
    scopeForRecord: () => selected, canAccess: (record) => record === window && !window.isDestroyed(), getOptions: () => options, safeStorage });
  const report = { root, providerRequests: 0, externalConnections: 0 };
  try {
    await window.loadFile(path.join(web, "dist", "index.html"));
    const evaluate = (source) => window.webContents.executeJavaScript(source, true);
    function button(label) {
      return evaluate(`(() => {const button=[...document.querySelectorAll('.wb-environment-panel button')].find(b=>b.textContent===${JSON.stringify(label)} && !b.disabled);
        button?.click();return !!button;})()`);
    }
    function put(label, value) {
      return evaluate(`(async () => {const label=[...document.querySelectorAll('form label')].find(e=>e.firstChild?.textContent===${JSON.stringify(label)});
        const kit=label?.querySelector('.wb-select');
        if(kit){ // the kit select: open its menu, click the row for the value
          if(kit.dataset.value===${JSON.stringify(value)}) return true;
          kit.click(); await new Promise(r=>setTimeout(r,120));
          const row=[...document.querySelectorAll('[data-menu-item]')].find(n=>n.dataset.menuItem==='option:'+${JSON.stringify(value)});
          if(!row) return false; row.click(); await new Promise(r=>setTimeout(r,120));
          return kit.dataset.value===${JSON.stringify(value)}; }
        const element=label?.querySelector('input, textarea');if(!element)return false;
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element),'value').set.call(element,${JSON.stringify(value)});
        element.dispatchEvent(new Event(element.tagName==='SELECT'?'change':'input',{bubbles:true})); return true;})()`);
    }
    async function screenshot(file) {
      await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
      await fs.writeFile(path.join(root, file), (await window.webContents.capturePage()).toPNG());
    }
    report.gpu = await evaluate(`(() => {const gl=document.createElement('canvas').getContext('webgl2');const ext=gl?.getExtension('WEBGL_debug_renderer_info');
      return ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):'';})()`);
    if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
    const before = await evaluate("window.environments.view()");
    assert.equal(before.capabilities.local.backend, "windows-appcontainer");
    assert.deepEqual(before.selection, { id: "local", verified: true });
    assert.equal(before.capabilities.wsl.verified, false);
    assert.equal(before.capabilities.container.verified, false);
    assert.equal(before.capabilities.ssh.state, "detected");
    if (process.argv.includes("--require-missing-runtimes")) {
      assert.equal(before.capabilities.wsl.state, "missing");
      assert.equal(before.capabilities.container.state, "missing");
    }
    await until(() => evaluate("document.body.innerText.includes('Worktree and scratch folders only')"), "verified Local row missing");
    await screenshot("local-windows.png");
    assert.equal(await button("Add profile"), true);
    if (before.capabilities.wsl.state === "missing") {
      assert.equal(await evaluate("document.querySelector('form button[type=submit]').disabled"), true);
      assert.equal(await evaluate("document.body.innerText.includes('No WSL 2 distribution is available.')"), true);
    }
    await until(() => put("Environment", "ssh"), "profile form did not open with the Environment field");
    await until(() => put("Name", "Approved QA SSH profile"), "SSH form not open");
    for (const [label, value] of [["Host name", "example.invalid"], ["SSH user", "fixture"], ["Port", "2222"],
      ["Pinned public host key", publicKey], ["Existing key file path", keyFile]]) assert.equal(await put(label, value), true);
    assert.equal(await button("Save profile"), true);
    await until(() => evaluate("document.body.innerText.includes('Approved QA SSH profile')"), "SSH profile not shown");
    const saved = await evaluate("window.environments.view()");
    const profile = saved.profiles[0];
    assert.equal(profile.verifiedNow, false);
    assert.equal(JSON.stringify(saved).includes(keyFile), false);
    assert.equal(JSON.stringify(saved).includes(publicKey), false);
    const database = await fs.readFile(path.join(options.stateDir, "execution-profiles.sqlite"));
    assert.equal(database.includes(Buffer.from(keyFile)), false);
    assert.equal(database.includes(Buffer.from(publicKey)), false);
    assert.equal(await button("Verify local settings"), true);
    await until(() => evaluate("document.body.innerText.includes('Local configuration verified')"), "stock SSH local configuration not confirmed");
    assert.equal(await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Connect and verify').disabled"), true);
    await assert.rejects(evaluate(`window.environments.activate(${JSON.stringify({ id: profile.id, revision: profile.revision })})`), /environment_native_probe_required/);
    const unsupported = await evaluate(`window.environments.verify(${JSON.stringify({ id: profile.id, revision: profile.revision, consent: "connect-trusted-host" })})`);
    assert.equal(unsupported.observation.reason, "environment_ssh_remote_scope_required");
    assert.equal((await evaluate("window.environments.view()")).selection.id, "local");
    await until(() => button("Verify local settings"), "config probe could not be repeated");
    await until(() => evaluate("document.body.innerText.includes('Local configuration verified')"), "repeat configuration verification missing");
    await screenshot("ssh-config-only.png");

    const outputFile = path.join(scope.cwd, "explicit-local.txt");
    await assert.rejects(fs.stat(outputFile), { code: "ENOENT" });
    const native = await controller.runSelected(window, { script: "Set-Content -LiteralPath 'explicit-local.txt' -Value 'verified native run' -Encoding ASCII" });
    assert.equal(native.appContainer && native.jobAssigned && native.exitCode === 0, true);
    assert.match(await fs.readFile(outputFile, "utf8"), /verified native run/);
    selected = { ...scope, sessionId: randomUUID() };
    await evaluate("window.fixtureRender('unbound','parchment','zh')");
    await until(() => evaluate("document.body.innerText.includes('执行环境') && !document.body.innerText.includes('Approved QA SSH profile')"), "foreign scope saw saved profile");
    assert.equal((await evaluate("window.environments.view()")).profiles.length, 0);
    await screenshot("other-scope-parchment.png");
    Object.assign(report, { localAppContainer: true, wsl: before.capabilities.wsl.state, container: before.capabilities.container.state,
      sshClient: before.capabilities.ssh.version, sshConfigurationOnly: true, privateConfigurationSealed: true, stateScoped: true, ok: true });
  } finally {
    await controller.dispose();
    window.destroy();
    await fs.writeFile(path.join(root, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  }
}

// Destroying the last window in the finally block would otherwise quit the app with exit code 0 before a
// failed assertion reaches the handler below, so a failing run looked like a pass.
app.on("window-all-closed", () => {});
run().then(() => app.exit(0), (error) => { console.error(error.stack); app.exit(1); });
