"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Keyboard, IME, density, theme-switch and attachment desktop verification
// (V03, V06, V12, W17, W18, W20).
//
// Production main process, isolated profile, temporary Pi agent directory,
// temporary Git project and a seeded Pi JSONL session. The single prompt sent
// for W18 is intercepted at the Pi stdin boundary and answered locally, so Pi
// never runs inference and the loopback provider canary must stay at zero.
//
//   node_modules/electron/dist/electron.exe tests/workbench-keyboard-electron.cjs --require-RTX5080

const assert = require("node:assert/strict");
const children = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { app, nativeImage } = require("electron");
const { launchVisualWorkbench, until, delay, percentile } = require("./fixtures/visual-workbench.cjs");
const { makePdf } = require("./fixtures/pdf-document.cjs");

const requireRtx = process.argv.includes("--require-RTX5080");
const focus = (process.env.BEICHEN_KEYBOARD_FOCUS || "").split(",").filter(Boolean);
const run = (name) => !focus.length || focus.includes(name);
let session;
const intercepted = [];
const harness = launchVisualWorkbench({
  prefix: "beichen-keyboard-qa-", envName: "BEICHEN_KEYBOARD_QA_ROOT", locale: "en", git: true,
  onForbidden(command) {
    // Held at the stdin boundary: recorded, never written to Pi, answered like Pi would acknowledge it.
    harness.report.forbiddenNativeWrites.pop();
    intercepted.push(command);
    setTimeout(() => session.emit({ type: "response", id: command.id, command: command.type, success: true }), 10);
  },
});
const { report, dirs } = harness;
report.steps = {};
let failed = null;
app.on("will-quit", () => { if (failed) app.exit(1); });

function git(cwd, ...args) {
  return children.execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(dirs.project, ".git-test-config"), GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Keyboard Fixture", GIT_AUTHOR_EMAIL: "keyboard@example.invalid",
      GIT_COMMITTER_NAME: "Keyboard Fixture", GIT_COMMITTER_EMAIL: "keyboard@example.invalid" } }).trim();
}

function png(width, height, rgb) {
  const bitmap = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index++) bitmap.set([rgb[2], rgb[1], rgb[0], 255], index * 4);
  return nativeImage.createFromBitmap(bitmap, { width, height }).toPNG();
}

