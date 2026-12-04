"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Real desktop evidence for the inspector dock (W11–W13, V08) and Browser dev server discovery (O15).
// Two runs share one isolated profile:
//   BEICHEN_DOCK_QA=<empty %TEMP%\beichen-dock-qa-*> electron tests/workbench-dock-app-electron.cjs [--require-RTX5080]
//   BEICHEN_DOCK_QA=<same directory>               electron tests/workbench-dock-app-electron.cjs --dock-reopen [--require-RTX5080]
// Every interaction uses webContents.sendInputEvent (trusted mouse, wheel and keyboard input).

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, webContents: allWebContents } = require("electron");

const root = fs.realpathSync.native(process.env.BEICHEN_DOCK_QA || "");
const reopening = process.argv.includes("--dock-reopen");
const requireGpu = process.argv.includes("--require-RTX5080");
assert.match(path.basename(root), /^beichen-dock-qa-/);
assert(path.dirname(root).toLowerCase() === fs.realpathSync.native(require("node:os").tmpdir()).toLowerCase(), "QA root must be in %TEMP%");
const profile = path.join(root, "profile");
const cwd = path.join(root, "project");
const agent = path.join(root, "agent");
const cache = path.join(root, "arrangement.json");
const report = { phase: reopening ? "reopen" : "arrange", root, providerPackets: 0 };
assert(reopening ? fs.existsSync(cache) : fs.readdirSync(root).length === 0, "use an empty QA directory for the first run");
for (const directory of [profile, cwd, agent, path.join(root, "chromium"), path.join(root, "home"), path.join(root, "appdata")]) {
  fs.mkdirSync(directory, { recursive: true });
}
app.setPath("userData", profile);
app.setPath("sessionData", path.join(root, "chromium"));
app.setPath("home", path.join(root, "home"));
app.setPath("appData", path.join(root, "appdata"));
app.commandLine.appendSwitch("force_high_performance_gpu");
app.commandLine.appendSwitch("use-angle", "d3d11");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
// Other desktop tests can cover this window; Windows occlusion tracking would then stop compositing the
// native preview view and drop the trusted input this test sends to it.
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
process.env.PI_OFFLINE = "1";
process.env.PI_CODING_AGENT_DIR = agent;
delete process.env.PI_CODING_AGENT_SESSION_DIR;
delete process.env.VITE_DEV_SERVER_URL;
process.argv.push("--capture-locale=en");

// Zero model/provider requests: the Pi RPC child may receive only session controls.
const spawn = children.spawn;
children.spawn = function guardedSpawn(executable, args, options) {
  const child = spawn.call(this, executable, args, options);
  if (!args?.includes("rpc") || !child.stdin) return child;
  const write = child.stdin.write;
  child.stdin.write = function guardedWrite(data, ...rest) {
    let type;
    try { ({ type } = JSON.parse(String(data))); } catch { type = undefined; }
    if (["prompt", "steer", "follow_up", "compact"].includes(type)) {
      report.providerPackets++;
      throw new Error("Dock QA allows no model requests");
    }
    return write.call(this, data, ...rest);
  };
  return child;
};

// ---- Loopback fixture "dev server" (started here; nothing else is contacted) ----
const served = [];
const fixturePage = `<!doctype html><html><head><meta charset="utf-8"><title>Dock fixture</title></head>
<body style="font:16px system-ui;margin:24px"><h1>Dock fixture page</h1><label>Probe <input id="probe" autocomplete="off"></label>
<img src="/missing-image.png" alt="">
<script>
console.error("dock-fixture-console-error");
fetch("/missing.json").catch(() => {});
fetch("/broken").catch(() => {});
</script></body></html>`;
const server = http.createServer((request, response) => {
  served.push({ method: request.method, url: request.url, cookie: Boolean(request.headers.cookie) });
  if (request.url === "/") { response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(fixturePage); return; }
  if (request.url === "/broken") { request.socket.destroy(); return; }
  response.writeHead(404, { "content-type": "text/plain" }).end("missing");
});

function seed(port) {
  fs.writeFileSync(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", apiKey: "offline-fixture", models: [
      { id: "offline", name: "Offline fixture", reasoning: false, input: ["text"], contextWindow: 16384, maxTokens: 1024 },
    ],
  } } }));
  fs.writeFileSync(path.join(agent, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "offline", defaultThinkingLevel: "off" }));
  fs.writeFileSync(path.join(profile, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd, surface: "codex", provider: "fixture", modelId: "offline", thinkingLevel: "off" } }));
  fs.writeFileSync(path.join(cwd, "long.txt"), Array.from({ length: 900 }, (_, index) => `Line ${index + 1} · dock scroll evidence 停靠滚动`).join("\n"));
  fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ name: "dock-fixture", private: true,
    scripts: { dev: `vite --host 127.0.0.1 --port ${port}`, build: "vite build" } }, null, 2));
}

async function until(observe, accept, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await observe();
    if (accept(value)) return value;
    await delay(30);
  }
  throw new Error(label + " " + JSON.stringify(value));
}

