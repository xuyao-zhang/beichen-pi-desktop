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
const { WorkbenchStore } = require("../electron/workbench/store.cjs");
const { createPowerShellHost } = require("../electron/workbench/powershell-host.cjs");
const { createWorktreeService } = require("../electron/workspace/worktree-service.cjs");
const { createProjectSetService } = require("../electron/project-set/service.cjs");
const { createProjectFolderPicker, registerProjectSetIpc } = require("../electron/project-set/ipc.cjs");

const repository = path.join(__dirname, "..");
const exec = promisify(execFile);
if (process.platform === "win32") app.commandLine.appendSwitch("force_high_performance_gpu");

async function until(operation, label) {
  const deadline = Date.now() + 16_000;
  do {
    const result = await operation();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error(label);
}

async function run() {
  assert.equal(process.platform, "win32");
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-project-set-electron-"));
  const original = path.join(root, "active project");
  const references = path.join(root, "reference docs");
  const web = path.join(root, "web");
  const profile = path.join(root, "profile");
  await Promise.all([original, references, web, profile].map((folder) => fs.mkdir(folder)));
  app.setPath("userData", profile);
  const scopeState = path.join(profile, "workspace");
  const database = path.join(profile, "sessions.sqlite");
  const helperPath = path.join(root, "sandbox-helper.exe");
  const systemPowerShell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await exec(systemPowerShell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
    path.join(repository, "tools", "build-windows-sandbox.ps1"), "-OutputPath", helperPath], { windowsHide: true });
  const git = (...args) => exec("git", ["-C", original, ...args], { windowsHide: true,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } });
  await git("init", "-b", "main");
  await git("config", "core.autocrlf", "false");
  await fs.writeFile(path.join(original, "source.txt"), "main project original bytes\n");
  await git("add", "source.txt");
  await git("-c", "user.name=Project fixture", "-c", "user.email=project@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  const registry = createWorktreeService({ stateDir: scopeState });
  const worktree = await registry.create({ cwd: original, title: "Active Project fixture" });
  const sessionId = randomUUID();
  const store = new WorkbenchStore(database);
  try { store.addManagedSession(sessionId, { workspaceId: worktree.workspaceId, title: "Project fixture" }); }
  finally { store.close(); }
  const scope = Object.freeze({ cwd: worktree.cwd, workspaceId: worktree.workspaceId, sessionId, generation: 0 });
  const external = path.join(references, "guide.txt");
  const sourceBytes = Buffer.from("one line\r\nselected reference canary α\r\n");
  await fs.writeFile(external, sourceBytes);

  await fs.symlink(path.join(repository, "node_modules"), path.join(web, "node_modules"), "junction");
  await fs.writeFile(path.join(web, "index.html"), '<!doctype html><html><meta charset="utf-8"><div id="root"></div><script type="module" src="/index.jsx"></script></html>');
  const fixturePanel = path.join(repository, "src", "WorkbenchProjectSetPanel.tsx").replaceAll("\\", "/");
  const theme = path.join(repository, "src", "workbench.css").replaceAll("\\", "/");
  await fs.writeFile(path.join(web, "index.jsx"), `import React from "react"; import {createRoot} from "react-dom/client";
    import {WorkbenchProjectSetPanel} from ${JSON.stringify(fixturePanel)}; import ${JSON.stringify(theme)};
    document.body.className="workbench-shell"; document.body.style.margin="0"; document.body.style.minHeight="100vh";
    const root=createRoot(document.querySelector("#root"));
    window.attachedReferences=[];
    window.fixtureRender=(tone,locale)=>{document.body.dataset.workbenchTone=tone;
      root.render(<main style={{padding:"10px",maxWidth:"485px"}}><WorkbenchProjectSetPanel api={window.projectSet}
        scopeKey="active-fixture" locale={locale} onAttach={(value)=>window.attachedReferences.push(value)}/></main>);};
    window.fixtureRender("charcoal","en");`);
  const { build } = await import("vite");
  await build({ root: web, configFile: false, base: "./", logLevel: "error", esbuild: { jsx: "automatic" }, build: { minify: false } });
  const preload = path.join(root, "preload.cjs");
  await fs.writeFile(preload, `const {contextBridge,ipcRenderer}=require("electron");
    contextBridge.exposeInMainWorld("projectSet",Object.fromEntries(["view","add","remove","select","preview"]
      .map((key)=>[key,(...args)=>ipcRenderer.invoke("project-set:"+key,...args)])));`);

  await app.whenReady();
  const window = new BrowserWindow({ width: 730, height: 740, show: false,
    webPreferences: { preload, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const actor = { window };
  const shell = createPowerShellHost({ stateDir: scopeState, sessionDatabase: database, helperPath });
  let folderPickerInvocations = 0;
  const api = createProjectSetService({ stateDir: path.join(profile, "project-set"), resolveScope: (record) => record === actor ? scope : undefined,
    protectedRoots: [profile], readWorktree: (args) => registry.status(args),
    async readEnvironment(_record, current) {
      const observed = await shell.inspect(current);
      return { ...current, id: "local", kind: "local", label: "Local AppContainer", verified: observed.shell.available };
    },
  });
  const chooseFolder = createProjectFolderPicker({ showOpenDialog(owner, options) {
    assert.equal(owner, window);
    assert.deepEqual(options.properties, ["openDirectory", "noResolveAliases", "dontAddToRecent"]);
    folderPickerInvocations++;
    return Promise.resolve({ canceled: false, filePaths: [references] });
  } });
  const dispose = registerProjectSetIpc({ ipcMain, recordForEvent: (event) => event.sender.id === window.webContents.id ? actor : undefined,
    getService: () => api, canAccess: (record) => record === actor && !window.isDestroyed(), chooseFolder });
  const report = { root, providerRequests: 0 };
  try {
    await window.loadFile(path.join(web, "dist", "index.html"));
    const evaluate = (code) => window.webContents.executeJavaScript(code, true);
    const has = (text) => evaluate("document.body.innerText.includes(" + JSON.stringify(text) + ")");
    const click = (text) => evaluate(`(() => {const btn=[...document.querySelectorAll("button")].find(item=>item.textContent.trim()===${JSON.stringify(text)}&&!item.disabled);
      btn?.click();return Boolean(btn);})()`);
    async function snapshot(name) {
      await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
      await fs.writeFile(path.join(root, name), (await window.webContents.capturePage()).toPNG());
    }
    report.gpu = await evaluate(`(() => {const gl=document.createElement("canvas").getContext("webgl2");const ext=gl?.getExtension("WEBGL_debug_renderer_info");
      return ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):"";})()`);
    if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
    const initial = await evaluate("projectSet.view()");
    assert.equal(initial.active.environment.verified, true);
    assert.equal(initial.active.worktree.id, worktree.workspaceId);
    assert.equal(initial.folders.length, 1);
    assert.equal(folderPickerInvocations, 0);
    await until(() => click("Add reference folder"), "Folder picker button unavailable");
    await until(() => has("reference docs"), "Picked folder not listed");
    assert.equal(folderPickerInvocations, 1);
    const after = await evaluate("projectSet.view()");
    const secondary = after.folders.find((folder) => !folder.primary);
    assert.deepEqual(after.active, initial.active);
    assert.ok(secondary);
    assert.notEqual(after.referenceRootId, secondary.id);
    await evaluate(`[...document.querySelectorAll(".wb-project-folder")].find(item=>item.textContent.includes("reference docs")).click()`);
    await until(() => evaluate('document.querySelector(".wb-project-folder[aria-pressed=true]").innerText.includes("reference docs")'), "Reference selection unavailable");
    await evaluate(`(() => {const input=document.querySelector(".wb-project-set input:not([type])");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"guide.txt");
      input.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    await until(() => click("Preview reference"), "Unable to preview selected file");
    await until(() => has("selected reference canary α"), "Scoped quote missing");
    assert.deepEqual(await evaluate("window.attachedReferences"), []);
    assert.equal(await click("Attach to prompt"), true);
    const [quoted] = await evaluate("window.attachedReferences");
    const packet = await api.preparePrompt(actor, "Read-only fixture", [quoted]);
    assert.match(packet, /selected reference canary α/);
    assert.ok(!packet.includes(root));
    assert.ok(!packet.includes(quoted.receipt));
    assert.deepEqual((await api.view(actor)).active, initial.active);
    await snapshot("attached-charcoal.png");

    await evaluate('window.fixtureRender("parchment","zh")');
    await until(() => has("添加引用目录"), "Localized chooser missing");
    assert.equal(await has("引用已添加"), true);
    await snapshot("attached-parchment.png");
    await evaluate('document.querySelector("[aria-label^=\\"移除目录\\"]").click()');
    await until(async () => (await api.view(actor)).folders.length === 1, "Folder removal not effective");
    await until(async () => !(await has("reference docs")) && !(await has("selected reference canary α")), "Renderer kept the removed folder or quote");
    await assert.rejects(api.preparePrompt(actor, "Removed reference", [quoted]), /project_set_folder_not_authorized/);
    assert.deepEqual(await fs.readFile(external), sourceBytes);
    assert.equal((await git("status", "--porcelain=v1", "-z")).stdout, "");
    Object.assign(report, { pickerInvokedByClick: true, nativeManagedWorktree: true, activeLocalAppContainer: true,
      selectionPreservedExecution: true, exactAuthorizedAttachment: true, removalRevokedQuote: true, sourcesUnchanged: true, ok: true });
  } finally {
    await dispose();
    window.destroy();
    await fs.writeFile(path.join(root, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  }
}

run().then(() => app.exit(0), (error) => { console.error(error.stack); app.exit(1); });
