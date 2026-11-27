"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, ipcMain } = require("electron");
const { createComposerAssist } = require("../electron/composer-assist/service.cjs");
const { registerComposerAssistIpc } = require("../electron/composer-assist/ipc.cjs");
const { tagForSession } = require("../resources/pi-extensions/composer-suggestion-key.mjs");

const repo = path.join(__dirname, "..");
if (process.platform === "win32") app.commandLine.appendSwitch("force_high_performance_gpu");
const model = { provider: "composer-qa", id: "offline-fixture", api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1" };
const mark = (tag) => `\n\n<<beichen-next-prompt:${tag}>> `;
const usage = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

async function until(operation, label) {
  const deadline = Date.now() + 12_000;
  do {
    if (await operation()) return;
    await delay(35);
  } while (Date.now() < deadline);
  throw new Error(label);
}

async function run() {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "beichen-composer-assist-electron-"));
  const cwd = path.join(root, "project");
  const web = path.join(root, "web");
  const profile = path.join(root, "profile");
  const agent = path.join(root, "offline native agent");
  const sessions = path.join(root, "isolated logs");
  await Promise.all([cwd, web, profile, agent, sessions].map((directory) => fs.mkdir(directory)));
  app.setPath("userData", profile);
  await fs.writeFile(path.join(agent, "models.json"), JSON.stringify({
    providers: { [model.provider]: { baseUrl: model.baseUrl, api: model.api, apiKey: "offline-test",
      models: [{ id: model.id, name: "Offline fixture", contextWindow: 8192, maxTokens: 1024, reasoning: false, input: ["text"] }] } },
  }));

  const { RpcClient, SessionManager } = await import("@earendil-works/pi-coding-agent");
  let client;
  let window;
  const actor = { backend: {}, generation: 0 };
  const core = createComposerAssist({ stateDir: path.join(profile, "composer-assist"),
    async resolveScope(record) {
      if (record !== actor) return undefined;
      const state = await client.getState();
      return { cwd, sessionId: state.sessionId, generation: record.generation, suggestionsEnabled: true };
    },
    async readTimeline(_record, scope) { return { ...await client.getEntries(), cwd, sessionId: scope.sessionId }; },
    notify(record) {
      if (record === actor && window && !window.isDestroyed()) window.webContents.send("composer-assist:changed");
    },
  });
  function fixture(next, timestamp) {
    const native = SessionManager.create(cwd, sessions);
    native.appendModelChange(model.provider, model.id);
    native.appendThinkingLevelChange("off");
    native.appendMessage({ role: "user", content: "Saved fixture question.", timestamp: timestamp - 1 });
    const sessionId = native.getSessionId();
    const tag = tagForSession(core.suggestionEnvironment(true).BEICHEN_COMPOSER_SUGGESTION_KEY, sessionId);
    const body = "Review the **known canary** now.\n\n```txt\nalpha\nbeta\n```";
    const message = { role: "assistant", timestamp, content: [{ type: "text", text: body + mark(tag) + JSON.stringify(next) }],
      provider: model.provider, model: model.id, api: model.api, stopReason: "stop", usage };
    const entryId = native.appendMessage(message);
    return { native, sessionId, entryId, message, body, tag, next, file: native.getSessionFile() };
  }
  const first = fixture("Could you check the CLI flags?", 104);
  const second = fixture("Could you verify the saved notes?", 204);
  const previous = await Promise.all([fs.readFile(first.file), fs.readFile(second.file)]);
  const cliPath = path.join(repo, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js");
  const extension = path.join(repo, "resources", "pi-extensions", "composer-suggestion.ts");
  client = new RpcClient({ cliPath, cwd, env: { ...process.env, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1",
    ...core.suggestionEnvironment(true), ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
    args: ["--session", first.file, "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--extension", extension],
  });
  await client.start();

  await fs.symlink(path.join(repo, "node_modules"), path.join(web, "node_modules"), process.platform === "win32" ? "junction" : "dir");
  await fs.writeFile(path.join(web, "index.html"), '<!doctype html><html><meta charset="utf-8"><div id="root"></div><script type="module" src="/index.jsx"></script></html>');
  const local = (file) => JSON.stringify(path.join(repo, file).replaceAll("\\", "/"));
  await fs.writeFile(path.join(web, "index.jsx"), `import React,{useState} from "react"; import {createRoot} from "react-dom/client";
    import {useComposerAssistView,useComposerSuggestion,WorkbenchComposerSuggestion} from ${local("src/WorkbenchComposerSuggestion.tsx")};
    import {WorkbenchTranscriptQuote} from ${local("src/WorkbenchTranscriptQuote.tsx")};
    import Markdown from ${local("src/MarkdownRenderer.tsx")}; import ${local("src/workbench.css")};
    import {visibleMessageText} from ${local("resources/pi-extensions/composer-suggestion-protocol.mjs")};
    document.body.className="workbench-shell"; document.body.style.margin="0"; document.body.style.minHeight="100vh";
    const root=createRoot(document.getElementById("root")); window.quotes=[]; window.sendCount=0;
    function Fixture({scope,entryId,message,locale,live}){
      const [draft,setDraft]=useState(""); window.clearDraft=()=>setDraft("");
      const view=useComposerAssistView(window.composerAssist,scope);
      const ghost=useComposerSuggestion({suggestion:view?.suggestion,scopeKey:scope,draft,blocked:live,onAdopt:setDraft});
      return <main data-projection-ready={Boolean(view?.projectionTag)} style={{padding:"14px",maxWidth:"600px"}}>
        <WorkbenchTranscriptQuote api={window.composerAssist} scopeKey={scope} entryId={entryId} locale={locale}
          onQuote={(value)=>window.quotes.push(value)}><Markdown>{visibleMessageText(message,view?.projectionTag,live)}</Markdown></WorkbenchTranscriptQuote>
        <div className="wb-composer-ghost-layer"><textarea aria-label="Draft" value={draft} placeholder={ghost.visible?undefined:"Write a message"}
          style={{width:"100%",boxSizing:"border-box",padding:"7px 9px",font:"inherit",color:"var(--wb-text)",background:"var(--wb-canvas)",border:"1px solid var(--wb-border)"}}
          onChange={(e)=>setDraft(e.currentTarget.value)} onCompositionStart={ghost.onCompositionStart} onCompositionEnd={ghost.onCompositionEnd}
          onKeyDown={(e)=>{if(!ghost.onKeyDown(e)&&e.key==="Enter")window.sendCount++;}} />
          <WorkbenchComposerSuggestion value={ghost.visible} locale={locale}/></div></main>;
    }
    window.fixtureRender=(input)=>{document.body.dataset.workbenchTone=input.locale==="zh"?"parchment":"charcoal";
      root.render(<Fixture key={input.scope} {...input}/>);};`);
  const { build } = await import("vite");
  await build({ root: web, configFile: false, base: "./", logLevel: "error", esbuild: { jsx: "automatic" }, build: { minify: false } });
  const preload = path.join(root, "preload.cjs");
  await fs.writeFile(preload, `const{contextBridge,ipcRenderer}=require("electron");contextBridge.exposeInMainWorld("composerAssist",{
    view:()=>ipcRenderer.invoke("composer-assist:view"),quote:(input)=>ipcRenderer.invoke("composer-assist:quote",input),
    onChanged(cb){const receive=()=>cb();ipcRenderer.on("composer-assist:changed",receive);return()=>ipcRenderer.removeListener("composer-assist:changed",receive);}
  });`);
  await app.whenReady();
  window = new BrowserWindow({ width: 760, height: 590, show: false, webPreferences: { preload, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const dispose = registerComposerAssistIpc({ ipcMain, recordForEvent: (event) => event.sender.id === window.webContents.id ? actor : undefined,
    canAccess: (record) => record === actor && !window.isDestroyed(), getService: () => core });
  const report = { root, providerRequests: 0 };
  try {
    await window.loadFile(path.join(web, "dist", "index.html"));
    const evaluate = (script) => window.webContents.executeJavaScript(script, true);
    const show = (entry, locale, live = false) => evaluate(`window.fixtureRender(${JSON.stringify({ scope: entry.sessionId, entryId: entry.entryId,
      message: entry.message, locale, live })})`);
    const ghost = () => evaluate('document.querySelector(".wb-composer-ghost > span")?.textContent ?? null');
    const draft = () => evaluate('document.querySelector("textarea").value');
    async function focus() { window.webContents.focus(); await evaluate('document.querySelector("textarea").focus()'); }
    async function key(keyCode) {
      window.webContents.sendInputEvent({ type: "keyDown", keyCode });
      window.webContents.sendInputEvent({ type: "keyUp", keyCode });
    }
    async function capture(filename) {
      await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
      await fs.writeFile(path.join(root, filename), (await window.webContents.capturePage()).toPNG());
    }
    async function publish(entry) {
      const native = await client.getEntries();
      const live = native.entries.find(({ id }) => id === entry.entryId).message;
      core.observe(actor, actor.backend, { type: "agent_start" });
      core.observe(actor, actor.backend, { type: "message_end", message: live });
      await core.observe(actor, actor.backend, { type: "agent_settled" });
    }
    report.gpu = await evaluate(`(() => {const gl=document.createElement("canvas").getContext("webgl2");const ext=gl?.getExtension("WEBGL_debug_renderer_info");
      return ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):"";})()`);
    if (process.argv.includes("--require-RTX5080")) assert.match(report.gpu, /NVIDIA GeForce RTX 5080/);
    await show({ ...first, message: { ...first.message, content: [{ type: "text", text: first.body }] } }, "en", true);
    await until(() => evaluate('Boolean(document.querySelector("main[data-projection-ready=true]"))'), "Current native projection tag not ready");
    const partial = { ...first, message: { ...first.message, content: [{ type: "text", text: first.body + mark(first.tag).slice(0, 24) }] } };
    await show(partial, "en", true);
    await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    assert.equal(await evaluate('document.body.innerText.includes("beichen-next")'), false);
    assert.equal(await ghost(), null);
    await show(first, "en");
    await publish(first);
    await until(async () => await ghost() === first.next, "No verified native proposal shown");
    await capture("ghost-charcoal.png");

    await focus();
    await evaluate('document.querySelector("textarea").dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}))');
    await until(async () => await ghost() === null, "IME did not hide the proposal");
    await key("Tab");
    assert.equal(await draft(), "");
    await focus();
    await evaluate('document.querySelector("textarea").dispatchEvent(new CompositionEvent("compositionend",{bubbles:true}))');
    await until(async () => await ghost() === first.next, "Suggestion did not return after IME completion");
    await window.webContents.insertText("User began typing");
    await until(async () => await draft() === "User began typing" && await ghost() === null, "Typed draft kept the proposal");
    await evaluate("window.clearDraft()");
    await until(async () => await ghost() === first.next, "Empty draft did not restore the eligible suggestion");

    const selected = await evaluate(`(() => {const p=document.querySelector(".wb-quote-source p");const chosen=document.createRange();
      chosen.setStart(p.firstChild,7);chosen.setEnd(p.lastChild,p.lastChild.length);
      const selection=document.getSelection();selection.removeAllRanges();selection.addRange(chosen);return chosen.toString();})()`);
    assert.equal(selected, "the known canary now.");
    await until(() => evaluate('Boolean(document.querySelector(".wb-inline-quote")) && !document.querySelector(".wb-composer-ghost")'), "Selection affordance missing");
    await evaluate('document.querySelector(".wb-inline-quote").click()');
    await until(() => evaluate("window.quotes.length===1"), "Native quote receipt was not attached");
    const [quote] = await evaluate("window.quotes");
    const packet = await core.preparePrompt(actor, "Next draft", [quote]);
    assert.deepEqual(JSON.parse(packet.split("\n").at(-1)), [{ sourceMessageId: first.entryId, role: "assistant", selectedText: selected }]);
    await until(async () => await ghost() === first.next, "Quote selection did not clear after attachment");
    await focus();
    await key("Tab");
    await until(async () => await draft() === first.next && await ghost() === null, "Tab did not adopt into the draft");
    assert.equal(await evaluate("window.sendCount"), 0);

    core.invalidate(actor);
    actor.generation++;
    await client.switchSession(second.file);
    assert.equal((await client.getState()).sessionId, second.sessionId);
    await show(second, "zh");
    await publish(second);
    await until(async () => await ghost() === second.next, "Next native scope did not expose its own suggestion");
    await assert.rejects(core.preparePrompt(actor, "Stale", [quote]), /composer_assist_quote_stale/);
    await capture("ghost-parchment.png");
    await focus();
    await key("Right");
    await until(async () => await draft() === second.next && await ghost() === null, "Right Arrow did not adopt the second suggestion");
    assert.equal(await evaluate("window.sendCount"), 0);
    assert.deepEqual(await Promise.all([fs.readFile(first.file), fs.readFile(second.file)]), previous);
    Object.assign(report, { guardedPartialSuffix: true, tabAndRightArrow: true, imeAndDraftSuppression: true, selectedMarkdownNativeQuote: true,
      sourceBytesUnchanged: true, noAutomaticSend: true, ok: true });
  } finally {
    await dispose();
    await client.stop();
    window.destroy();
    await fs.writeFile(path.join(root, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  }
}

run().then(() => app.exit(0), (error) => { console.error(error.stack); app.exit(1); });
