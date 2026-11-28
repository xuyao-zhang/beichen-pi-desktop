"use strict";

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { promisify } = require("node:util");
const { app, BrowserWindow, ipcMain } = require("electron");
const { createOperatorBroker } = require("../electron/operator-tools/broker.cjs");
const { registerOperatorIpc } = require("../electron/operator-tools/ipc.cjs");

const repository = path.join(__dirname, "..");
const exec = promisify(execFile);
if (process.platform === "win32") app.commandLine.appendSwitch("force_high_performance_gpu");

async function until(operation, label) {
  const limit = Date.now() + 8_000;
  do {
    const result = await operation();
    if (result) return result;
    await delay(30);
  } while (Date.now() < limit);
  throw new Error(label);
}

async function run() {
  const hostTemp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(hostTemp, "beichen-operator-electron-"));
  const web = path.join(root, "web");
  const userData = path.join(root, "electron");
  const checkout = path.join(root, "fixture-checkout");
  await Promise.all([web, userData, checkout].map((directory) => fs.mkdir(directory)));
  app.setPath("userData", userData);
  await fs.symlink(path.join(repository, "node_modules"), path.join(web, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  await fs.writeFile(path.join(web, "index.html"), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/index.jsx"></script></body></html>`);
  const component = path.join(repository, "src", "WorkbenchOperatorPanel.tsx").replaceAll("\\", "/");
  const theme = path.join(repository, "src", "workbench.css").replaceAll("\\", "/");
  await fs.writeFile(path.join(web, "index.jsx"), `import React from "react"; import {createRoot} from "react-dom/client";
    import {WorkbenchOperatorPanel} from ${JSON.stringify(component)}; import ${JSON.stringify(theme)};
    document.body.style.margin='0'; document.body.style.minHeight='100vh'; document.body.className='workbench-shell';
    const root=createRoot(document.querySelector('#root'));
    const show=(scope='fixture-owned',tone='charcoal',locale='en')=>{document.body.dataset.workbenchTone=tone;
      root.render(<main style={{padding:'14px', maxWidth:'660px'}}>
        <WorkbenchOperatorPanel placement="inspector" api={window.operator} scopeKey={scope} locale={locale} /></main>);};
    window.changeTestScope=show; show();`);
  const { build } = await import("vite");
  await build({ root: web, configFile: false, base: "./", logLevel: "error", esbuild: { jsx: "automatic" }, build: { minify: false } });
  const preload = path.join(root, "preload.cjs");
  await fs.writeFile(preload, `const {contextBridge,ipcRenderer}=require('electron');
    contextBridge.exposeInMainWorld('operator', {
      view:()=>ipcRenderer.invoke('operator:view'), answer:(data)=>ipcRenderer.invoke('operator:answer',data), cancel:(data)=>ipcRenderer.invoke('operator:cancel',data),
      onChange(listener){const event=()=>listener();ipcRenderer.on('operator:changed',event);return ()=>ipcRenderer.removeListener('operator:changed',event);}
    });`);
  const scope = { sessionId: "native-electron-operator-fixture", cwd: checkout, taskId: "first-native-operator-task" };
  const foreign = { ...scope, taskId: "distinct-native-operator-task" };
  let selected = scope;
  let window;
  const report = { root, providerRequests: 0 };
  const options = { stateDir: path.join(root, "operator"), notify: (event) => {
    if (event.scope.taskId === selected.taskId && window && !window.isDestroyed()) window.webContents.send("operator:changed");
  } };
  let broker = createOperatorBroker(options);
  let dispose;
  try {
    await broker.start();
    const binding = broker.bind({ resolveScope() { return scope; } });
    await app.whenReady();
    window = new BrowserWindow({ width: 760, height: 780, show: false, webPreferences: { preload, sandbox: true,
      contextIsolation: true, backgroundThrottling: false } });
    dispose = registerOperatorIpc({ ipcMain, broker,
      recordForEvent(event) { return event.sender.id === window.webContents.id ? window : undefined; },
      canAccess: (record) => record === window && !record.isDestroyed(), scopeForRecord: () => selected });
    await window.loadFile(path.join(web, "dist", "index.html"));
    const evalInWindow = (source) => window.webContents.executeJavaScript(source, true);
    const capture = async (name) => {
      await evalInWindow("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
      await fs.writeFile(path.join(root, name), (await window.webContents.capturePage()).toPNG());
    };
    report.gpu = await evalInWindow(`(() => { const gl=document.createElement('canvas').getContext('webgl2'); const ext=gl?.getExtension('WEBGL_debug_renderer_info'); return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ''; })()`);
    if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
    const click = (selector) => evalInWindow(`(() => {const elem=document.querySelector(${JSON.stringify(selector)});if(!elem || elem.disabled)return false;elem.click();return true;})()`);
    const clipboardFreeText = (selector, text) => evalInWindow(`(() => {const input=document.querySelector(${JSON.stringify(selector)});if(!input)return false;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input, ${JSON.stringify(text)});input.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
    const actor = path.join(root, "actor.cjs");
    await fs.writeFile(actor, `const {createOperatorClient}=require(${JSON.stringify(path.join(repository, "electron/operator-tools/client.cjs"))});
      const client=createOperatorClient({endpoint:process.env.BEICHEN_OPERATOR_SOCKET,auth:process.env.BEICHEN_OPERATOR_AUTH});
      const scope=${JSON.stringify(scope)};
      (async()=>{if(process.argv[2]==='real')await client.request('todo',scope,{requestId:'test-ui-checklist',items:[
          {id:'done',content:'Verify input ownership',status:'completed'}, {id:'doing',content:'Keep exact choice',status:'in_progress'},
          {id:'next',content:'Record completed decisions',status:'pending'}]});
        const questions=process.argv[2]==='real'?[
          {id:'first',header:'Choice',question:'Pick an approach.',kind:'single',options:[{id:'one',label:'Keep scope'},{id:'two',label:'Split scope'}]},
          {id:'second',header:'Checks',question:'Pick checks.',kind:'multi',minimum:2,maximum:2,allowOther:true,options:[{id:'a',label:'Unit'},{id:'b',label:'Layout'}]},
          {id:'constructor',header:'Typed detail',question:'Write the exact next detail.',kind:'text'}
        ]:[{id:'exit',header:'Stop',question:'Cancel in this field.',kind:'text'}];
        console.log(JSON.stringify(await client.request('ask',scope,{requestId:'fixture-ui-'+process.argv[2],questions},undefined,15000)));})().catch(()=>process.exit(4));`);
    const executable = process.env.BEICHEN_OPERATOR_TEST_NODE || "node";
    const child = exec(executable, [actor, "real"], { env: { ...process.env, ...binding.environment }, windowsHide: true });
    await until(() => evalInWindow("document.querySelectorAll('.wb-operator-fields fieldset').length===3"), "the real question did not reach its renderer");
    assert.equal(await evalInWindow("document.activeElement?.type"), "radio");
    assert.equal(await evalInWindow("document.querySelector('.wb-operator-actions button[type=submit]').disabled"), true);
    await capture("operator-question.png");
    await click("fieldset:nth-of-type(1) label:nth-of-type(2) input");
    await click("fieldset:nth-of-type(2) label:nth-of-type(1) input");
    await click("fieldset:nth-of-type(2) label:nth-of-type(3) input");
    assert.equal(await evalInWindow("document.querySelector('fieldset:nth-of-type(2) label:nth-of-type(2) input').disabled"), true);
    await clipboardFreeText("fieldset:nth-of-type(2) textarea", "Keyboard scope");
    await clipboardFreeText("fieldset:nth-of-type(3) textarea", "  输入保持\n验证  ");
    assert.equal(await click(".wb-operator-actions button[type=submit]"), true);
    const answer = JSON.parse((await child).stdout);
    assert.deepEqual(answer.responses, [
      { id: "first", choices: ["two"] }, { id: "second", choices: ["a"], text: "Keyboard scope" },
      { id: "constructor", choices: [], text: "  输入保持\n验证  " },
    ]);

    await until(() => evalInWindow("Boolean(document.querySelector('.wb-operator-history'))"), "the answer receipt is missing");
    await click(".wb-operator-history summary");
    assert.equal(await evalInWindow("document.querySelector('.wb-operator-history').innerText.includes('Keyboard scope')"), true);
    // A question that opens while the operator types elsewhere must not take keyboard focus.
    await evalInWindow("(() => { const field = document.createElement('textarea'); field.id = 'typing-elsewhere'; document.body.append(field); field.focus(); })()");
    const reopened = exec(executable, [actor, "cancel"], { env: { ...process.env, ...binding.environment }, windowsHide: true });
    await until(() => evalInWindow("Boolean(document.querySelector('.wb-operator-fields textarea'))"), "the cancel question is missing");
    assert.equal(await evalInWindow("document.activeElement?.id"), "typing-elsewhere");
    await evalInWindow("document.getElementById('typing-elsewhere').remove()");
    await evalInWindow(`document.querySelector('.wb-operator-fields textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));`);
    assert.equal(JSON.parse((await reopened).stdout).cause, "operator");
    selected = foreign;
    await evalInWindow("window.changeTestScope('different-task')");
    await until(() => evalInWindow("document.body.innerText.includes('This session has no questions or checklist yet.')"), "the foreign task saw old data");
    selected = scope;
    await evalInWindow("window.changeTestScope('fixture-owned','parchment','zh')");
    await until(() => evalInWindow("document.querySelector('.wb-operator-checklist')?.innerText.includes('Verify input ownership')"), "the persisted checklist is missing");
    assert.equal(await evalInWindow("document.body.innerText.includes('任务清单') && !document.querySelector('.wb-operator-fields')"), true);
    await capture("operator-checklist.png");
    await broker.dispose();
    broker = createOperatorBroker(options);
    await broker.start();
    assert.equal(broker.view(scope).checklist.revision, 1);
    assert.equal(broker.view(scope).latest.length, 2);
    Object.assign(report, { choiceAndTextRoundTrip: true, keyboardCancel: true, focusKeptWhileTyping: true, currentScopeOnly: true, checklistReopened: true,
      tones: ["charcoal", "parchment"], locales: ["en", "zh"], ok: true });
  } finally {
    dispose?.();
    await broker.dispose();
    window?.destroy();
    await fs.writeFile(path.join(root, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  }
}

run().then(() => app.exit(0), (error) => { console.error(error.stack); app.exit(1); });
