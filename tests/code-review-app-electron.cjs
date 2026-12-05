"use strict";

const shellUi = require("./fixtures/shell-ui.cjs");

// Production desktop verification for the Diff review surface and the
// independent Code Review Reviewer. It loads the real main process, preload
// and built renderer (dist/) against an isolated profile, a temporary Pi
// agent directory and a temporary Git repository. The Reviewer prompt is held
// at the real launch fence before Pi writes it, so no model request is made.
//
//   BEICHEN_CODE_REVIEW_QA=<new temp folder> electron tests/code-review-app-electron.cjs --require-RTX5080
//   BEICHEN_CODE_REVIEW_QA=<same folder> BEICHEN_CODE_REVIEW_PHASE=reopen electron tests/code-review-app-electron.cjs

const assert = require("node:assert/strict");
const { execFileSync, execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { DatabaseSync } = require("node:sqlite");
const { app, BrowserWindow } = require("electron");
const { CodeReviewStore } = require("../electron/code-review/store.cjs");
const { readReviewDiff } = require("../electron/code-review/worker.cjs");
const review = require("../electron/workspace/review-service.cjs");

const temp = fs.realpathSync.native(os.tmpdir());
const root = fs.realpathSync.native(process.env.BEICHEN_CODE_REVIEW_QA || fs.mkdtempSync(path.join(temp, "beichen-code-review-qa-")));
assert.equal(path.dirname(root).toLowerCase(), temp.toLowerCase(), "QA folder must be a direct child of the temp folder");
assert(path.basename(root).startsWith("beichen-code-review-qa-"));
const phase = process.env.BEICHEN_CODE_REVIEW_PHASE === "reopen" ? "reopen" : "main";
const requireGpu = process.argv.includes("--require-RTX5080");
const dirs = Object.fromEntries(["workspace", "pi", "user", "home", "app-data", "session", "screens"].map((name) => [name, path.join(root, name)]));
const cwd = dirs.workspace;
const reportPath = path.join(root, phase === "main" ? "report.json" : "reopen-report.json");
const report = { phase, root, modelRequests: 0, startedAt: new Date().toISOString() };

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
const git = (...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true, env: gitEnv });
const commit = (message) => git("-c", "user.name=Code Review QA", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", message);

const calcLines = Array.from({ length: 40 }, (_, index) => {
  const line = index + 1;
  if (line === 3) return "export const rate = 2;";
  if (line === 15) return "  return value * rate;";
  if (line === 32) return "export function label(name: string) { return \"total \" + name; }";
  return `export const value${line} = ${line}; // fixture ${line}`;
});
const calc = (lines) => lines.join("\n") + "\n";
const stagedLines = Array.from({ length: 16 }, (_, index) => `const staged${index + 1} = "${index + 1}";`);

if (phase === "main") {
  for (const folder of Object.values(dirs)) fs.mkdirSync(folder);
  fs.writeFileSync(path.join(dirs.pi, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", apiKey: "offline-fixture", models: [
      { id: "offline", name: "Offline fixture", reasoning: false, input: ["text"], contextWindow: 16384, maxTokens: 1024 },
    ],
  } } }));
  fs.writeFileSync(path.join(dirs.pi, "settings.json"), JSON.stringify({ defaultProvider: "fixture", defaultModel: "offline", defaultThinkingLevel: "off" }));
  fs.writeFileSync(path.join(dirs.user, "beichen-settings.json"), JSON.stringify({ securityNoticeAcceptedVersion: 1,
    defaults: { cwd, surface: "codex", provider: "fixture", modelId: "offline", thinkingLevel: "off" } }));
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  fs.mkdirSync(path.join(cwd, "src"));
  fs.mkdirSync(path.join(cwd, "notes"));
  fs.writeFileSync(path.join(cwd, "src", "calc.ts"), calc(calcLines));
  fs.writeFileSync(path.join(cwd, "src", "staged.ts"), calc(stagedLines));
  fs.writeFileSync(path.join(cwd, "README.md"), "# Review fixture\n");
  git("add", "-A");
  commit("Baseline");
  const changed = [...calcLines];
  changed[2] = "export const rate = 3;";
  changed[14] = "    return value * rate;"; // whitespace-only
  changed[31] = "export function label(name: string) { return `total ${name.trim()}`; }";
  fs.writeFileSync(path.join(cwd, "src", "calc.ts"), calc(changed));
  const staged = [...stagedLines];
  staged[1] = "const staged2 = \"two\";";
  fs.writeFileSync(path.join(cwd, "src", "staged.ts"), calc(staged));
  git("add", "--", "src/staged.ts");
  staged[11] = "const staged12 = \"twelve\";";
  fs.writeFileSync(path.join(cwd, "src", "staged.ts"), calc(staged));
  fs.writeFileSync(path.join(cwd, "notes", "todo.md"), "# Todo\n- verify the review\n- keep the evidence\n");
  fs.writeFileSync(path.join(cwd, ".env.local"), "QA_ONLY=not-a-secret\n");
}

for (const [name, directory] of Object.entries({ home: dirs.home, appData: dirs["app-data"], userData: dirs.user, sessionData: dirs.session })) {
  app.setPath(name, directory);
}
process.env.PI_CODING_AGENT_DIR = dirs.pi;
process.env.PI_OFFLINE = "1";
delete process.env.PI_CODING_AGENT_SESSION_DIR;
app.commandLine.appendSwitch("force-high-performance-gpu");
app.commandLine.appendSwitch("disable-background-networking");
if (process.platform === "win32") app.commandLine.appendSwitch("use-angle", "d3d11");
process.argv.push("--capture-locale=en");

// Hold the Reviewer prompt at the real launch fence: the fence runs its
// checks inside its SQLite write lock, then this send replaces Pi's prompt write.
const launches = [];
const originalLaunch = CodeReviewStore.prototype.launchWorker;
CodeReviewStore.prototype.launchWorker = function heldLaunch(authority, send) {
  return originalLaunch.call(this, authority, () => {
    const held = Promise.withResolvers();
    launches.push({ authority: { ...authority }, at: Date.now(), release: held.reject, promptWritten: false, send });
    return held.promise;
  });
};

