import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");

// Round 10a, item 1: the first WM_CLOSE was ignored because Chromium's native `title` tooltip is its own unowned top-level
// window and, while the pointer rests on a titled control, it is the process's "main window" for CloseMainWindow.
test("no native title tooltip: titles are taken over at the start and drawn in the page", () => {
  const extras = read("src", "shell", "ShellExtras.ts");
  assert(extras.includes('import "./titleTips";'), "the title bar chunk loads the hints module");
  assert(read("src", "shell", "TitleBar.tsx").includes('import("./ShellExtras")'), "the title bar loads that chunk after the first paint");
  const tips = read("src", "shell", "titleTips.ts");
  assert.match(tips, /^if \(typeof document !== "undefined"\) installTitleTips\(\);/m, "loading the module turns the hints on");
  assert.match(tips, /setAttribute = function/, "setAttribute('title') is intercepted (React writes titles that way)");
  assert.match(tips, /Object\.defineProperty\(htmlProto, "title"/, "el.title is intercepted");
  assert.match(tips, /MutationObserver/, "markup that carries a title is taken over as well");
  assert.match(tips, /aria-label/, "an icon-only control keeps an accessible name");
});

// Round 10a, item 2: after the bounded shutdown the process ends itself instead of walking the native teardown (0x80000003).
test("the app exits itself once its bounded shutdown has finished", () => {
  const main = read("electron", "main.cjs");
  const hookMatch = /app\.on\("(?:will-)?quit"/.exec(main);
  assert.ok(hookMatch, "a quit/will-quit hook exists in main.cjs");
  const hook = hookMatch.index;
  const beforeQuit = main.indexOf('app.on("before-quit"', hook);
  const body = beforeQuit > hook ? main.slice(hook, beforeQuit) : main.slice(hook);
  assert.match(body, /if \(!allowQuitAfterBackendStop\) return;/, "only after the shutdown finished and asked to quit");
  assert.match(
    body,
    /(?:setImmediate|setTimeout|app\.once\("quit")[\s\S]*app\.exit\([^)]*(?:process\.exitCode|exitCode|code)/,
    "handlers run first, then exit preserving process.exitCode",
  );
  assert.doesNotMatch(body, /app\.exit\(\s*0\s*\)/, "must not hardcode app.exit(0) and mask non-zero exit codes");
  assert(main.indexOf("allowQuitAfterBackendStop = true; app.quit();") !== -1, "the shutdown still ends in app.quit(), which raises will-quit");
});