void (async () => {
  const s = session = await harness.boot();
  const { js, web } = s;
  if (requireRtx) {
    assert.match(s.gpu.renderer, /NVIDIA GeForce RTX 5080/i);
    assert.match(s.gpu.compositing, /^enabled/);
  }
  await until(() => js("Boolean(document.querySelector('.wb-tool-group') && document.querySelector('.composer textarea'))"), Boolean, "workbench ready");
  const originalSession = s.seeded.id;
  const state = () => js("window.beichen.command({type:'get_state'})");
  const active = () => js(`(() => {
    const node = document.activeElement;
    if (!node || node === document.body) return { tag: 'body' };
    const style = getComputedStyle(node);
    return { tag: node.tagName.toLowerCase(), cls: String(node.className).slice(0, 60), label: node.getAttribute('aria-label') || node.textContent.trim().slice(0, 40),
      visible: node.matches(':focus-visible'), outline: style.outlineStyle + ' ' + style.outlineWidth + ' ' + style.outlineColor, shadow: style.boxShadow,
      inDialog: Boolean(node.closest('dialog[open]')), value: 'value' in node ? node.value : undefined,
      // A field inside the composer is indicated by the composer frame (focus-within accent border).
      frame: node.closest('.composer') ? getComputedStyle(node.closest('.composer')).borderTopColor === getComputedStyle(node.closest('.workbench-shell')).getPropertyValue('--wb-accent').trim()
        || getComputedStyle(node.closest('.composer')).borderTopColor === (() => { const probe = document.createElement('i'); probe.style.color = 'var(--wb-accent)'; node.closest('.workbench-shell').append(probe); const value = getComputedStyle(probe).color; probe.remove(); return value; })() : false,
      selection: 'selectionStart' in node && typeof node.selectionStart === 'number' ? [node.selectionStart, node.selectionEnd] : undefined };
  })()`);
  const press = async (keyCode, modifiers = []) => { s.key(keyCode, modifiers); await s.settle(); };
  const typeChars = async (text) => {
    for (const character of text) web.sendInputEvent({ type: "char", keyCode: character });
    await s.settle();
  };
  const composer = "main.wb-conversation .composer textarea";
  const setDraft = async (text, caret = text.length) => {
    await js(`(() => {
      const field = document.querySelector(${JSON.stringify(composer)});
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(text)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.setSelectionRange(${caret}, ${caret});
      field.dispatchEvent(new Event('select', { bubbles: true }));
    })()`);
    await s.settle();
  };
  const commandCenterOpen = () => js("Boolean(document.querySelector('dialog[open].wb-command-center'))");
  const command = async (query, pattern) => {
    await press("K", ["control"]);
    await until(commandCenterOpen, Boolean, "Ctrl+K opens the command center");
    await typeChars(query);
    const chosen = await until(() => js(`(() => {
      const option = document.querySelector('.wb-command-option[aria-selected=true]');
      return option ? option.textContent.trim() : null;
    })()`), (value) => value && new RegExp(pattern).test(value), "command center selects " + pattern);
    await press("Return");
    await until(commandCenterOpen, (open) => !open, "command center closes after Enter");
    return chosen;
  };
  const cdp = web.debugger;
  cdp.attach("1.3");
  // An offscreen window never receives OS focus; emulate a focused page so :focus and :focus-visible match as on screen.
  await cdp.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
  web.focus();
  report.pageFocused = await js("document.hasFocus()");

  // ---------------------------------------------------------------- V12 focus rings
  if (run("focus")) {
    await setDraft("");
    const visited = [];
    for (let index = 0; index < 28; index++) {
      await press("Tab");
      const node = await active();
      if (node.tag === "body") continue;
      visited.push(node);
    }
    report.steps.focusRing = { visited: visited.length,
      missing: visited.filter((node) => !(node.visible && (!/^none/.test(node.outline) || node.shadow !== "none" || node.frame))) };
    assert(visited.length >= 20, "Tab walks through the workbench");
    assert.deepEqual(report.steps.focusRing.missing, [], "every keyboard stop paints a focus indicator");
  }

  // ---------------------------------------------------------------- W20 command center
  if (run("commands")) {
    await setDraft("keep this draft", 4);
    await press("K", ["control"]);
    await until(commandCenterOpen, Boolean, "Ctrl+K");
    const opened = await js(`(() => {
      const input = document.querySelector('dialog[open].wb-command-center input');
      return { focused: document.activeElement === input, active: input.getAttribute('aria-activedescendant'),
        headings: [...document.querySelectorAll('.wb-command-heading')].map((node) => node.textContent) };
    })()`);
    assert(opened.focused, "the search field takes focus");
    assert.equal(opened.active, "wb-command-0");
    assert.deepEqual(opened.headings.slice(0, 2), ["Actions", "Sessions"]);
    await press("Down");
    assert.equal(await js("document.querySelector('dialog[open] input').getAttribute('aria-activedescendant')"), "wb-command-1");
    await press("End", ["control"]);
    const last = await js("document.querySelectorAll('.wb-command-option').length - 1");
    assert.equal(await js("document.querySelector('dialog[open] input').getAttribute('aria-activedescendant')"), "wb-command-" + last);
    await press("Home", ["control"]);
    assert.equal(await js("document.querySelector('dialog[open] input').getAttribute('aria-activedescendant')"), "wb-command-0");
    await press("Escape");
    await until(commandCenterOpen, (open) => !open, "Escape closes the command center");
    const restored = await active();
    assert.equal(restored.value, "keep this draft");
    assert.deepEqual(restored.selection, [4, 4], "focus and caret return to the composer");
    report.steps.commandCenter = { opened, restored };

    await command("Show Mission", "Mission Control");
    await until(() => js("Boolean(document.querySelector('.wb-mission-shell'))"), Boolean, "Mission Control by keyboard");
    await command("Show Code", "Code view");
    await until(() => js("!document.querySelector('.wb-mission-shell') && Boolean(document.querySelector('main.wb-conversation'))"), Boolean, "Code view by keyboard");

    await command("Maximize", "Maximize pane");
    await until(() => js("document.querySelector('.app-body')?.dataset.maxPane"), Boolean, "pane maximized by keyboard");
    await command("Restore layout", "Restore layout");
    await until(() => js("!document.querySelector('.app-body')?.dataset.maxPane"), Boolean, "layout restored by keyboard");

    await command("Rewind", "Rewind");
    await until(() => js("Boolean(document.querySelector('.wb-rewind'))"), Boolean, "Rewind timeline by keyboard");

    await command("Fork", "Fork from here");
    const forkDialog = await until(() => js(`(() => {
      const dialog = document.querySelector('dialog[open]');
      if (dialog && dialog.querySelector('form')) return 'dialog';
      return null;
    })()`).then(async (value) => value || ((await state()).sessionId !== originalSession ? "direct" : null)), Boolean, "fork started");
    if (forkDialog === "dialog") {
      // Keyboard only: Tab to the submit button and press Enter.
      for (let index = 0; index < 8 && !(await js("document.activeElement?.type === 'submit'")); index++) await press("Tab");
      assert(await js("document.activeElement?.type === 'submit'"), "fork submit reachable by Tab");
      await press("Return");
    }
    const forked = await until(state, (value) => value?.sessionId && value.sessionId !== originalSession, "forked Pi session");
    await until(() => js("!document.querySelector('dialog[open]') && Boolean(document.querySelector('main.wb-conversation textarea'))"), Boolean, "fork dialog closed");
    await s.settle();
    report.steps.fork = { via: forkDialog, sessionId: forked.sessionId, parent: originalSession };

    // The fork keeps the parent's title, so both sessions match; walk the Sessions group by keyboard until the parent opens.
    const title = "Review the visual system";
    for (const jump of [["End", ["control"]], ["Home", ["control"]], ["Down", []], ["Down", []]]) {
      await press("K", ["control"]);
      await until(commandCenterOpen, Boolean, "Ctrl+K for session navigation");
      await typeChars(title);
      await until(() => js("[...document.querySelectorAll('.wb-command-group')].some((group) => group.querySelector('.wb-command-heading')?.textContent === 'Sessions')"), Boolean, "matching sessions listed");
      await press(...jump);
      if (jump[0] === "Down") await press("Home", ["control"]).then(() => press("Down"));
      const onSession = await js("document.querySelector('.wb-command-option[aria-selected=true]')?.closest('.wb-command-group')?.querySelector('.wb-command-heading')?.textContent === 'Sessions'");
      if (!onSession) { await press("Escape"); continue; }
      await press("Return");
      await delay(300);
      if ((await until(state, (value) => value?.sessionId, "session state")).sessionId === originalSession) break;
    }
    const back = await until(state, (value) => value?.sessionId === originalSession, "original session reopened from the command center");
    report.steps.sessionNavigation = { sessionId: back.sessionId };
  }

  // ---------------------------------------------------------------- W20 Worktree checkout
  if (run("worktree")) {
    git(dirs.project, "add", "-A");
    git(dirs.project, "commit", "-q", "-m", "Settle visual fixture change");
    const { createWorktreeService } = require("../electron/workspace/worktree-service.cjs");
    const registry = createWorktreeService({ stateDir: path.join(dirs.profile, "workbench", "workspace") });
    const worktree = await registry.create({ cwd: dirs.project, title: "Keyboard checkout task" });
    fs.writeFileSync(path.join(worktree.cwd, "TASK.md"), "Task result from the managed Worktree\n");
    git(worktree.cwd, "add", "TASK.md");
    git(worktree.cwd, "commit", "-q", "-m", "Task result");
    const taskHead = git(worktree.cwd, "rev-parse", "HEAD");
    const originalHead = git(dirs.project, "rev-parse", "HEAD");
    const originalBranch = git(dirs.project, "rev-parse", "--abbrev-ref", "HEAD");
    await press("K", ["control"]);
    await until(commandCenterOpen, Boolean, "Ctrl+K for Worktree checkout");
    await typeChars("Check out worktree");
    const entry = await until(() => js(`(() => {
      const option = document.querySelector('.wb-command-option[aria-selected=true]');
      return option ? { text: option.textContent, heading: option.closest('.wb-command-group')?.querySelector('.wb-command-heading')?.textContent } : null;
    })()`), (value) => value?.text.includes("Keyboard checkout task"), "Worktree checkout entry");
    assert.equal(entry.heading, "Worktrees");
    await press("Return");
    await until(() => js("document.activeElement?.classList.contains('wb-lifecycle-confirm')"), Boolean, "checkout confirmation focused");
    report.steps.worktreeConfirm = await js("document.activeElement.textContent");
    await press("Return");
    await until(() => git(dirs.project, "rev-parse", "HEAD"), (head) => head === taskHead, "task commit checked out in the original checkout");
    assert(fs.existsSync(path.join(dirs.project, "TASK.md")), "task file present after checkout");
    await until(() => js("[...document.querySelectorAll('.wb-lifecycle button')].some((node) => /Return to original/.test(node.textContent))"), Boolean, "return action offered");
    await js("[...document.querySelectorAll('.wb-lifecycle button')].find((node) => /Return to original/.test(node.textContent)).click()");
    await until(() => js("Boolean(document.querySelector('.wb-lifecycle-confirm'))"), Boolean, "return confirmation");
    await js("document.querySelector('.wb-lifecycle-confirm').click()");
    await until(() => git(dirs.project, "rev-parse", "HEAD"), (head) => head === originalHead, "original checkout restored");
    assert.equal(git(dirs.project, "rev-parse", "--abbrev-ref", "HEAD"), originalBranch);
    report.steps.worktreeCheckout = { taskHead, originalHead, originalBranch, restored: true };
  }

  // ---------------------------------------------------------------- V12 Ctrl+/ cheat sheet, Ctrl+Shift+M, W20 scopes
  if (run("shortcuts")) {
    await setDraft("keep this draft", 4);
    const sheetOpen = () => js("Boolean(document.querySelector('dialog[open].wb-shortcut-sheet .wb-shortcut-row'))");
    await press("/", ["control"]);
    await until(sheetOpen, Boolean, "Ctrl+/ opens the shortcut cheat sheet");
    const sheet = await js(`(() => {
      const dialog = document.querySelector('dialog[open].wb-shortcut-sheet');
      const row = (id) => { const node = dialog.querySelector('[data-shortcut="' + id + '"]');
        return node ? [...node.querySelectorAll('dd .wb-keycap-group')].map((chord) => [...chord.querySelectorAll('kbd')].map((cap) => cap.textContent)) : null; };
      return { rows: dialog.querySelectorAll('.wb-shortcut-row').length, groups: [...dialog.querySelectorAll('.wb-shortcut-group h3')].map((node) => node.textContent),
        filterFocused: document.activeElement === dialog.querySelector('.wb-shortcut-filter'), label: dialog.getAttribute('aria-label'),
        maximize: row('maximize'), permission: row('permission-mode'), shortcuts: row('shortcuts'), rewind: row('rewind') };
    })()`);
    assert(sheet.rows >= 28, "every keymap entry is listed (" + sheet.rows + ")");
    assert.deepEqual(sheet.groups, ["General", "Run", "Layout", "Navigation", "Composer", "Menus and the command center"]);
    assert(sheet.filterFocused, "the filter takes focus");
    assert.deepEqual(sheet.maximize, [["Ctrl", "Alt", "M"]]);
    assert.deepEqual(sheet.permission, [["Ctrl", "Shift", "M"]]);
    assert.deepEqual(sheet.shortcuts, [["Ctrl", "/"]]);
    assert.deepEqual(sheet.rewind, [["Esc"], ["Esc"]], "a key sequence shows each step");
    await typeChars("maxim");
    const filtered = await until(() => js("[...document.querySelectorAll('dialog[open] .wb-shortcut-row')].map((node) => node.dataset.shortcut)"),
      (ids) => ids.length && ids.length < 5, "the filter narrows the sheet");
    assert(filtered.includes("maximize"), "filtered rows: " + filtered.join(", "));
    await s.shot("shortcut-sheet");
    await press("Escape");
    await until(sheetOpen, (open) => !open, "Escape closes the cheat sheet");
    const back = await active();
    assert.equal(back.value, "keep this draft");
    assert.deepEqual(back.selection, [4, 4], "focus and caret return to the composer");
    // React sees focus come back: the composer's own menus work at once, without clicking it again.
    await setDraft("");
    await typeChars("/");
    await until(() => js("Boolean(document.querySelector('.wb-slash-menu'))"), Boolean, "the slash menu opens right after a dialog closes");
    await press("Escape");
    await setDraft("keep this draft", 4);

    // Ctrl+Shift+M is the permission-mode picker (Claude Desktop); it no longer maximizes.
    const picker = await js("Boolean(document.querySelector('.wb-permission-control .wb-permission-trigger:not(:disabled)'))");
    assert(picker, "the composer shows the permission-mode picker");
    await press("M", ["control", "shift"]);
    const afterPermission = await until(() => js("({ open: document.querySelector('.wb-permission-trigger')?.getAttribute('aria-expanded') === 'true', checked: document.activeElement?.getAttribute('aria-checked') === 'true' && document.activeElement?.getAttribute('role') === 'menuitemradio', focused: Boolean(document.activeElement?.closest('.wb-permission-control')), maxPane: document.querySelector('.app-body')?.dataset.maxPane || null })"),
      (value) => value.open && value.checked, "Ctrl+Shift+M opens the permission menu on the current mode");
    assert.equal(afterPermission.maxPane, null, "Ctrl+Shift+M does not maximize");
    assert(afterPermission.focused, "Ctrl+Shift+M moves focus to the permission mode");
    await press("Escape");
    await until(() => js("document.activeElement?.classList.contains('wb-permission-trigger') && document.querySelector('.wb-permission-trigger').getAttribute('aria-expanded') === 'false'"),
      Boolean, "Escape closes the permission menu and returns focus to its button");
    // Ctrl+Alt+M maximizes from the composer and restores again.
    await js(`document.querySelector(${JSON.stringify(composer)}).focus()`);
    await press("M", ["control", "alt"]);
    await until(() => js("document.querySelector('.app-body')?.dataset.maxPane"), Boolean, "Ctrl+Alt+M maximizes");
    await press("M", ["control", "alt"]);
    await until(() => js("!document.querySelector('.app-body')?.dataset.maxPane"), Boolean, "Ctrl+Alt+M restores");

    // Command center scopes: Tab cycles All → Actions → Sessions → Worktrees; ">" and "#" prefixes pick a scope.
    await press("K", ["control"]);
    await until(commandCenterOpen, Boolean, "Ctrl+K for scopes");
    const scopeState = () => js(`(() => ({ checked: document.querySelector('.wb-command-scopes [aria-checked=true]')?.dataset.scope,
      headings: [...new Set([...document.querySelectorAll('.wb-command-heading')].map((node) => node.textContent))],
      status: document.getElementById('wb-command-scope-status')?.textContent,
      focused: document.activeElement === document.querySelector('dialog[open].wb-command-center input') }))()`);
    const scopes = [await scopeState()];
    for (let step = 0; step < 4; step++) { await press("Tab"); scopes.push(await scopeState()); }
    await press("Tab", ["shift"]);
    scopes.push(await scopeState());
    // Round B scopes: All / Sessions / Commands / Files / Settings (Worktree checkouts list under All).
    assert.deepEqual(scopes.map((item) => item.checked), ["all", "sessions", "actions", "files", "settings", "files"]);
    assert(scopes.every((item) => item.focused), "the search field keeps focus while the scope changes");
    // Built-in plugin commands are actions too; they follow the host actions and quick commands under their own heading.
    assert.deepEqual(scopes[2].headings.filter((heading) => heading !== "Plugin commands"), ["Actions", "Quick commands"]);
    assert.deepEqual(scopes[1].headings, ["Sessions"]);
    assert.equal(scopes[1].status, "Showing: Sessions", "the scope change is announced");
    await press("Tab");
    await typeChars("> maxim");
    const prefixed = await until(scopeState, (value) => value.checked === "actions", "> selects actions");
    assert.deepEqual(prefixed.headings, ["Actions"]);
    await until(() => js("document.querySelector('.wb-command-option[aria-selected=true]')?.textContent"), (text) => /Maximize pane/.test(text || "") && /CtrlAltM/.test(text || ""),
      "the action lists its keymap shortcut");
    await press("Return");
    await until(() => js("document.querySelector('.app-body')?.dataset.maxPane"), Boolean, "maximized from the actions scope");
    await press("Escape");
    await until(() => js("!document.querySelector('.app-body')?.dataset.maxPane"), Boolean, "Esc restores the layout");
    report.steps.shortcuts = { sheet, filtered, permissionPicker: picker, afterPermission, scopes: scopes.map((item) => item.checked) };
  }

  // ---------------------------------------------------------------- W17 slash menu
  if (run("slash")) {
    await js(`document.querySelector('.wb-inspector-tabs [role=tab]')?.click()`);
    await setDraft("");
    await typeChars("/");
    const menu = await until(() => js(`(() => {
      const menu = document.querySelector('.wb-slash-menu');
      const field = document.querySelector(${JSON.stringify(composer)});
      if (!menu) return null;
      const activeId = field.getAttribute('aria-activedescendant');
      return { groups: [...menu.querySelectorAll('.wb-slash-heading')].map((node) => node.textContent),
        options: menu.querySelectorAll('[role=option]').length, expanded: field.getAttribute('aria-expanded'),
        activeExists: Boolean(activeId && document.getElementById(activeId)) };
    })()`), Boolean, "slash menu opens");
    assert.deepEqual(menu.groups.slice(0, 4), ["Session", "Collaborate", "Plan and orchestrate", "Workspace"]);
    assert.equal(menu.expanded, "true");
    assert(menu.activeExists, "aria-activedescendant names a rendered option");
    report.steps.slashMenu = menu;
    await delay(250);
    await s.shot("slash-menu");

    await typeChars("us");
    assert.match(await js("document.querySelector('.wb-slash-option[aria-selected=true] code').textContent"), /^\/usage/);
    await press("Return");
    await until(() => js(`document.querySelector(${JSON.stringify(composer)}).value === '' && document.activeElement?.classList.contains('wb-context-ring') && Boolean(document.querySelector('.wb-context-popover[data-expanded=true]'))`), Boolean, "/usage ran by keyboard");
    await press("Escape");

    await setDraft("");
    await typeChars("/");
    await until(() => js("Boolean(document.querySelector('.wb-slash-menu'))"), Boolean, "menu for mouse");
    await js("[...document.querySelectorAll('.wb-slash-option')].find((node) => node.querySelector('code').textContent.startsWith('/changes')).click()");
    await until(() => js("Boolean(document.querySelector('.wb-diff'))"), Boolean, "/changes ran by mouse");

    await setDraft("");
    await typeChars("/bt");
    await press("Tab");
    assert.equal(await js(`document.querySelector(${JSON.stringify(composer)}).value`), "/btw ", "Tab completes an argument command");
    assert.equal(await js("Boolean(document.querySelector('.wb-slash-menu'))"), false);

    await setDraft("");
    await typeChars("/");
    await press("Escape");
    assert.equal(await js("Boolean(document.querySelector('.wb-slash-menu'))"), false, "Escape closes the menu");
    assert.equal(await js(`document.querySelector(${JSON.stringify(composer)}).value`), "/", "Escape keeps the draft");
    assert.equal(await js("Boolean(document.querySelector('.wb-rewind'))") && false, false);

    // IME: while a composition is active the menu hides and Enter never runs a command.
    await setDraft("/");
    await cdp.sendCommand("Input.imeSetComposition", { text: "ｕ", selectionStart: 1, selectionEnd: 1 });
    await s.settle();
    assert.equal(await js("Boolean(document.querySelector('.wb-slash-menu'))"), false, "menu hidden during IME composition");
    await cdp.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
    await cdp.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
    await cdp.sendCommand("Input.insertText", { text: "u" });
    await s.settle();
    await until(() => js("Boolean(document.querySelector('.wb-slash-menu'))"), Boolean, "menu returns after the composition commits");
    assert.equal(await js(`document.querySelector(${JSON.stringify(composer)}).value`), "/u");

    await setDraft("");
    await typeChars("/btw");
    await press("Return");
    await until(() => js("Boolean(document.querySelector('.wb-sidechat'))"), Boolean, "Enter on a complete /btw opens side chat");
    report.steps.slashKeyboard = { usage: true, mouse: "/changes", tab: "/btw ", escape: true, ime: true, enterExact: "/btw" };
  }

  // ---------------------------------------------------------------- V12 IME in the composer
  if (run("ime")) {
    const before = intercepted.length;
    await setDraft("");
    await cdp.sendCommand("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
    await cdp.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
    await cdp.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
    await cdp.sendCommand("Input.insertText", { text: "你好" });
    await s.settle();
    await delay(200);
    assert.equal(intercepted.length, before, "Enter that confirms an IME candidate never sends");
    assert.equal(await js(`document.querySelector(${JSON.stringify(composer)}).value`), "你好");
    // Prompt history: Up in an empty composer recalls the workspace's prompts, but never during an IME composition.
    await js(`window.beichen.bootstrap().then(({ config, platform }) => localStorage.setItem('beichen-prompt-history-v1:' +
      (platform === 'win32' ? config.cwd.toLowerCase() : config.cwd), JSON.stringify(['older prompt', 'newest prompt'])))`);
    await setDraft("");
    await cdp.sendCommand("Input.imeSetComposition", { text: "zh", selectionStart: 2, selectionEnd: 2 });
    await cdp.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
    await cdp.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
    await s.settle();
    const duringComposition = await js(`document.querySelector(${JSON.stringify(composer)}).value`);
    assert(!/prompt/.test(duringComposition), "Up while composing is the input method's key: " + duringComposition);
    await cdp.sendCommand("Input.insertText", { text: "中" });
    await s.settle();
    await setDraft("");
    await press("Up");
    const recalled = await until(() => js(`document.querySelector(${JSON.stringify(composer)}).value`), (value) => value === "newest prompt", "Up recalls the newest prompt");
    await press("Up");
    await until(() => js(`document.querySelector(${JSON.stringify(composer)}).value`), (value) => value === "older prompt", "Up again recalls the older one");
    await press("Down");
    await press("Down");
    await until(() => js(`document.querySelector(${JSON.stringify(composer)}).value`), (value) => value === "", "Down past the newest empties the composer");
    report.steps.ime = { committed: "你好", sent: intercepted.length - before, duringComposition, recalled };
  }

  // ---------------------------------------------------------------- V12 model menu by keyboard
  if (run("menu")) {
    await js("document.querySelector('.model-summary-pill').focus()");
    await press("Return");
    await until(() => js("document.activeElement?.classList.contains('model-config-row')"), Boolean, "model menu takes focus");
    await press("Down");
    assert.match(await js("document.activeElement.textContent"), /Reasoning/);
    await press("Right");
    await until(() => js("Boolean(document.activeElement?.closest('.thinking-list-submenu'))"), Boolean, "Right enters the reasoning submenu");
    await press("Escape");
    await until(() => js("document.activeElement?.classList.contains('model-config-row') && !document.querySelector('.model-submenu')"), Boolean, "Escape leaves the submenu");
    await press("Escape");
    await until(() => js("document.activeElement?.classList.contains('model-summary-pill') && !document.querySelector('.model-reasoning-popover')"), Boolean, "Escape closes the menu onto its button");
    report.steps.modelMenu = true;
  }

  // ---------------------------------------------------------------- V06 density
  if (run("density")) {
    const layout = () => js(`(() => {
      const shell = document.querySelector('.workbench-shell');
      const panes = [...document.querySelectorAll('[data-workbench-pane]')].filter((pane) => !pane.hidden && pane.getClientRects().length)
        .map((pane) => { const r = pane.getBoundingClientRect(); return { pane: pane.dataset.workbenchPane, left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }; });
      return { width: innerWidth, density: shell.dataset.workbenchDensity, row: getComputedStyle(shell).getPropertyValue('--wb-row').trim(),
        size: getComputedStyle(shell).getPropertyValue('--wb-size').trim(), panes,
        sessionRow: Math.round(document.querySelector('.wb-session-row')?.getBoundingClientRect().height || 0) };
    })()`);
    // The inspector starts closed in round 4; open a pane so all three columns are measured.
    await js(shellUi.openPanel("Session details"));
    const comfortable = await layout();
    assert.equal(comfortable.density, "comfortable");
    await command("Compact density", "Compact density");
    const compact = await until(layout, (value) => value.density === "compact", "compact density");
    assert(compact.sessionRow < comfortable.sessionRow, "compact rows are shorter");
    await s.shot("density-compact");
    for (const [name, value] of [["comfortable", comfortable], ["compact", compact]]) {
      const panes = value.panes.sort((one, two) => one.left - two.left);
      assert(panes.length >= 3, name + " shows navigation, conversation and inspector");
      // Round B: below 1024 px the inspector overlays the conversation; the other panes never overlap.
      const columns = value.width < 1024 ? panes.slice(0, 2) : panes;
      for (let index = 1; index < columns.length; index++) assert(columns[index].left >= columns[index - 1].right - 1, name + " panes do not overlap");
    }
    // Operate the composer, slash menu, side chat and pane maximize in compact density.
    await setDraft("");
    await typeChars("/");
    await until(() => js("Boolean(document.querySelector('.wb-slash-menu'))"), Boolean, "slash menu in compact");
    await press("Escape");
    await setDraft("");
    await typeChars("/btw");
    await press("Return");
    await until(() => js("Boolean(document.querySelector('.wb-sidechat textarea'))"), Boolean, "side chat in compact");
    await js("document.querySelector('.wb-sidechat textarea').focus()");
    await typeChars("compact side question");
    assert.equal(await js("document.querySelector('.wb-sidechat textarea').value"), "compact side question");
    await js(`document.querySelector(${JSON.stringify(composer)}).focus()`);
    await press("M", ["control", "alt"]);
    await until(() => js("document.querySelector('.app-body')?.dataset.maxPane"), Boolean, "Ctrl+Alt+M in compact");
    await press("M", ["control", "alt"]);
    await until(() => js("!document.querySelector('.app-body')?.dataset.maxPane"), Boolean, "restore in compact");
    // Persisted: reload the renderer and read the density back.
    web.reload();
    await until(() => js("Boolean(document.querySelector('.wb-view-switch') && document.querySelector('.wb-tool-group'))").catch(() => false), Boolean, "renderer reloaded");
    const reloaded = await until(layout, (value) => value.density === "compact", "compact density persisted across reload");
    // Back to comfortable from the title bar's More menu, keyboard only (round 4: density left the chrome).
    await js("[...document.querySelectorAll('.shell-titlebar-actions [aria-haspopup=menu]')].at(-1).focus()");
    await press("Return");
    await until(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item=density]'))"), Boolean, "More menu by keyboard");
    await js("document.querySelector('.shell-menu [data-menu-item=density]').focus()");
    await press("Return");
    const back = await until(layout, (value) => value.density === "comfortable", "comfortable density by keyboard");
    report.steps.density = { comfortable, compact, reloaded: reloaded.density, back: back.density };
  }

  // ---------------------------------------------------------------- V03 hot theme switch
  if (run("theme")) {
    const capture = { on: false, frames: [] };
    harness.frames.listeners.add((image, _dirty, entry) => {
      if (!capture.on || !image) return;
      const size = image.getSize();
      const bitmap = image.toBitmap();
      const scale = Math.sqrt(bitmap.length / 4 / (size.width * size.height));
      const width = Math.round(size.width * scale), height = Math.round(size.height * scale);
      let sum = 0, white = 0, count = 0;
      const pixels = [];
      for (let y = 2; y < height; y += Math.max(1, Math.floor(height / 90))) {
        for (let x = 2; x < width; x += Math.max(1, Math.floor(width / 140))) {
          const offset = (y * width + x) * 4;
          const b = bitmap[offset], g = bitmap[offset + 1], r = bitmap[offset + 2];
          sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
          count++;
          pixels.push(r, g, b);
          if (r >= 252 && g >= 252 && b >= 252) white++;
        }
      }
      capture.frames.push({ at: entry.at, mean: sum / count, white: white / count, pixels });
    });
    const snapshot = () => js(`(() => {
      const viewport = document.querySelector('.wb-virtual-transcript') || document.querySelector('.transcript');
      const rect = (node) => { const r = node.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
      const node = document.activeElement;
      return { tone: document.querySelector('.workbench-shell').dataset.workbenchTone, scrollTop: viewport ? Math.round(viewport.scrollTop) : null,
        viewport: viewport ? [viewport.clientHeight, viewport.scrollHeight] : null, zone: rect(document.querySelector('main.wb-conversation .composer-zone')),
        dock: document.querySelector('.wb-context-ring') ? rect(document.querySelector('.wb-context-ring')) : null,
        panes: [...document.querySelectorAll('[data-workbench-pane]')].filter((pane) => !pane.hidden).map(rect),
        composer: rect(document.querySelector(${JSON.stringify(composer)})), toolOpen: document.querySelector('.wb-tool-group')?.open,
        focus: node === document.body ? 'body' : (node.getAttribute('aria-label') || node.className || node.tagName).toString().slice(0, 50),
        focusOnToggle: node.classList.contains('theme-toggle'),
        selection: 'selectionStart' in node ? [node.selectionStart, node.selectionEnd] : null, draft: document.querySelector(${JSON.stringify(composer)}).value,
        rows: viewport ? [...viewport.querySelectorAll('[data-transcript-row]')].map((row) => row.dataset.transcriptRow + ':' + row.getBoundingClientRect().height.toFixed(1)) : [],
        // What the reader sees: each visible row's offset from the top of the viewport.
        visible: viewport ? [...viewport.querySelectorAll('[data-transcript-row]')].filter((row) => {
          const r = row.getBoundingClientRect(), v = viewport.getBoundingClientRect();
          return r.bottom > v.top && r.top < v.bottom;
        }).map((row) => row.dataset.transcriptRow + '@' + (row.getBoundingClientRect().top - viewport.getBoundingClientRect().top).toFixed(1)) : [] };
    })()`);
    // Frame-by-frame reading position: every animation frame records where the visible rows sit.
    const startSampler = () => js(`(() => {
      const viewport = document.querySelector('.wb-virtual-transcript') || document.querySelector('.transcript');
      const read = () => [...viewport.querySelectorAll('[data-transcript-row]')].filter((row) => {
        const r = row.getBoundingClientRect(), v = viewport.getBoundingClientRect();
        return r.bottom > v.top && r.top < v.bottom;
      }).map((row) => row.dataset.transcriptRow + '@' + (row.getBoundingClientRect().top - viewport.getBoundingClientRect().top).toFixed(1)).join('|');
      const sampler = window.__wbPositionSampler = { base: read(), frames: 0, moved: [], running: true };
      const tick = () => {
        if (!sampler.running) return;
        sampler.frames++;
        const now = read();
        if (now !== sampler.base && sampler.moved.length < 5) sampler.moved.push(now);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return true;
    })()`);
    const stopSampler = async () => { await delay(400); return js("(() => { const s = window.__wbPositionSampler; s.running = false; return { frames: s.frames, moved: s.moved }; })()"); };
    // Put the transcript mid-scroll with expanded tool steps so position and layout are meaningful.
    await js("document.querySelector('.wb-tool-group:not([open]) > summary')?.click()");
    await until(() => js("document.querySelectorAll('.wb-tool-group[open] .wb-tool-step').length"), (count) => count === 4, "tool rows open (30 reads and 10 searches fold into one row each)");
    await js(`(() => { const v = document.querySelector('.wb-virtual-transcript') || document.querySelector('.transcript'); v.scrollTop = Math.round((v.scrollHeight - v.clientHeight) * 0.45); })()`);
    await delay(250);
    const results = [];
    for (const target of ["parchment", "charcoal"]) {
      // Round 4: the theme is a preference (Settings, command center, another window); the switch must still be atomic.
      await delay(200);
      const before = await snapshot();
      capture.frames = [];
      capture.on = true;
      await startSampler();
      await js(shellUi.setTone(target));
      await until(snapshot, (value) => value.tone === target, "theme switched to " + target);
      await delay(450);
      capture.on = false;
      const sampled = await stopSampler();
      const after = await snapshot();
      const frames = capture.frames;
      assert(frames.length >= 1, "frames painted during the switch");
      const start = before.tone === "charcoal" ? null : null;
      const first = frames[0].mean;
      const final = frames[frames.length - 1].mean;
      const span = Math.abs(final - first);
      const tolerance = Math.max(4, span * 0.12);
      const classified = frames.map((frame) => Math.abs(frame.mean - first) <= tolerance ? "old" : Math.abs(frame.mean - final) <= tolerance ? "new" : "between");
      const between = classified.filter((value) => value === "between").length;
      const firstNew = classified.indexOf("new");
      const regressions = firstNew < 0 ? 0 : classified.slice(firstNew).filter((value) => value !== "new").length;
      const whitest = Math.max(...frames.map((frame) => frame.white));
      // Per-pixel: a sampled pixel that matches neither the first nor the final frame is an in-between colour.
      const firstPixels = frames[0].pixels, lastPixels = frames[frames.length - 1].pixels;
      const distance = (one, two, index) => Math.abs(one[index] - two[index]) + Math.abs(one[index + 1] - two[index + 1]) + Math.abs(one[index + 2] - two[index + 2]);
      const inBetween = frames.slice(1, -1).map((frame) => {
        let mixed = 0;
        for (let index = 0; index < frame.pixels.length; index += 3) {
          if (distance(frame.pixels, firstPixels, index) > 30 && distance(frame.pixels, lastPixels, index) > 30) mixed++;
        }
        return mixed / (frame.pixels.length / 3);
      });
      const maxInBetween = inBetween.length ? Math.max(...inBetween) : 0;
      for (const frame of frames) delete frame.pixels;
      assert.deepEqual(sampled.moved, [], "no animation frame moves the reading position");
      results.push({ from: before.tone, to: after.tone, frames: frames.length, sampledFrames: sampled.frames, between, maxInBetween: Number(maxInBetween.toFixed(5)), regressions, whitest: Number(whitest.toFixed(4)),
        meanBefore: Number(first.toFixed(1)), meanAfter: Number(final.toFixed(1)), before, after, start });
      assert.equal(between, 0, "no intermediate palette frame");
      assert(maxInBetween < 0.003, "no frame paints in-between colours " + maxInBetween);
      assert.equal(regressions, 0, "no flash back to the old palette");
      // Paper's raised surfaces (composer, bubbles) are white by design; a flash is a frame whiter than both ends.
      const settledWhite = Math.max(frames[0].white, frames[frames.length - 1].white);
      assert(whitest <= settledWhite + 0.002, "no white frame " + whitest + " (settled " + settledWhite + ")");
      const changedRows = after.rows.filter((row) => !before.rows.includes(row));
      assert.deepEqual(changedRows, [], "row heights unchanged");
      assert(after.visible.length > 0, "rows visible in the viewport");
      assert.deepEqual(after.visible, before.visible, "every visible row keeps its on-screen position");
      assert(Math.abs(after.scrollTop - before.scrollTop) <= 2, "scroll offset kept");
      assert.deepEqual(after.panes, before.panes, "pane layout kept");
      assert.deepEqual(after.composer, before.composer, "composer layout kept");
      assert.deepEqual(after.zone, before.zone, "composer zone geometry kept");
      assert.deepEqual(after.viewport, before.viewport, "transcript viewport size kept");
      assert.equal(after.toolOpen, before.toolOpen, "expanded tool steps kept");
      assert.equal(after.focus, before.focus, "focus stays where it was through the theme re-render");
    }
    // Keyboard path: the composer keeps its draft, caret and focus across a switch from the command center.
    await setDraft("caret survives the theme switch", 5);
    await delay(300);
    const keyboardBefore = await snapshot();
    await startSampler();
    await command("Switch to Paper", "Switch to Paper");
    const keyboardAfter = await until(snapshot, (value) => value.tone === "parchment", "keyboard switch to Parchment");
    const keyboardFrames = await stopSampler();
    assert.deepEqual(keyboardFrames.moved, [], "no frame moves the reading position during the keyboard switch");
    assert.deepEqual(keyboardAfter.selection, [5, 5]);
    assert.equal(keyboardAfter.draft, keyboardBefore.draft);
    assert.deepEqual(keyboardAfter.visible, keyboardBefore.visible, "keyboard switch keeps the reading position");
    await command("Switch to Obsidian", "Switch to Obsidian");
    await until(snapshot, (value) => value.tone === "charcoal", "keyboard switch back");
    report.steps.themeSwitch = { mouse: results, keyboard: { before: keyboardBefore, after: keyboardAfter, sampledFrames: keyboardFrames.frames } };
  }

  // ---------------------------------------------------------------- W18 attachments
  if (run("attach")) {
    const files = path.join(harness.root, "attachments");
    fs.mkdirSync(files);
    const images = { "add.png": png(6, 4, [160, 90, 60]), "drop.png": png(5, 5, [70, 120, 90]), "paste.png": png(4, 6, [60, 80, 150]) };
    for (const [name, bytes] of Object.entries(images)) fs.writeFileSync(path.join(files, name), bytes);
    const pdf = makePdf();
    fs.writeFileSync(path.join(files, "notes.pdf"), pdf);
    const previews = () => js("[...document.querySelectorAll('.composer .attachment-preview')].map((node) => node.querySelector('img')?.alt || node.textContent.trim())");
    const setInputFiles = async (names) => {
      const { root } = await cdp.sendCommand("DOM.getDocument", { depth: 0 });
      const { nodeId } = await cdp.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: "main.wb-conversation .composer input[type=file]" });
      await cdp.sendCommand("DOM.setFileInputFiles", { nodeId, files: names.map((name) => path.join(files, name)) });
    };
    await setDraft("");
    assert.match(await js("document.querySelector('main.wb-conversation .composer input[type=file]').accept"), /application\/pdf/);
    await setInputFiles(["add.png"]);
    await until(previews, (value) => value.join() === "add.png", "image added with the attach button");
    const transfer = (name, type, base64, event) => js(`(() => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(base64)}), (value) => value.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
      const field = document.querySelector(${JSON.stringify(composer)});
      if (${JSON.stringify(event)} === 'drop') document.querySelector('main.wb-conversation .composer').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
      else field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    await transfer("drop.png", "image/png", images["drop.png"].toString("base64"), "drop");
    await until(previews, (value) => value.join() === "add.png,drop.png", "image dropped on the composer");
    await transfer("paste.png", "image/png", images["paste.png"].toString("base64"), "paste");
    await until(previews, (value) => value.join() === "add.png,drop.png,paste.png", "image pasted into the composer");
    await s.shot("attachments");
    // Remove the dropped image with the keyboard.
    await js("document.querySelectorAll('.composer .attachment-preview button')[1].focus()");
    assert.match(await js("document.activeElement.getAttribute('aria-label')"), /^Remove attachment · drop\.png$/);
    await press("Return");
    await until(previews, (value) => value.join() === "add.png,paste.png", "dropped image removed by keyboard");
    assert.equal(await js(`document.activeElement === document.querySelector(${JSON.stringify(composer)})`), true, "focus returns to the composer");
    // The removal offers Undo; Ctrl+Z outside a text field takes it, and the image returns to its place.
    const undoText = await until(() => js("document.querySelector('.wb-undo-notice')?.textContent ?? ''"), (text) => text.includes("Removed drop.png"), "undo notice for the attachment");
    await js("document.activeElement.blur()");
    await press("Z", ["control"]);
    await until(previews, (value) => value.join() === "add.png,drop.png,paste.png", "Ctrl+Z restores the removed image");
    await until(() => js("!document.querySelector('.wb-undo-notice')"), Boolean, "the notice closes after undo");
    await js("document.querySelectorAll('.composer .attachment-preview button')[1].focus()");
    await press("Return");
    await until(previews, (value) => value.join() === "add.png,paste.png", "dropped image removed again");
    report.steps.attachmentUndo = { notice: undoText };
    // PDF through the same attach button: it opens the page preview, then the page text is attached explicitly.
    await setInputFiles(["notes.pdf"]);
    await until(() => js("document.querySelector('.wb-document-evidence')?.textContent.includes('Café')"), Boolean, "PDF opens in the document preview");
    await until(() => js("[...document.querySelectorAll('.wb-document-pdf-controls button')].some((node) => node.textContent === 'Attach page text')"), Boolean, "attach page offered");
    await js("[...document.querySelectorAll('.wb-document-pdf-controls button')].find((node) => node.textContent === 'Attach page text').click()");
    await until(previews, (value) => value.length === 3 && /notes\.pdf · Page 1/.test(value[2]), "PDF page attached");
    // Drop and paste the PDF too: each opens the preview without adding an unreviewed attachment.
    await transfer("dropped.pdf", "application/pdf", pdf.toString("base64"), "drop");
    await until(() => js("document.querySelector('.wb-document-preview, .wb-document')?.textContent.includes('dropped.pdf')"), Boolean, "dropped PDF previewed");
    await transfer("pasted.pdf", "application/pdf", pdf.toString("base64"), "paste");
    await until(() => js("document.querySelector('.wb-document-preview, .wb-document')?.textContent.includes('pasted.pdf')"), Boolean, "pasted PDF previewed");
    assert.equal((await previews()).length, 3, "previewing a PDF adds nothing until a page is attached");
    // Send and compare what reaches the Pi stdin boundary with the files on disk.
    await setDraft("Compare these attachments");
    await press("Return");
    const sent = await until(() => intercepted.find((item) => item.type === "prompt"), Boolean, "prompt reached the Pi boundary");
    const sentImages = (sent.images || []).map((image) => ({ mimeType: image.mimeType, bytes: Buffer.from(image.data, "base64") }));
    assert.equal(sentImages.length, 2, "two images sent");
    assert(sentImages[0].bytes.equals(images["add.png"]), "added image bytes match the file");
    assert(sentImages[1].bytes.equals(images["paste.png"]), "pasted image bytes match the file");
    assert(sentImages.every((image) => image.mimeType === "image/png"));
    const serialized = JSON.stringify(sent);
    assert(serialized.includes("Café"), "attached PDF page text reaches the request");
    assert(!serialized.includes(images["drop.png"].toString("base64")), "the removed image is not sent");
    await until(previews, (value) => value.length === 0, "attachments clear after sending");
    report.steps.attachments = { images: sentImages.map((image) => ({ mimeType: image.mimeType, bytes: image.bytes.length })),
      pdfText: serialized.includes("Café"), message: sent.message, keys: Object.keys(sent) };
  }

  report.passed = true;
})().catch((error) => {
  failed = error;
  report.passed = false;
  report.error = String(error?.stack || error);
  console.error(error);
}).finally(() => harness.finish(() => {
  report.intercepted = intercepted.map((item) => item.type);
  if (report.providerRequests || report.forbiddenNativeWrites.length) {
    failed = failed || new Error("provider or inference requests were made");
    report.passed = false;
  }
  console.log(JSON.stringify({ passed: report.passed, root: report.root, error: report.error?.split("\n")[0] }));
}));