let win;
const js = (code) => Promise.race([win.webContents.executeJavaScript(code), delay(20_000).then(() => { throw new Error("renderer did not answer within 20 s: " + String(code).slice(0, 120)); })]);
async function wait(check, description, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(40);
  }
  const text = win && !win.isDestroyed() ? await js("document.body?.innerText") : "";
  throw new Error(description + "\n" + text.slice(0, 4000));
}
const diffMenu = async (id) => {
  await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more').click()");
  const item = `.shell-menu [data-menu-item="${id}"]`;
  await wait(() => js(`Boolean(document.querySelector('${item}'))`), "diff menu " + id);
  await js(`document.querySelector('${item}').click()`);
};
const menuLabels = async (ids) => {
  await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more').click()");
  await wait(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item]'))"), "diff menu open");
  const labels = await js(`${JSON.stringify(ids)}.map((id) => document.querySelector('.shell-menu [data-menu-item="' + id + '"]')?.dataset.label)`);
  await js("document.querySelector('.shell-menu')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
  await wait(() => js("!document.querySelector('.shell-menu')"), "diff menu closed");
  return labels;
};
const clickText = async (selector, text) => assert(await js(`(() => {
  const node = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find((item) => item.textContent.trim() === ${JSON.stringify(text)});
  if (!node || node.disabled) return false;
  node.click(); return true;
})()`), "click " + selector + " " + text);
const clickWhere = async (selector, predicate, label) => assert(await js(`(() => {
  const node = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find((item) => (${predicate})(item));
  if (!node || node.disabled) return false;
  node.click(); return true;
})()`), label);
const setValue = (selector, value) => js(`(() => {
  const field = document.querySelector(${JSON.stringify(selector)});
  if (!field) return false;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, ${JSON.stringify(value)});
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`);
const press = async (keyCode, modifiers = []) => {
  win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  await delay(30);
};
// A hidden or occluded window never runs requestAnimationFrame, and capturePage can stall behind it, so every step is bounded:
// a failing run must still reach its report instead of waiting for the runner's kill.
const within = (promise, ms, what) => Promise.race([promise, delay(ms).then(() => { throw new Error(what + " timed out after " + ms + " ms"); })]);
async function shot(name) {
  await within(js("new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); setTimeout(resolve, 1000); })"), 3000, "frame before " + name);
  await delay(120);
  const image = await within(win.webContents.capturePage(), 8000, "capture " + name);
  const file = path.join(dirs.screens, name + ".png");
  fs.writeFileSync(file, image.toPNG());
  return file;
}
const sqlite = (file, sql, ...args) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
};
const userDb = (name) => path.join(dirs.user, "workbench", name);

// Git's own numstat per side, and the line count of untracked files.
function gitStats() {
  const parse = (text) => new Map(text.trim().split("\n").filter(Boolean).map((row) => {
    const [added, removed, file] = row.split("\t");
    return [file, { added: Number(added), removed: Number(removed) }];
  }));
  const index = parse(git("diff", "--cached", "--numstat"));
  const worktree = parse(git("diff", "--numstat"));
  for (const file of git("ls-files", "--others", "--exclude-standard").trim().split("\n").filter(Boolean)) {
    const text = fs.readFileSync(path.join(cwd, file), "utf8");
    worktree.set(file, { added: text.split("\n").length - (text.endsWith("\n") ? 1 : 0), removed: 0 });
  }
  const files = new Map();
  for (const file of new Set([...index.keys(), ...worktree.keys()])) {
    const a = index.get(file) ?? { added: 0, removed: 0 };
    const b = worktree.get(file) ?? { added: 0, removed: 0 };
    files.set(file, { added: a.added + b.added, removed: a.removed + b.removed, index: a, worktree: b });
  }
  const totals = [...files.values()].reduce((sum, item) => ({ added: sum.added + item.added, removed: sum.removed + item.removed }), { added: 0, removed: 0 });
  return { files, totals: { files: files.size, ...totals } };
}
const uiStats = () => js(`(() => {
  const files = Array.from(document.querySelectorAll(".wb-review-files button")).map((button) => ({
    path: button.querySelector("span")?.textContent,
    badge: button.querySelector("small")?.textContent.replace(/\\s+/g, " ").trim(),
    title: button.querySelector("small")?.getAttribute("title"),
  }));
  const totals = document.querySelector(".wb-diff-totals");
  return { files, totals: totals?.dataset.totals ?? null,
    totalsLabel: totals?.getAttribute("aria-label") ?? null };
})()`);
function expectedBadges(stats) {
  return [...stats.files.entries()].map(([file, item]) => ({ path: file, badge: `+${item.added} −${item.removed}`,
    title: `Staged +${item.index.added} −${item.index.removed} · Unstaged +${item.worktree.added} −${item.worktree.removed}` }))
    .toSorted((a, b) => a.path.localeCompare(b.path));
}
const sameBadges = (ui, stats) => {
  const actual = ui.files.map(({ path: file, badge, title }) => ({ path: file, badge, title })).toSorted((a, b) => a.path.localeCompare(b.path));
  return JSON.stringify(actual) === JSON.stringify(expectedBadges(stats)) &&
    ui.totals === `${stats.totals.files === 1 ? "1 file" : stats.totals.files + " files"} +${stats.totals.added} −${stats.totals.removed}`;
};
const rowCount = () => js("Number(document.querySelector('.wb-diff-scroll [role=table]')?.getAttribute('aria-rowcount') ?? 0)");
const hunkHeaders = () => js("Array.from(document.querySelectorAll('.wb-diff-scroll .wb-hunk-heading code')).map((node) => node.textContent)");
function splitRows(diff) {
  let rows = 0;
  for (const hunk of diff.hunks) {
    rows += 1;
    let removed = 0;
    let added = 0;
    const flush = () => { rows += Math.max(removed, added); removed = added = 0; };
    for (const line of hunk.lines) {
      if (line.kind === "remove") removed++;
      else if (line.kind === "add") added++;
      else { flush(); rows++; }
    }
    flush();
  }
  return rows;
}
const unifiedRows = (diff) => diff.hunks.reduce((total, hunk) => total + 1 + hunk.lines.length, 0);
async function openChanges() {
  await js(shellUi.openPanel("Changes"));
  await wait(() => js("document.querySelectorAll('.wb-review-files button').length > 0"), "Changes list");
  // Code review has no tab strip any more: one row leads back to the changes.
  if (await js("Boolean(document.querySelector('.wb-review-back button'))")) await js("document.querySelector('.wb-review-back button').click()");
}
async function selectFile(file) {
  // The file list folds away once a file is open; the header's count button brings it back.
  await js("(() => { const toggle = document.querySelector('.wb-diff:not([hidden]) .wb-diff-files-toggle'); if (toggle && toggle.getAttribute('aria-expanded') === 'false') toggle.click(); })()");
  await wait(() => js(`(() => {
    const node = Array.from(document.querySelectorAll(".wb-review-files button")).find((item) => item.querySelector("span")?.textContent === ${JSON.stringify(file)});
    if (!node || node.disabled) return false;
    node.click(); return true;
  })()`), "select " + file);
  await wait(() => js(`Array.from(document.querySelectorAll(".wb-diff .wb-diff-filename")).some((node) => node.textContent === ${JSON.stringify(file)}) &&
    document.querySelector(".wb-diff")?.getAttribute("aria-busy") === "false" && document.querySelectorAll(".wb-diff-scroll [role=row]").length > 0`), "diff of " + file);
}
function contrast(foreground, background) {
  const channel = (value) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return Number(((light + 0.05) / (dark + 0.05)).toFixed(2));
}
const tokenColors = () => js(`(() => {
  const parse = (value) => (value.match(/[\\d.]+/g) || []).slice(0, 3).map(Number);
  const scroll = document.querySelector(".wb-diff-scroll");
  const context = Array.from(scroll.querySelectorAll(".wb-diff-segment")).find((node) => !node.dataset.kind || node.dataset.kind === "context") ?? scroll;
  const background = parse(getComputedStyle(context).backgroundColor).length ? getComputedStyle(context).backgroundColor : getComputedStyle(scroll).backgroundColor;
  const kinds = {};
  for (const node of scroll.querySelectorAll("[class^=wb-syn-]")) {
    const kind = node.className.slice(7);
    if (!kinds[kind]) kinds[kind] = { color: getComputedStyle(node).color, text: node.textContent };
  }
  return { background: getComputedStyle(scroll).backgroundColor, kinds, tone: document.querySelector("[data-workbench-tone]")?.dataset.workbenchTone };
})()`);