void (async () => {
  let port;
  if (!reopening) {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    port = server.address().port;
    seed(port);
  }
  const saved = reopening ? JSON.parse(fs.readFileSync(cache, "utf8")) : undefined;
  require("../electron/main.cjs");
  await app.whenReady();
  const win = await until(() => BrowserWindow.getAllWindows()[0], Boolean, "production window");
  win.setBounds({ x: 40, y: 30, width: 1400, height: 880 });
  const web = win.webContents;
  const js = (source) => web.executeJavaScript(source);
  const page = (fn, ...args) => js("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")");
  const send = (event) => web.sendInputEvent(event);
  const focusWindow = () => { win.focus(); web.focus(); };
  const shot = async (name) => {
    const image = await web.capturePage();
    fs.writeFileSync(path.join(root, name), image.toPNG());
    return name;
  };

  // ---- trusted input helpers (CSS px == DIP at zoom 1) ----
  const point = (x, y) => ({ x: Math.round(x), y: Math.round(y) });
  async function click(x, y, count = 1) {
    const at = point(x, y);
    send({ type: "mouseMove", ...at });
    send({ type: "mouseDown", ...at, button: "left", clickCount: count });
    send({ type: "mouseUp", ...at, button: "left", clickCount: count });
    await delay(40);
  }
  async function drag(from, to, steps = 14) {
    const start = point(from.x, from.y);
    send({ type: "mouseMove", ...start });
    send({ type: "mouseDown", ...start, button: "left", clickCount: 1 });
    await delay(30);
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      send({ type: "mouseMove", ...point(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t), button: "left", modifiers: ["leftButtonDown"] });
      await delay(18);
    }
    await delay(60);
    send({ type: "mouseUp", ...point(to.x, to.y), button: "left", clickCount: 1 });
    await delay(80);
  }
  async function wheel(x, y, deltaY, deltaX = 0) {
    send({ type: "mouseWheel", ...point(x, y), deltaX, deltaY, canScroll: true });
    await delay(30);
  }
  async function key(keyCode, modifiers = []) {
    focusWindow();
    send({ type: "keyDown", keyCode, modifiers });
    send({ type: "keyUp", keyCode, modifiers });
    await delay(60);
  }
  async function type(text, target = web) {
    for (const character of text) target.sendInputEvent({ type: "char", keyCode: character });
    await delay(60);
  }

  // ---- page observers ----
  const rect = (selector) => page((query) => {
    const element = document.querySelector(query);
    if (!element) return null;
    const box = element.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height, cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
  }, selector);
  const dock = () => page(() => {
    const groups = [...document.querySelectorAll("#wb-inspector .wb-dock-group")].map((group) => {
      const box = group.getBoundingClientRect();
      return { id: group.dataset.dockGroup, panes: [...group.querySelectorAll("[role=tab]")].map((tab) => tab.dataset.dockTab),
        active: group.querySelector("[role=tab][aria-selected=true]")?.dataset.dockTab,
        bounds: [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)] };
    });
    const dividers = [...document.querySelectorAll("#wb-inspector .wb-dock-divider")].map((divider) => ({
      id: divider.dataset.dockDivider, axis: divider.classList.contains("inline") ? "inline" : "block", ratio: Number(divider.getAttribute("aria-valuenow")) }));
    const tray = [...document.querySelectorAll("#wb-inspector .wb-dock-tray [data-dock-restore]")].map((button) => button.dataset.dockRestore);
    const inspector = document.getElementById("wb-inspector").getBoundingClientRect();
    // The workspace's saved layout (the empty-key entry belongs to the boot frame before a workspace loads).
    const keys = Object.keys(localStorage).filter((name) => name.startsWith("beichen-workbench-layout-v1:") && name.length > "beichen-workbench-layout-v1:".length);
    const stored = keys.map((name) => JSON.parse(localStorage.getItem(name)));
    return { groups, dividers, tray, inspectorWidth: Math.round(inspector.width), maxPane: document.querySelector(".wb-body")?.dataset.maxPane ?? null, stored };
  });
  const groupOf = (state, pane) => state.groups.find((group) => group.panes.includes(pane));
  // Panels contributed by the skills, Git publication and project domains, identified by their own roots.
  // Round 4: Skills moved to Customize; Worktree archives stand in as the third contributed panel.
  const contributed = { archives: "[data-dock-pane=archives] .wb-rules-panel", publish: ".wb-git-publish-host", project: ".wb-project-env" };
  const paneShows = (pane) => page((selector) => {
    const node = document.querySelector("#wb-inspector " + selector);
    return Boolean(node && node.getClientRects().length && !node.closest("[hidden]"));
  }, contributed[pane]);
  const tabRect = (pane) => rect(`#wb-inspector [data-dock-tab="${pane}"]`);
  // Bring a tab into its rail: a tab that does not fit whole waits in the "More tabs" menu, so open it there with real clicks.
  async function revealTab(pane) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const info = await page((id) => {
        const tab = document.querySelector(`#wb-inspector [data-dock-tab="${id}"]`);
        const rail = tab?.closest(".wb-dock-tabs");
        if (!tab || !rail) return null;
        const a = tab.getBoundingClientRect();
        const r = rail.getBoundingClientRect();
        const more = rail.parentElement.querySelector(".wb-dock-overflow")?.getBoundingClientRect();
        return { inside: !tab.closest("[data-overflow]") && a.left >= r.left - 1 && a.right <= r.right + 1,
          more: more ? { x: more.x + more.width / 2, y: more.y + more.height / 2 } : null };
      }, pane);
      assert(info, "tab exists: " + pane);
      // Aim at the label's start: the close mark floats over the tab's end, and on a short tab (Files) the centre sits on its edge.
      if (info.inside) { const box = await tabRect(pane); return { ...box, cx: box.x + Math.min(box.width / 2, 14) }; }
      assert(info.more, "a tab that is not shown has the More tabs button: " + pane);
      await click(info.more.x, info.more.y);
      const item = await rect(`#wb-inspector [data-dock-overflow-item="${pane}"]`);
      await click(item.x + item.width / 2, item.y + item.height / 2);
      await delay(250);
    }
    throw new Error("tab not revealed: " + pane);
  }
  async function activate(pane) {
    const box = await revealTab(pane);
    await click(box.cx, box.cy);
    await until(dock, (state) => groupOf(state, pane)?.active === pane, "activated " + pane);
  }
  async function groupMenu(pane, label) {
    await activate(pane);
    const group = groupOf(await dock(), pane);
    const more = await rect(`#wb-inspector [data-dock-group="${group.id}"] .wb-dock-actions [aria-haspopup=menu]`);
    await click(more.cx, more.cy);
    const item = await until(() => page((text) => {
      const button = [...document.querySelectorAll(".wb-dock-menu [role=menuitem]")].find((node) => text.endsWith("*") ? node.textContent.trim().startsWith(text.slice(0, -1)) : node.textContent.trim() === text);
      if (!button) return null;
      const box = button.getBoundingClientRect();
      return { cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
    }, label), Boolean, "menu item " + label);
    await click(item.cx, item.cy);
  }

  try {
    // Round 4: the inspector starts closed and its tab strip shows only open panes; open the panes this test arranges.
    await until(() => js("typeof window.beichen?.command === 'function' && Boolean(document.querySelector('.shell-titlebar'))"), Boolean, "workbench shell");
    // An empty session keeps the inspector closed until it is asked for; the reopened profile starts empty, so ask for it.
    if (reopening) await until(() => js("(() => { const inspector = document.querySelector('#wb-inspector'); if (inspector && !inspector.hidden) return true; document.querySelector('.shell-titlebar-actions button[aria-pressed=false]:not([aria-haspopup])')?.click(); return false; })()"), Boolean, "inspector asked for after reopening");
    if (!reopening) await until(() => js(shellUi.openPanes(["artifacts", "files", "changes", "details", "project", "publish", "browser", "index", "archives"])).catch(() => false), Boolean, "panes opened");
    await until(() => js("document.querySelectorAll('#wb-inspector .wb-dock-tab').length > 6"), Boolean, "workbench dock");
    const gpu = await app.getGPUInfo("complete");
    report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing };
    if (requireGpu) {
      assert.match(report.gpu.renderer, /NVIDIA GeForce RTX 5080/i);
      assert.match(report.gpu.compositing, /^enabled/);
    }
    focusWindow();
    await delay(400);

    if (!reopening) {
      const sessionId = await until(() => js("window.beichen.command({type:'get_state'}).then((s)=>s?.sessionId)"), Boolean, "native Pi session");
      report.sessionId = sessionId;
      const initial = await dock();
      assert.equal(initial.groups.length, 1);
      report.initial = { groups: initial.groups.length, tabs: initial.groups[0].panes.length, inspectorWidth: initial.inspectorWidth };

      // W11: drag Files onto the right half of the Overview content → side-by-side split (inspector grows to fit).
      const files = await revealTab("files");
      const home = groupOf(initial, "artifacts");
      const content = { x: home.bounds[0] + home.bounds[2] - 28, y: home.bounds[1] + home.bounds[3] / 2 };
      await drag({ x: files.cx, y: files.cy }, content);
      const split = await until(dock, (state) => state.groups.length === 2 && groupOf(state, "files")?.panes.length === 1, "files docked right");
      const right = groupOf(split, "files");
      assert(right.bounds[0] > groupOf(split, "artifacts").bounds[0], "files group sits on the right");
      report.splitRight = { inspectorWidth: split.inspectorWidth, groups: split.groups.map((group) => group.bounds) };
      assert(split.inspectorWidth > initial.inspectorWidth, "the inspector widened for the split");

      // W11: drag Changes onto the bottom half of the Files group → stacked split.
      const changes = await revealTab("changes");
      const target = groupOf(await dock(), "files");
      await drag({ x: changes.cx, y: changes.cy }, { x: target.bounds[0] + target.bounds[2] / 2, y: target.bounds[1] + target.bounds[3] - 30 });
      const stacked = await until(dock, (state) => state.groups.length === 3 && state.dividers.length === 2, "changes stacked under files");
      const lower = groupOf(stacked, "changes");
      assert(lower.bounds[1] > groupOf(stacked, "files").bounds[1]);
      assert.equal(lower.bounds[0], groupOf(stacked, "files").bounds[0]);

      // W11: combine Session details into the Files group's tab rail.
      const details = await revealTab("details");
      const filesRail = await tabRect("files");
      await drag({ x: details.cx, y: details.cy }, { x: filesRail.x + filesRail.width + 30, y: filesRail.cy });
      const combined = await until(dock, (state) => groupOf(state, "files")?.panes.includes("details"), "details combined with files");
      assert.deepEqual(groupOf(combined, "files").panes, ["files", "details"]);
      await activate("files");

      // W11: widen the inspector with its separator, then resize freely with the real pointer on the inline divider.
      const separator = await rect('.wb-separator[aria-controls="wb-inspector"]');
      const narrow = (await dock()).inspectorWidth;
      await drag({ x: separator.cx, y: separator.cy }, { x: separator.cx - 220, y: separator.cy }, 12);
      const wide = await until(dock, (state) => state.inspectorWidth >= narrow + 200, "inspector widened by its separator");
      report.inspectorSeparator = { before: narrow, after: wide.inspectorWidth };
      const divider = await rect('#wb-inspector .wb-dock-divider.inline');
      const before = (await dock()).dividers.find((item) => item.axis === "inline").ratio;
      await drag({ x: divider.cx, y: divider.cy }, { x: divider.cx - 48, y: divider.cy }, 10);
      const resized = await until(dock, (state) => state.dividers.find((item) => item.axis === "inline").ratio !== before, "divider moved");
      report.resize = { before, after: resized.dividers.find((item) => item.axis === "inline").ratio };

      // W11: collapse Changes to the tray and re-expand it at the same place and size.
      const beforeCollapse = await dock();
      await groupMenu("changes", "Minimize to tray");
      const collapsed = await until(dock, (state) => state.tray.includes("changes") && state.groups.length === 2, "changes minimized");
      assert.equal(groupOf(collapsed, "files").bounds[3] > groupOf(beforeCollapse, "files").bounds[3], true, "files took the freed height");
      const trayButton = await rect('#wb-inspector .wb-dock-tray [data-dock-restore="changes"]');
      await click(trayButton.cx, trayButton.cy);
      const expanded = await until(dock, (state) => !state.tray.length && state.groups.length === 3, "changes re-expanded");
      await delay(300);
      const settled = await dock();
      assert.deepEqual(settled.groups.map((group) => group.bounds), beforeCollapse.groups.map((group) => group.bounds), "re-expanded geometry is identical");
      report.collapse = { trayWhileCollapsed: collapsed.tray, restoredBounds: settled.groups.map((group) => group.bounds), expanded: expanded.groups.length };

      // Leave Rules collapsed in the tray to check the tray survives a restart.
      await groupMenu("index", "Minimize to tray");
      await until(dock, (state) => state.tray.includes("index"), "rules minimized");
      await activate("artifacts");

      // W13: open a long file, scroll it with the wheel, close the tab, reopen with Ctrl+Shift+T.
      await activate("files");
      const entry = await until(() => page(() => {
        const button = [...document.querySelectorAll('#wb-inspector .wb-review-files button')].find((node) => node.textContent.includes("long.txt"));
        if (!button) return null;
        const box = button.getBoundingClientRect();
        return { cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
      }), Boolean, "long.txt in Files");
      await click(entry.cx, entry.cy);
      const editor = await until(() => rect("#wb-inspector .wb-file-editor"), (box) => box && box.height > 40, "file editor");
      for (let step = 0; step < 14; step++) await wheel(editor.cx, editor.cy, -120);
      const scrolled = await until(() => js("document.querySelector('#wb-inspector .wb-file-editor').scrollTop"), (top) => top > 300, "editor scrolled by wheel");
      await delay(200);
      const savedTop = await js("document.querySelector('#wb-inspector .wb-file-editor').scrollTop");
      const filesGroup = groupOf(await dock(), "files");
      const closeButton = await rect(`#wb-inspector [data-dock-group="${filesGroup.id}"] .wb-dock-tab[data-active=true] .wb-dock-tab-close`);
      await click(closeButton.cx, closeButton.cy);
      const closedState = await until(dock, (state) => !groupOf(state, "files"), "files tab closed");
      assert.equal(closedState.stored[0].dock.closed.at(-1).paneId, "files");
      const savedSnapshot = closedState.stored[0].dock.closed.at(-1).snapshot;
      assert(savedSnapshot.scroll.some((row) => row.key === "file-editor" && Math.abs(row.top - savedTop) <= 1), JSON.stringify(savedSnapshot));
      const closeNotice = await until(() => js("document.querySelector('.wb-undo-notice')?.textContent ?? ''"), (text) => /^Closed (the .+ panel|“.+”)\./.test(text), "closing a pane offers Undo");
      await key("T", ["control", "shift"]);
      const reopened = await until(dock, (state) => groupOf(state, "files")?.active === "files", "Ctrl+Shift+T reopened files");
      await until(() => js("!document.querySelector('.wb-undo-notice')"), Boolean, "reopening with Ctrl+Shift+T retires the Undo");
      assert.deepEqual(groupOf(reopened, "files").panes, ["files", "details"], "reopened at its saved tab index");
      const restoredTop = await until(() => js("document.querySelector('#wb-inspector .wb-file-editor')?.scrollTop"), (top) => Math.abs(top - savedTop) <= 1, "scroll restored");
      report.reopenClosedTab = { savedTop, restoredTop, scrolledByWheel: scrolled, snapshot: savedSnapshot, panes: groupOf(reopened, "files").panes, closeNotice };

      // W12: type an unsaved draft, maximize with Ctrl+Alt+M (Ctrl+Shift+M is the permission menu), restore, keep draft, scroll and arrangement.
      const textarea = await rect("#wb-inspector .wb-file-editor");
      await click(textarea.x + 60, textarea.y + 20);
      await type("DOCKDRAFT");
      const draft = await until(() => js("document.querySelector('#wb-inspector .wb-file-editor').value.includes('DOCKDRAFT')"), Boolean, "editor draft typed");
      const normal = await dock();
      const editorTop = await js("document.querySelector('#wb-inspector .wb-file-editor').scrollTop");
      await key("M", ["control", "alt"]);
      const maximized = await until(dock, (state) => state.maxPane === "inspector" && state.groups.length === 1, "files maximized");
      const body = await rect(".wb-body");
      const area = await rect("#wb-inspector .wb-dock");
      const aside = await rect("#wb-inspector");
      const filled = maximized.groups[0];
      assert.equal(filled.active, "files");
      // The inspector fills the workbench body; the group fills the dock area above the minimized-panel tray.
      assert(Math.abs(aside.width - body.width) <= 2 && Math.abs(aside.height - body.height) <= 2, JSON.stringify([aside, body]));
      assert(Math.abs(filled.bounds[2] - area.width) <= 2 && Math.abs(filled.bounds[3] - area.height) <= 2, JSON.stringify([filled.bounds, area]));
      assert.equal(await js("document.getElementById('wb-navigation')?.hidden"), true);
      const maximizedShot = await shot("dock-maximized.png");
      await key("M", ["control", "alt"]);
      const restored = await until(dock, (state) => state.maxPane === null && state.groups.length === 3, "maximize restored");
      await delay(300);
      const restoredState = await dock();
      assert.deepEqual(restoredState.groups.map((group) => group.bounds), normal.groups.map((group) => group.bounds));
      const editorAfter = await js("({ value: document.querySelector('#wb-inspector .wb-file-editor').value.includes('DOCKDRAFT'), top: document.querySelector('#wb-inspector .wb-file-editor').scrollTop, focused: document.activeElement?.classList.contains('wb-file-editor') })");
      assert.equal(editorAfter.value, true);
      assert(Math.abs(editorAfter.top - editorTop) <= 1);
      report.maximizeEditor = { draft, filledBounds: filled.bounds, body: [body.width, body.height], dockArea: [area.width, area.height], restoredGroups: restored.groups.length,
        editorTop, editorAfter, screenshot: maximizedShot };

      // O15: discover the declared dev server in the Browser picker, then open it through the preview approval.
      await activate("browser");
      const find = await until(() => page(() => {
        const button = [...document.querySelectorAll("#wb-inspector .wb-dev-server-picker button")].find((node) => node.textContent.includes("Find local servers"));
        if (!button) return null;
        const box = button.getBoundingClientRect();
        return { cx: box.x + box.width / 2, cy: box.y + box.height / 2 };
      }), Boolean, "picker in Browser panel");
      await click(find.cx, find.cy);
      const candidates = await until(() => js("Array.from(document.querySelectorAll('#wb-inspector .wb-dev-server-picker li')).map((li) => li.textContent)"),
        (rows) => rows.length > 0, "dev server candidates");
      const origin = `http://127.0.0.1:${port}`;
      assert(candidates.some((row) => row.includes(origin) && row.includes("Declared in package.json") && row.includes("vite") && row.includes("dev")), JSON.stringify(candidates));
      assert.equal(served.length, 0, "a declaration alone sends no request");
      const use = await rect(`#wb-inspector .wb-dev-server-picker button[aria-label="Use address ${origin}"]`);
      await click(use.cx, use.cy);
      await until(() => js("document.querySelector('#wb-inspector .wb-preview-address input').value"), (value) => value === origin + "/", "address filled");
      await delay(250);
      assert.equal(served.length, 0, "choosing a candidate does not open the preview");
      assert.equal(await js("window.beichen.getWorkbenchPreview().then((state) => state)"), null);
      const open = await rect("#wb-inspector .wb-preview-address button[type=submit]");
      await click(open.cx, open.cy);
      const preview = await until(() => allWebContents.getAllWebContents().find((contents) => contents !== web && contents.getURL().startsWith(origin)), Boolean, "approved preview");
      const diagnostics = await until(() => js("window.beichen.getWorkbenchPreview().then((state) => state?.diagnostics ?? [])"),
        (rows) => rows.some((row) => row.kind === "console" && row.message.includes("dock-fixture-console-error")) &&
          rows.some((row) => row.kind === "network" && row.url.endsWith("/missing.json")) &&
          rows.some((row) => row.kind === "network" && row.url.endsWith("/broken")), "console and network diagnostics");
      const summary = await until(() => js("document.querySelector('#wb-inspector .wb-preview-diagnostics summary')?.textContent"), Boolean, "diagnostics shown in Browser panel");
      report.discovery = { origin, candidates, requestsBeforeOpen: 0, diagnostics, summary,
        served: served.map((row) => `${row.method} ${row.url}`), cookies: served.filter((row) => row.cookie).length };

      // W12: real input into the preview page survives maximize and restore of the Browser pane.
      const view = () => win.contentView.children.find((child) => child.webContents === preview);
      await until(() => view()?.getBounds().width > 40, Boolean, "native preview placed");
      await until(() => !preview.isLoading() && preview.executeJavaScript("document.readyState"), (state) => state === "complete", "preview loaded");
      const field = await until(() => preview.executeJavaScript("(() => { const r = document.getElementById('probe')?.getBoundingClientRect(); return r && r.width > 0 && { x: r.x + 8, y: r.y + r.height / 2 }; })()"), Boolean, "probe field");
      await until(async () => {
        win.focus();
        preview.focus();
        preview.sendInputEvent({ type: "mouseDown", x: Math.round(field.x), y: Math.round(field.y), button: "left", clickCount: 1 });
        preview.sendInputEvent({ type: "mouseUp", x: Math.round(field.x), y: Math.round(field.y), button: "left", clickCount: 1 });
        await delay(120);
        // Other desktop tests may hold OS focus; the page's own focused element is what typing targets.
        return preview.executeJavaScript("document.activeElement?.id === 'probe'");
      }, Boolean, "preview field focused by a real click");
      await type("kept", preview);
      await until(() => preview.executeJavaScript("document.getElementById('probe').value"), (value) => value === "kept", "typed into preview");
      const viewNormal = view().getBounds();
      const browserGroup = groupOf(await dock(), "browser");
      // Round 4: maximize lives in the group's ⋯ menu; only the Restore control is a visible button while maximized.
      void browserGroup;
      await groupMenu("browser", "Maximize*");
      await until(dock, (state) => state.maxPane === "inspector" && state.groups.length === 1 && state.groups[0].active === "browser", "browser maximized");
      const viewMax = await until(() => view()?.getBounds(), (bounds) => bounds && bounds.width > viewNormal.width + 200, "preview follows maximize");
      const browserShot = await shot("dock-browser-maximized.png");
      const restore = await rect(`#wb-inspector .wb-dock-actions button[aria-pressed=true]`);
      await click(restore.cx, restore.cy);
      await until(dock, (state) => state.maxPane === null && state.groups.length === 3, "browser restored");
      const viewBack = await until(() => view()?.getBounds(), (bounds) => bounds && Math.abs(bounds.width - viewNormal.width) <= 2 && Math.abs(bounds.x - viewNormal.x) <= 2, "preview back in place");
      report.maximizeBrowser = { sameContents: view()?.webContents === preview, url: preview.getURL(),
        value: await preview.executeJavaScript("document.getElementById('probe').value"), viewNormal, viewMax, viewBack, screenshot: browserShot };
      assert.equal(report.maximizeBrowser.value, "kept");
      assert.equal(report.maximizeBrowser.sameContents, true);

      // V08: pane transitions use the shared curve; sample one keyboard resize frame by frame.
      await activate("artifacts");
      const inline = await rect('#wb-inspector .wb-dock-divider.inline');
      await click(inline.cx, inline.cy);
      await js(`window.__dockMotion = []; window.__dockTransition = {}; (() => {
        const group = document.querySelector('#wb-inspector .wb-dock-group');
        const start = performance.now();
        group.addEventListener('transitionrun', (event) => { if (event.propertyName === 'width') window.__dockTransition.run = performance.now(); });
        group.addEventListener('transitionend', (event) => { if (event.propertyName === 'width') window.__dockTransition.end = performance.now(); });
        const sample = () => { window.__dockMotion.push([performance.now() - start, group.getBoundingClientRect().width]);
          if (performance.now() - start < 600) requestAnimationFrame(sample); };
        requestAnimationFrame(sample);
      })(); true`);
      await key("Right", ["shift"]);
      await delay(700);
      const samples = await js("window.__dockMotion");
      const transition = await js("window.__dockTransition");
      const first = samples[0][1];
      const last = samples.at(-1)[1];
      const moving = samples.filter(([, width]) => Math.abs(width - first) > .5 && Math.abs(width - last) > .5);
      const changed = samples.find(([, width]) => Math.abs(width - first) > .5);
      const settledAt = samples.find(([, width], index) => index > 0 && Math.abs(width - last) <= .5 && samples.slice(index).every(([, w]) => Math.abs(w - last) <= .5));
      const style = await page(() => {
        const group = document.querySelector('#wb-inspector .wb-dock-group');
        const pane = document.querySelector('#wb-inspector .wb-dock-pane:not([hidden])');
        const css = (element) => { const value = getComputedStyle(element); return { duration: value.transitionDuration, easing: value.transitionTimingFunction, animation: `${value.animationName} ${value.animationDuration} ${value.animationTimingFunction}` }; };
        return { group: css(group), pane: css(pane) };
      });
      const measured = transition.run && transition.end ? transition.end - transition.run : null;
      report.motion = { style, frames: samples.length, intermediateFrames: moving.length, firstChangeMs: changed?.[0],
        visuallySettledMs: settledAt && changed ? Math.round(settledAt[0] - changed[0]) : null,
        transitionRunToEndMs: measured === null ? null : Math.round(measured * 10) / 10, fromWidth: first, toWidth: last };
      assert(measured !== null && measured >= 140 && measured <= 200, "width transition 140-200ms: " + measured);
      assert.match(style.group.easing, /cubic-bezier\(0\.2, 0, 0, 1\)/);
      // Round 4 motion tokens: --wb-motion-base 180 ms with the enter curve.
      assert.match(style.group.duration, /0\.18s/);
      assert(moving.length >= 3, "the split animates through intermediate frames");
      await key("Left", ["shift"]);
      await delay(400);

      // W11–W13 for contributed panels: each shows as a dock pane, splits, moves, maximizes, minimizes and reopens.
      for (const pane of Object.keys(contributed)) {
        await activate(pane);
        await until(() => paneShows(pane), Boolean, pane + " content in its dock pane");
      }
      const beforeProject = await dock();
      const projectTab = await revealTab("project");
      const homeGroup = groupOf(beforeProject, "artifacts");
      await drag({ x: projectTab.cx, y: projectTab.cy }, { x: homeGroup.bounds[0] + homeGroup.bounds[2] / 2, y: homeGroup.bounds[1] + homeGroup.bounds[3] - 30 });
      const projectSplit = await until(dock, (state) => state.groups.length === beforeProject.groups.length + 1 && groupOf(state, "project")?.panes.length === 1,
        "project stacked under the overview group");
      await activate("artifacts");
      const sideBySide = await until(() => Promise.all([paneShows("project"), js("Boolean([...document.querySelectorAll('#wb-inspector .wb-dock-pane')].find((node) => node.dataset.dockPane === 'artifacts' && !node.hidden))")]),
        ([project, overview]) => project && overview, "project content stays on screen beside the active overview pane");
      const projectRail = await tabRect("project");
      const publishTab = await revealTab("publish");
      await drag({ x: publishTab.cx, y: publishTab.cy }, { x: projectRail.x + projectRail.width + 30, y: projectRail.cy });
      const moved = await until(dock, (state) => groupOf(state, "project")?.panes.includes("publish"), "publish moved into the project group");
      assert.deepEqual(groupOf(moved, "project").panes, ["project", "publish"]);
      await activate("publish");
      await until(() => Promise.all([paneShows("publish"), paneShows("project")]), ([publish, project]) => publish && !project, "publish replaces project in its group");
      await activate("project");
      const projectGroup = groupOf(await dock(), "project");
      void projectGroup;
      await groupMenu("project", "Maximize*");
      await until(dock, (state) => state.maxPane === "inspector" && state.groups.length === 1 && state.groups[0].active === "project", "project maximized");
      await until(() => paneShows("project"), Boolean, "project content while maximized");
      const projectRestore = await rect("#wb-inspector .wb-dock-actions button[aria-pressed=true]");
      await click(projectRestore.cx, projectRestore.cy);
      await until(dock, (state) => state.maxPane === null && state.groups.length === projectSplit.groups.length, "project restored");
      await groupMenu("archives", "Minimize to tray");
      await until(dock, (state) => state.tray.includes("archives"), "skills minimized");
      const skillsTray = await rect('#wb-inspector .wb-dock-tray [data-dock-restore="archives"]');
      await click(skillsTray.cx, skillsTray.cy);
      await until(dock, (state) => groupOf(state, "archives")?.active === "archives" && !state.tray.includes("archives"), "skills re-expanded");
      await until(() => paneShows("archives"), Boolean, "skills content after the tray");
      await activate("publish");
      const publishGroup = groupOf(await dock(), "publish");
      const publishClose = await rect(`#wb-inspector [data-dock-group="${publishGroup.id}"] .wb-dock-tab[data-active=true] .wb-dock-tab-close`);
      await click(publishClose.cx, publishClose.cy);
      await until(dock, (state) => !groupOf(state, "publish"), "publish closed");
      // This time the Undo button of the notice reopens it.
      await until(() => js("Boolean(document.querySelector('.wb-undo-notice button'))"), Boolean, "undo offered for publish");
      const undoButton = await rect(".wb-undo-notice button");
      await click(undoButton.cx, undoButton.cy);
      const reopenedPublish = await until(dock, (state) => groupOf(state, "publish")?.active === "publish", "Undo reopened publish");
      assert.deepEqual(groupOf(reopenedPublish, "publish").panes, ["project", "publish"], "publish returns to its group and index");
      await until(() => paneShows("publish"), Boolean, "publish content after reopening");
      await activate("project");
      // zh/en parity: the English Project pane shows no Chinese host reason.
      const facts = await until(() => js("document.querySelector('#wb-inspector .wb-project-env-facts')?.textContent ?? ''"), Boolean, "project facts");
      assert(!/[㐀-鿿]/.test(facts), "untranslated text in the Project pane: " + facts);
      report.contributedPanes = { shown: Object.keys(contributed), splitGroups: projectSplit.groups.length, sideBySide,
        movedInto: groupOf(moved, "project").panes, reopened: groupOf(reopenedPublish, "publish").panes };

      await activate("artifacts");
      await activate("project");

      // V08: with the wide dock the conversation is narrow; the composer toolbar still never overlaps.
      const toolbar = await page(() => {
        const left = document.querySelector(".wb-conversation .composer-left");
        const box = left.getBoundingClientRect();
        const items = [...left.children].filter((node) => node.getClientRects().length).map((node) => {
          const rect = node.getBoundingClientRect();
          return { name: node.className || node.tagName, left: rect.left, right: rect.right };
        });
        const overlaps = items.slice(1).filter((item, index) => item.left < items[index].right - 0.5).map((item) => item.name);
        return { width: Math.round(box.width), conversation: Math.round(document.querySelector(".wb-conversation").getBoundingClientRect().width),
          overflow: items.some((item) => item.right > box.right + 0.5), overlaps, items: items.length };
      });
      assert.deepEqual({ overflow: toolbar.overflow, overlaps: toolbar.overlaps }, { overflow: false, overlaps: [] }, JSON.stringify(toolbar));
      report.composerToolbar = toolbar;

      // C10-P2-2 / P1-6: on every visible tab (active and inactive) the close mark sits clear of the label,
      // and the trailing "⋯" group menu button stays inside the inspector and window bounds.
      const closeClear = await page(() => [...document.querySelectorAll("#wb-inspector .wb-dock-tab:not([data-overflow])")].filter((tab) => tab.getClientRects().length).map((tab) => {
        const label = tab.querySelector("[role=tab]");
        const close = tab.querySelector(".wb-dock-tab-close");
        const range = document.createRange();
        range.selectNodeContents(label);
        const text = range.getBoundingClientRect();
        const box = label.getBoundingClientRect();
        const style = getComputedStyle(label);
        const visibleEnd = Math.min(text.right, box.right - parseFloat(style.paddingRight));
        return { name: label.textContent, active: tab.dataset.active === "true", textEnd: visibleEnd, closeStart: close.getBoundingClientRect().left };
      }));
      assert(closeClear.length > 0, "visible dock tabs are on screen");
      for (const tab of closeClear) assert(tab.textEnd <= tab.closeStart + 0.5, "the close mark covers the end of the tab label: " + JSON.stringify(tab));
      const railClip = await page(() => {
        const inspector = document.querySelector("#wb-inspector")?.getBoundingClientRect();
        const more = [...document.querySelectorAll("#wb-inspector .wb-dock-action")].filter((el) => el.getClientRects().length).map((el) => {
          const r = el.getBoundingClientRect();
          return { label: el.getAttribute("aria-label"), right: r.right, inspectorRight: inspector?.right ?? 0, innerWidth };
        });
        return more;
      });
      assert(railClip.length > 0, "dock action buttons are visible");
      for (const btn of railClip) {
        assert(btn.right <= btn.inspectorRight + 0.5 && btn.right <= btn.innerWidth + 0.5, "dock action button clipped: " + JSON.stringify(btn));
      }
      const final = await dock();
      report.final = final;
      report.screenshot = await shot("dock-arranged.png");
      fs.writeFileSync(cache, JSON.stringify({ groups: final.groups, dividers: final.dividers, tray: final.tray,
        inspectorWidth: final.inspectorWidth, stored: final.stored }, null, 2));
    } else {
      // W11: the arrangement returns identically after an application restart.
      const state = await until(dock, (value) => value.groups.length === saved.groups.length && value.tray.length === saved.tray.length, "restored arrangement");
      await delay(400);
      const now = await dock();
      report.restored = now;
      assert.deepEqual(now.groups.map(({ panes, active, bounds }) => ({ panes, active, bounds })),
        saved.groups.map(({ panes, active, bounds }) => ({ panes, active, bounds })));
      assert.deepEqual(now.dividers, saved.dividers);
      assert.deepEqual(now.tray, saved.tray);
      assert.equal(now.inspectorWidth, saved.inspectorWidth);
      assert.deepEqual(now.stored[0].dock.tree, saved.stored[0].dock.tree);
      report.identical = { groups: now.groups.length, dividers: now.dividers, tray: now.tray, inspectorWidth: now.inspectorWidth };
      void state;
      // Collapsed panels re-expand from the tray after the restart.
      // Contributed panels come back in their restored split with live content.
      await until(() => paneShows("project"), Boolean, "project content in its restored split");
      const rules = await rect('#wb-inspector .wb-dock-tray [data-dock-restore="index"]');
      await click(rules.cx, rules.cy);
      await until(dock, (value) => groupOf(value, "index")?.active === "index" && !value.tray.length, "rules re-expanded after restart");
      report.screenshot = await shot("dock-reopened.png");
    }
    assert.equal(report.providerPackets, 0);
    report.ok = true;
  } catch (error) {
    report.ok = false;
    report.error = error.stack;
    try { await shot(reopening ? "dock-reopen-failure.png" : "dock-arrange-failure.png"); } catch { /* best effort */ }
  } finally {
    server.close();
    fs.writeFileSync(path.join(root, reopening ? "report-reopen.json" : "report.json"), JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify({ ok: report.ok, phase: report.phase, error: report.error?.split("\n").slice(0, 3).join(" | ") }));
    // Electron ignores process.exitCode; a failed run must still exit non-zero after the normal shutdown.
    app.once("will-quit", () => { if (report.ok !== true) app.exit(1); });
    app.quit();
  }
})();
