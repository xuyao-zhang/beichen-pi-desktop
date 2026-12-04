import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  detectExternalEditors,
  openInExternalEditor,
  validateOpenTarget,
} = require("../electron/ambient/external-editors.cjs");
const { createQuickChatController, normalizeHotkey } = require("../electron/ambient/quick-chat.cjs");

function makeSandbox(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return fs.realpathSync.native(dir);
}

test("detects installed Windows editors and resolves bin/code.cmd to native Code.exe", (t) => {
  const root = makeSandbox(t, "beichen-editors-");
  const localAppData = path.join(root, "LocalAppData");
  const winDir = path.join(root, "Windows");
  const vscodeDir = path.join(root, "CustomVSCode");
  const vscodeBin = path.join(vscodeDir, "bin");
  const cursorExe = path.join(localAppData, "Programs", "cursor", "Cursor.exe");
  const zedExe = path.join(localAppData, "Programs", "Zed", "Zed.exe");
  const explorerExe = path.join(winDir, "explorer.exe");

  for (const file of [
    path.join(vscodeDir, "Code.exe"),
    path.join(vscodeBin, "code.cmd"),
    cursorExe,
    zedExe,
    explorerExe,
  ]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "stub");
  }

  const editors = detectExternalEditors({
    platform: "win32",
    env: {
      LOCALAPPDATA: localAppData,
      SystemRoot: winDir,
      PATH: vscodeBin,
    },
  });

  const byId = Object.fromEntries(editors.map((e) => [e.id, e]));
  assert.equal(byId.vscode.available, true);
  assert.equal(path.basename(byId.vscode.executable), "Code.exe", "never resolves .cmd shim directly");
  assert.equal(byId.cursor.available, true);
  assert.equal(byId.zed.available, true);
  assert.equal(byId.explorer.available, true);
});

test("openInExternalEditor launches via execFile with shell:false and accurate file:line:column args", async (t) => {
  const root = makeSandbox(t, "beichen-open-");
  const workspace = path.join(root, "workspace");
  const srcFile = path.join(workspace, "src", "index.ts");
  const localAppData = path.join(root, "LocalAppData");
  const winDir = path.join(root, "Windows");
  const codeExe = path.join(localAppData, "Programs", "Microsoft VS Code", "Code.exe");
  const zedExe = path.join(localAppData, "Programs", "Zed", "Zed.exe");
  const explorerExe = path.join(winDir, "explorer.exe");

  for (const file of [srcFile, codeExe, zedExe, explorerExe]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export const x = 1;\n");
  }

  const calls = [];
  const execFileMock = (file, args, options, callback) => {
    calls.push({ file, args, options });
    const child = new EventEmitter();
    child.unref = () => {};
    queueMicrotask(() => {
      child.emit("spawn");
      callback?.(null, "", "");
    });
    return child;
  };

  const env = { LOCALAPPDATA: localAppData, SystemRoot: winDir, PATH: "" };

  const resVsCode = await openInExternalEditor(
    { editorId: "vscode", path: srcFile, line: 42, column: 7 },
    { workspaceRoot: workspace, env, platform: "win32", execFileImpl: execFileMock },
  );
  assert.deepEqual(resVsCode, { ok: true });
  assert.equal(calls[0].file, codeExe);
  assert.equal(calls[0].options.shell, false, "MUST NEVER use shell: true");
  assert.deepEqual(calls[0].args, ["--reuse-window", "--goto", `${srcFile}:42:7`]);

  const resZed = await openInExternalEditor(
    { editorId: "zed", path: "src/index.ts", line: 12 },
    { workspaceRoot: workspace, env, platform: "win32", execFileImpl: execFileMock },
  );
  assert.deepEqual(resZed, { ok: true });
  assert.equal(calls[1].file, zedExe);
  assert.equal(calls[1].options.shell, false);
  assert.deepEqual(calls[1].args, [`${srcFile}:12`]);

  const resExplorerFile = await openInExternalEditor(
    { editorId: "explorer", path: srcFile },
    { workspaceRoot: workspace, env, platform: "win32", execFileImpl: execFileMock },
  );
  assert.deepEqual(resExplorerFile, { ok: true });
  assert.deepEqual(calls[2].args, ["/select,", srcFile]);

  const resExplorerDir = await openInExternalEditor(
    { editorId: "explorer", path: workspace },
    { workspaceRoot: workspace, env, platform: "win32", execFileImpl: execFileMock },
  );
  assert.deepEqual(resExplorerDir, { ok: true });
  assert.deepEqual(calls[3].args, [workspace]);
});