async function mainPhase() {
  // ---------- G09 live file and total badges ----------
  await openChanges();
  let stats = gitStats();
  await wait(async () => sameBadges(await uiStats(), stats), "badges match Git numstat");
  report.g09 = { initial: { ui: await uiStats(), git: { totals: stats.totals, files: Object.fromEntries(stats.files) } } };
  const liveEdits = [];
  const calcPath = path.join(cwd, "src", "calc.ts");
  const extra = fs.readFileSync(calcPath, "utf8") + "export const appended1 = 1;\nexport const appended2 = 2;\n";
  let began = Date.now();
  fs.writeFileSync(calcPath, extra);
  stats = gitStats();
  await wait(async () => sameBadges(await uiStats(), stats), "badges follow an external edit without Refresh");
  liveEdits.push({ change: "external append of 2 lines to src/calc.ts", ms: Date.now() - began, ui: await uiStats() });
  began = Date.now();
  git("add", "--", "src/staged.ts");
  stats = gitStats();
  await wait(async () => sameBadges(await uiStats(), stats), "per-side badges follow an external git add");
  liveEdits.push({ change: "external git add src/staged.ts", ms: Date.now() - began, ui: await uiStats() });
  git("reset", "-q", "--", "src/staged.ts");
  git("add", "--", "src/staged.ts");
  // Restore the fixture's partly staged file: index has line 2, worktree adds line 12.
  const stagedText = calc(stagedLines.map((line, index) => index === 1 ? "const staged2 = \"two\";" : line));
  fs.writeFileSync(path.join(cwd, "src", "staged.ts"), stagedText);
  git("add", "--", "src/staged.ts");
  fs.writeFileSync(path.join(cwd, "src", "staged.ts"), stagedText.replace("const staged12 = \"12\";", "const staged12 = \"twelve\";"));
  stats = gitStats();
  await wait(async () => sameBadges(await uiStats(), stats), "partly staged file badges");
  report.g09.live = liveEdits;
  report.g09.final = { ui: await uiStats(), git: stats.totals };

  // ---------- G10 Unified/Split, syntax and ignore whitespace on the same real change ----------
  await selectFile("src/calc.ts");
  if (await js("Boolean(document.querySelector('.wb-diff:not([hidden]) .wb-diff-row.split'))")) await diffMenu("unified");
  const diff = await review.readWorkspaceDiff(cwd, { path: "src/calc.ts" });
  await wait(async () => (await rowCount()) === unifiedRows(diff), "unified rows equal the real Git Diff");
  const tokens = await js(`(() => {
    const scroll = document.querySelector(".wb-diff-scroll");
    const of = (kind) => Array.from(scroll.querySelectorAll(".wb-syn-" + kind)).map((node) => node.textContent);
    const rows = Array.from(scroll.querySelectorAll(".wb-diff-segment code")).map((code) => code.textContent);
    return { language: scroll.dataset.language, keyword: of("keyword").slice(0, 6), string: of("string").slice(0, 4), number: of("number").slice(0, 4),
      comment: of("comment").slice(0, 2), fn: of("function").slice(0, 3), exact: rows.length > 0 };
  })()`);
  assert.equal(tokens.language, "js");
  assert(tokens.keyword.includes("export") && tokens.keyword.includes("const"), JSON.stringify(tokens));
  assert(tokens.string.some((text) => text.includes("total")) && tokens.number.includes("3"), JSON.stringify(tokens));
  // Highlighted text is byte-for-byte the Git line, and titleTips.ts keeps its trimmed text in data-wb-tip.
  const diffLines = new Set(diff.hunks.flatMap((hunk) => hunk.lines.map((line) => line.text)));
  const renderedLines = await js(`Array.from(document.querySelectorAll(".wb-diff-scroll .wb-diff-segment code")).map((code) => ({
    text: code.textContent,
    tip: code.getAttribute("data-wb-tip") ?? "",
    hasNativeTitle: code.hasAttribute("data-wb-tip") || code.textContent.trim() === "",
  }))`);
  assert.ok(renderedLines.length > 0, "at least one diff code line rendered");
  assert.equal(
    renderedLines.every((row) => diffLines.has(row.text) && row.hasNativeTitle && row.tip === row.text.trim()),
    true,
    JSON.stringify(renderedLines.filter((row) => !diffLines.has(row.text) || row.tip !== row.text.trim()).slice(0, 5)),
  );
  report.g10 = { unified: { rows: await rowCount(), expected: unifiedRows(diff), hunks: diff.hunks.length }, tokens,
    unifiedScreenshot: await shot("g10-unified-charcoal") };
  // In the default 360 px pane Split is off for the reader: the item is disabled with its reason and the rows stay unified.
  const narrowWidth = await js("document.querySelector('.wb-diff:not([hidden])').clientWidth");
  assert(narrowWidth < 560, "the fixture pane is narrow (" + narrowWidth + ")");
  await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more').click()");
  await wait(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item=split]'))"), "diff menu split item");
  const narrowItem = await js("(() => { const item = document.querySelector('.shell-menu [data-menu-item=split]'); return { disabled: item.disabled, text: item.textContent }; })()");
  assert.equal(narrowItem.disabled, true, "Split is disabled in a narrow pane");
  assert(narrowItem.text.includes("Pane too narrow"), narrowItem.text);
  await shot("g10-split-narrow-charcoal");
  await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more').click()");
  await js("document.querySelector('.wb-diff:not([hidden])').style.cssText += ';min-width:720px;width:720px'");
  await wait(async () => (await js("document.querySelector('.wb-diff:not([hidden])').clientWidth")) >= 560, "pane widened");
  await wait(async () => !(await js("Boolean(document.querySelector('.shell-menu'))")), "menu closed");
  await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more').click()");
  await wait(() => js("document.querySelector('.shell-menu [data-menu-item=split]')?.disabled === false"), "Split is enabled once the pane is wide");
  await js("document.querySelector('.shell-menu [data-menu-item=split]').click()");
  await wait(async () => (await rowCount()) === splitRows(diff), "split rows equal the paired Git Diff");
  report.g10.split = { rows: await rowCount(), expected: splitRows(diff), screenshot: await shot("g10-split-charcoal") };
  report.g10.charcoal = await tokenColors();
  await js(shellUi.toggleTone());
  await wait(async () => (await tokenColors()).tone === "parchment", "parchment tone");
  await delay(200);
  report.g10.parchment = await tokenColors();
  report.g10.parchmentScreenshot = await shot("g10-split-parchment");
  // color-mix() resolves to color(srgb r g b) with 0-1 channels; rgb() uses 0-255.
  const rgb = (value) => {
    const channels = (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    return value.startsWith("color(") ? channels.map((channel) => Math.round(channel * 255)) : channels;
  };
  report.g10.contrast = Object.fromEntries(["charcoal", "parchment"].map((tone) => [tone, Object.fromEntries(Object.entries(report.g10[tone].kinds)
    .map(([kind, { color }]) => [kind, contrast(rgb(color), rgb(report.g10[tone].background))]))]));
  await js(shellUi.toggleTone());
  await wait(async () => (await tokenColors()).tone === "charcoal", "charcoal tone");
  await diffMenu("unified");
  const whitespace = await review.readWorkspaceDiff(cwd, { path: "src/calc.ts", ignoreWhitespace: true });
  await diffMenu("ignore");
  await wait(async () => (await rowCount()) === unifiedRows(whitespace), "ignore whitespace re-reads the same change");
  const ignoredHeaders = await hunkHeaders();
  assert.equal(ignoredHeaders.length, whitespace.hunks.length);
  assert(whitespace.hunks.length < diff.hunks.length);
  assert(!(await js("Array.from(document.querySelectorAll('.wb-diff-scroll code')).some((code) => code.textContent === '    return value * rate;')")));
  assert.equal(await js("Array.from(document.querySelectorAll('.wb-hunk-heading button')).filter((button) => /Discard|Stage/.test(button.textContent)).length"), 0,
    "a filtered Diff never offers index or discard actions");
  report.g10.ignoreWhitespace = { rows: await rowCount(), hunks: ignoredHeaders.length, allHunks: diff.hunks.length };
  await diffMenu("ignore");
  await wait(async () => (await rowCount()) === unifiedRows(diff), "whitespace restored");
  await js(shellUi.toggleLocale());
  await wait(async () => (await menuLabels(["unified", "split"])).join("|") === "合并显示|左右对比", "zh Diff copy");
  report.g10.zh = { layout: await menuLabels(["unified", "split"]), ignore: (await menuLabels(["ignore"]))[0], totals: await js("document.querySelector('.wb-diff-totals')?.dataset.totals") };
  report.g10.zhScreenshot = await shot("g10-unified-zh");
  await js(shellUi.toggleLocale());
  await wait(async () => (await menuLabels(["unified"]))[0] === "Unified", "en Diff copy");

  // ---------- G17 several line comments with coordinates and one-to-one follow-up ----------
  const comment = async (label, body) => {
    const match = `(node) => { const text = node.getAttribute("aria-label") ?? "";
      return text === ${JSON.stringify(label)} || text.startsWith(${JSON.stringify(label + " · ")}); }`;
    // Rows are virtualized: scroll until the line's gutter is mounted.
    await js("document.querySelector('.wb-diff-scroll').scrollTop = 0");
    for (let step = 0; step < 60 && !(await js(`Array.from(document.querySelectorAll(".wb-diff-scroll button")).some(${match})`)); step++) {
      await js("document.querySelector('.wb-diff-scroll').scrollTop += 120");
      await delay(60);
    }
    await clickWhere(".wb-diff-scroll button", match, label);
    await wait(() => js("document.activeElement?.matches('.wb-line-comment textarea')"), "comment field focused");
    await setValue(".wb-line-comment textarea", body);
    // An IME composition Enter must not save.
    await js(`document.querySelector(".wb-line-comment textarea").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true, bubbles: true }))`);
    await delay(150);
    assert(await js("Boolean(document.querySelector('.wb-line-comment textarea'))"), "composition Enter kept the draft");
    await press("Enter", ["control"]);
    await wait(() => js("!document.querySelector('.wb-line-comment textarea')"), "Ctrl+Enter saved " + label);
  };
  await comment("Line comment · New line 3", "Rate changed from 2 to 3; confirm callers.");
  await comment("Line comment · New line 32", "Trim before formatting is a behavior change.");
  await comment("Line comment · Old line 3", "Old rate kept for comparison.");
  await selectFile("notes/todo.md");
  await comment("Line comment · New line 2", "Link the verification report.");
  const commentRows = sqlite(userDb("review-comments.sqlite"), "SELECT id, display_path AS path, staged, revision, hunk_id AS hunkId, side, line, line_text AS lineText, body FROM review_comments ORDER BY created_at");
  assert.equal(commentRows.length, 4);
  const todoDiff = await review.readWorkspaceDiff(cwd, { path: "notes/todo.md" });
  const calcNow = await review.readWorkspaceDiff(cwd, { path: "src/calc.ts" });
  for (const row of commentRows) {
    const current = row.path === "src/calc.ts" ? calcNow : todoDiff;
    assert.equal(row.revision, current.revision);
    const hunk = current.hunks.find(({ id }) => id === row.hunkId);
    assert(hunk.lines.some((line) => (row.side === "old" ? line.oldLine : line.newLine) === row.line && line.text === row.lineText), JSON.stringify(row));
  }
  await selectFile("src/calc.ts");
  await js("document.querySelector('.wb-diff-scroll').scrollTop = 0");
  await delay(100);
  const markers = await js("Array.from(document.querySelectorAll('.wb-diff-scroll [data-commented=true]')).map((node) => node.getAttribute('aria-label'))");
  assert(markers.length >= 2, JSON.stringify(markers));
  await js("document.querySelector('.wb-review-notes summary').click()");
  await clickText(".wb-review-notes .wb-review-actions button", "Select all");
  await clickText(".wb-review-notes .wb-review-actions button", "Add 4 to composer as follow-up");
  await wait(() => js("document.querySelector('.composer textarea')?.value.includes('R4 ·')"), "follow-up in composer");
  const composerText = await js("document.querySelector('.composer textarea').value");
  const followUps = sqlite(userDb("review-comments.sqlite"), "SELECT id, items FROM review_follow_ups");
  assert.equal(followUps.length, 1);
  const items = JSON.parse(followUps[0].items);
  assert.deepEqual(items.map(({ ref }) => ref), ["R1", "R2", "R3", "R4"]);
  assert.deepEqual(items.map(({ commentId }) => commentId).toSorted(), commentRows.map(({ id }) => id).toSorted());
  for (const item of items) {
    const row = commentRows.find(({ id }) => id === item.commentId);
    assert.equal(composerText.split(`${item.ref} · ${row.path}:${row.line} · ${row.side === "old" ? "old line" : "new line"}`).length - 1, 1, item.ref);
    assert(composerText.includes(row.body));
  }
  await wait(() => js("document.querySelectorAll('.wb-review-note-ref').length === 4"), "comment follow-up refs");
  report.g17 = { markers, comments: commentRows.map(({ path: file, side, line, revision, hunkId }) => ({ path: file, side, line, revision, hunkId })),
    followUp: { id: followUps[0].id, refs: items.map(({ ref, commentId, path: file, line, side, current }) => ({ ref, commentId, path: file, line, side, current })) },
    composerChars: composerText.length, piMessages: (await js("window.beichen.command({type:'get_messages'})")).messages.length,
    screenshot: await shot("g17-follow-up") };
  assert.equal(report.g17.piMessages, 0, "the follow-up waits in the composer");
  await setValue(".composer textarea", "");

  // ---------- G12 discard one hunk, one file and one new file ----------
  await js("document.querySelector('.wb-review-notes summary')?.click()");
  const indexBlob = git("rev-parse", ":src/calc.ts").trim();
  const beforeDiscard = await review.readWorkspaceDiff(cwd, { path: "src/calc.ts" });
  const firstHunk = beforeDiscard.hunks[0];
  await js(`(() => { const heading = Array.from(document.querySelectorAll(".wb-hunk-heading")).find((node) => node.querySelector("code")?.textContent === ${JSON.stringify(firstHunk.header)});
    Array.from(heading.querySelectorAll("button")).find((button) => button.textContent === "Discard hunk").click(); })()`);
  await wait(() => js("document.activeElement?.textContent === 'Confirm discard'"), "inline discard confirmation focused");
  await press("Escape");
  await wait(() => js("!Array.from(document.querySelectorAll('.wb-hunk-heading button')).some((b) => b.textContent === 'Confirm discard')"), "Escape cancels discard");
  assert.equal(fs.readFileSync(calcPath, "utf8"), extra);
  await js(`(() => { const heading = Array.from(document.querySelectorAll(".wb-hunk-heading")).find((node) => node.querySelector("code")?.textContent === ${JSON.stringify(firstHunk.header)});
    Array.from(heading.querySelectorAll("button")).find((button) => button.textContent === "Discard hunk").click(); })()`);
  await wait(() => js("document.activeElement?.textContent === 'Confirm discard'"), "confirmation again");
  await js("document.activeElement.click()");
  await wait(async () => (await review.readWorkspaceDiff(cwd, { path: "src/calc.ts" })).hunks.length === beforeDiscard.hunks.length - 1, "one hunk discarded");
  const afterHunk = fs.readFileSync(calcPath, "utf8").split("\n");
  assert.equal(afterHunk[2], "export const rate = 2;");
  assert.equal(afterHunk[14], "    return value * rate;");
  assert(afterHunk[31].includes("name.trim()"));
  assert(afterHunk.includes("export const appended2 = 2;"));
  assert.equal(git("rev-parse", ":src/calc.ts").trim(), indexBlob);
  await wait(() => js("document.querySelector('.wb-diff-notice')?.textContent.startsWith('Discarded')"), "discard notice");
  await wait(() => js("document.activeElement?.classList.contains('wb-diff-scroll')"), "keyboard focus returns to the Diff after discard");
  report.g12 = { hunk: { header: firstHunk.header, hunksBefore: beforeDiscard.hunks.length, hunksAfter: beforeDiscard.hunks.length - 1,
    indexBlobUnchanged: true, revertedLine3: afterHunk[2], keptLine15: afterHunk[14], keptLine32: afterHunk[31] } };

  await selectFile("src/staged.ts");
  if (await js("document.querySelector('.wb-diff .wb-diff-side button[aria-pressed=true]')?.textContent.startsWith('Staged')")) {
    await clickWhere(".wb-diff .wb-diff-side button", "(node) => node.textContent.startsWith('Unstaged')", "unstaged side");
  }
  const stagedIndex = git("rev-parse", ":src/staged.ts").trim();
  await diffMenu("discard-file");
  await wait(() => js("document.activeElement?.textContent === 'Confirm discard'"), "file discard confirmation");
  report.g12.confirmScreenshot = await shot("g12-discard-confirm");
  await js("document.activeElement.click()");
  await wait(() => fs.readFileSync(path.join(cwd, "src", "staged.ts"), "utf8") === git("show", ":src/staged.ts"), "worktree equals the kept index");
  assert.equal(git("rev-parse", ":src/staged.ts").trim(), stagedIndex);
  assert.equal(git("diff", "--cached", "--numstat", "--", "src/staged.ts").trim(), "1\t1\tsrc/staged.ts");
  report.g12.file = { path: "src/staged.ts", worktreeEqualsIndex: true, indexBlobUnchanged: true, stagedNumstat: "1\t1" };

  await selectFile("notes/todo.md");
  await diffMenu("discard-file");
  await wait(() => js("document.activeElement?.textContent === 'Confirm delete'"), "delete confirmation");
  await js("document.activeElement.click()");
  await wait(() => !fs.existsSync(path.join(cwd, "notes", "todo.md")), "new file removed");
  const checkpoints = await js("window.beichen.listWorkbenchCheckpoints()");
  const discards = checkpoints.filter(({ reason }) => reason === "discard");
  assert.deepEqual(discards.map(({ label }) => label).toSorted(), ["notes/todo.md", "src/calc.ts", "src/staged.ts"]);
  const todoPoint = discards.find(({ label }) => label === "notes/todo.md");
  const preview = await js(`window.beichen.previewWorkbenchCheckpoint(${JSON.stringify(todoPoint.id)})`);
  await js(`window.beichen.restoreWorkbenchCheckpoint({ id: ${JSON.stringify(todoPoint.id)}, mode: "code", revision: ${JSON.stringify(preview.revision)} })`);
  await wait(() => fs.existsSync(path.join(cwd, "notes", "todo.md")), "Rewind restores the deleted new file");
  report.g12.newFile = { deleted: true, checkpointReasons: discards.map(({ reason, label }) => ({ reason, label })),
    restoredFromRewind: fs.readFileSync(path.join(cwd, "notes", "todo.md"), "utf8") === "# Todo\n- verify the review\n- keep the evidence\n" };
  assert(report.g12.newFile.restoredFromRewind);
  stats = gitStats();
  await wait(async () => sameBadges(await uiStats(), stats), "badges after discards and restore");

  // ---------- G18 /code-review capture, explicit start, findings, cancel and recovery ----------
  const reviewsDb = userDb("code-review.sqlite");
  const piState = await js("window.beichen.command({type:'get_state'})");
  await setValue(".composer textarea", "/code-review --unstaged check the numeric formatting");
  await js("document.querySelector('.composer textarea').focus()");
  await press("Enter");
  await wait(() => js("document.querySelector('#wb-review-panel-review') && !document.querySelector('#wb-review-panel-review').hidden"), "/code-review opens Code review");
  await wait(() => js("document.querySelector('.wb-code-review-detail [data-state]')?.textContent === 'Captured'"), "/code-review captured the Diff");
  assert.equal(await js("document.querySelector('.composer textarea').value"), "");
  const focusAfterCapture = await js("document.activeElement?.textContent");
  let rows = sqlite(reviewsDb, "SELECT id, session_id, cwd, state, fingerprint, summary, snapshot FROM code_reviews ORDER BY created_at");
  assert.equal(rows.length, 1);
  const captured = rows[0];
  assert.equal(captured.session_id, piState.sessionId);
  assert.equal(captured.cwd.toLowerCase(), fs.realpathSync.native(cwd).toLowerCase());
  const snapshot = JSON.parse(captured.snapshot);
  assert.deepEqual(snapshot.selection, { mode: "unstaged" });
  for (const file of snapshot.files) {
    assert.equal(file.staged, false);
    assert.equal(file.revision, (await review.readWorkspaceDiff(cwd, { path: file.path })).revision, file.path);
  }
  assert(snapshot.skipped.some(({ reason, path: file }) => reason === "protected" && file === undefined), "the .env file is excluded without its name");
  assert(!captured.snapshot.includes("QA_ONLY"));
  assert.equal(await js("document.querySelector('.wb-code-review-fingerprint')?.title"), captured.fingerprint, "the full id stays in the tooltip");
  assert.equal(await js("document.querySelector('.wb-code-review-fingerprint')?.textContent"), captured.fingerprint.slice(0, 7), "the card shows a short id");
  assert.equal(await js("(() => { const b = document.querySelector('.wb-code-review-source'); return b ? getComputedStyle(b).justifyContent + '/' + getComputedStyle(b).textAlign : 'none'; })()").then((v) => v === 'none' || v.startsWith('flex-start/')), true, "the location button is start aligned");
  assert.equal(await js("document.querySelector('.wb-code-review-start textarea')?.value"), "check the numeric formatting");
  report.g18 = { capture: { id: captured.id, sessionId: captured.session_id, files: snapshot.files.map(({ path: file, revision, hunks }) => ({ path: file, revision, hunks: hunks.length })),
    skipped: snapshot.skipped.map(({ reason }) => reason), fingerprint: captured.fingerprint, focusAfterCapture, screenshot: await shot("g18-captured") } };

  // A source edit after capture fences Start and keeps the capture as it was.
  fs.appendFileSync(calcPath, "export const lateEdit = true;\n");
  await clickText(".wb-code-review-start button", "Start review");
  await wait(() => js("document.querySelector('.wb-code-review-error')?.textContent.startsWith('The Diff changed')"), "stale capture refused");
  assert.equal(sqlite(reviewsDb, "SELECT state FROM code_reviews WHERE id = ?", captured.id)[0].state, "draft");
  assert.equal(fs.existsSync(userDb("missions.sqlite")) ? sqlite(userDb("missions.sqlite"), "SELECT COUNT(*) AS count FROM mission_plans")[0].count : 0, 0);
  report.g18.staleStart = { refused: true, state: "draft", missions: 0 };

  await clickText(".wb-review-back button", "Changes");
  await setValue(".composer textarea", "/code-review --unstaged");
  await js("document.querySelector('.composer textarea').focus()");
  await press("Enter");
  await wait(() => js("document.querySelector('.wb-code-review-detail [data-state]')?.textContent === 'Captured' && document.querySelector('.wb-code-review-fingerprint')?.title !== " + JSON.stringify(captured.fingerprint)), "fresh capture");
  rows = sqlite(reviewsDb, "SELECT id, state, fingerprint FROM code_reviews ORDER BY created_at");
  const fresh = rows.at(-1);
  const startedAt = Date.now();
  await clickText(".wb-code-review-start button", "Start review");
  await wait(() => launches.length === 1, "the Reviewer reached the launch fence", 60_000);
  const held = launches[0];
  report.g18.start = { msToLaunchFence: held.at - startedAt };
  const task = sqlite(userDb("missions.sqlite"), "SELECT id, mission_id, state, cwd, worker_pid, payload_json FROM tasks")[0];
  const payload = JSON.parse(task.payload_json);
  assert.equal(payload.role, "reviewer");
  assert.equal(task.id, held.authority.taskId);
  assert.notEqual(task.cwd.toLowerCase(), fs.realpathSync.native(cwd).toLowerCase(), "the Reviewer runs in a managed checkout");
  assert.equal(sqlite(reviewsDb, "SELECT mission_id FROM code_reviews WHERE id = ?", fresh.id)[0].mission_id, task.mission_id);
  report.g18.worker = { taskId: task.id, state: task.state, pid: task.worker_pid, checkout: task.cwd, role: payload.role,
    model: payload.selection, sessionId: held.authority.sessionId };

  // The scripted reviewer uses the worker's real grant exactly as the Pi tools do.
  const reviewer = new CodeReviewStore(reviewsDb);
  let findings;
  try {
    const overview = readReviewDiff(reviewer, held.authority, {});
    const file = overview.items.find(({ path: item }) => item === "src/calc.ts");
    const hunks = readReviewDiff(reviewer, held.authority, { fileId: file.id });
    const pick = (text) => {
      for (const hunk of hunks.items) {
        const lines = readReviewDiff(reviewer, held.authority, { fileId: file.id, hunkId: hunk.id }).items;
        const line = lines.find((entry) => entry.kind === "add" && entry.text.includes(text));
        if (line) return { fileId: file.id, revision: file.revision, hunkId: hunk.id, side: "new", line: line.newLine, quote: line.text };
      }
      throw new Error("No reviewed line " + text);
    };
    const anchor = pick("name.trim()");
    assert.throws(() => reviewer.publish(held.authority, { ...anchor, quote: anchor.quote + " ", severity: "high", title: "Wrong quote", body: "Must be refused." }),
      /code_review_anchor_invalid/);
    assert.throws(() => reviewer.publish(held.authority, { ...anchor, line: anchor.line + 1, severity: "high", title: "Wrong line", body: "Must be refused." }),
      /code_review_anchor_invalid/);
    findings = [
      reviewer.publish(held.authority, { ...anchor, severity: "medium", title: "Trimming changes the label", body: "Names with surrounding spaces now format differently; add a test for padded input." }),
      reviewer.publish(held.authority, { ...pick("lateEdit"), severity: "low", title: "Unused export", body: "The new flag is not read anywhere in the reviewed change." }),
    ];
  } finally { reviewer.close(); }
  await wait(() => js("document.querySelectorAll('.wb-code-review-findings li').length === 2"), "findings in the panel");
  report.g18.findings = findings.map(({ path: file, line, side, quote, severity, revision, hunkId }) => ({ path: file, line, side, quote, severity, revision, hunkId }));
  report.g18.findingsScreenshot = await shot("g18-findings");
  await clickWhere(".wb-code-review-findings .wb-code-review-source", `(node) => node.textContent.startsWith("src/calc.ts:${findings[0].line}")`, "open finding");
  await wait(() => js("document.querySelector('#wb-review-panel-changes') && !document.querySelector('#wb-review-panel-changes').hidden"), "finding opens the Diff");
  await wait(() => js(`Array.from(document.querySelectorAll(".wb-diff-segment[data-mark=focus] code")).some((code) => code.textContent === ${JSON.stringify(findings[0].quote)})`), "finding line highlighted");
  report.g18.openSource = { highlighted: findings[0].quote, screenshot: await shot("g18-finding-in-diff") };
  // Code review is one entry of the Changes ⋯ menu.
  await js("document.querySelector('.wb-diff:not([hidden]) .wb-diff-more').click()");
  await wait(() => js("Boolean(document.querySelector('.shell-menu [data-menu-item=code-review]'))"), "Code review in the more menu");
  await js("document.querySelector('.shell-menu [data-menu-item=code-review]').click()");
  await wait(() => js("document.querySelector('#wb-review-panel-review') && !document.querySelector('#wb-review-panel-review').hidden"), "Code review reopened");
  await clickWhere(".wb-code-review-findings li button", "(node) => node.textContent.includes('Add as line comment')", "attach finding");
  await wait(() => js("Array.from(document.querySelectorAll('.wb-code-review-findings li small')).some((node) => node.textContent === 'Added to Diff')"), "finding attached");
  const attached = sqlite(userDb("review-comments.sqlite"), "SELECT display_path AS path, line, side, line_text AS lineText, body FROM review_comments WHERE body LIKE '[medium]%'");
  assert.deepEqual(attached.map(({ path: file, line, side, lineText }) => ({ path: file, line, side, lineText })),
    [{ path: "src/calc.ts", line: findings[0].line, side: "new", lineText: findings[0].quote }]);
  report.g18.attachedComment = attached[0];

  // Cancel: the grant is revoked under the launch fence; the held prompt is never written.
  await clickText(".wb-code-review-detail button", "Cancel review");
  await wait(() => sqlite(reviewsDb, "SELECT state FROM code_reviews WHERE id = ?", fresh.id)[0].state !== "active", "cancellation recorded");
  assert.throws(() => { const store = new CodeReviewStore(reviewsDb); try { store.launchWorker(held.authority, () => { throw new Error("must not send"); }); } finally { store.close(); } },
    /code_review_worker_scope_unavailable/);
  const pid = report.g18.worker.pid;
  await wait(() => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === "ESRCH"; } }, "Reviewer process exited", 30_000);
  held.release(new Error("QA held the Reviewer prompt before it was written"));
  await wait(() => js("document.querySelector('.wb-code-review-detail [data-state]')?.textContent === 'Canceled'"), "review shows Canceled");
  const sessionFiles = fs.existsSync(userDb("mission-sessions")) ? fs.readdirSync(userDb("mission-sessions"), { recursive: true }).filter((file) => String(file).endsWith(".jsonl")) : [];
  const promptEntries = sessionFiles.flatMap((file) => fs.readFileSync(path.join(userDb("mission-sessions"), String(file)), "utf8").split("\n").filter(Boolean)
    .map((line) => JSON.parse(line)).filter((entry) => entry.type === "message"));
  report.g18.cancel = { state: "cancelled", workerExited: true, heldLaunches: launches.length, promptsWritten: 0, workerSessionMessages: promptEntries.length,
    taskState: sqlite(userDb("missions.sqlite"), "SELECT state FROM tasks WHERE id = ?", task.id)[0].state, findingsKept: findings.length };
  assert.equal(promptEntries.length, 0);
  assert.equal(report.g18.cancel.taskState, "cancelled");
  assert.equal(await js("document.querySelectorAll('.wb-code-review-findings li').length"), 2, "findings survive cancellation");

  // Interrupted launch: a process that began a Start and exited is recovered as failed.
  await clickText(".wb-code-review-capture button", "Capture diff");
  await wait(() => sqlite(reviewsDb, "SELECT COUNT(*) AS count FROM code_reviews")[0].count === 3, "third capture");
  const interrupted = sqlite(reviewsDb, "SELECT id, cwd, session_id, fingerprint FROM code_reviews ORDER BY created_at").at(-1);
  await new Promise((resolve, reject) => execFile(process.execPath, ["-e", [
    "const [modulePath, database, cwd, sessionId, id, fingerprint] = process.argv.slice(1);",
    "const { CodeReviewStore } = require(modulePath);",
    "const store = new CodeReviewStore(database); store.begin({ cwd, sessionId }, id, fingerprint); store.close();",
  ].join("\n"), path.join(__dirname, "..", "electron", "code-review", "store.cjs"), reviewsDb, interrupted.cwd, interrupted.session_id, interrupted.id,
  interrupted.fingerprint], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true }, (error) => error ? reject(error) : resolve()));
  await js("document.querySelector('.wb-code-review > header button').click()");
  await wait(() => js("document.querySelector('.wb-code-review-error')?.textContent.startsWith('The app closed before the reviewer started')"), "interrupted launch recovered");
  report.g18.interrupted = { state: sqlite(reviewsDb, "SELECT state, issue FROM code_reviews WHERE id = ?", interrupted.id)[0], screenshot: await shot("g18-interrupted") };
  assert.equal(report.g18.interrupted.state.state, "failed");

  // Session scope: another Pi session in the same window sees none of these reviews.
  const before = (await js("window.beichen.command({type:'get_state'})")).sessionId;
  win.webContents.focus();
  await js("document.querySelector('.composer textarea').blur()");
  await press("N", ["control"]);
  await wait(async () => (await js("window.beichen.command({type:'get_state'})")).sessionId !== before, "new Pi session");
  await wait(() => js("document.querySelector('.wb-code-review .wb-code-review-meta')?.textContent === 'Capture the changes you want to review.'"), "empty history in session B");
  report.g18.sessionScope = { sessionA: before, sessionB: (await js("window.beichen.command({type:'get_state'})")).sessionId,
    crossSessionDetails: await js(`window.beichen.codeReview.details({ id: ${JSON.stringify(fresh.id)} }).then(() => "allowed", (error) => error.message)`) };
  assert.match(report.g18.sessionScope.crossSessionDetails, /code_review_not_found/);
  report.g18.mainPiMessages = (await js("window.beichen.command({type:'get_messages'})")).messages.length;
  assert.equal(report.g18.mainPiMessages, 0);
}

async function reopenPhase() {
  await openChanges();
  const stats = gitStats();
  await wait(async () => sameBadges(await uiStats(), stats), "badges after restart");
  await js("document.querySelector('.wb-review-notes summary').click()");
  await wait(() => js("document.querySelectorAll('.wb-review-notes .wb-review-note-ref').length >= 4"), "follow-up refs after restart");
  report.reopen = { badges: await uiStats(), comments: await js("document.querySelectorAll('.wb-review-notes li li').length"),
    followUpRefs: await js("Array.from(document.querySelectorAll('.wb-review-note-ref')).map((node) => node.textContent)"),
    reviews: sqlite(userDb("code-review.sqlite"), "SELECT state, issue FROM code_reviews ORDER BY created_at"),
    findings: sqlite(userDb("code-review.sqlite"), "SELECT COUNT(*) AS count FROM code_review_findings")[0].count,
    missions: sqlite(userDb("missions.sqlite"), "SELECT state FROM tasks"),
    screenshot: await shot("reopen-comments") };
  assert.deepEqual(report.reopen.reviews.map(({ state }) => state), ["draft", "cancelled", "failed"]);
  assert.equal(report.reopen.findings, 2);
}

void app.whenReady().then(async () => {
  try {
    win = await wait(() => BrowserWindow.getAllWindows()[0], "Workbench window");
    win.setBounds({ x: 10, y: 10, width: 1280, height: 820 });
    await wait(() => js("typeof window.beichen?.codeReview?.list === 'function' && Boolean(document.querySelector('.wb-view-switch'))"), "Code Review preload");
    const gpu = await app.getGPUInfo("complete");
    report.gpu = { renderer: gpu.auxAttributes.glRenderer, compositing: app.getGPUFeatureStatus().gpu_compositing };
    if (requireGpu) {
      assert.match(report.gpu.renderer, /NVIDIA GeForce RTX 5080/i);
      assert.match(report.gpu.compositing, /^enabled/);
    }
    assert.equal(await js("typeof require"), "undefined");
    if (phase === "main") await mainPhase(); else await reopenPhase();
    report.ok = true;
  } catch (error) {
    report.ok = false;
    report.error = error.stack;
    try { report.failureScreenshot = await shot(phase + "-failure"); } catch { /* window gone */ }
  } finally {
    for (const launch of launches) launch.release(new Error("QA finished"));
    report.heldLaunches = launches.length;
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    // Electron ignores process.exitCode; app.exit after quit reaches the shell.
    process.exitCode = report.ok ? 0 : 1;
    app.once("quit", () => app.exit(report.ok ? 0 : 1));
    app.quit();
  }
});
require("../electron/main.cjs");