test("rejects traversal, outside-workspace targets, control chars, device paths, and bad line numbers", async (t) => {
  const root = makeSandbox(t, "beichen-open-sec-");
  const workspace = path.join(root, "workspace");
  const outside = path.join(root, "secret.txt");
  const inside = path.join(workspace, "app.ts");
  const winDir = path.join(root, "Windows");
  const explorerExe = path.join(winDir, "explorer.exe");

  for (const file of [outside, inside, explorerExe]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "data");
  }

  let launched = false;
  const execFileNever = () => {
    launched = true;
    throw new Error("should not launch");
  };
  const env = { SystemRoot: winDir, PATH: "" };

  const badTargets = [
    { path: "../secret.txt" },
    { path: outside },
    { path: `${inside}\n--malicious` },
    { path: `${inside}\0` },
    { path: "\\\\?\\C:\\Windows\\win.ini" },
    { path: "\\\\evil-server\\share\\file.txt" },
    { path: inside, line: 0 },
    { path: inside, line: -5 },
    { path: inside, line: 1.5 },
    { path: inside, line: "1; calc.exe" },
    { path: inside, line: 10, column: -1 },
  ];

  for (const input of badTargets) {
    const res = await openInExternalEditor(
      { editorId: "explorer", ...input },
      { workspaceRoot: workspace, env, platform: "win32", execFileImpl: execFileNever },
    );
    assert.equal(res.ok, false, `expected failure for ${JSON.stringify(input)}`);
  }

  assert.equal(launched, false, "execFile must never be invoked for invalid targets");
  assert.equal(validateOpenTarget({ targetPath: inside, workspaceRoot: workspace }).ok, true);
});

test("quick-chat persists settings, handles claimed hotkeys gracefully, promotes prompts, and unregisters on dispose", (t) => {
  const userData = makeSandbox(t, "beichen-qc-");
  assert.equal(normalizeHotkey("Ctrl+Alt+Space"), "Ctrl+Alt+Space");
  assert.equal(normalizeHotkey("CmdOrCtrl+Shift+q"), "CommandOrControl+Shift+Q");
  assert.equal(normalizeHotkey("a"), null, "rejects bare typing keys");
  assert.equal(normalizeHotkey("Ctrl+Space\nEvil"), null);

  const registered = new Map();
  let failNext = false;
  const globalShortcut = {
    register(acc, cb) {
      if (failNext) return false;
      registered.set(acc, cb);
      return true;
    },
    unregister(acc) {
      registered.delete(acc);
    },
  };

  const sent = [];
  const fakeMainWindow = {
    isDestroyed: () => false,
    webContents: {
      send(channel, payload) {
        sent.push({ channel, payload });
      },
    },
  };

  let createdWindows = 0;
  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      createdWindows++;
      this.opts = opts;
      this.visible = false;
      this.destroyed = false;
      this.alwaysOnTop = opts.alwaysOnTop;
      this.webContents = { setWindowOpenHandler: () => {} };
    }
    loadFile() { return Promise.resolve(); }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    isVisible() { return this.visible; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() {}
    setAlwaysOnTop(val) { this.alwaysOnTop = val; }
    destroy() { this.destroyed = true; this.visible = false; }
  }

  const controller = createQuickChatController({
    app: { isReady: () => true, isPackaged: false },
    BrowserWindow: FakeBrowserWindow,
    globalShortcut,
    userData,
    preloadPath: path.join(userData, "preload.cjs"),
    distIndexPath: path.join(userData, "index.html"),
    focusMainWindow: () => ({ window: fakeMainWindow }),
  });

  // Default disabled
  assert.equal(controller.status().enabled, false);
  assert.equal(registered.size, 0);

  // Enable & register
  const enabled = controller.configure({ enabled: true, hotkey: "CommandOrControl+Shift+Space" });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.registered, true);
  assert.equal(registered.has("CommandOrControl+Shift+Space"), true);
  assert.equal(fs.existsSync(path.join(userData, "ambient-settings.json")), true);

  // Hotkey conflict graceful fallback
  failNext = true;
  const conflicted = controller.configure({ hotkey: "Alt+Shift+Q" });
  assert.equal(conflicted.registered, false);
  assert.equal(conflicted.error, "hotkey_already_claimed");
  failNext = false;

  // Re-register cleanly & toggle mini window + promote
  controller.configure({ hotkey: "CommandOrControl+Alt+Space" });
  assert.equal(controller.toggle().open, true);
  assert.equal(createdWindows, 1);
  assert.deepEqual(controller.promote({ prompt: "Check build status" }), { ok: true });
  assert.equal(controller.status().open, false, "hides mini window after promotion");
  assert.deepEqual(sent, [{ channel: "ambient:quick-chat-promote-event", payload: { prompt: "Check build status" } }]);

  // Dispose ALWAYS unregisters global shortcuts and destroys window
  controller.dispose();
  assert.equal(registered.size, 0, "all global shortcuts must be unregistered in dispose()");
});
